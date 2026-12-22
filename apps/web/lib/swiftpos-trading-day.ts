// Per-venue SwiftPOS trading day + scheduled sales pull helpers (#123).
//
// Pure and Prisma-free (client-safe): the Settings UI validates times with the
// same normalisers the API uses, and the server runner resolves the trading-day
// date keys in the venue's timezone. Dates are venue-local `YYYY-MM-DD` keys
// (`@db.Date` storage is UTC midnight); stored HH:mm values are wall-clock
// venue times and are compared against the venue-local clock from `Intl` —
// never the server timezone or UTC date parts.

export const DEFAULT_SWIFTPOS_TRADING_DAY_START = '06:00'
export const DEFAULT_SWIFTPOS_SALES_PULL_TIME = '06:05'
/** A crashed RUNNING row is reclaimed only while it has had fewer than this many attempts. */
export const SWIFTPOS_SALES_RUN_MAX_ATTEMPTS = 2
/** A RUNNING row older than this is treated as a crash (stale) and may be reclaimed. */
export const SWIFTPOS_SALES_RUN_STALE_MINUTES = 30
/** Dashboard ATTENTION waits this long after the pull time before calling a missing day overdue. */
export const SWIFTPOS_SALES_PULL_ALERT_GRACE_MINUTES = 15
/** How many trading days back the scheduler catches up missing pulls (one per tick). */
export const SWIFTPOS_SALES_CATCHUP_DAYS = 7
/** Max inclusive trading days a single manual backfill request may cover (#578). */
export const SWIFTPOS_SALES_BACKFILL_MAX_DAYS = 31
/** Default run-log list size for GET /api/admin/swiftpos/sales/runs. */
export const SWIFTPOS_SALES_RUNS_DEFAULT_LIMIT = 10
/** Hard cap for the run-log list `limit` query param. */
export const SWIFTPOS_SALES_RUNS_MAX_LIMIT = 100

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/

/** True only for a strict 24-hour `HH:mm` wall-clock time. */
export function isValidSwiftPosTime(value: unknown): value is string {
  return typeof value === 'string' && TIME_RE.test(value)
}

/**
 * Validate + normalise a stored HH:mm value. Blank / null / undefined falls back
 * to `fallback`; a malformed value returns null so a write route can 422.
 */
function normaliseTime(raw: unknown, fallback: string): string | null {
  if (raw === null || raw === undefined) return fallback
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (!text) return fallback
  return TIME_RE.test(text) ? text : null
}

/** `Venue.swiftPosTradingDayStart` write validation (blank → default `06:00`). */
export function normaliseSwiftPosTradingDayStart(raw: unknown): string | null {
  return normaliseTime(raw, DEFAULT_SWIFTPOS_TRADING_DAY_START)
}

/** `Venue.swiftPosSalesPullTime` write validation (blank → default `06:05`). */
export function normaliseSwiftPosSalesPullTime(raw: unknown): string | null {
  return normaliseTime(raw, DEFAULT_SWIFTPOS_SALES_PULL_TIME)
}

/** Read-side resolver: a legacy/blank/corrupt stored value falls back to the default. */
export function resolveSwiftPosTradingDayStart(raw: unknown): string {
  return normaliseSwiftPosTradingDayStart(raw) ?? DEFAULT_SWIFTPOS_TRADING_DAY_START
}

/** Read-side resolver: a legacy/blank/corrupt stored value falls back to the default. */
export function resolveSwiftPosSalesPullTime(raw: unknown): string {
  return normaliseSwiftPosSalesPullTime(raw) ?? DEFAULT_SWIFTPOS_SALES_PULL_TIME
}

/** Minutes since midnight for a valid `HH:mm`, else null. */
export function swiftPosTimeToMinutes(value: unknown): number | null {
  if (typeof value !== 'string') return null
  const match = TIME_RE.exec(value.trim())
  if (!match) return null
  return Number(match[1]) * 60 + Number(match[2])
}

