// Pure clock-vs-roster comparison (#542). Prisma-free and client-safe.
//
// Compares a clock session with the staff member's PUBLISHED roster shifts on
// the session's venue-local day across the clock venue and its linked venues.
// The result is advisory only — it never blocks clock-in, approval or edits.
// DRAFT shifts do not count, ADMIN_ONLY staff are suppressed, and a ±30-minute
// grace window around the rostered shift decides OUTSIDE_ROSTERED_HOURS.

import { shiftDay } from '@/lib/date-nav'
import { isAdminOnlyWorkProfile } from '@/lib/staff-profile'
import { localTimeParts, zonedTimeToUtc } from '@/lib/weather'

export type ClockRosterStatus =
  | 'OK'
  | 'NOT_ROSTERED'
  | 'SCHEDULED_AT_OTHER_VENUE'
  | 'OUTSIDE_ROSTERED_HOURS'

export interface ClockRosterScheduledShift {
  venueId: string
  venueName: string
  date: string
  startTime: string
  endTime: string
  positionName: string | null
}

export interface ClockRosterWarning {
  status: ClockRosterStatus
  scheduled: ClockRosterScheduledShift[]
}

export interface RosterShiftInput {
  staffId?: string
  venueId: string
  venueName?: string | null
  venueTimezone?: string | null
  date: Date | string
  startTime: string
  endTime: string
  /** Only PUBLISHED counts; DRAFT is ignored. Absent is treated as published. */
  status?: string | null
  deletedAt?: Date | string | null
  positionName?: string | null
}

export interface ClassifyClockRosterInput {
  clockVenueId: string
  clockVenueTimezone?: string | null
  /** Fallback timezone when a venue has none (loader passes DEFAULT_TIMEZONE). */
  defaultTimezone?: string | null
  clockIn: Date | string
  clockOut?: Date | string | null
  staffWorkProfile?: string | null
  staffDeletedAt?: Date | string | null
  /** Venues linked to the clock venue for this staff member. */
  linkedVenueIds?: readonly string[]
  shifts: readonly RosterShiftInput[]
  graceMinutes?: number
  maxScheduled?: number
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/

function dateKeyOf(value: Date | string): string | null {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null
    return value.toISOString().slice(0, 10)
  }
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) return null
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(raw)
  if (match) return match[1]
  const parsed = new Date(raw)
  if (Number.isNaN(parsed.getTime())) return null
  return parsed.toISOString().slice(0, 10)
}

function overlapsWithinGrace(
  shiftStartMs: number,
  shiftEndMs: number,
  sessionStartMs: number,
  sessionEndMs: number,
  graceMs: number,
): boolean {
  const overlaps =
    sessionEndMs > sessionStartMs
      ? sessionStartMs < shiftEndMs && sessionEndMs > shiftStartMs
      : sessionStartMs >= shiftStartMs && sessionStartMs <= shiftEndMs
  const withinGrace =
    sessionStartMs >= shiftStartMs - graceMs && sessionEndMs <= shiftEndMs + graceMs
  return overlaps && withinGrace
}

/**
 * Classify one clock session against its staff member's published shifts.
 * Returns null when warnings are suppressed (ADMIN_ONLY or deleted staff) or
 * the clock-in instant is invalid.
 */
