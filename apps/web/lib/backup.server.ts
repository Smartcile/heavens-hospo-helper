import { mkdir, readdir, readFile, rename, rm, writeFile } from 'fs/promises'
import type { Dirent } from 'fs'
import path from 'path'
import { resolveWithinRoot, storageDir, storageRoot } from '@/lib/storage'
import {
  assertBackupNotEmpty,
  clampBackupBytes,
  isDumpableTable,
  safeUploadRelativePath,
  sanitiseBackupError,
  type BackupStats,
} from '@/lib/backup'
import {
  BACKUP_STALE_RUN_MS,
  backupFilename,
  backupLocalParts,
  DEFAULT_BACKUP_TIME,
  DEFAULT_RETAIN_COUNT,
  isBackupDue,
  retentionPlan,
  startOfLocalDay,
} from '@/lib/backup-schedule'

/** The bare raw-query surface the export needs, so tests can inject a fake. */
export interface RawQueryClient {
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>
}

export interface DatabaseExport {
  data: Record<string, unknown[]>
  stats: BackupStats
  /** Tables that could not be read — surfaced to the admin, never silently dropped. */
  failedTables: string[]
}

export interface UploadCollection {
  files: Record<string, string>
  count: number
  bytes: number
}

export interface RestoreUploadsResult {
  written: number
  skipped: string[]
  /** Paths that passed validation but could not be written (EISDIR/ENOTDIR/ENOSPC…). */
  failed: string[]
}

/** The singleton `BackupSettings` row (global — the database is install-wide). */
export interface BackupSettingsRow {
  enabled: boolean
  timeOfDay: string
  includeUploads: boolean
  retainCount: number
  lastRunAt: Date | null
  lastStatus: string | null
  lastError: string | null
  lastWarning: string | null
  lastPath: string | null
  lastBytes: number | null
  /** Present on the Prisma row; a soft-deleted singleton reads as defaults. */
  deletedAt?: Date | null
}

export const BACKUP_SETTINGS_DEFAULTS = {
  enabled: false,
  timeOfDay: DEFAULT_BACKUP_TIME,
  includeUploads: false,
  retainCount: DEFAULT_RETAIN_COUNT,
  lastWarning: null,
} as const

/** The narrow Prisma surface the scheduled-backup runner needs. */
export interface BackupPrismaClient {
  backupSettings: {
    findUnique(args: { where: { id: string } }): Promise<BackupSettingsRow | null>
    upsert(args: {
      where: { id: string }
      create: Record<string, unknown>
      update: Record<string, unknown>
    }): Promise<unknown>
    updateMany(args: {
      where: Record<string, unknown>
      data: Record<string, unknown>
    }): Promise<{ count: number }>
  }
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>
}

export interface BackupPayload {
  version: number
  exportedAt: string
  data: Record<string, unknown[]>
  uploads?: Record<string, string>
}

export interface BackupPayloadResult {
  payload: BackupPayload
  stats: BackupStats & { files: number; bytes: number }
  failedTables: string[]
}

export type BackupRunStatus = 'OK' | 'FAILED' | 'BUSY' | 'SKIPPED'
export type BackupSkipReason = 'DISABLED' | 'NOT_DUE'

export interface BackupRunResult {
  status: BackupRunStatus
  reason?: BackupSkipReason
  path?: string | null
  bytes?: number | null
  error?: string | null
  /** Sanitised warning from a successful but partial archive. */
  warning?: string | null
  pruned?: string[]
  failedTables?: string[]
}

export interface BackupRunOptions {
  now?: Date
  timezone?: string
  /** Test seam. Production resolves the global Prisma client. */
  client?: BackupPrismaClient
}

export function defaultBackupTimezone(): string {
  return process.env.DEFAULT_TIMEZONE || 'Pacific/Auckland'
}

/**
 * Read every public table with `SELECT *` through Prisma. This is the canonical
 * database export: it needs no `pg_dump`/`psql`/`tar` binary and the restore
 * route already understands the shape.
 */