/** True for a real calendar `YYYY-MM-DD` key (no month/day rollover). */
export function isTradingDayKey(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE_KEY_RE.test(value)) return false
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

/** Calendar arithmetic on a `YYYY-MM-DD` key (no timezone maths). */
export function addTradingDays(dateKey: string, delta: number): string {
  const [year, month, day] = dateKey.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day + delta)).toISOString().slice(0, 10)
}

/**
 * First day of the calendar month a venue-local trading-day date key belongs
 * to (#442). Because the key is the trading day, 00:00–06:00 on the 1st (still
 * the previous day's trading day) stays in the prior month — matching today's
 * budget-day lookup. Invalid input is returned unchanged.
 */
export function monthStartKeyForTradingDay(dateKey: string): string {
  if (!isTradingDayKey(dateKey)) return dateKey
  return `${dateKey.slice(0, 8)}01`
}

/** Convert a `YYYY-MM-DD` key to the UTC-midnight Date Prisma stores for `@db.Date`. */
export function tradingDayKeyToDate(key: string): Date {
  return new Date(`${key}T00:00:00.000Z`)
}

/** Convert a stored `@db.Date` (UTC midnight) to its `YYYY-MM-DD` key. */
export function dateToTradingDayKey(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toISOString().slice(0, 10)
}

export interface VenueLocalClock {
  dateKey: string
  hour: number
  minute: number
  /** Minutes since venue-local midnight. */
  minutes: number
}

/** Venue-local calendar date + 24-hour clock for an instant (Intl only). */
export function venueLocalClock(now: Date, timezone: string): VenueLocalClock {
  const tz = timezone?.trim() || 'Pacific/Auckland'
  const options: Intl.DateTimeFormatOptions = {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }
  let parts: Intl.DateTimeFormatPart[]
  try {
    parts = new Intl.DateTimeFormat('en-CA', { ...options, timeZone: tz }).formatToParts(now)
  } catch {
    parts = new Intl.DateTimeFormat('en-CA', options).formatToParts(now)
  }
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '00'
  const hourRaw = parseInt(get('hour'), 10)
  const hour = Number.isFinite(hourRaw) ? hourRaw % 24 : 0
  const minuteRaw = parseInt(get('minute'), 10)
  const minute = Number.isFinite(minuteRaw) ? minuteRaw : 0
  return {
    dateKey: `${get('year')}-${get('month')}-${get('day')}`,
    hour,
    minute,
    minutes: hour * 60 + minute,
  }
}

/**
 * The trading day a moment belongs to. With a 06:00 start, 05:59 on Wednesday
 * is still Tuesday's trading day; 06:00 starts Wednesday's.
 */
export function tradingDayKey(
  now: Date,
  timezone: string,
  start: string = DEFAULT_SWIFTPOS_TRADING_DAY_START,
): string {
  const startMinutes = swiftPosTimeToMinutes(resolveSwiftPosTradingDayStart(start)) ?? 6 * 60
  const clock = venueLocalClock(now, timezone)
  return clock.minutes < startMinutes ? addTradingDays(clock.dateKey, -1) : clock.dateKey
}

/**
 * The trading day that just closed — what the scheduled morning pull covers.
 * At 06:05 on Wednesday (06:00 start) this is Tuesday's date key.
 */
export function lastCompletedTradingDayKey(
  now: Date,
  timezone: string,
  start: string = DEFAULT_SWIFTPOS_TRADING_DAY_START,
): string {
  return addTradingDays(tradingDayKey(now, timezone, start), -1)
}

/** True once the venue-local clock has reached the configured pull time. */
export function isSalesPullDue(
  now: Date,
  timezone: string,
  pullTime: string = DEFAULT_SWIFTPOS_SALES_PULL_TIME,
): boolean {
  const target = swiftPosTimeToMinutes(resolveSwiftPosSalesPullTime(pullTime)) ?? 6 * 60 + 5
  return venueLocalClock(now, timezone).minutes >= target
}

