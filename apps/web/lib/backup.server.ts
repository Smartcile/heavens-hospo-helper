import { mkdir, readdir, readFile, writeFile } from 'fs/promises'
import type { Dirent } from 'fs'
import path from 'path'
import { resolveWithinRoot, storageRoot } from '@/lib/storage'
import { isDumpableTable, safeUploadRelativePath, type BackupStats } from '@/lib/backup'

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