export async function exportDatabase(client: RawQueryClient): Promise<DatabaseExport> {
  const tableRows = (await client.$queryRawUnsafe(
    `SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname = 'public'`,
  )) as { tablename: string }[]

  const data: Record<string, unknown[]> = {}
  const failedTables: string[] = []
  let tables = 0
  let rows = 0

  for (const { tablename } of tableRows) {
    if (!isDumpableTable(tablename)) continue
    tables += 1
    try {
      const result = await client.$queryRawUnsafe(`SELECT * FROM "${tablename}"`)
      if (Array.isArray(result) && result.length > 0) {
        data[tablename] = result
        rows += result.length
      }
    } catch {
      // A table the raw client cannot read is left out — but reported, so the
      // admin knows the backup is incomplete instead of trusting it blindly.
      failedTables.push(tablename)
    }
  }

  return { data, stats: { tables, rows }, failedTables }
}

/**
 * Recursively read every upload under the storage root as base64, keyed by
 * root-relative path so nested folders (`gift-cards/`, `evidence/ftp/<id>/`,
 * iVvy BEOs) survive a restore. Skips dot entries (`.thumbs`), symlinks and
 * the `backups/` archive root so an archive never includes itself.
 */
export async function collectUploads(root = storageRoot()): Promise<UploadCollection> {
  const files: Record<string, string> = {}
  const tally = { bytes: 0 }
  await walkUploads(root, '', files, tally)
  return { files, count: Object.keys(files).length, bytes: tally.bytes }
}

async function walkUploads(
  dir: string,
  relDir: string,
  files: Record<string, string>,
  tally: { bytes: number },
): Promise<void> {
  let entries: Dirent[]
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return // the uploads dir might not exist yet
  }

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    if (!relDir && entry.name === 'backups') continue
    if (entry.isSymbolicLink()) continue

    const rel = relDir ? `${relDir}/${entry.name}` : entry.name
    const abs = path.join(dir, entry.name)

    if (entry.isDirectory()) {
      await walkUploads(abs, rel, files, tally)
      continue
    }
    if (!entry.isFile()) continue

    try {
      const content = await readFile(abs)
      files[rel] = content.toString('base64')
      tally.bytes += content.byteLength
    } catch {
      // Unreadable file: skip it rather than aborting the whole backup.
    }
  }
}

/**
 * Write a backup's `uploads` map beneath the storage root, recreating every
 * directory. Each key is validated against traversal first; unsafe keys are
 * reported in `skipped` and never written.
 */
export async function restoreUploads(raw: unknown): Promise<RestoreUploadsResult> {
  const result: RestoreUploadsResult = { written: 0, skipped: [], failed: [] }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result

  const root = storageRoot()
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const rel = safeUploadRelativePath(key)
    const target = rel ? resolveWithinRoot(root, rel) : null
    if (!rel || !target || typeof value !== 'string') {
      result.skipped.push(key)
      continue
    }
    try {
      await mkdir(path.dirname(target), { recursive: true })
      await writeFile(target, Buffer.from(value, 'base64'))
      result.written += 1
    } catch {
      // A directory in the way / no space left must not abort the restore after
      // the database is partly written — report it and keep going.
      result.failed.push(key)
    }
  }
  return result
}

/**
 * The one backup payload shape. The download route and the scheduled archive
 * both use it so a kept archive is byte-compatible with a manual download.
 */
export async function buildBackupPayload(
  options: { includeUploads?: boolean; client?: RawQueryClient } = {},
): Promise<BackupPayloadResult> {
  const client =
    options.client ??
    ((await import('@hospo-ops/db')).prisma as unknown as RawQueryClient)
  const { data, stats, failedTables } = await exportDatabase(client)
  // Guard the empty export BEFORE reading uploads: an empty DB with
  // `includeUploads` must not base64 every file only to throw afterwards.
  assertBackupNotEmpty(stats)
  const uploads = options.includeUploads ? await collectUploads() : null

  return {
    payload: {
      version: 1,
      exportedAt: new Date().toISOString(),
      data,
      ...(uploads ? { uploads: uploads.files } : {}),
    },
    stats: { ...stats, files: uploads?.count ?? 0, bytes: uploads?.bytes ?? 0 },
    failedTables,
  }
}

