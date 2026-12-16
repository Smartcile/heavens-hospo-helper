import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  runBackupNow,
  runScheduledBackup,
  type BackupPrismaClient,
  type BackupSettingsRow,
} from './backup.server'

type Store = {
  client: BackupPrismaClient
  row: () => BackupSettingsRow | null
  setRow: (next: Partial<BackupSettingsRow> | null) => void
  updateMany: ReturnType<typeof vi.fn>
}

const DEFAULT_ROW: BackupSettingsRow = {
  enabled: true,
  timeOfDay: '02:00',
  includeUploads: false,
  retainCount: 7,
  lastRunAt: null,
  lastStatus: null,
  lastError: null,
  lastWarning: null,
  lastPath: null,
  lastBytes: null,
}

/** Every leaf clause in a mixed AND/OR Prisma where, ignoring deletedAt. */
function flatClauses(where: Record<string, unknown>): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item)
      return
    }
    if (!value || typeof value !== 'object') return
    const record = value as Record<string, unknown>
    if (Array.isArray(record.OR)) return visit(record.OR)
    if (Array.isArray(record.AND)) return visit(record.AND)
    if (Object.prototype.hasOwnProperty.call(record, 'lastStatus') ||
        Object.prototype.hasOwnProperty.call(record, 'lastRunAt')) {
      out.push(record)
    }
  }
  visit(where.OR)
  visit(where.AND)
  return out
}

function makeStore(
  initial: Partial<BackupSettingsRow> | null,
  query?: (sql: string) => unknown,
): Store {
  const state: { row: BackupSettingsRow | null } = {
    row: initial === null ? null : { ...DEFAULT_ROW, ...initial },
  }

  const updateMany = vi.fn(
    async ({
      where,
      data,
    }: {
      where: Record<string, unknown>
      data: Record<string, unknown>
    }) => {
      if (!state.row) return { count: 0 }
      const clauses = flatClauses(where)
      const running = state.row.lastStatus === 'RUNNING'
      const staleRule = clauses.find((clause) => clause.lastStatus === 'RUNNING')
      const staleBefore = (staleRule?.lastRunAt as { lt?: Date } | undefined)?.lt
      const lastRunAt = state.row.lastRunAt

      const statusOk =
        !running ||
        (staleBefore instanceof Date && lastRunAt !== null && lastRunAt.getTime() < staleBefore.getTime())

      // The scheduled claim adds a per-local-day guard: lastRunAt must be null
      // or before local midnight.
      const dayGuard = clauses.some(
        (clause) => !('lastStatus' in clause) && !('lastRunAt' in clause && clause.lastRunAt !== null),
      )
      const dayBefore = clauses
        .filter(
          (clause) =>
            !('lastStatus' in clause) &&
            clause.lastRunAt !== null &&
            typeof clause.lastRunAt === 'object',
        )
        .map((clause) => (clause.lastRunAt as { lt?: Date }).lt)
        .find((value): value is Date => value instanceof Date)
      const dayOk =
        !dayGuard ||
        lastRunAt === null ||
        (dayBefore !== undefined && lastRunAt.getTime() < dayBefore.getTime())

      if (!statusOk || !dayOk) return { count: 0 }
      state.row = { ...state.row, ...(data as Partial<BackupSettingsRow>) }
      return { count: 1 }
    },
  )

  const client = {
    backupSettings: {
      findUnique: vi.fn(async () => state.row),
      upsert: vi.fn(
        async ({ create, update }: { create: Record<string, unknown>; update: Record<string, unknown> }) => {
          if (state.row) state.row = { ...state.row, ...(update as Partial<BackupSettingsRow>) }
          else state.row = { ...(create as unknown as BackupSettingsRow) }
          return state.row
        },
      ),
      updateMany,
    },
    $queryRawUnsafe: vi.fn(
      async (sql: string) =>
        query
          ? query(sql)
          : sql.includes('pg_catalog.pg_tables')
            ? [{ tablename: 'Venue' }, { tablename: 'Task' }]
            : sql.includes('"Venue"')
              ? [{ id: 'v1' }]
              : sql.includes('"Task"')
                ? [{ id: 't1' }, { id: 't2' }]
                : [],
    ),
  } as unknown as BackupPrismaClient

  return {
    client,
    row: () => state.row,
    setRow: (next) => {
      state.row = next === null ? null : { ...DEFAULT_ROW, ...next }
    },
    updateMany,
  }
}

