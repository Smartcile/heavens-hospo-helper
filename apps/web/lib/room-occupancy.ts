// Room occupancy at save time (#305) — pure, Prisma-free and timezone-free.
//
// A blocker and the save being written are both venue wall clock. Local rows
// store `date` + "HH:mm"; imported rows store wall-clock parts in UTC fields
// (lib/ivvy.ts parseIvvyWallClock). Everything is compared as UTC-part
// epoch milliseconds, so no venue timezone is ever applied.
//
// Windows are half-open `[start, end)`: 18:00–20:00 does not block a 20:00
// start. A missing start is the day's 00:00; a missing end is the end of that
// day; an end at/before the start rolls to the next day.

import { formatDateDMY } from '@/lib/date-nav'

export const OCCUPYING_BOOKING_STATUSES = [
  'PENDING',
  'CONFIRMED',
  'SEATED',
  // COMPLETED is a service-state marker, not a cancellation. It occupies in
  // every existing booking view, so it blocks here too. Flip this one constant
  // if a venue ever wants a completed booking to free the room.
  'COMPLETED',
] as const

export const OCCUPYING_EVENT_STATUSES = ['CONFIRMED', 'IN_PROGRESS'] as const

const DAY_MS = 86_400_000

export interface WallClockRange {
  startMs: number
  endMs: number
  /** "YYYY-MM-DD HH:mm" venue wall clock. */
  startKey: string
  /** Exclusive end, e.g. an all-day row ends at next-day 00:00. */
  endKey: string
}

export type OccupancyOverrideValidation =
  | { ok: true; reason: string }
  | { ok: false; code: 'ADMIN_ONLY' | 'REASON_REQUIRED' | 'REASON_TOO_LONG' }

export const OCCUPANCY_OVERRIDE_MIN_REASON = 10
export const OCCUPANCY_OVERRIDE_MAX_REASON = 500

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** "YYYY-MM-DD" → UTC midnight of that day (date parts only). */
export function dateKeyToMs(dateKey: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateKey)
  if (!match) return null
  const [, y, m, d] = match
  return Date.UTC(Number(y), Number(m) - 1, Number(d))
}

