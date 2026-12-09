/**
 * Scheduled-backup rules. Pure and Prisma-free: the database/filesystem half
 * lives in `lib/backup.server.ts`. The schedule is install-wide (one global
 * `BackupSettings` row) and runs in `DEFAULT_TIMEZONE`, matching the internal
 * cron.
 */

export const DEFAULT_BACKUP_TIME = '02:00'
export const DEFAULT_RETAIN_COUNT = 7
/** A backup is "stale" for the dashboard after 36 hours without a run. */
export const BACKUP_STALE_MS = 36 * 60 * 60 * 1000
/** Files matching this are backups; anything else in `backups/` is left alone. */
export const BACKUP_FILENAME_RE = /^backup-(\d{4}-\d{2}-\d{2})-(\d{2})(\d{2})\.json$/

export interface BackupScheduleSettings {
  enabled: boolean
  /** HH:mm in the scheduler's timezone. */
  timeOfDay: string
  /** When the last run STARTED (stamped at the claim). */
  lastRunAt: Date | string | null
}

export interface LocalBackupParts {
  dateKey: string
  hour: number
  minute: number
}

/** Parse a stored `HH:mm` value; null when it is not a real wall-clock time. */
export function parseBackupTime(value: unknown): { hour: number; minute: number } | null {
  if (typeof value !== 'string') return null
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim())
  if (!match) return null
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null
  return { hour, minute }
}

/** Local calendar date key, hour and minute for a timezone (DST-safe Intl). */
export function backupLocalParts(now: Date, timezone: string): LocalBackupParts {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  const parts = fmt.formatToParts(now)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00'
  return {
    dateKey: `${get('year')}-${get('month')}-${get('day')}`,
    hour: parseInt(get('hour'), 10) % 24,
    minute: parseInt(get('minute'), 10),
  }
}

/**
 * Is a scheduled backup due? True once the configured time is reached AND no
 * run has started on that local day. The check reads the persisted `lastRunAt`
 * (not process state), so a restart or a second instance never repeats a day.
 */
export function isBackupDue(
  settings: BackupScheduleSettings,
  now: Date,
  timezone: string,
): boolean {
  if (!settings.enabled) return false
  const time = parseBackupTime(settings.timeOfDay)
  if (!time) return false

  const local = backupLocalParts(now, timezone)
  const nowMinutes = local.hour * 60 + local.minute
  if (nowMinutes < time.hour * 60 + time.minute) return false

  if (settings.lastRunAt) {
    const last = new Date(settings.lastRunAt)
    if (!Number.isNaN(last.getTime())) {
      const lastKey = backupLocalParts(last, timezone).dateKey
      // Already ran today (or the clock is behind a stored future stamp).
      if (lastKey >= local.dateKey) return false
    }
  }
  return true
}

/** `backup-YYYY-MM-DD-HHmm.json` — the one filename shape retention counts. */
export function backupFilename(dateKey: string, hhmm: string): string {
  return `backup-${dateKey}-${hhmm.replace(':', '')}.json`
}

export interface ParsedBackupFilename {
  dateKey: string
  /** The HHmm suffix exactly as stored (e.g. `0200`). */
  time: string
}

export function parseBackupFilename(name: string): ParsedBackupFilename | null {
  const match = BACKUP_FILENAME_RE.exec(name)
  if (!match) return null
  if (!parseBackupTime(`${match[2]}:${match[3]}`)) return null
  return { dateKey: match[1], time: `${match[2]}${match[3]}` }
}

export interface RetentionPlan {
  keep: string[]
  remove: string[]
}

/**
 * Which archives retention deletes. Only valid backup filenames count; `keep`
 * is clamped to at least one, and the newest archive is never in `remove`.
 */
export function retentionPlan(names: string[], keep: number): RetentionPlan {
  const limit = Math.max(1, Math.floor(Number(keep) || 1))
  const valid = [...new Set(names.filter((name) => parseBackupFilename(name) !== null))]
  // Filenames sort lexicographically in chronological order.
  const newestFirst = valid.sort().reverse()
  return {
    keep: newestFirst.slice(0, limit).sort(),
    remove: newestFirst.slice(limit).sort(),
  }
}

export interface BackupStaleness {
  stale: boolean
  daysSince: number | null
}

/**
 * Dashboard staleness for an ENABLED schedule: >36h since the last run (or no
 * run at all). A disabled schedule is never stale — turning it off is a choice,
 * not a fault.
 */
export function backupStaleness(
  enabled: boolean,
  lastRunAt: Date | string | null,
  now: Date = new Date(),
): BackupStaleness {
  if (!enabled) return { stale: false, daysSince: null }
  const last = lastRunAt ? new Date(lastRunAt) : null
  if (!last || Number.isNaN(last.getTime())) return { stale: true, daysSince: null }
  const elapsed = Math.max(0, now.getTime() - last.getTime())
  return {
    stale: now.getTime() - last.getTime() > BACKUP_STALE_MS,
    daysSince: Math.floor(elapsed / 86_400_000),
  }
}