export function classifyClockRoster(input: ClassifyClockRosterInput): ClockRosterWarning | null {
  if (input.staffDeletedAt) return null
  if (isAdminOnlyWorkProfile(input.staffWorkProfile)) return null

  const clockIn = input.clockIn instanceof Date ? input.clockIn : new Date(input.clockIn)
  if (Number.isNaN(clockIn.getTime())) return null
  const clockOutRaw =
    input.clockOut instanceof Date
      ? input.clockOut
      : input.clockOut
        ? new Date(input.clockOut)
        : null
  const clockOut =
    clockOutRaw && !Number.isNaN(clockOutRaw.getTime()) ? clockOutRaw : clockIn

  const defaultTimezone = input.defaultTimezone?.trim() || 'Pacific/Auckland'
  const clockTimezone = input.clockVenueTimezone?.trim() || defaultTimezone
  const sessionDateKey = localTimeParts(clockIn, clockTimezone).dateKey
  const previousDateKey = shiftDay(sessionDateKey, -1)
  const sessionStartMs = clockIn.getTime()
  const sessionEndMs = clockOut.getTime()
  const graceMs = Math.max(0, input.graceMinutes ?? 30) * 60_000
  const maxScheduled = Math.max(0, Math.trunc(input.maxScheduled ?? 3))
  const linkedVenueIds = new Set(
    (input.linkedVenueIds ?? []).filter((id) => typeof id === 'string' && id && id !== input.clockVenueId),
  )

  interface Entry {
    venueId: string
    venueName: string
    date: string
    startTime: string
    endTime: string
    positionName: string | null
    startMs: number
    endMs: number
    onVenue: boolean
  }
  const entries: Entry[] = []

  for (const shift of input.shifts ?? []) {
    if (!shift || typeof shift.venueId !== 'string') continue
    if (shift.status && shift.status !== 'PUBLISHED') continue
    if (shift.deletedAt) continue
    const onVenue = shift.venueId === input.clockVenueId
    if (!onVenue && !linkedVenueIds.has(shift.venueId)) continue
    const dateKey = dateKeyOf(shift.date)
    if (!dateKey) continue
    const isPreviousDay = dateKey === previousDateKey
    if (dateKey !== sessionDateKey && !isPreviousDay) continue
    const startTime = String(shift.startTime ?? '').trim()
    const endTime = String(shift.endTime ?? '').trim()
    if (!TIME_RE.test(startTime) || !TIME_RE.test(endTime)) continue
    const crossesMidnight = endTime <= startTime
    // A previous-day shift only counts when it actually crosses midnight into
    // the session's day; a plain earlier shift must not turn into OUTSIDE_ROSTERED_HOURS.
    if (isPreviousDay && !crossesMidnight) continue
    const timezone = shift.venueTimezone?.trim() || defaultTimezone
    const startMs = zonedTimeToUtc(dateKey, startTime, timezone).getTime()
    const endDateKey = crossesMidnight ? shiftDay(dateKey, 1) : dateKey
    const endMs = zonedTimeToUtc(endDateKey, endTime, timezone).getTime()
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) continue
    if (isPreviousDay) {
      const overlaps =
        sessionEndMs > sessionStartMs
          ? sessionStartMs < endMs && sessionEndMs > startMs
          : sessionStartMs >= startMs && sessionStartMs <= endMs
      if (!overlaps) continue
    }
    entries.push({
      venueId: shift.venueId,
      venueName: shift.venueName?.trim() || shift.venueId,
      date: dateKey,
      startTime,
      endTime,
      positionName: shift.positionName?.trim() || null,
      startMs,
      endMs,
      onVenue,
    })
  }

  const scheduledOf = (list: Entry[]): ClockRosterScheduledShift[] =>
    [...list]
      .sort((a, b) => a.startMs - b.startMs || a.venueName.localeCompare(b.venueName))
      .slice(0, maxScheduled)
      .map((entry) => ({
        venueId: entry.venueId,
        venueName: entry.venueName,
        date: entry.date,
        startTime: entry.startTime,
        endTime: entry.endTime,
        positionName: entry.positionName,
      }))

  const onVenueEntries = entries.filter((entry) => entry.onVenue)
  if (onVenueEntries.length > 0) {
    const matched = onVenueEntries.some((entry) =>
      overlapsWithinGrace(entry.startMs, entry.endMs, sessionStartMs, sessionEndMs, graceMs),
    )
    return {
      status: matched ? 'OK' : 'OUTSIDE_ROSTERED_HOURS',
      scheduled: scheduledOf(onVenueEntries),
    }
  }

  const otherVenueEntries = entries.filter((entry) => !entry.onVenue)
  if (otherVenueEntries.length > 0) {
    return {
      status: 'SCHEDULED_AT_OTHER_VENUE',
      scheduled: scheduledOf(otherVenueEntries),
    }
  }
  return { status: 'NOT_ROSTERED', scheduled: [] }
}