/**
 * Load the global settings row, filling the model defaults when it does not
 * exist yet. Never writes — the GET route must be safe to call at any time.
 */
export async function loadBackupSettings(
  client?: BackupPrismaClient,
): Promise<BackupSettingsRow> {
  const db = await resolveBackupClient(client)
  const row = await db.backupSettings.findUnique({ where: { id: 'global' } })
  // A soft-deleted singleton behaves as if it does not exist.
  const live = row && !row.deletedAt ? row : null
  return {
    ...BACKUP_SETTINGS_DEFAULTS,
    lastRunAt: null,
    lastStatus: null,
    lastError: null,
    lastWarning: null,
    lastPath: null,
    lastBytes: null,
    ...(live ?? {}),
  }
}

/**
 * The internal-cron / external-cron entry point: run only when the schedule is
 * enabled and today's time has arrived and no run has started today.
 */
export async function runScheduledBackup(
  options: BackupRunOptions = {},
): Promise<BackupRunResult> {
  const now = options.now ?? new Date()
  const timezone = options.timezone ?? defaultBackupTimezone()
  const db = await resolveBackupClient(options.client)
  const settings = await loadBackupSettings(db)

  if (!settings.enabled) return { status: 'SKIPPED', reason: 'DISABLED' }
  if (!isBackupDue(settings, now, timezone)) return { status: 'SKIPPED', reason: 'NOT_DUE' }

  return runBackup(db, settings, now, timezone, 'scheduled')
}

/**
 * BACK UP NOW: ignores `enabled` and the time of day. A run already in progress
 * (another instance or a manual click) returns BUSY without writing anything.
 */
export async function runBackupNow(
  options: BackupRunOptions = {},
): Promise<BackupRunResult> {
  const now = options.now ?? new Date()
  const timezone = options.timezone ?? defaultBackupTimezone()
  const db = await resolveBackupClient(options.client)
  const settings = await loadBackupSettings(db)
  return runBackup(db, settings, now, timezone, 'manual')
}

/**
 * Write an archive via a `.tmp` file + atomic rename, so a reader/retention
 * never sees half an archive. On failure the temp file is removed and the error
 * is re-thrown for the caller to record.
 */
export async function writeBackupArchive(
  directory: string,
  name: string,
  content: string,
): Promise<{ path: string; bytes: number }> {
  await mkdir(directory, { recursive: true })
  const finalPath = path.join(directory, name)
  // Unique temp so two writers (e.g. a slow loser of a claim race) can never
  // interleave into one temp file.
  const tmpPath = `${finalPath}.${process.pid}-${Date.now()}.tmp`
  try {
    await writeFile(tmpPath, content)
    await rename(tmpPath, finalPath)
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => {})
    throw err
  }
  return { path: finalPath, bytes: Buffer.byteLength(content) }
}

/** Delete older valid archives per `retentionPlan`; never the newest. */
export async function pruneBackupArchives(directory: string, keep: number): Promise<string[]> {
  try {
    const entries = await readdir(directory, { withFileTypes: true })
    const names = entries.filter((entry) => entry.isFile()).map((entry) => entry.name)
    const { remove } = retentionPlan(names, keep)
    for (const name of remove) {
      await rm(path.join(directory, name), { force: true }).catch(() => {})
    }
    return remove
  } catch {
    return [] // retention is best-effort; the archive itself is already safe
  }
}

async function resolveBackupClient(client?: BackupPrismaClient): Promise<BackupPrismaClient> {
  if (client) return client
  const { prisma } = await import('@hospo-ops/db')
  return prisma as unknown as BackupPrismaClient
}

async function recordBackupSettings(
  db: BackupPrismaClient,
  data: Record<string, unknown>,
): Promise<void> {
  await db.backupSettings.upsert({
    where: { id: 'global' },
    create: { id: 'global', ...BACKUP_SETTINGS_DEFAULTS, ...data },
    update: { ...data, deletedAt: null },
  })
}

