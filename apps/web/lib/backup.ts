/**
 * Backup rules shared by the download and restore routes. Pure and
 * Prisma-free: the database/fs half lives in `lib/backup.server.ts`.
 */

export interface BackupStats {
  /** Public tables found in the database (including ones that came back empty). */
  tables: number
  /** Rows actually included in the export. */
  rows: number
}

export const EMPTY_EXPORT_ERROR = 'EMPTY DATABASE EXPORT — NO ROWS WERE READ FROM THE DATABASE'

// Windows refuses these as file names (even with an extension, and trailing
// spaces/dots are stripped before the check), so a payload that asks for them
// can never be written reliably.
const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|conin\$|conout\$|com[1-9]|lpt[1-9])$/i

/**
 * A backup that contains no public tables or no rows is not a backup and must
 * never be downloaded as one (that is the bug this guards against).
 */
export function assertBackupNotEmpty(stats: BackupStats): void {
  if (!stats || stats.tables <= 0 || stats.rows <= 0) throw new Error(EMPTY_EXPORT_ERROR)
}

/** Tables that belong in a data export (never Postgres internals or Prisma history). */
export function isDumpableTable(name: string): boolean {
  return name.length > 0 && name !== '_prisma_migrations' && !name.startsWith('pg_')
}

/**
 * Normalise an upload path from a backup payload to a storage-root-relative
 * path. Returns null for absolute paths, traversal segments, NUL bytes, the
 * `backups/` archive root and anything else that is not a plain nested file
 * path, so a hostile payload can never escape the upload root.
 */
export function safeUploadRelativePath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const value = raw.trim().replace(/\\/g, '/')
  if (!value || value.length > 1024 || value.includes('\0')) return null
  if (value.startsWith('/') || /^[A-Za-z]:/.test(value)) return null
  const segments = value.split('/').filter(Boolean)
  if (segments.length === 0) return null
  if (segments.some((segment) => segment === '.' || segment === '..')) return null
  if (segments.some((segment) => WINDOWS_RESERVED_NAME.test(segment.split('.')[0].replace(/[\s.]+$/, '')))) return null
  const rel = segments.join('/')
  if (rel === 'backups' || rel.startsWith('backups/')) return null
  return rel
}

/**
 * True when the upload is a SQL dump rather than the JSON export this app
 * writes. JSON bodies are never treated as SQL, even when a string inside the
 * data happens to contain SQL-looking text.
 */
export function looksLikeSqlDump(fileName: string, content: string): boolean {
  if (fileName.trim().toLowerCase().endsWith('.sql')) return true
  const head = content.trimStart()
  if (!head || head.startsWith('{') || head.startsWith('[')) return false
  return /^(--|SET\s|CREATE\s+TABLE|DROP\s+TABLE|ALTER\s+TABLE|INSERT\s+INTO|COPY\s|BEGIN\s*;)/i.test(head)
}

/** SQL identifiers we are willing to interpolate into restore statements. */
export function isSafeSqlIdentifier(value: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(value)
}

export const MAX_BACKUP_ERROR_LENGTH = 300
/** `BackupSettings.lastBytes` is a Postgres INTEGER (32-bit signed). */
export const MAX_BACKUP_BYTES = 2_147_483_647

/** Clamp an archive size so a >2 GB file cannot fail the OK settings update. */
export function clampBackupBytes(bytes: number): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0
  return Math.min(Math.floor(bytes), MAX_BACKUP_BYTES)
}

/**
 * Turn any thrown value into the short, single-line message stored on
 * `BackupSettings.lastError`. Connection strings and `key=value` secrets are
 * redacted first — an error must never persist a credential — then the message
 * is collapsed and truncated.
 */
export function sanitiseBackupError(error: unknown): string {
  const raw =
    error instanceof Error ? error.message : typeof error === 'string' ? error : 'UNKNOWN ERROR'
  const redacted = raw
    .replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, '[REDACTED DATABASE URL]')
    .replace(/\b(password|secret|token|api[_-]?key)\s*=\s*[^\s,;]+/gi, '$1=[REDACTED]')
    .replace(/\s+/g, ' ')
    .trim()
  if (!redacted) return 'UNKNOWN ERROR'
  return redacted.length > MAX_BACKUP_ERROR_LENGTH
    ? `${redacted.slice(0, MAX_BACKUP_ERROR_LENGTH - 1)}…`
    : redacted
}
