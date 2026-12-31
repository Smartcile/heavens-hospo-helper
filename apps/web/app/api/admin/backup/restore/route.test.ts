import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import type { NextRequest } from 'next/server'

const { getServerSession, transaction, executeRaw, queryRaw, backupSettingsUpsert } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  transaction: vi.fn(),
  executeRaw: vi.fn(),
  queryRaw: vi.fn(),
  backupSettingsUpsert: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({
  prisma: {
    $transaction: transaction,
    $queryRawUnsafe: queryRaw,
    backupSettings: { upsert: backupSettingsUpsert },
  },
}))

import { POST } from './route'

vi.mock('@/lib/permissions', async () => {
  const { NextResponse } = await import('next/server')
  const systemKey = (key?: string) =>
    String(key ?? '').startsWith('settings.') ||
    key === 'team.staff.purge' ||
    key === 'bookings.bookings.override'
  const allowed = (
    session: { user?: { role?: string } } | null | undefined,
    key?: string,
  ) => {
    if (!session) return false
    const role = session.user?.role
    if (role === 'ADMIN') return true
    if (role === 'MANAGER') return !systemKey(key)
    return false
  }
  const deny = (session: unknown) =>
    NextResponse.json(
      { error: session ? 'Forbidden' : 'Unauthorized' },
      { status: session ? 403 : 401 },
    )
  return {
    guardGlobalAccess: vi.fn(async (session: { user?: { role?: string } } | null, key?: string) =>
      allowed(session, key) ? null : deny(session),
    ),
    guardAccess: vi.fn(async (session: { user?: { role?: string } } | null, _req: unknown, key?: string) =>
      allowed(session, key) ? null : deny(session),
    ),
    sessionHasPermissionAnywhere: vi.fn(async (session: { user?: { role?: string } } | null, key?: string) =>
      allowed(session, key),
    ),
    staffHasPermission: vi.fn(async () => true),
    canAccess: vi.fn(async (session: { user?: { role?: string } } | null, _req: unknown, key?: string) =>
      allowed(session, key),
    ),
    canAccessAtVenue: vi.fn(async () => true),
    resolveAccess: (grants: string[], key: string) => grants.includes(key),
    effectiveGrants: vi.fn(async () => ({ grants: [] })),
    guardFtpManage: vi.fn(async (session: { user?: { role?: string } } | null) =>
      allowed(session, 'settings.integrations.manage') ? null : deny(session),
    ),
    canManageFtp: vi.fn(async (session: { user?: { role?: string } } | null) =>
      allowed(session, 'settings.integrations.manage'),
    ),
    canManageVenueSharing: vi.fn(async (session: { user?: { role?: string } } | null) =>
      allowed(session, 'settings.sharing.manage'),
    ),
    guardVenueSharingManage: vi.fn(async (session: { user?: { role?: string } } | null) =>
      allowed(session, 'settings.sharing.manage') ? null : deny(session),
    ),
    sessionGrantedAreas: vi.fn(async () => []),
  }
})

interface ColumnRow {
  table_name: string
  column_name: string
  data_type: string
  is_nullable: string
  column_default: string | null
}

interface FkRow {
  source_table: string
  target_table: string
  source_column: string
}

let uploadRoot: string
let catalogColumns: ColumnRow[] = []
let fkRows: FkRow[] = []
let catalogError: Error | null = null
let fkError: Error | null = null

function addColumns(
  table: string,
  defs: Array<{
    column_name: string
    data_type?: string
    is_nullable?: 'YES' | 'NO'
    column_default?: string | null
  }>,
) {
  for (const def of defs) {
    catalogColumns.push({
      table_name: table,
      column_name: def.column_name,
      data_type: def.data_type ?? 'text',
      is_nullable: def.is_nullable ?? 'YES',
      column_default: def.column_default ?? null,
    })
  }
}

function upload(content: string, fileName = 'backup.json', mode?: string): NextRequest {
  const form = new FormData()
  form.append('file', new File([content], fileName, { type: 'application/json' }))
  if (mode !== undefined) form.append('mode', mode)
  return { formData: async () => form } as unknown as NextRequest
}

function backup(data: Record<string, unknown[]>, extra: Record<string, unknown> = {}) {
  return JSON.stringify({ version: 1, data, ...extra })
}

const executedSql = () => executeRaw.mock.calls.map(([sql]) => String(sql))

const b64 = (value: string) => Buffer.from(value).toString('base64')

beforeEach(() => {
  vi.clearAllMocks()
  uploadRoot = mkdtempSync(join(tmpdir(), 'hospo-restore-test-'))
  process.env.UPLOAD_PATH = uploadRoot
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] } })
  catalogColumns = []
  fkRows = []
  catalogError = null
  fkError = null
  queryRaw.mockImplementation(async (sql: string) => {
    const text = String(sql)
    if (text.includes('information_schema.columns')) {
      if (catalogError) throw catalogError
      return catalogColumns
    }
    if (text.includes('pg_constraint')) {
      if (fkError) throw fkError
      return fkRows
    }
    return []
  })
  transaction.mockImplementation(
    async (fn: (tx: { $executeRawUnsafe: typeof executeRaw }) => Promise<void>) =>
      fn({ $executeRawUnsafe: executeRaw }),
  )
  executeRaw.mockResolvedValue(1)
  backupSettingsUpsert.mockResolvedValue({})
})

afterEach(() => {
  delete process.env.UPLOAD_PATH
  rmSync(uploadRoot, { recursive: true, force: true })
})

