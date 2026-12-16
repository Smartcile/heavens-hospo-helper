// Pure date-only availability window for an FTP 4-hour parking type.
//
// An event type carries an inclusive venue-local FROM / UNTIL date so extra
// vPermit spaces only appear on the day of the event. Both bounds are null for
// an always-available type, so existing member types behave exactly as before.
//
// Prisma-free: the admin editor, the public bootstrap and the server checks all
// use these helpers. Callers pass the venue-local day key (`venueNow(tz).key`),
// never a UTC `toISOString().slice(0, 10)` of "now".

import { formatDateDMY } from './date-nav'
import { formatDateKey } from './scheduling'

export const PARKING_WINDOW_DATE = /^\d{4}-\d{2}-\d{2}$/

export type ParkingWindowState = 'ALWAYS' | 'UPCOMING' | 'OPEN' | 'ENDED'

export interface ParkingWindowSource {
  availableFrom: Date | string | null
  availableUntil: Date | string | null
}

export type NormaliseParkingWindowResult =
  | { ok: true; from: string | null; until: string | null }
  | { ok: false; error: string }

/**
 * A stored `@db.Date` round-trips as UTC midnight, so the calendar date is its
 * UTC parts. A JSON ISO string is handled the same way.
 */
export function parkingDateKey(value: Date | string | null | undefined): string | null {
  if (value == null || value === '') return null
  if (typeof value === 'string' && PARKING_WINDOW_DATE.test(value.trim())) {
    return value.trim()
  }
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return formatDateKey(date)
}

/** Accept only `YYYY-MM-DD` (blank = unbounded) and enforce from <= until. */
export function normaliseParkingWindow(
  from: unknown,
  until: unknown,
): NormaliseParkingWindowResult {
  const read = (raw: unknown): string | null | undefined => {
    if (raw === null || raw === undefined) return null
    const value = typeof raw === 'string' ? raw.trim() : ''
    if (!value) return null
    if (!PARKING_WINDOW_DATE.test(value)) return undefined
    return value
  }

  const start = read(from)
  const end = read(until)
  if (start === undefined) return { ok: false, error: 'START DATE MUST BE YYYY-MM-DD' }
  if (end === undefined) return { ok: false, error: 'END DATE MUST BE YYYY-MM-DD' }
  if (start && end && start > end) {
    return { ok: false, error: 'THE END DATE MUST BE ON OR AFTER THE START DATE' }
  }
  return { ok: true, from: start, until: end }
}

/** A `YYYY-MM-DD` key as the UTC-midnight Date Prisma stores for `@db.Date`. */
export function parkingWindowDate(key: string | null): Date | null {
  return key ? new Date(`${key}T00:00:00.000Z`) : null
}

export function parkingTypeAvailableOn(
  type: ParkingWindowSource,
  dayKey: string,
): boolean {
  const from = parkingDateKey(type.availableFrom)
  const until = parkingDateKey(type.availableUntil)
  if (from && dayKey < from) return false
  if (until && dayKey > until) return false
  return true
}

export function parkingTypeWindowState(
  type: ParkingWindowSource,
  dayKey: string,
): ParkingWindowState {
  const from = parkingDateKey(type.availableFrom)
  const until = parkingDateKey(type.availableUntil)
  if (!from && !until) return 'ALWAYS'
  if (from && dayKey < from) return 'UPCOMING'
  if (until && dayKey > until) return 'ENDED'
  return 'OPEN'
}

/**
 * Day-first label for the admin list and the kiosk tile, e.g. `OPEN TODAY`,
 * `FROM 29-11-2026`, `ENDED 29-11-2026`.
 */
export function describeParkingWindow(
  type: ParkingWindowSource,
  dayKey: string,
): string {
  const from = parkingDateKey(type.availableFrom)
  const until = parkingDateKey(type.availableUntil)
  const state = parkingTypeWindowState(type, dayKey)

  switch (state) {
    case 'ALWAYS':
      return 'ALWAYS'
    case 'UPCOMING':
      return from
        ? `FROM ${formatDateDMY(from)}${until ? ` · UNTIL ${formatDateDMY(until)}` : ''}`
        : 'ALWAYS'
    case 'ENDED':
      return until ? `ENDED ${formatDateDMY(until)}` : 'ENDED'
    default:
      return until ? `OPEN TODAY · UNTIL ${formatDateDMY(until)}` : 'OPEN TODAY'
  }
}