/**
 * Claim the run with a conditional update. `lastRunAt` is stamped here (at the
 * start), so a restart or another instance can never rerun the same local day;
 * a second claim sees RUNNING and returns BUSY.
 *
 * A manual run is serialised by RUNNING only. A SCHEDULED run additionally
 * requires the persisted `lastRunAt` to be from a previous local day, closing
 * the race where two instances both pass the due check before either claims.
 */
async function claimBackupRun(
  db: BackupPrismaClient,
  now: Date,
  timezone: string,
  mode: 'scheduled' | 'manual',
): Promise<boolean> {
  // Ensure the singleton exists before the conditional claim. The model's
  // contract is that every write goes through upsert; a soft-deleted singleton
  // is revived rather than treated as a permanent blocker.
  await db.backupSettings.upsert({
    where: { id: 'global' },
    create: { id: 'global', ...BACKUP_SETTINGS_DEFAULTS },
    update: { deletedAt: null },
  })

  const claimableStatus = {
    OR: [
      { lastStatus: null },
      { lastStatus: { not: 'RUNNING' } },
      {
        lastStatus: 'RUNNING',
        lastRunAt: { lt: new Date(now.getTime() - BACKUP_STALE_RUN_MS) },
      },
    ],
  }
  const where: Record<string, unknown> = { id: 'global', deletedAt: null }
  if (mode === 'scheduled') {
    where.AND = [
      claimableStatus,
      { OR: [{ lastRunAt: null }, { lastRunAt: { lt: startOfLocalDay(now, timezone) } }] },
    ]
  } else {
    Object.assign(where, claimableStatus)
  }

  const claimed = await db.backupSettings.updateMany({
    where,
    data: { lastStatus: 'RUNNING', lastRunAt: now, lastError: null, lastWarning: null },
  })
  return claimed.count > 0
}

async function runBackup(
  db: BackupPrismaClient,
  settings: BackupSettingsRow,
  now: Date,
  timezone: string,
  mode: 'scheduled' | 'manual',
): Promise<BackupRunResult> {
  if (!(await claimBackupRun(db, now, timezone, mode))) return { status: 'BUSY' }

  try {
    const { payload, stats, failedTables } = await buildBackupPayload({
      includeUploads: settings.includeUploads,
      client: db,
    })
    // `buildBackupPayload` already refuses an empty export before reading any
    // uploads; this keeps the guarantee explicit here too.
    assertBackupNotEmpty(stats)

    const local = backupLocalParts(now, timezone)
    const name = backupFilename(
      local.dateKey,
      `${String(local.hour).padStart(2, '0')}:${String(local.minute).padStart(2, '0')}`,
    )
    const json = JSON.stringify(payload, null, 2)
    const directory = storageDir('backups')
    const written = await writeBackupArchive(directory, name, json)
    const relativePath = path.posix.join('backups', name)
    const bytes = clampBackupBytes(written.bytes)
    // A partial export is still a usable archive, but it must never look like a
    // clean one: record a short warning alongside the OK status.
    const warning =
      failedTables.length > 0
        ? `${failedTables.length} TABLE${failedTables.length === 1 ? '' : 'S'} SKIPPED`
        : null

    await recordBackupSettings(db, {
      lastRunAt: now,
      lastStatus: 'OK',
      lastError: null,
      lastWarning: warning,
      lastPath: relativePath,
      lastBytes: bytes,
    })
    // Retention only runs after a successful write, so a failed run never
    // prunes the last good archive.
    const pruned = await pruneBackupArchives(directory, settings.retainCount)

    return {
      status: 'OK',
      path: relativePath,
      bytes,
      warning,
      pruned,
      failedTables,
    }
  } catch (err) {
    // ENOSPC/IO and empty-export errors are recorded as FAILED — the cron must
    // never throw and a partial archive must never be left behind.
    const error = sanitiseBackupError(err)
    await recordBackupSettings(db, {
      lastRunAt: now,
      lastStatus: 'FAILED',
      lastError: error,
      lastWarning: null,
    }).catch(() => {
      /* the run already failed; never mask the original error */
    })
    return { status: 'FAILED', error }
  }
}