describe('POST /api/admin/backup/restore', () => {
  it('requires an admin session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await POST(upload('{}'))).status).toBe(403)

    getServerSession.mockResolvedValue({ user: { id: 'u2', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } })
    expect((await POST(upload('{}'))).status).toBe(403)
    expect(transaction).not.toHaveBeenCalled()
  })

  it('refuses a SQL dump before touching the database', async () => {
    const res = await POST(upload('-- pg_dump\nDROP SCHEMA public CASCADE;', 'backup.sql'))
    const body = await res.json()

    expect(res.status).toBe(422)
    expect(body.error).toBe('SQL RESTORE NEEDS psql — USE A JSON BACKUP')
    expect(transaction).not.toHaveBeenCalled()
    expect(queryRaw).not.toHaveBeenCalled()
    expect(executeRaw).not.toHaveBeenCalled()
    expect(executeRaw.mock.calls.flat().join(' ')).not.toMatch(/DROP SCHEMA/i)
  })

  it('rejects an invalid restore mode before touching the database', async () => {
    const res = await POST(upload(backup({ Task: [{ id: 't1' }] }), 'backup.json', 'drop'))
    const body = await res.json()

    expect(res.status).toBe(400)
    expect(body.error).toBe('INVALID RESTORE MODE — USE REPLACE OR MERGE')
    expect(queryRaw).not.toHaveBeenCalled()
    expect(transaction).not.toHaveBeenCalled()
    expect(executeRaw).not.toHaveBeenCalled()
  })

  it('normalises the mode case and whitespace', async () => {
    addColumns('Task', [
      { column_name: 'id', is_nullable: 'NO' },
      { column_name: 'title', is_nullable: 'NO' },
    ])

    const res = await POST(
      upload(backup({ Task: [{ id: 't1', title: 'CLEAN' }] }), 'backup.json', '  RePlAcE  '),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.mode).toBe('replace')
    expect(executedSql()[0]).toContain('TRUNCATE TABLE')
  })

  it('restores JSON tables, preserves timestamps and writes uploads beneath the storage root', async () => {
    addColumns('Task', [
      { column_name: 'id', is_nullable: 'NO' },
      { column_name: 'title', is_nullable: 'NO' },
      { column_name: 'createdAt', data_type: 'timestamp without time zone', is_nullable: 'NO', column_default: 'now()' },
      { column_name: 'updatedAt', data_type: 'timestamp without time zone', is_nullable: 'NO' },
      { column_name: 'deletedAt', data_type: 'timestamp without time zone', is_nullable: 'YES' },
    ])

    const res = await POST(
      upload(
        backup(
          {
            Task: [
              {
                id: 't1',
                title: 'CLEAN',
                createdAt: '2026-01-01T00:00:00.000Z',
                updatedAt: '2026-01-02T00:00:00.000Z',
                deletedAt: '2026-01-03T00:00:00.000Z',
              },
            ],
          },
          { uploads: { 'nested/dir/file.txt': b64('hello') } },
        ),
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toMatchObject({
      success: true,
      type: 'json',
      mode: 'replace',
      models: 1,
      restored: ['Task'],
      failed: [],
      rowsRestored: 1,
      skipped: [],
    })
    expect(body.uploads).toEqual({ written: 1, skipped: [], failed: [] })
    const sqls = executedSql()
    expect(sqls[0]).toBe('TRUNCATE TABLE "Task" CASCADE')
    const insert = sqls.find((sql) => sql.includes('INSERT INTO "Task"'))
    expect(insert).toBeTruthy()
    expect(insert).toContain('"createdAt", "updatedAt", "deletedAt"')
    expect(insert).toContain("'2026-01-01T00:00:00.000Z'")
    expect(insert).toContain("'2026-01-02T00:00:00.000Z'")
    expect(insert).toContain("'2026-01-03T00:00:00.000Z'")

    const written = join(uploadRoot, 'nested', 'dir', 'file.txt')
    expect(readFileSync(written, 'utf-8')).toBe('hello')
    expect(written.startsWith(uploadRoot)).toBe(true)
    expect(written.replace(/\\/g, '/')).not.toContain('/public/uploads/')
  })

  it('injects now when a row is missing updatedAt', async () => {
    addColumns('Task', [
      { column_name: 'id', is_nullable: 'NO' },
      { column_name: 'title', is_nullable: 'NO' },
      { column_name: 'updatedAt', data_type: 'timestamp without time zone', is_nullable: 'NO' },
    ])

    const res = await POST(upload(backup({ Task: [{ id: 't1', title: 'CLEAN' }] })))
    const body = await res.json()

    expect(res.status).toBe(200)
    const insert = executedSql().find((sql) => sql.includes('INSERT INTO "Task"'))
    expect(insert).toMatch(
      /INSERT INTO "Task" \("id", "title", "updatedAt"\) VALUES \('t1', 'CLEAN', '\d{4}-\d{2}-\d{2}T[^']+'\)/,
    )
    expect(insert).not.toContain("'CLEAN', NULL")
    expect(body.rowsRestored).toBe(1)
  })

  it('keeps Venue DO UPDATE in merge mode and uses bare ON CONFLICT DO NOTHING for other tables', async () => {
    const res = await POST(
      upload(
        backup({
          Venue: [{ id: 'v1', name: 'TEST' }],
          Task: [{ id: 't1', title: 'CLEAN' }],
        }),
        'backup.json',
        'merge',
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.mode).toBe('merge')
    const sqls = executedSql()
    expect(sqls.some((sql) => sql.startsWith('TRUNCATE'))).toBe(false)
    expect(sqls.find((sql) => sql.includes('INSERT INTO "Venue"'))).toContain(
      'ON CONFLICT (id) DO UPDATE SET "name" = EXCLUDED."name"',
    )
    const taskSql = sqls.find((sql) => sql.includes('INSERT INTO "Task"'))
    expect(taskSql).toContain('ON CONFLICT DO NOTHING')
    expect(taskSql).not.toContain('ON CONFLICT (id)')
  })

  it('inserts a row that only has an id without injecting timestamp columns', async () => {
    addColumns('Venue', [
      { column_name: 'id', is_nullable: 'NO' },
      { column_name: 'name', is_nullable: 'NO' },
      { column_name: 'updatedAt', data_type: 'timestamp without time zone', is_nullable: 'NO' },
    ])

    const res = await POST(upload(backup({ Venue: [{ id: 'v1' }] })))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.restored).toEqual(['Venue'])
    expect(executedSql()).toContain(
      `INSERT INTO "Venue" ("id") VALUES ('v1') ON CONFLICT DO NOTHING`,
    )
  })

  it('restores String[] columns as PostgreSQL array literals from one catalog query', async () => {
    addColumns('GuideStep', [
      { column_name: 'id', is_nullable: 'NO' },
      { column_name: 'imageUrls', data_type: 'ARRAY', is_nullable: 'NO' },
    ])

    const res = await POST(
      upload(
        backup({
          GuideStep: [{ id: 'g1', imageUrls: ['/api/upload/a.png', "/api/upload/b'c.png"] }],
        }),
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.restored).toEqual(['GuideStep'])
    const catalogCalls = queryRaw.mock.calls.filter(([sql]) =>
      String(sql).includes('information_schema.columns'),
    )
    expect(catalogCalls).toHaveLength(1)
    expect(catalogCalls[0][0]).toContain("table_schema = 'public'")
    expect(queryRaw.mock.calls.some(([sql]) => String(sql).includes('table_name = $1'))).toBe(false)
    expect(executedSql().find((sql) => sql.includes('INSERT INTO "GuideStep"'))).toContain(
      `ARRAY['/api/upload/a.png', '/api/upload/b''c.png']`,
    )
  })

  it('emits an empty array column as {} and keeps JSON arrays as JSON', async () => {
    addColumns('GuideStep', [
      { column_name: 'id', is_nullable: 'NO' },
      { column_name: 'imageUrls', data_type: 'ARRAY', is_nullable: 'NO' },
    ])
    addColumns('Guide', [
      { column_name: 'id', is_nullable: 'NO' },
      { column_name: 'tableColumns', data_type: 'jsonb', is_nullable: 'NO' },
    ])

    const res = await POST(
      upload(
        backup({
          GuideStep: [{ id: 'g2', imageUrls: [] }],
          Guide: [{ id: 'g1', tableColumns: [{ kind: 'TEXT', label: 'X' }] }],
        }),
      ),
    )

    expect(res.status).toBe(200)
    const sqls = executedSql()
    expect(sqls.find((sql) => sql.includes('INSERT INTO "GuideStep"'))).toContain(
      `VALUES ('g2', '{}')`,
    )
    expect(sqls.find((sql) => sql.includes('INSERT INTO "Guide"'))).toContain(
      `'[{"kind":"TEXT","label":"X"}]'`,
    )
  })

  it('keeps the restore successful when an upload cannot be written', async () => {
    mkdirSync(join(uploadRoot, 'blocked'))
    addColumns('Venue', [{ column_name: 'id', is_nullable: 'NO' }])

    const res = await POST(
      upload(
        backup(
          { Venue: [{ id: 'v1' }] },
          { uploads: { blocked: b64('x'), 'ok/after.txt': b64('fine') } },
        ),
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.restored).toEqual(['Venue'])
    expect(body.uploads).toEqual({ written: 1, skipped: [], failed: ['blocked'] })
    expect(readFileSync(join(uploadRoot, 'ok', 'after.txt'), 'utf-8')).toBe('fine')
  })

  it('rejects traversal paths in uploads without writing them', async () => {
    addColumns('Venue', [{ column_name: 'id', is_nullable: 'NO' }])

    const res = await POST(
      upload(
        backup(
          { Venue: [{ id: 'v1', name: 'TEST' }] },
          { uploads: { '../escaped.txt': b64('escape'), 'ok.txt': b64('ok') } },
        ),
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.uploads).toEqual({ written: 1, skipped: ['../escaped.txt'], failed: [] })
    expect(existsSync(resolve(uploadRoot, '..', 'escaped.txt'))).toBe(false)
    expect(readFileSync(join(uploadRoot, 'ok.txt'), 'utf-8')).toBe('ok')
  })

  it('keeps successful tables and reports the failed ones', async () => {
    executeRaw.mockImplementation(async (sql: string) => {
      if (String(sql).includes('"Task"')) throw new Error('null value in column "title"')
      return 1
    })

    const res = await POST(
      upload(
        backup({
          Venue: [{ id: 'v1', name: 'TEST' }],
          Task: [{ id: 't1' }],
        }),
        'backup.json',
        'merge',
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.restored).toEqual(['Venue'])
    expect(body.failed).toEqual([{ model: 'Task', error: 'null value in column "title"' }])
  })

  it('fails loudly when no table could be restored', async () => {
    addColumns('Task', [
      { column_name: 'id', is_nullable: 'NO' },
      { column_name: 'title', is_nullable: 'NO' },
    ])
    executeRaw.mockImplementation(async (sql: string) => {
      if (String(sql).startsWith('TRUNCATE')) return 1
      throw new Error('relation "Task" does not exist')
    })

    const res = await POST(upload(backup({ Task: [{ id: 't1' }] })))
    const body = await res.json()

    expect(res.status).toBe(500)
    expect(body.error).toBe('RESTORE FAILED — NO TABLES RESTORED')
    expect(body.failed).toEqual([{ model: 'Task', error: 'relation "Task" does not exist' }])
    expect(body.restored).toEqual([])
    expect(body.rowsRestored).toBe(0)
    expect(backupSettingsUpsert).not.toHaveBeenCalled()
  })

  it('rejects invalid table and column names instead of interpolating them', async () => {
    const res = await POST(
      upload(
        backup({
          'Bad"Name': [{ id: 'x' }],
          Venue: [{ id: 'v1', 'bad"column': 'x' }],
        }),
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(500)
    expect(body.failed).toEqual(
      expect.arrayContaining([
        { model: 'Bad"Name', error: 'INVALID TABLE NAME IN BACKUP' },
        { model: 'Venue', error: 'INVALID COLUMN IN BACKUP: bad"column' },
      ]),
    )
    expect(executeRaw).not.toHaveBeenCalled()
  })

  it('rejects invalid payloads before writing anything', async () => {
    const notJson = await POST(upload('not json at all'))
    expect(notJson.status).toBe(400)

    const missingData = await POST(
      upload(JSON.stringify({ version: 1, uploads: { 'x.txt': b64('x') } })),
    )
    expect(missingData.status).toBe(400)
    expect(existsSync(join(uploadRoot, 'x.txt'))).toBe(false)
    expect(transaction).not.toHaveBeenCalled()

    const emptyData = await POST(
      upload(JSON.stringify({ version: 1, data: {}, uploads: { 'y.txt': b64('y') } })),
    )
    expect(emptyData.status).toBe(400)
    expect(existsSync(join(uploadRoot, 'y.txt'))).toBe(false)

    const noFile = await POST({ formData: async () => new FormData() } as unknown as NextRequest)
    expect(noFile.status).toBe(400)
  })

  it('replaces all public tables (including empty-in-backup ones) in FK order within one transaction', async () => {
    addColumns('Venue', [
      { column_name: 'id', is_nullable: 'NO' },
      { column_name: 'name', is_nullable: 'NO' },
    ])
    addColumns('Task', [
      { column_name: 'id', is_nullable: 'NO' },
      { column_name: 'title', is_nullable: 'NO' },
      { column_name: 'venueId', is_nullable: 'NO' },
    ])
    addColumns('EmptySeedTable', [{ column_name: 'id', is_nullable: 'NO' }])
    addColumns('_prisma_migrations', [
      { column_name: 'id', is_nullable: 'NO' },
      { column_name: 'checksum', is_nullable: 'NO' },
    ])
    fkRows = [{ source_table: 'Task', target_table: 'Venue', source_column: 'venueId' }]

    const res = await POST(
      upload(
        backup({
          Task: [{ id: 't1', title: 'CLEAN', venueId: 'v1' }],
          Venue: [{ id: 'v1', name: 'TEST' }],
        }),
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.mode).toBe('replace')
    expect(body.restored).toEqual(['Venue', 'Task'])
    expect(body.rowsRestored).toBe(2)
    expect(transaction).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({ timeout: expect.any(Number), maxWait: expect.any(Number) }),
    )

    const sqls = executedSql()
    expect(sqls[0]).toBe('TRUNCATE TABLE "EmptySeedTable", "Task", "Venue" CASCADE')
    expect(sqls[0]).not.toContain('_prisma_migrations')
    const venueIndex = sqls.findIndex((sql) => sql.includes('INSERT INTO "Venue"'))
    const taskIndex = sqls.findIndex((sql) => sql.includes('INSERT INTO "Task"'))
    expect(venueIndex).toBeGreaterThan(0)
    expect(taskIndex).toBeGreaterThan(venueIndex)
  })

  it('falls back to backup order and reports when FK metadata cannot be read', async () => {
    fkError = new Error('permission denied for table pg_constraint')

    const res = await POST(
      upload(
        backup({
          Task: [{ id: 't1', title: 'CLEAN' }],
          Venue: [{ id: 'v1', name: 'TEST' }],
        }),
        'backup.json',
        'merge',
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.restored).toEqual(['Task', 'Venue'])
    expect(body.warnings.some((warning: string) => warning.includes('FK METADATA UNAVAILABLE'))).toBe(true)
    const sqls = executedSql()
    expect(sqls.findIndex((sql) => sql.includes('INSERT INTO "Task"'))).toBeLessThan(
      sqls.findIndex((sql) => sql.includes('INSERT INTO "Venue"')),
    )
  })

  it('aborts replace mode without writing when the table catalog cannot be read', async () => {
    catalogError = new Error('permission denied for table pg_class')

    const res = await POST(upload(backup({ Task: [{ id: 't1', title: 'CLEAN' }] })))
    const body = await res.json()

    expect(res.status).toBe(500)
    expect(body.error).toBe('RESTORE FAILED — DATABASE TABLES COULD NOT BE READ')
    expect(body.warnings.some((warning: string) => warning.includes('DATABASE COLUMN CATALOG FAILED'))).toBe(true)
    expect(transaction).not.toHaveBeenCalled()
    expect(executeRaw).not.toHaveBeenCalled()
  })

  it('inserts self-referencing Venue rows with NULL shared refs and updates them afterwards', async () => {
    addColumns('Venue', [
      { column_name: 'id', is_nullable: 'NO' },
      { column_name: 'name', is_nullable: 'NO' },
      { column_name: 'sharedWooVenueId', is_nullable: 'YES' },
      { column_name: 'sharedIvvyVenueId', is_nullable: 'YES' },
    ])
    fkRows = [
      { source_table: 'Venue', target_table: 'Venue', source_column: 'sharedWooVenueId' },
      { source_table: 'Venue', target_table: 'Venue', source_column: 'sharedIvvyVenueId' },
    ]

    const res = await POST(
      upload(
        backup({
          Venue: [
            {
              id: 'a96e80b8',
              name: 'AKARANA EVENTS',
              sharedWooVenueId: '55d79718',
              sharedIvvyVenueId: '55d79718',
            },
            {
              id: '55d79718',
              name: 'AKARANA EATERY',
              sharedWooVenueId: null,
              sharedIvvyVenueId: null,
            },
          ],
        }),
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.restored).toEqual(['Venue'])
    expect(body.rowsRestored).toBe(2)
    const sqls = executedSql()
    const eventsInsertIndex = sqls.findIndex(
      (sql) => sql.includes('INSERT INTO "Venue"') && sql.includes("'a96e80b8'"),
    )
    const eateryInsertIndex = sqls.findIndex(
      (sql) => sql.includes('INSERT INTO "Venue"') && sql.includes("'55d79718'"),
    )
    const updateIndex = sqls.findIndex((sql) => sql.startsWith('UPDATE "Venue" SET'))
    expect(eventsInsertIndex).toBeGreaterThan(0)
    expect(eateryInsertIndex).toBeGreaterThan(0)
    expect(updateIndex).toBeGreaterThan(eventsInsertIndex)
    expect(updateIndex).toBeGreaterThan(eateryInsertIndex)
    expect(sqls[eventsInsertIndex]).toContain("'AKARANA EVENTS', NULL, NULL")
    expect(sqls[updateIndex]).toBe(
      `UPDATE "Venue" SET "sharedWooVenueId" = '55d79718', "sharedIvvyVenueId" = '55d79718' WHERE "id" = 'a96e80b8'`,
    )
    expect(sqls.filter((sql) => sql.startsWith('UPDATE "Venue"'))).toHaveLength(1)
  })

  it('batches rows and counts conflict-skipped rows instead of aborting the model in merge mode', async () => {
    addColumns('Staff', [
      { column_name: 'id', is_nullable: 'NO' },
      { column_name: 'email', is_nullable: 'NO' },
    ])
    transaction.mockImplementation(
      async (fn: (tx: { $executeRawUnsafe: typeof executeRaw }) => Promise<void>) =>
        fn({ $executeRawUnsafe: executeRaw }),
    )

    const res = await POST(
      upload(
        backup({
          Staff: [
            { id: 's1', email: 'chef@demo.com' },
            { id: 's2', email: 'boh@demo.com' },
          ],
        }),
        'backup.json',
        'merge',
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.restored).toEqual(['Staff'])
    expect(body.failed).toEqual([])
    expect(body.rowsRestored).toBe(1)
    expect(body.skipped).toEqual([{ model: 'Staff', skipped: 1 }])
    expect(executeRaw).toHaveBeenCalledTimes(1)
    const sql = executedSql()[0]
    expect(sql).toContain(
      `INSERT INTO "Staff" ("id", "email") VALUES ('s1', 'chef@demo.com'), ('s2', 'boh@demo.com') ON CONFLICT DO NOTHING`,
    )
    expect(sql).not.toContain('ON CONFLICT (id)')
  })

  it('rejects non-dumpable table keys and writes nothing when replace validation fails', async () => {
    const res = await POST(
      upload(
        backup(
          {
            _prisma_migrations: [{ id: 'm1' }],
            Venue: [{ id: 'v1', 'bad"column': 'x' }],
          },
          { uploads: { 'should-not-exist.txt': b64('x') } },
        ),
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(500)
    expect(body.failed).toEqual(
      expect.arrayContaining([
        { model: '_prisma_migrations', error: 'TABLE NOT ALLOWED IN BACKUP' },
        { model: 'Venue', error: 'INVALID COLUMN IN BACKUP: bad"column' },
      ]),
    )
    expect(body.uploads).toBeUndefined()
    expect(existsSync(join(uploadRoot, 'should-not-exist.txt'))).toBe(false)
    expect(transaction).not.toHaveBeenCalled()
    expect(executeRaw).not.toHaveBeenCalled()
  })

  it('rejects non-dumpable table keys in merge mode without aborting valid tables', async () => {
    const res = await POST(
      upload(
        backup({
          _prisma_migrations: [{ id: 'm1' }],
          Venue: [{ id: 'v1', name: 'TEST' }],
        }),
        'backup.json',
        'merge',
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.restored).toEqual(['Venue'])
    expect(body.failed).toEqual([{ model: '_prisma_migrations', error: 'TABLE NOT ALLOWED IN BACKUP' }])
    expect(executedSql().some((sql) => sql.includes('_prisma_migrations'))).toBe(false)
  })

  it('does not write uploads and clears partial results and warnings when replace rolls back', async () => {
    addColumns('Venue', [
      { column_name: 'id', is_nullable: 'NO' },
      { column_name: 'name', is_nullable: 'NO' },
    ])
    addColumns('Task', [
      { column_name: 'id', is_nullable: 'NO' },
      { column_name: 'title', is_nullable: 'NO' },
    ])
    fkError = new Error('permission denied for table pg_constraint')
    executeRaw.mockImplementation(async (sql: string) => {
      if (String(sql).startsWith('TRUNCATE')) return 1
      if (String(sql).includes('INSERT INTO "Venue"')) return 1
      throw new Error('boom on Task')
    })

    const res = await POST(
      upload(
        backup(
          {
            Venue: [{ id: 'v1', name: 'TEST' }],
            Task: [{ id: 't1', title: 'CLEAN' }],
          },
          { uploads: { 'rollback.txt': b64('x') } },
        ),
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(500)
    expect(body.error).toBe('RESTORE FAILED — NO TABLES RESTORED')
    expect(body.restored).toEqual([])
    expect(body.rowsRestored).toBe(0)
    expect(body.skipped).toEqual([])
    expect(body.warnings).toEqual([])
    expect(body.failed).toEqual([{ model: 'Task', error: 'boom on Task' }])
    expect(body.uploads).toBeUndefined()
    expect(existsSync(join(uploadRoot, 'rollback.txt'))).toBe(false)
    expect(backupSettingsUpsert).not.toHaveBeenCalled()
  })

  it('falls back to per-row Venue upserts for duplicate ids in one merge batch', async () => {
    const res = await POST(
      upload(
        backup({
          Venue: [
            { id: 'v1', name: 'FIRST' },
            { id: 'v1', name: 'SECOND' },
          ],
        }),
        'backup.json',
        'merge',
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.restored).toEqual(['Venue'])
    expect(body.rowsRestored).toBe(2)
    expect(body.failed).toEqual([])
    const inserts = executedSql().filter((sql) => sql.includes('INSERT INTO "Venue"'))
    expect(inserts).toHaveLength(2)
    for (const sql of inserts) {
      expect(sql).toContain('ON CONFLICT (id) DO UPDATE SET "name" = EXCLUDED."name"')
      expect(sql).toMatch(/VALUES \('v1', '[^']+'\)/)
    }
  })

  it('skips a conflicting child in a phased merge and does not update its self-FK', async () => {
    addColumns('Task', [
      { column_name: 'id', is_nullable: 'NO' },
      { column_name: 'title', is_nullable: 'NO' },
      { column_name: 'parentTaskId', is_nullable: 'YES' },
    ])
    fkRows = [{ source_table: 'Task', target_table: 'Task', source_column: 'parentTaskId' }]
    executeRaw.mockImplementation(async (sql: string) => {
      if (String(sql).includes('INSERT INTO "Task"') && String(sql).includes("'c1'")) return 0
      return 1
    })

    const res = await POST(
      upload(
        backup({
          Task: [
            { id: 'p1', title: 'PARENT', parentTaskId: null },
            { id: 'c1', title: 'CHILD', parentTaskId: 'p1' },
          ],
        }),
        'backup.json',
        'merge',
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.restored).toEqual(['Task'])
    expect(body.rowsRestored).toBe(1)
    expect(body.skipped).toEqual([{ model: 'Task', skipped: 1 }])
    expect(body.failed).toEqual([])
    const sqls = executedSql()
    expect(sqls).toHaveLength(2)
    expect(sqls.every((sql) => sql.startsWith('INSERT INTO "Task"'))).toBe(true)
    expect(sqls.some((sql) => sql.startsWith('UPDATE'))).toBe(false)
    expect(sqls.find((sql) => sql.includes("'c1'"))).toContain("('c1', 'CHILD', NULL)")
  })

  it('warns and inserts in dependency order when a self-FK column is NOT NULL', async () => {
    addColumns('Task', [
      { column_name: 'id', is_nullable: 'NO' },
      { column_name: 'title', is_nullable: 'NO' },
      { column_name: 'parentTaskId', is_nullable: 'NO' },
    ])
    fkRows = [{ source_table: 'Task', target_table: 'Task', source_column: 'parentTaskId' }]
    executeRaw.mockResolvedValue(2)

    const res = await POST(
      upload(
        backup({
          Task: [
            { id: 'c1', title: 'CHILD', parentTaskId: 'p1' },
            { id: 'p1', title: 'PARENT', parentTaskId: 'p1' },
          ],
        }),
        'backup.json',
        'merge',
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.rowsRestored).toBe(2)
    expect(body.warnings).toContain(
      'Task: SELF-REFERENCE parentTaskId IS NOT NULL — INSERTED IN DEPENDENCY ORDER',
    )
    const insert = executedSql().find((sql) => sql.includes('INSERT INTO "Task"'))
    expect(insert).toContain(
      `VALUES ('p1', 'PARENT', 'p1'), ('c1', 'CHILD', 'p1')`,
    )
  })

  it('restores supplier master groups after departments and memberships after suppliers (#663)', async () => {
    fkRows = [
      { source_table: 'SupplierGroup', target_table: 'Department', source_column: 'departmentId' },
      { source_table: 'SupplierGroupMember', target_table: 'SupplierGroup', source_column: 'supplierGroupId' },
      { source_table: 'SupplierGroupMember', target_table: 'Supplier', source_column: 'supplierId' },
    ]

    const res = await POST(
      upload(
        backup({
          SupplierGroupMember: [{ id: 'm1' }],
          Supplier: [{ id: 's1' }],
          SupplierGroup: [{ id: 'g1' }],
          Department: [{ id: 'd1' }],
        }),
        'backup.json',
        'merge',
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    const tableOrder = executedSql()
      .map((sql) => sql.match(/INSERT INTO "([^"]+)"/)?.[1])
      .filter((model): model is string => Boolean(model))
    const idx = (model: string) => tableOrder.indexOf(model)
    expect(tableOrder).toHaveLength(4)
    expect(idx('Department')).toBeGreaterThanOrEqual(0)
    expect(idx('Department')).toBeLessThan(idx('SupplierGroup'))
    expect(idx('Supplier')).toBeGreaterThanOrEqual(0)
    expect(idx('Supplier')).toBeLessThan(idx('SupplierGroupMember'))
    expect(idx('SupplierGroup')).toBeGreaterThanOrEqual(0)
    expect(idx('SupplierGroup')).toBeLessThan(idx('SupplierGroupMember'))
    expect(body.restored).toEqual(tableOrder)
  })

  it('restores ordering accounts after suppliers and reveal audit rows after accounts (#679)', async () => {
    fkRows = [
      { source_table: 'SupplierOrderingAccount', target_table: 'Supplier', source_column: 'supplierId' },
      { source_table: 'SupplierCredentialReveal', target_table: 'SupplierOrderingAccount', source_column: 'accountId' },
      { source_table: 'SupplierCredentialReveal', target_table: 'Supplier', source_column: 'supplierId' },
    ]

    const res = await POST(
      upload(
        backup({
          SupplierCredentialReveal: [{ id: 'r1' }],
          SupplierOrderingAccount: [{ id: 'a1' }],
          Supplier: [{ id: 's1' }],
        }),
        'backup.json',
        'merge',
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    const tableOrder = executedSql()
      .map((sql) => sql.match(/INSERT INTO "([^"]+)"/)?.[1])
      .filter((model): model is string => Boolean(model))
    expect(tableOrder).toEqual([
      'Supplier',
      'SupplierOrderingAccount',
      'SupplierCredentialReveal',
    ])
    expect(body.restored).toEqual([
      'Supplier',
      'SupplierOrderingAccount',
      'SupplierCredentialReveal',
    ])
  })

  it('restores supplier delivery exceptions after venues and suppliers (#680)', async () => {
    fkRows = [
      { source_table: 'Supplier', target_table: 'Venue', source_column: 'venueId' },
      { source_table: 'SupplierDeliveryException', target_table: 'Venue', source_column: 'venueId' },
      { source_table: 'SupplierDeliveryException', target_table: 'Supplier', source_column: 'supplierId' },
    ]

    const res = await POST(
      upload(
        backup({
          SupplierDeliveryException: [{ id: 'de1' }],
          Supplier: [{ id: 's1' }],
          Venue: [{ id: 'v1' }],
        }),
        'backup.json',
        'merge',
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    const tableOrder = executedSql()
      .map((sql) => sql.match(/INSERT INTO "([^"]+)"/)?.[1])
      .filter((model): model is string => Boolean(model))
    expect(tableOrder).toEqual(['Venue', 'Supplier', 'SupplierDeliveryException'])
    expect(body.restored).toEqual(['Venue', 'Supplier', 'SupplierDeliveryException'])
  })

  it('restores collection partners and pickups after their parent tables (#662)', async () => {
    fkRows = [
      { source_table: 'Staff', target_table: 'Venue', source_column: 'venueId' },
      { source_table: 'Guide', target_table: 'Venue', source_column: 'venueId' },
      { source_table: 'Supplier', target_table: 'Venue', source_column: 'venueId' },
      { source_table: 'Supplier', target_table: 'Guide', source_column: 'dropOffGuideId' },
      { source_table: 'CollectionPartner', target_table: 'Venue', source_column: 'venueId' },
      { source_table: 'CollectionPartner', target_table: 'Supplier', source_column: 'supplierId' },
      { source_table: 'CollectionPartner', target_table: 'Guide', source_column: 'guideId' },
      { source_table: 'InventoryItem', target_table: 'Venue', source_column: 'venueId' },
      { source_table: 'InventoryItem', target_table: 'Supplier', source_column: 'supplierId' },
      { source_table: 'InventoryItem', target_table: 'CollectionPartner', source_column: 'collectionPartnerId' },
      { source_table: 'SupplierItemCode', target_table: 'Supplier', source_column: 'supplierId' },
      { source_table: 'SupplierItemCode', target_table: 'InventoryItem', source_column: 'inventoryItemId' },
      { source_table: 'CollectionPickup', target_table: 'Venue', source_column: 'venueId' },
      { source_table: 'CollectionPickup', target_table: 'CollectionPartner', source_column: 'partnerId' },
      { source_table: 'CollectionPickup', target_table: 'Staff', source_column: 'createdById' },
      { source_table: 'CollectionPickupLine', target_table: 'CollectionPickup', source_column: 'pickupId' },
      { source_table: 'CollectionPickupLine', target_table: 'InventoryItem', source_column: 'inventoryItemId' },
    ]

    const res = await POST(
      upload(
        backup({
          CollectionPickupLine: [{ id: 'l1' }],
          CollectionPickup: [{ id: 'p1' }],
          CollectionPartner: [{ id: 'cp1' }],
          InventoryItem: [{ id: 'i1' }],
          SupplierItemCode: [{ id: 'sic1' }],
          Supplier: [{ id: 's1' }],
          Staff: [{ id: 'st1' }],
          Guide: [{ id: 'g1' }],
          Venue: [{ id: 'v1' }],
        }),
        'backup.json',
        'merge',
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    const tableOrder = executedSql()
      .map((sql) => sql.match(/INSERT INTO "([^"]+)"/)?.[1])
      .filter((model): model is string => Boolean(model))
    const idx = (model: string) => tableOrder.indexOf(model)

    expect(tableOrder).toHaveLength(9)
    for (const model of [
      'Venue',
      'Staff',
      'Guide',
      'Supplier',
      'CollectionPartner',
      'InventoryItem',
      'SupplierItemCode',
      'CollectionPickup',
      'CollectionPickupLine',
    ]) {
      expect(idx(model)).toBeGreaterThanOrEqual(0)
    }
    // Relative FK ordering, not just membership:
    // Supplier.dropOffGuideId -> Guide; CollectionPartner -> Venue/Supplier/Guide;
    // InventoryItem.collectionPartnerId -> CollectionPartner;
    // SupplierItemCode.inventoryItemId -> InventoryItem;
    // CollectionPickup -> Venue/CollectionPartner/Staff;
    // CollectionPickupLine -> CollectionPickup/InventoryItem.
    expect(idx('Venue')).toBeLessThan(idx('Staff'))
    expect(idx('Venue')).toBeLessThan(idx('Guide'))
    expect(idx('Venue')).toBeLessThan(idx('Supplier'))
    expect(idx('Guide')).toBeLessThan(idx('Supplier'))
    expect(idx('Venue')).toBeLessThan(idx('CollectionPartner'))
    expect(idx('Supplier')).toBeLessThan(idx('CollectionPartner'))
    expect(idx('Guide')).toBeLessThan(idx('CollectionPartner'))
    expect(idx('Supplier')).toBeLessThan(idx('InventoryItem'))
    expect(idx('CollectionPartner')).toBeLessThan(idx('InventoryItem'))
    expect(idx('InventoryItem')).toBeLessThan(idx('SupplierItemCode'))
    expect(idx('Supplier')).toBeLessThan(idx('SupplierItemCode'))
    expect(idx('Staff')).toBeLessThan(idx('CollectionPickup'))
    expect(idx('CollectionPartner')).toBeLessThan(idx('CollectionPickup'))
    expect(idx('Venue')).toBeLessThan(idx('CollectionPickup'))
    expect(idx('InventoryItem')).toBeLessThan(idx('CollectionPickupLine'))
    expect(idx('CollectionPickup')).toBeLessThan(idx('CollectionPickupLine'))
    expect(body.restored).toEqual(tableOrder)
  })

  it('restores calls after their venue and staff parents (#665)', async () => {
    fkRows = [
      { source_table: 'Staff', target_table: 'Venue', source_column: 'venueId' },
      { source_table: 'StaffCall', target_table: 'Venue', source_column: 'venueId' },
      { source_table: 'StaffCall', target_table: 'Staff', source_column: 'staffId' },
      { source_table: 'StaffCall', target_table: 'Staff', source_column: 'calledById' },
    ]

    const res = await POST(
      upload(
        backup({
          StaffCall: [{ id: 'sc1', venueId: 'v1', staffId: 'st1', calledById: 'st1' }],
          Staff: [{ id: 'st1' }],
          Venue: [{ id: 'v1' }],
        }),
        'backup.json',
        'merge',
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    const tableOrder = executedSql()
      .map((sql) => sql.match(/INSERT INTO "([^"]+)"/)?.[1])
      .filter((model): model is string => Boolean(model))
    expect(tableOrder).toEqual(['Venue', 'Staff', 'StaffCall'])
    expect(body.restored).toEqual(['Venue', 'Staff', 'StaffCall'])
  })

  it('marks the database as restored after a successful replace restore (#655)', async () => {
    addColumns('Venue', [
      { column_name: 'id', is_nullable: 'NO' },
      { column_name: 'name', is_nullable: 'NO' },
    ])
    const res = await POST(upload(backup({ Venue: [{ id: 'v1', name: 'TEST' }] })))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(backupSettingsUpsert).toHaveBeenCalledTimes(1)
    expect(backupSettingsUpsert).toHaveBeenCalledWith({
      where: { id: 'global' },
      create: { id: 'global', restoredAt: expect.any(Date) },
      update: { restoredAt: expect.any(Date) },
    })
    const call = backupSettingsUpsert.mock.calls[0]?.[0] as {
      create: { restoredAt: Date }
      update: { restoredAt: Date }
    }
    expect(call.create.restoredAt).toBeInstanceOf(Date)
    expect(call.create.restoredAt).toBe(call.update.restoredAt)
  })

  it('marks the database as restored after a successful merge restore (#655)', async () => {
    const res = await POST(
      upload(backup({ Venue: [{ id: 'v1', name: 'TEST' }] }), 'backup.json', 'merge'),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.mode).toBe('merge')
    expect(backupSettingsUpsert).toHaveBeenCalledTimes(1)
    expect(backupSettingsUpsert).toHaveBeenCalledWith({
      where: { id: 'global' },
      create: { id: 'global', restoredAt: expect.any(Date) },
      update: { restoredAt: expect.any(Date) },
    })
  })

  it('keeps a committed restore successful and warns when the restore marker cannot be saved (#655)', async () => {
    backupSettingsUpsert.mockRejectedValue(new Error('disk full'))
    addColumns('Venue', [
      { column_name: 'id', is_nullable: 'NO' },
      { column_name: 'name', is_nullable: 'NO' },
    ])

    const res = await POST(upload(backup({ Venue: [{ id: 'v1', name: 'TEST' }] })))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.restored).toEqual(['Venue'])
    expect(body.warnings).toContain(
      'RESTORE MARKER NOT SAVED — BOOT SEED WILL RELY ON DATA CHECKS (disk full)',
    )
  })

  it('does not mark the database as restored when a merge restore fails every table (#655)', async () => {
    executeRaw.mockRejectedValue(new Error('relation "Task" does not exist'))

    const res = await POST(upload(backup({ Task: [{ id: 't1' }] }), 'backup.json', 'merge'))
    const body = await res.json()

    expect(res.status).toBe(500)
    expect(body.error).toBe('RESTORE FAILED — NO TABLES RESTORED')
    expect(backupSettingsUpsert).not.toHaveBeenCalled()
  })

  it('restores SwiftPOS promotions and sync state after venues (#671)', async () => {
    fkRows = [
      { source_table: 'SwiftPosPromotion', target_table: 'Venue', source_column: 'venueId' },
      { source_table: 'SwiftPosPromotionSyncState', target_table: 'Venue', source_column: 'venueId' },
    ]

    const res = await POST(
      upload(
        backup({
          SwiftPosPromotionSyncState: [{ id: 's1', venueId: 'v1' }],
          SwiftPosPromotion: [{ id: 'p1', venueId: 'v1' }],
          Venue: [{ id: 'v1' }],
        }),
        'backup.json',
        'merge',
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    const tableOrder = executedSql()
      .map((sql) => sql.match(/INSERT INTO "([^"]+)"/)?.[1])
      .filter((model): model is string => Boolean(model))
    const idx = (model: string) => tableOrder.indexOf(model)
    expect(tableOrder).toHaveLength(3)
    expect(idx('Venue')).toBeGreaterThanOrEqual(0)
    expect(idx('SwiftPosPromotion')).toBeGreaterThanOrEqual(0)
    expect(idx('SwiftPosPromotionSyncState')).toBeGreaterThanOrEqual(0)
    expect(idx('Venue')).toBeLessThan(idx('SwiftPosPromotion'))
    expect(idx('Venue')).toBeLessThan(idx('SwiftPosPromotionSyncState'))
    expect(body.restored).toEqual(tableOrder)
  })
})