let root: string
const backupsDir = () => join(root, 'backups')

function backupNames(): string[] {
  if (!existsSync(backupsDir())) return []
  return readdirSync(backupsDir()).sort()
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hospo-backup-run-'))
  process.env.UPLOAD_PATH = root
})

afterEach(() => {
  delete process.env.UPLOAD_PATH
  rmSync(root, { recursive: true, force: true })
})

describe('runBackupNow', () => {
  it('writes the dated archive atomically and records OK', async () => {
    const store = makeStore({})
    const now = new Date('2026-12-09T02:00:00Z')

    const result = await runBackupNow({ client: store.client, now, timezone: 'UTC' })

    expect(result.status).toBe('OK')
    expect(result.path).toBe('backups/backup-2026-12-09-0200.json')
    expect(result.bytes).toBeGreaterThan(0)
    expect(result.warning).toBeNull()
    expect(backupNames()).toEqual(['backup-2026-12-09-0200.json'])
    expect(backupNames().some((name) => name.includes('.tmp'))).toBe(false)

    const archive = JSON.parse(readFileSync(join(backupsDir(), 'backup-2026-12-09-0200.json'), 'utf-8'))
    expect(archive.version).toBe(1)
    expect(typeof archive.exportedAt).toBe('string')
    expect(archive.data).toEqual({ Venue: [{ id: 'v1' }], Task: [{ id: 't1' }, { id: 't2' }] })
    expect(archive).not.toHaveProperty('uploads')

    const row = store.row()
    expect(row?.lastStatus).toBe('OK')
    expect(row?.lastError).toBeNull()
    expect(row?.lastPath).toBe('backups/backup-2026-12-09-0200.json')
    expect(row?.lastBytes).toBe(result.bytes)
    expect(row?.lastRunAt?.toISOString()).toBe(now.toISOString())
  })

  it('claims with the explicit nullable-status branch', async () => {
    const store = makeStore({})
    await runBackupNow({
      client: store.client,
      now: new Date('2026-12-09T02:00:00Z'),
      timezone: 'UTC',
    })

    const where = store.updateMany.mock.calls[0][0].where as Record<string, unknown>
    // Prisma `not` excludes NULL, so the OR must name the NULL branch.
    expect(where.OR).toContainEqual({ lastStatus: null })
    expect(where.AND).toBeUndefined()
  })

  it('records a partial-export warning on an OK run', async () => {
    const store = makeStore({}, (sql) => {
      if (sql.includes('pg_catalog.pg_tables')) {
        return [{ tablename: 'Venue' }, { tablename: 'Broken' }]
      }
      if (sql.includes('"Broken"')) throw new Error('permission denied')
      return [{ id: 'v1' }]
    })

    const result = await runBackupNow({
      client: store.client,
      now: new Date('2026-12-09T02:00:00Z'),
      timezone: 'UTC',
    })

    expect(result.status).toBe('OK')
    expect(result.warning).toBe('1 TABLE SKIPPED')
    expect(result.failedTables).toEqual(['Broken'])
    expect(store.row()?.lastStatus).toBe('OK')
    expect(store.row()?.lastWarning).toBe('1 TABLE SKIPPED')
    expect(store.row()?.lastError).toBeNull()
  })

  it('includes uploads when the schedule includes them', async () => {
    mkdirSync(join(root, 'gift-cards'), { recursive: true })
    writeFileSync(join(root, 'gift-cards', 'card.pdf'), Buffer.from('pdf'))
    const store = makeStore({ includeUploads: true })

    const result = await runBackupNow({
      client: store.client,
      now: new Date('2026-12-09T02:00:00Z'),
      timezone: 'UTC',
    })

    expect(result.status).toBe('OK')
    const archive = JSON.parse(
      readFileSync(join(backupsDir(), 'backup-2026-12-09-0200.json'), 'utf-8'),
    )
    expect(archive.uploads).toEqual({
      'gift-cards/card.pdf': Buffer.from('pdf').toString('base64'),
    })
  })

  it('a failed write leaves no partial archive, keeps retention untouched and records FAILED', async () => {
    // A directory where the final archive must go makes the atomic rename fail
    // AFTER the temp file has been written — the exact partial-file case.
    mkdirSync(backupsDir(), { recursive: true })
    mkdirSync(join(backupsDir(), 'backup-2026-12-09-0200.json'))
    // Retention must not run on a failed write: this old archive stays even
    // though retainCount is 1.
    writeFileSync(join(backupsDir(), 'backup-2026-12-01-0200.json'), '{}')
    const store = makeStore({ retainCount: 1 })

    const result = await runBackupNow({
      client: store.client,
      now: new Date('2026-12-09T02:00:00Z'),
      timezone: 'UTC',
    })

    expect(result.status).toBe('FAILED')
    expect(result.error).toBeTruthy()
    expect(backupNames()).toEqual([
      'backup-2026-12-01-0200.json',
      'backup-2026-12-09-0200.json', // the blocking directory
    ])
    expect(backupNames()).not.toContain('backup-2026-12-09-0200.json.tmp')

    const row = store.row()
    expect(row?.lastStatus).toBe('FAILED')
    expect(row?.lastError).toBe(result.error)
    expect(row?.lastPath).toBeNull()
  })

  it('records an empty database export as FAILED, not an empty archive', async () => {
    const store = makeStore({}, (sql) =>
      sql.includes('pg_catalog.pg_tables') ? [] : [],
    )

    const result = await runBackupNow({
      client: store.client,
      now: new Date('2026-12-09T02:00:00Z'),
      timezone: 'UTC',
    })

    expect(result.status).toBe('FAILED')
    expect(result.error).toMatch(/EMPTY DATABASE EXPORT/)
    expect(backupNames()).toEqual([])
    expect(store.row()?.lastStatus).toBe('FAILED')
  })

  it('prunes older valid archives after a successful write, never the newest', async () => {
    mkdirSync(backupsDir(), { recursive: true })
    const old = ['04', '05', '06', '07', '08'].map((day) => `backup-2026-12-${day}-0200.json`)
    for (const name of old) writeFileSync(join(backupsDir(), name), '{}')
    writeFileSync(join(backupsDir(), 'notes.txt'), 'keep me')
    const store = makeStore({ retainCount: 2 })

    const result = await runBackupNow({
      client: store.client,
      now: new Date('2026-12-09T02:00:00Z'),
      timezone: 'UTC',
    })

    expect(result.status).toBe('OK')
    expect(result.pruned).toEqual([
      'backup-2026-12-04-0200.json',
      'backup-2026-12-05-0200.json',
      'backup-2026-12-06-0200.json',
      'backup-2026-12-07-0200.json',
    ])
    expect(backupNames()).toEqual([
      'backup-2026-12-08-0200.json',
      'backup-2026-12-09-0200.json',
      'notes.txt',
    ])
  })

  it('returns BUSY without writing while a run is in progress', async () => {
    const now = new Date('2026-12-09T02:00:00Z')
    const store = makeStore({ lastStatus: 'RUNNING', lastRunAt: now })

    const result = await runBackupNow({ client: store.client, now, timezone: 'UTC' })

    expect(result.status).toBe('BUSY')
    expect(backupNames()).toEqual([])
  })

  it('reclaims a RUNNING row left behind by a crashed run', async () => {
    const now = new Date('2026-12-09T05:00:00Z')
    const store = makeStore({
      lastStatus: 'RUNNING',
      lastRunAt: new Date(now.getTime() - 3 * 3_600_000),
    })

    const result = await runBackupNow({ client: store.client, now, timezone: 'UTC' })

    expect(result.status).toBe('OK')
    expect(store.row()?.lastStatus).toBe('OK')
  })
})