/**
 * True once the venue-local clock has passed the pull time plus the alert
 * grace window. The dashboard uses this (not `isSalesPullDue`) so the brief
 * window while the scheduled tick is running never flashes a false "missing".
 */
export function isSalesPullOverdue(
  now: Date,
  timezone: string,
  pullTime: string = DEFAULT_SWIFTPOS_SALES_PULL_TIME,
  graceMinutes: number = SWIFTPOS_SALES_PULL_ALERT_GRACE_MINUTES,
  start: string = DEFAULT_SWIFTPOS_TRADING_DAY_START,
): boolean {
  const target = swiftPosTimeToMinutes(resolveSwiftPosSalesPullTime(pullTime)) ?? 6 * 60 + 5
  const startMinutes = swiftPosTimeToMinutes(resolveSwiftPosTradingDayStart(start)) ?? 6 * 60
  const grace = Math.max(0, Math.floor(graceMinutes))
  // Measure elapsed minutes relative to the trading-day start (00:00 at the
  // day close) so a pull time in the last minutes before midnight does not
  // wrap wall-clock comparisons and wrongly report overdue all day.
  const pullElapsed = target >= startMinutes ? target - startMinutes : 0
  const cutoffElapsed = pullElapsed + grace
  // Grace spilling past the next trading-day start: `lastCompleted` advances
  // there, and the previous day is handled by the health-window fallback.
  if (cutoffElapsed >= 1440) return false
  const minutes = venueLocalClock(now, timezone).minutes
  const elapsed = (((minutes - startMinutes) % 1440) + 1440) % 1440
  return elapsed >= cutoffElapsed
}

export interface SalesPullHealthWindow {
  /** The trading day that just closed at the latest trading-day start. */
  lastCompletedDay: string
  /** The trading day health should judge right now. */
  evaluatedDay: string
  /** The just-closed day's pull time + grace window has passed. */
  overdue: boolean
  /** The venue-local clock has reached the pull time (grace may still be running). */
  due: boolean
}

/**
 * Which trading day the dashboard health check should judge. Until the
 * just-closed day's pull is genuinely overdue (pull time + grace), evaluate the
 * previous day instead — it is already overdue — so the window between the
 * trading-day close and the configured pull time never shows a false
 * "no sales pull" warning.
 */
export function salesPullHealthWindow(
  now: Date,
  timezone: string,
  start: string = DEFAULT_SWIFTPOS_TRADING_DAY_START,
  pullTime: string = DEFAULT_SWIFTPOS_SALES_PULL_TIME,
  graceMinutes: number = SWIFTPOS_SALES_PULL_ALERT_GRACE_MINUTES,
): SalesPullHealthWindow {
  const lastCompletedDay = lastCompletedTradingDayKey(now, timezone, start)
  const startMinutes = swiftPosTimeToMinutes(resolveSwiftPosTradingDayStart(start)) ?? 6 * 60
  const pullMinutes = swiftPosTimeToMinutes(resolveSwiftPosSalesPullTime(pullTime)) ?? 6 * 60 + 5
  const pullElapsed = pullMinutes >= startMinutes ? pullMinutes - startMinutes : 0
  const minutes = venueLocalClock(now, timezone).minutes
  const elapsed = (((minutes - startMinutes) % 1440) + 1440) % 1440
  const due = elapsed >= pullElapsed
  const overdue = isSalesPullOverdue(now, timezone, pullTime, graceMinutes, start)
  return {
    lastCompletedDay,
    evaluatedDay: overdue ? lastCompletedDay : addTradingDays(lastCompletedDay, -1),
    overdue,
    due,
  }
}

/** Plain-English caption for the selected trading day: `TRADING DAY 2026-12-15 · 06:00–06:00`. */
export function swiftPosTradingDayCaption(
  dateKey: string,
  start: string = DEFAULT_SWIFTPOS_TRADING_DAY_START,
): string {
  const resolved = resolveSwiftPosTradingDayStart(start)
  return `TRADING DAY ${dateKey} · ${resolved}–${resolved}`
}