/** Epoch ms → "YYYY-MM-DD". */
export function wallClockDateKey(ms: number): string {
  const d = new Date(ms)
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`
}

/** Epoch ms → "YYYY-MM-DD HH:mm" (venue wall clock). */
export function formatWallClock(ms: number): string {
  const d = new Date(ms)
  return `${wallClockDateKey(ms)} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`
}

/** "HH:mm" (optionally "HH:mm:ss", or "H:mm" / "24:00") → minutes from midnight; null when absent/invalid. */
export function timeToMinutes(value: string | null | undefined): number | null {
  if (typeof value !== 'string') return null
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim())
  if (!match) return null
  const h = Number(match[1])
  const m = Number(match[2])
  const s = match[3] === undefined ? 0 : Number(match[3])
  if (!Number.isInteger(h) || h < 0 || h > 24 || m < 0 || m > 59 || s < 0 || s > 59) return null
  if (h === 24 && (m !== 0 || s !== 0)) return null
  return h * 60 + m
}

function rangeFromMs(startMs: number, endMs: number): WallClockRange {
  return {
    startMs,
    endMs,
    startKey: formatWallClock(startMs),
    endKey: formatWallClock(endMs),
  }
}

/**
 * A local row's window: `date` + "HH:mm" pair. `null` start = 00:00,
 * `null`/invalid end = end of the start day; an end at/before the start rolls
 * to the next day.
 */
export function wallClockRange(
  dateKey: string,
  startTime: string | null,
  endTime: string | null,
): WallClockRange {
  const base = dateKeyToMs(dateKey)
  if (base === null) return rangeFromMs(0, 0)

  let startMins = timeToMinutes(startTime) ?? 0
  if (startMins < 0) startMins = 0
  if (startMins > 1440) startMins = 1440

  const parsedEnd = timeToMinutes(endTime)
  let endMins = parsedEnd ?? 1440
  if (endMins <= startMins) endMins += 1440

  const startMs = base + startMins * 60_000
  return rangeFromMs(startMs, base + endMins * 60_000)
}

function utcMidnight(ms: number): number {
  const d = new Date(ms)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
}

/**
 * An imported calendar event's window. All-day rows normalise from date parts:
 * a missing end covers the start day; an end at 00:00 is the ICS exclusive
 * DTEND; any other end time means the row covers that whole end day (iVvy
 * 00:00→23:59 blockouts). A non-all-day row with no end covers the rest of its
 * start day.
 */
export function calendarEventRange(event: {
  startsAt: Date
  endsAt: Date | null
  allDay: boolean
}): WallClockRange {
  const startMs = event.allDay ? utcMidnight(event.startsAt.getTime()) : event.startsAt.getTime()

  if (event.allDay) {
    if (!event.endsAt) return rangeFromMs(startMs, startMs + DAY_MS)
    const endDay = utcMidnight(event.endsAt.getTime())
    const hasTime = event.endsAt.getTime() !== endDay
    const endMs = hasTime ? endDay + DAY_MS : endDay
    return rangeFromMs(startMs, endMs > startMs ? endMs : startMs + DAY_MS)
  }

  const endMs = event.endsAt && event.endsAt.getTime() > startMs
    ? event.endsAt.getTime()
    : utcMidnight(startMs) + DAY_MS
  return rangeFromMs(startMs, endMs)
}

/** Half-open overlap: touching windows do not conflict. */
export function rangesOverlap(a: WallClockRange, b: WallClockRange): boolean {
  return a.startMs < b.endMs && b.startMs < a.endMs
}

export function isBookingOccupying(status: string): boolean {
  return (OCCUPYING_BOOKING_STATUSES as readonly string[]).includes(status)
}

export function isEventOccupying(status: string): boolean {
  return (OCCUPYING_EVENT_STATUSES as readonly string[]).includes(status)
}

/** Local calendar day of a real instant as "YYYY-MM-DD" (viewer's timezone). */
function localDateKeyOf(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

/** "ROOM OVERRIDE — 12-12-2026 BY NAME · reason" for record headers. */
export function occupancyOverrideLabel(
  at: Date | string | null,
  byName: string | null,
  reason: string | null,
): string | null {
  if (!at) return null
  const date = typeof at === 'string' ? new Date(at) : at
  if (!Number.isFinite(date.getTime())) return null
  // The stamp is a real instant; render its local day day-first so a NZ
  // morning override never shows yesterday (formatDateDMY is UTC-key based).
  const dayFirst = formatDateDMY(localDateKeyOf(date))
  return `ROOM OVERRIDE — ${dayFirst}${byName ? ` BY ${byName}` : ''}${reason ? ` · ${reason}` : ''}`
}

export interface OccupancyBlockerKey {
  source: string
  id: string
}

/**
 * True when every current blocker (matched by source + id) appears in the
 * stored `occupancyOverrideBlockers` snapshot. Used at push time so an override
 * granted for an old clash never authorises a different, new clash.
 */
export function blockersCoveredBySnapshot(
  blockers: ReadonlyArray<OccupancyBlockerKey>,
  snapshot: unknown,
): boolean {
  if (blockers.length === 0) return true
  if (!Array.isArray(snapshot)) return false
  const stamped = new Set<string>()
  for (const entry of snapshot) {
    if (!entry || typeof entry !== 'object') continue
    const source = (entry as { source?: unknown }).source
    const id = (entry as { id?: unknown }).id
    if (typeof source === 'string' && typeof id === 'string') {
      stamped.add(`${source}:${id}`)
    }
  }
  return blockers.every((blocker) => stamped.has(`${blocker.source}:${blocker.id}`))
}

/**
 * Validate an override request. Only a caller holding the room-occupancy
 * override permission key can override; a non-permitted reason is ignored (the
 * caller keeps the 409 - do not teach the field). A permitted reason must be
 * 10-500 characters after trimming.
 */
export function validateOccupancyOverride(
  canOverride: boolean,
  reason: unknown,
): OccupancyOverrideValidation {
  if (!canOverride) return { ok: false, code: 'ADMIN_ONLY' }
  const trimmed = typeof reason === 'string' ? reason.trim() : ''
  if (trimmed.length < OCCUPANCY_OVERRIDE_MIN_REASON) {
    return { ok: false, code: 'REASON_REQUIRED' }
  }
  if (trimmed.length > OCCUPANCY_OVERRIDE_MAX_REASON) {
    return { ok: false, code: 'REASON_TOO_LONG' }
  }
  return { ok: true, reason: trimmed }
}