describe('runScheduledBackup', () => {
  it('skips when there is no settings row or the schedule is disabled', async () => {
    const now = new Date('2026-12-09T02:00:00Z')

    const missing = await runScheduledBackup({
      client: makeStore(null).client,
      now,
      timezone: 'UTC',
    })
    expect(missing).toEqual({ status: 'SKIPPED', reason: 'DISABLED' })

    const disabled = await runScheduledBackup({
      client: makeStore({ enabled: false }).client,
      now,
      timezone: 'UTC',
    })
    expect(disabled).toEqual({ status: 'SKIPPED', reason: 'DISABLED' })
    expect(backupNames()).toEqual([])
  })

  it('does not run before the configured time', async () => {
    const store = makeStore({ timeOfDay: '02:00' })
    const result = await runScheduledBackup({
      client: store.client,
      now: new Date('2026-12-09T01:59:00Z'),
      timezone: 'UTC',
    })

    expect(result).toEqual({ status: 'SKIPPED', reason: 'NOT_DUE' })
    expect(backupNames()).toEqual([])
  })

  it('runs once due and not again the same local day', async () => {
    const store = makeStore({ timeOfDay: '02:00' })

    const first = await runScheduledBackup({
      client: store.client,
      now: new Date('2026-12-09T02:30:00Z'),
      timezone: 'UTC',
    })
    expect(first.status).toBe('OK')
    expect(backupNames()).toEqual(['backup-2026-12-09-0230.json'])

    const second = await runScheduledBackup({
      client: store.client,
      now: new Date('2026-12-09T09:00:00Z'),
      timezone: 'UTC',
    })
    expect(second).toEqual({ status: 'SKIPPED', reason: 'NOT_DUE' })
    expect(backupNames()).toEqual(['backup-2026-12-09-0230.json'])
  })

  it('adds the local-day guard to a scheduled claim only', async () => {
    const store = makeStore({ timeOfDay: '02:00' })

    await runScheduledBackup({
      client: store.client,
      now: new Date('2026-12-09T02:30:00Z'),
      timezone: 'UTC',
    })

    const where = store.updateMany.mock.calls[0][0].where as Record<string, unknown>
    const and = where.AND as Array<Record<string, unknown>>
    expect(Array.isArray(and)).toBe(true)

    const statusBranch = and
      .map((clause) => clause.OR as Array<Record<string, unknown>> | undefined)
      .find((clauses) => clauses?.some((clause) => 'lastStatus' in clause))
    expect(statusBranch).toContainEqual({ lastStatus: null })

    const dayBranch = and
      .map((clause) => clause.OR as Array<Record<string, unknown>> | undefined)
      .find((clauses) => clauses?.some((clause) => 'lastRunAt' in clause && !('lastStatus' in clause)))
    expect(dayBranch).toContainEqual({ lastRunAt: null })
    const before = dayBranch?.find(
      (clause) => clause.lastRunAt && typeof clause.lastRunAt === 'object',
    ) as { lastRunAt: { lt: Date } } | undefined
    expect(before?.lastRunAt.lt).toEqual(new Date('2026-12-09T00:00:00.000Z'))
  })

  it('refuses a scheduled claim when another instance ran between the due read and the claim', async () => {
    const now = new Date('2026-12-09T02:30:00Z')
    const store = makeStore({
      timeOfDay: '02:00',
      lastStatus: 'OK',
      lastRunAt: new Date('2026-12-08T02:00:00Z'),
    })
    const findUnique = store.client.backupSettings.findUnique as unknown as ReturnType<typeof vi.fn>
    const original = findUnique.getMockImplementation()
    if (!original) throw new Error('missing findUnique implementation')
    findUnique.mockImplementationOnce(async () => {
      const row = await original()
      // The other instance claims and finishes after our due check.
      store.setRow({ ...(row as BackupSettingsRow), lastStatus: 'OK', lastRunAt: now })
      return row
    })

    const result = await runScheduledBackup({ client: store.client, now, timezone: 'UTC' })

    expect(result.status).toBe('BUSY')
    expect(backupNames()).toEqual([])
  })
})