/**
 * Services-mode trading-day caption (#495):
 * `TRADING DAY 2026-12-15 · SERVICES 11:30–14:30, 17:00–21:00`. When the first
 * opening time differs from the venue's day-key boundary
 * (`Venue.swiftPosTradingDayStart`), appends `· DAY BOUNDARY 06:00` so both
 * are shown clearly — the boundary still drives the pull/date key.
 */
export function swiftPosServiceTradingDayCaption(
  dateKey: string,
  firstOpen: string,
  caption: string,
  boundaryStart: string = DEFAULT_SWIFTPOS_TRADING_DAY_START,
): string {
  const boundary = resolveSwiftPosTradingDayStart(boundaryStart)
  const base = `TRADING DAY ${dateKey} · SERVICES ${caption}`
  return firstOpen === boundary ? base : `${base} · DAY BOUNDARY ${boundary}`
}

/** Services are configured but have no opening windows on the date (#495). */
export function swiftPosClosedTradingDayCaption(dateKey: string): string {
  return `TRADING DAY ${dateKey} · NO SERVICE HOURS TODAY`
}

/**
 * Inclusive trading-day keys from `from` to `to`, oldest first. Invalid or
 * reversed dates return an empty list.
 */
export function tradingDayRangeKeys(from: string, to: string): string[] {
  if (!isTradingDayKey(from) || !isTradingDayKey(to) || from > to) return []
  const keys: string[] = []
  for (let key = from; key <= to; key = addTradingDays(key, 1)) {
    keys.push(key)
  }
  return keys
}

/**
 * Strict manual-backfill range validation (#578): real `YYYY-MM-DD` trading-day
 * keys, ordered, and at most `SWIFTPOS_SALES_BACKFILL_MAX_DAYS` inclusive days.
 * Returns the 400 error message, else null.
 */
export function salesBackfillRangeError(from: string, to: string): string | null {
  if (!isTradingDayKey(from)) return 'FROM MUST BE A YYYY-MM-DD DATE'
  if (!isTradingDayKey(to)) return 'TO MUST BE A YYYY-MM-DD DATE'
  if (from > to) return 'FROM MUST NOT BE AFTER TO'
  const days = tradingDayRangeKeys(from, to).length
  if (days > SWIFTPOS_SALES_BACKFILL_MAX_DAYS) {
    return `DATE RANGE TOO WIDE — ${days} DAYS (MAX ${SWIFTPOS_SALES_BACKFILL_MAX_DAYS})`
  }
  return null
}

/**
 * Closed-day bound for manual backfill (#578): a range may not end after the
 * last completed trading day. Pulling the in-progress/future day would store it
 * COMPLETE and stop the next scheduled morning pull (or create zero-sales rows).
 * Returns the 400 error message, else null.
 */
export function salesBackfillClosedDayError(
  to: string,
  lastCompletedTradingDay: string,
): string | null {
  if (!isTradingDayKey(to)) return 'TO MUST BE A YYYY-MM-DD DATE'
  if (!isTradingDayKey(lastCompletedTradingDay)) return null
  if (to > lastCompletedTradingDay) {
    return `TO MUST NOT BE AFTER ${lastCompletedTradingDay}`
  }
  return null
}

/**
 * Newest missing trading day within the catch-up window (offsets 0..maxDays-1
 * back from `lastCompletedKey`), else null. Any existing row — COMPLETE, PARTIAL,
 * FAILED or RUNNING — counts as present; FAILED is never auto-retried.
 */
export function nextMissingTradingDay(
  lastCompletedKey: string,
  existingKeys: ReadonlySet<string>,
  maxDays: number = SWIFTPOS_SALES_CATCHUP_DAYS,
): string | null {
  for (let offset = 0; offset < maxDays; offset++) {
    const key = addTradingDays(lastCompletedKey, -offset)
    if (!existingKeys.has(key)) return key
  }
  return null
}
