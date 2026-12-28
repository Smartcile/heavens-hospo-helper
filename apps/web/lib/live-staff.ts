// Live staff-on-floor widget brain (#369).
//
// Pure and Prisma-free: `lib/live-staff.server.ts` does the DB/vendor reads and
// the route shapes the response. Everything here is deterministic with an
// injected `now` + venue timezone so the widget, route and tests agree on:
// - the venue trading-day window (`tradingDayStart`, default 06:00–06:00),
// - the trading day's sessions — ACTIVE and COMPLETED (elapsed/paid hours +
//   estimated cost; per-row hours/cost use the full span, totals clip/prorate
//   to the trading day),
// - the trading day's PUBLISHED roster (LATE / NO_SHOW / OUTSIDE ROSTER flags),
// - rostered vs actual hours/cost, variance, labour % of confirmed sales and a
//   predicted labour % including today's unconfirmed (pending) sales (#629),
// - clerk sales matched to staff by SwiftPOS id (SPLH = attributed sales /
//   actual paid hours) and the unlinked-clerk count.
//
// Wage fields are stripped server-side at the resolved venue by
// `stripLiveStaffView` — never CSS-hidden in the browser.

import { resolveStaffRate } from './staff-rate'
import { shiftPaidHours } from './roster-math'
import { ignoredClerkKeySet } from './swiftpos-staff'
import type { SwiftPosVendorAuthCode } from './swiftpos-connection'
import { normaliseAppliedLocationIds } from './swiftpos-location-filter'
import {
  allVenuesComplete,
  allVenuesPartial,
  allVenuesTruncated,
  isAllVenuesErrorState,
  normaliseSharedFrom,
  smallestRefreshMinutes,
  type AllVenuesErrorRow,
  type AllVenuesRowMetric,
} from './dashboard-all-venues'
import { localTimeParts, zonedTimeToUtc } from './weather'
import {
  addTradingDays,
  resolveSwiftPosTradingDayStart,
  swiftPosTradingDayCaption,
  tradingDayKey,
} from './swiftpos-trading-day'

/** A clock-in later than shift start + this grace is flagged LATE. */
export const LIVE_STAFF_LATE_GRACE_MINUTES = 10
const GRACE_MS = LIVE_STAFF_LATE_GRACE_MINUTES * 60_000
const HOUR_MS = 3_600_000

export type LiveStaffShiftFlag = 'LATE' | 'NO_SHOW'
export type LiveStaffClockFlag = 'OUTSIDE_ROSTER'

export type LiveStaffPosStatus =
  | 'OK'
  | 'NO_ACCESS'
  | 'NOT_CONNECTED'
  | 'IDENTITY_BLOCKED'
  | 'AUTH_FAILED'
  | 'UNAVAILABLE'

export type LiveStaffClockSource = 'HOSPO' | 'SWIFTPOS'
export type LiveStaffSwiftPosClockSource = 'LIVE' | 'SNAPSHOT' | 'COMMITTED'
export type LiveStaffBreakState = 'WORKING' | 'ON_BREAK'
/** A session in the trading-day list: still clocked in or already clocked out (#627). */
export type LiveStaffSessionStatus = 'ACTIVE' | 'COMPLETED'

export interface LiveStaffTradingDay {
  /** Venue-local trading-day date key (`YYYY-MM-DD`). */
  date: string
  /** Trading-day boundary wall-clock (`HH:mm`). */
  start: string
  /** Caption, e.g. `TRADING DAY 2026-12-15 · 06:00–06:00`. */
  label: string
}

export type LiveStaffTimeClockStatus =
  | 'OK'
  | 'NOT_CONNECTED'
  | 'IDENTITY_BLOCKED'
  | 'AUTH_FAILED'
  | 'UNAVAILABLE'
  | 'NOT_AVAILABLE'

export type LiveStaffTouchState = 'live' | 'snapshot' | 'unavailable' | 'unknown'

export interface LiveStaffTimeClockUnmatchedClerk {
  clerk: string
  clerkName: string | null
  sources: ('live' | 'committed' | 'finished')[]
  reason: 'UNMATCHED' | 'AMBIGUOUS' | 'MISSING_CLERK'
  candidateCount: number
}

/** SwiftPOS timeclock read status surfaced on the widget (#419, clocks grant only). */
export interface LiveStaffTimeClockState {
  status: LiveStaffTimeClockStatus
  message?: string | null
  /** Vendor auth code on an AUTH_FAILED time-clock read (#427, additive). */
  vendorCode?: SwiftPosVendorAuthCode | null
  touchState?: LiveStaffTouchState | null
  touchNote?: string | null
  fetchedAt?: string | null
  liveCount?: number
  committedOpenCount?: number
  /** Closed committed rows included for the trading day (#627, additive). */
  committedClosedCount?: number
  /** Finished Touch rows awaiting commit included read-only (#627, additive). */
  finishedCount?: number
  matchedCount?: number
  truncatedLive?: boolean
  unmatchedClerks?: LiveStaffTimeClockUnmatchedClerk[]
  /** Shared-family SwiftPOS clocks skipped for another/ambiguous venue (#483). */
  outOfLocationCount?: number
  /** Shared-family SwiftPOS clocks skipped for an unclaimed/missing location (#483). */
  unmappedLocationCount?: number
}

export interface LiveStaffAccess {
  clocks: boolean
  roster: boolean
  wages: boolean
  pos: boolean
  staff: boolean
}

export const LIVE_STAFF_ALL_ACCESS: LiveStaffAccess = {
  clocks: true,
  roster: true,
  wages: true,
  pos: true,
  staff: true,
}

export const LIVE_STAFF_NO_ACCESS: LiveStaffAccess = {
  clocks: false,
  roster: false,
  wages: false,
  pos: false,
  staff: false,
}

export interface LiveStaffClockedRow {
  id: string
  staffId: string
  name: string
  role: string | null
  /** ISO clock-in instant. */
  clockInAt: string
  /** Venue-local clock-in `HH:mm`. */
  clockInLocal: string
  /** ACTIVE while clocked in, COMPLETED once clocked out (#627, additive). */
  status?: LiveStaffSessionStatus
  /** ISO clock-out instant for a completed session (#627, additive). */
  clockOutAt?: string | null
  /** Venue-local clock-out `HH:mm` for a completed session (#627, additive). */
  clockOutLocal?: string | null
  /** Closed SwiftPOS Touch shift awaiting commit — read-only (#627, additive). */
  awaitingCommit?: boolean
  elapsedHours: number
  paidHours: number
  /** Which clock system the row came from (#419). */
  source: LiveStaffClockSource
  /** SwiftPOS Touch/committed source marker when `source === 'SWIFTPOS'`. */
  posSource?: LiveStaffSwiftPosClockSource | null
  breakState?: LiveStaffBreakState | null
  breakSinceLocal?: string | null
  locationName?: string | null
  /** Wage fields — omitted by `stripLiveStaffView` without team.payroll.view. */
  hourlyRate?: number | null
  estimatedCost?: number | null
  /** True when the person's pay is hidden from this viewer (#453). */
  payHidden?: boolean
  flags: LiveStaffClockFlag[]
}

export interface LiveStaffRosterRow {
  id: string
  staffId: string
  name: string
  role: string | null
  startTime: string
  endTime: string
  paidHours: number
  /** Wage fields — omitted by `stripLiveStaffView` without team.payroll.view. */
  hourlyRate?: number | null
  plannedCost?: number | null
  /** True when the person's pay is hidden from this viewer (#453). */
  payHidden?: boolean
  flags: LiveStaffShiftFlag[]
}

export interface LiveStaffTotals {
  rosteredHours?: number
  rosteredCost?: number | null
  actualHours?: number
  actualCost?: number | null
  varianceHours?: number
  varianceCost?: number | null
  labourPercent?: number | null
  /** Labour % including today's unconfirmed (pending) sales (#629, additive). */
  labourPercentIncludingUnconfirmed?: number | null
  /** Today's unconfirmed (pending) sales gross included in the predicted % (#629, additive). */
  unconfirmedSalesGross?: number
}

export interface LiveStaffSalesRow {
  clerkId: string
  label: string
  staffId: string
  staffName: string
  gross: number
  net: number
  receipts: number
  splh: number | null
}

export interface LiveStaffSales {
  /** Full clerk-sales total from the report `totals` (else sum of rows). */
  gross: number
  net: number
  receipts: number
  /** Sales attributed to staff linked by `Staff.swiftPosId`. */
  attributedGross: number
  truncated: boolean
  /** One selected location's clerk-sales call failed (#443). */
  partial?: boolean
  fetchedAt: string | null
  /** Attributed sales ÷ actual paid hours for the trading day (null when hours = 0). */
  splh: number | null
  rows: LiveStaffSalesRow[]
}

export interface LiveStaffView {
  venueId: string
  venueName: string
  /** Venue-local trading-day YYYY-MM-DD. */
  date: string
  /** Trading-day boundary metadata (#627, additive). */
  tradingDay?: LiveStaffTradingDay
  timezone: string
  generatedAt: string
  /** Original POS vendor read time (preserved across cache hits). */
  fetchedAt: string | null
  posStatus: LiveStaffPosStatus
  posMessage?: string | null
  access: LiveStaffAccess
  clockedIn: LiveStaffClockedRow[]
  roster: LiveStaffRosterRow[]
  totals: LiveStaffTotals
  sales: LiveStaffSales | null
  unlinkedClerks?: number
  /** Sorted SwiftPOS Location_Number ids applied by the server (#443); empty = all. */
  appliedLocations?: number[]
  /** SwiftPOS clocks kept despite having no matching location tag (#443). */
  untaggedSwiftPosClocks?: number
  /** SwiftPOS timeclock read state — present only with team.clocks.view (#419). */
  timeClock?: LiveStaffTimeClockState | null
  /** Source venue name when this venue receives a shared SwiftPOS connection (#423/#494). */
  sharedFrom?: string | null
}

/** Compact per-venue LIVE STAFF projection for the ALL VENUES cards (#494). */
export interface LiveStaffCompactView {
  venueId: string
  venueName: string
  sharedFrom: string | null
  date: string
  timezone: string
  fetchedAt: string | null
  posStatus: LiveStaffPosStatus
  posMessage?: string | null
  access: LiveStaffAccess
  clockedInCount: number
  rosterCount: number
  totals: LiveStaffTotals
  salesGross?: number | null
  unlinkedClerks?: number
  complete: boolean
  partial: boolean
  truncated: boolean
}

/** Combined LIVE STAFF totals across the successful, non-shared venues (#494). */
export interface LiveStaffAllVenuesTotals {
  clockedInCount: number
  /** Wage fields are omitted unless every contributing venue grants the matching access. */
  rosteredHours?: number
  rosteredCost?: number | null
  actualHours?: number
  actualCost?: number | null
  varianceHours?: number
  varianceCost?: number | null
  labourPercent?: number | null
  /** Labour % including today's unconfirmed (pending) sales (#629, additive). */
  labourPercentIncludingUnconfirmed?: number | null
  /** Today's unconfirmed (pending) sales gross included in the predicted % (#629, additive). */
  unconfirmedSalesGross?: number
  salesGross?: number
}

/** Raw per-venue OK payload row served inside an ALL VENUES live-staff response. */
export type LiveStaffCompactVenueRow = LiveStaffCompactView & { state: 'OK' }

/** Raw per-venue payload row served inside an ALL VENUES live-staff response. */
export type LiveStaffVenueServerRow = LiveStaffCompactVenueRow | AllVenuesErrorRow

/** One parsed venue row in an ALL VENUES live-staff response. */
export type LiveStaffAllVenuesRow =
  | { state: 'OK'; sharedFrom: string | null; view: LiveStaffCompactView }
  | AllVenuesErrorRow

export interface LiveStaffAllVenuesView {
  generatedAt: string
  refreshMinutes: number
  appliedLocations?: number[]
  venues: LiveStaffAllVenuesRow[]
  totals: LiveStaffAllVenuesTotals
  partial: boolean
  complete: boolean
  truncated: boolean
}

export interface LiveStaffPositionRef {
  positionId: string
  hourlyRate?: number | null
  positionRate?: number | null
  positionName?: string | null
  /** Venue owning the Position — shared-staff role rate disambiguation (#483). */
  positionVenueId?: string | null
}

export interface LiveStaffPerson {
  id: string
  firstName: string
  lastName: string
  hourlyRate?: number | null
  /** Person-level hidden-pay flag (#453). */
  payHidden?: boolean
  swiftPosId?: string | null
  positions?: LiveStaffPositionRef[]
}

export interface LiveStaffPositionInput {
  name?: string | null
  hourlyRate?: number | null
}

export interface LiveStaffClockInput {
  id: string
  staffId: string
  positionId?: string | null
  clockIn: Date | string | number
  clockOut?: Date | string | number | null
  isActive?: boolean | null
  breaksMinutes?: number | null
  staff?: LiveStaffPerson | null
  position?: LiveStaffPositionInput | null
}

export interface LiveStaffShiftInput {
  id: string
  staffId: string
  positionId?: string | null
  startTime: string
  endTime: string
  breakMinutes?: number | null
  status?: string | null
  staff?: LiveStaffPerson | null
  position?: LiveStaffPositionInput | null
}

export interface LiveStaffClerkSaleInput {
  clerkId: string
  label: string
  gross: number
  net: number
  receipts: number
}

export interface LiveStaffSalesInput {
  rows: LiveStaffClerkSaleInput[]
  totals?: { gross?: number | null; net?: number | null; receipts?: number | null } | null
  truncated?: boolean
  /** One selected location's clerk-sales call failed (#443). */
  partial?: boolean
  fetchedAt?: string | null
}

/**
 * Today-only unconfirmed/pending sales snapshot fed into the live-staff view
 * (#629). Pending sales are venue/POS-location wide, never per clerk.
 */
export interface LiveStaffPendingSalesInput {
  /** Today's pending sales gross (trading-day window, exclusions + location scope applied). */
  total: number
  available: boolean
  /** Docket freshness level, e.g. `LIVE`, `SNAPSHOT`, `STALE` or `UNKNOWN`. */
  freshnessLevel?: string | null
}

export interface LiveStaffClerkInput {
  clerkId: string
  name: string
  /** SwiftPOS security group fields when the vendor supplies them (#444). */
  groupId?: string | null
  groupName?: string | null
}

/** SwiftPOS live / open-committed / closed clock fed into the live-staff view (#419/#627). */
export interface LiveStaffSwiftPosClockInput {
  id?: string | null
  key?: string | null
  staffId: string
  source: LiveStaffSwiftPosClockSource
  clockIn: Date | string | number
  /** Clock-out instant for a closed SwiftPOS clock; omitted/null = still on shift (#627). */
  clockOut?: Date | string | number | null
  /** Closed Touch clock awaiting commit — read-only, never imported (#627). */
  awaitingCommit?: boolean | null
  breaksMinutes?: number | null
  breakState?: LiveStaffBreakState | null
  breakSinceLocal?: string | null
  role?: string | null
  /** Vendor timeclock `location` string (Location_Number or name, #443). */
  location?: string | null
  locationName?: string | null
  payRate?: number | null
}

export interface BuildLiveStaffInput {
  venueId: string
  venueName: string
  now: Date | string | number
  timezone?: string | null
  /** Venue trading-day start `HH:mm` (default `06:00`, #627). */
  tradingDayStart?: string | null
  clocks?: LiveStaffClockInput[]
  shifts?: LiveStaffShiftInput[]
  staff?: LiveStaffPerson[]
  sales?: LiveStaffSalesInput | null
  /** Today-only pending sales summary for the predicted labour % (#629). */
  pendingSales?: LiveStaffPendingSalesInput | null
  lookups?: LiveStaffClerkInput[] | null
  access?: LiveStaffAccess
  swiftPosClocks?: LiveStaffSwiftPosClockInput[]
  timeClock?: LiveStaffTimeClockState | null
  /** Ignored clerk ids (#444) — excluded from the unlinked count + unmatched clerks. */
  ignoredClerkIds?: Iterable<string>
  /** Selected dashboard SwiftPOS locations (#443) — echoed in the view. */
  appliedLocations?: number[]
  /** SwiftPOS clocks kept despite having no matching location tag (#443). */
  untaggedSwiftPosClocks?: number
}

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.round(value * 100) / 100
}

function safeNumber(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : 0
}

/**
 * Pending sales are usable for the predicted labour % only when the feed is
 * available AND live — a stale / unknown / snapshot figure is never presented
 * as a prediction (#629).
 */
function usablePendingSalesTotal(
  pending: LiveStaffPendingSalesInput | null | undefined,
): number | null {
  if (!pending || pending.available !== true) return null
  const level = String(pending.freshnessLevel ?? '').trim().toUpperCase()
  if (level !== 'LIVE') return null
  return round2(safeNumber(pending.total))
}

function toDate(value: Date | string | number | null | undefined): Date | null {
  if (value === null || value === undefined) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function nextDateKey(dayKey: string): string {
  const [year, month, day] = dayKey.split('-').map(Number)
  return new Date(Date.UTC(year, (month || 1) - 1, (day || 1) + 1)).toISOString().slice(0, 10)
}

function parseTimeMinutes(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value ?? '').trim())
  if (!match) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null
  return hours * 60 + minutes
}

function shiftWindow(
  dayKey: string,
  startTime: string,
  endTime: string,
  timezone: string,
): { startMs: number; endMs: number } | null {
  const startMinutes = parseTimeMinutes(startTime)
  const endMinutes = parseTimeMinutes(endTime)
  if (startMinutes === null || endMinutes === null) return null
  const start = zonedTimeToUtc(dayKey, startTime, timezone)
  const endKey = endMinutes < startMinutes ? nextDateKey(dayKey) : dayKey
  const end = zonedTimeToUtc(endKey, endTime, timezone)
  return { startMs: start.getTime(), endMs: end.getTime() }
}

function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd
}

function fullName(person: LiveStaffPerson | null | undefined): string {
  if (!person) return ''
  return `${person.firstName ?? ''} ${person.lastName ?? ''}`.trim()
}

function formatLocalClock(atMs: number, timezone: string): string {
  const parts = localTimeParts(atMs, timezone)
  return `${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}`
}

function rateForStaff(
  staff: LiveStaffPerson | null | undefined,
  positionId: string | null | undefined,
  inlinePositionRate: number | null | undefined,
): number | null {
  const matched = positionId
    ? staff?.positions?.find((position) => position.positionId === positionId)
    : undefined
  const positionRate = matched?.positionRate ?? (positionId ? (inlinePositionRate ?? null) : null)
  return resolveStaffRate({
    staffPositionRate: matched?.hourlyRate ?? null,
    positionRate,
    staffRate: staff?.hourlyRate ?? null,
  })
}

function roleNameFor(
  staff: LiveStaffPerson | null | undefined,
  positionId: string | null | undefined,
  inlineName: string | null | undefined,
): string | null {
  const name = inlineName?.trim()
  if (name) return name
  const matched = positionId
    ? staff?.positions?.find((position) => position.positionId === positionId)
    : undefined
  return matched?.positionName?.trim() || null
}

/**
 * Paid milliseconds from one session clipped to [windowStart, windowEnd).
 * The session's clocked breaks are allocated proportionally across the clipped
 * part so a session crossing the venue trading-day boundary does not push the
 * previous trading day's breaks into this one.
 */
function paidMsInWindow(
  startMs: number,
  endMs: number,
  breaksMinutes: number,
  windowStartMs: number,
  windowEndMs: number,
): number {
  const totalMs = endMs - startMs
  if (!(totalMs > 0)) return 0
  const clipStart = Math.max(startMs, windowStartMs)
  const clipEnd = Math.min(endMs, windowEndMs)
  if (!(clipEnd > clipStart)) return 0
  const breakMs = Math.min(Math.max(0, breaksMinutes) * 60_000, totalMs)
  const clippedBreakMs = breakMs * ((clipEnd - clipStart) / totalMs)
  return Math.max(0, clipEnd - clipStart - clippedBreakMs)
}

export function buildLiveStaffView(input: BuildLiveStaffInput): LiveStaffView {
  const timezone = input.timezone?.trim() || 'Pacific/Auckland'
  const nowDate = toDate(input.now) ?? new Date()
  const nowMs = nowDate.getTime()
  const tradingDayStart = resolveSwiftPosTradingDayStart(input.tradingDayStart)
  const dayKey = tradingDayKey(nowDate, timezone, tradingDayStart)
  const dayStartMs = zonedTimeToUtc(dayKey, tradingDayStart, timezone).getTime()
  const dayEndMs = zonedTimeToUtc(addTradingDays(dayKey, 1), tradingDayStart, timezone).getTime()
  const tradingDay: LiveStaffTradingDay = {
    date: dayKey,
    start: tradingDayStart,
    label: swiftPosTradingDayCaption(dayKey, tradingDayStart),
  }

  const staffById = new Map<string, LiveStaffPerson>()
  const mergeStaff = (person: LiveStaffPerson | null | undefined) => {
    if (!person) return
    const existing = staffById.get(person.id)
    if (!existing) {
      staffById.set(person.id, {
        ...person,
        positions: person.positions ? [...person.positions] : undefined,
      })
      return
    }
    staffById.set(person.id, {
      ...existing,
      firstName: existing.firstName || person.firstName,
      lastName: existing.lastName || person.lastName,
      hourlyRate: existing.hourlyRate ?? person.hourlyRate ?? null,
      payHidden: existing.payHidden === true || person.payHidden === true,
      swiftPosId: existing.swiftPosId ?? person.swiftPosId ?? null,
      positions: existing.positions ?? person.positions,
    })
  }
  for (const person of input.staff ?? []) mergeStaff(person)
  for (const clock of input.clocks ?? []) mergeStaff(clock.staff)
  for (const shift of input.shifts ?? []) mergeStaff(shift.staff)

  const SOURCE_PRIORITY: Record<LiveStaffSwiftPosClockSource, number> = {
    LIVE: 3,
    SNAPSHOT: 2,
    COMMITTED: 1,
  }
  const isSwiftPosSource = (value: unknown): value is LiveStaffSwiftPosClockSource =>
    value === 'LIVE' || value === 'SNAPSHOT' || value === 'COMMITTED'
  const isActiveLocalClock = (clock: LiveStaffClockInput): boolean => {
    const clockOut = toDate(clock.clockOut)
    return (
      clockOut === null &&
      (clock.isActive === undefined || clock.isActive === null || clock.isActive === true)
    )
  }
  // SwiftPOS clocks carry no HOSPO position id; when the vendor role name
  // matches exactly one HOSPO position, resolve the full StaffPosition →
  // Position → Staff ladder for that position, else use the person's base Staff
  // rate. The vendor payRate is only a fallback when this resolves null.
  const hospoRateForSwiftPos = (
    staff: LiveStaffPerson | undefined,
    vendorRole: string | null | undefined,
  ): number | null => {
    const roleKey = vendorRole?.trim().toUpperCase()
    if (roleKey) {
      // #483: a shared person can hold the same-named role at two venues —
      // only positions belonging to THIS venue (or legacy refs without a
      // venue id) are candidates, so the venue's own role rate wins.
      const matches = (staff?.positions ?? []).filter(
        (position) =>
          (position.positionVenueId == null || position.positionVenueId === input.venueId) &&
          position.positionName?.trim().toUpperCase() === roleKey,
      )
      if (matches.length === 1) return rateForStaff(staff, matches[0].positionId, null)
    }
    return rateForStaff(staff, null, null)
  }

  // SwiftPOS clocks (#419/#627): a local active HOSPO clock always wins over
  // an ACTIVE SwiftPOS row for the same person; duplicate vendor keys collapse
  // preferring LIVE/SNAPSHOT over COMMITTED; at most one ACTIVE SwiftPOS row
  // per staff member survives, while multiple COMPLETED sessions are allowed
  // (split shifts).
  const localActiveStaffIds = new Set<string>()
  for (const clock of input.clocks ?? []) {
    if (isActiveLocalClock(clock)) localActiveStaffIds.add(clock.staffId)
  }

  interface PreparedSwiftPosClock {
    row: LiveStaffSwiftPosClockInput
    staffId: string
    source: LiveStaffSwiftPosClockSource
    start: Date
    clockOut: Date | null
    awaitingCommit: boolean
    id: string
    key: string
  }
  const preferSwiftPos = (
    candidate: PreparedSwiftPosClock,
    existing: PreparedSwiftPosClock,
  ): boolean => {
    const priority = SOURCE_PRIORITY[candidate.source] - SOURCE_PRIORITY[existing.source]
    if (priority !== 0) return priority > 0
    const startDelta = candidate.start.getTime() - existing.start.getTime()
    if (startDelta !== 0) return startDelta < 0
    if (candidate.clockOut && !existing.clockOut) return true
    if (!candidate.clockOut && existing.clockOut) return false
    return candidate.id < existing.id
  }
  const swiftPosByKey = new Map<string, PreparedSwiftPosClock>()
  for (const row of input.swiftPosClocks ?? []) {
    const staffId = String(row.staffId ?? '').trim()
    if (!staffId) continue
    if (!isSwiftPosSource(row.source)) continue
    const start = toDate(row.clockIn)
    if (!start) continue
    const hasClockOut = row.clockOut !== undefined && row.clockOut !== null
    const clockOut = hasClockOut ? toDate(row.clockOut) : null
    if (hasClockOut && !clockOut) continue
    // A local active HOSPO clock only beats an ACTIVE SwiftPOS row; a
    // completed SwiftPOS session earlier in the day is still real work.
    if (!clockOut && localActiveStaffIds.has(staffId)) continue
    const vendorKey = String(row.key ?? row.id ?? '').trim()
    const key = vendorKey || `${staffId}:${start.toISOString()}`
    const prefix = row.source === 'COMMITTED' ? 'swiftpos:committed' : 'swiftpos:live'
    const candidate: PreparedSwiftPosClock = {
      row,
      staffId,
      source: row.source,
      start,
      clockOut,
      awaitingCommit: row.awaitingCommit === true,
      id: `${prefix}:${key}`,
      key,
    }
    const existing = swiftPosByKey.get(key)
    if (!existing || preferSwiftPos(candidate, existing)) swiftPosByKey.set(key, candidate)
  }
  const activeSwiftPosByStaff = new Map<string, PreparedSwiftPosClock>()
  const completedSwiftPos: PreparedSwiftPosClock[] = []
  for (const candidate of swiftPosByKey.values()) {
    if (candidate.clockOut) {
      completedSwiftPos.push(candidate)
      continue
    }
    const existing = activeSwiftPosByStaff.get(candidate.staffId)
    if (!existing || preferSwiftPos(candidate, existing)) {
      activeSwiftPosByStaff.set(candidate.staffId, candidate)
    }
  }
  const swiftPosSurvivors = [...activeSwiftPosByStaff.values(), ...completedSwiftPos].sort(
    (a, b) =>
      a.start.getTime() - b.start.getTime() ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  )

  interface SessionInfo {
    clock: LiveStaffClockInput
    staffId: string
    staff: LiveStaffPerson | undefined
    start: Date
    startMs: number
    endMs: number
    clockOut: Date | null
    active: boolean
    awaitingCommit: boolean
    breaksMinutes: number
    rate: number | null
    paidMsInDay: number
    source: LiveStaffClockSource
    posSource: LiveStaffSwiftPosClockSource | null
    breakState: LiveStaffBreakState | null
    breakSinceLocal: string | null
    locationName: string | null
    roleOverride: string | null
  }

  // Only sessions overlapping the exact trading-day window [start, end) are
  // listed/counted. Totals clip them further via `paidMsInWindow`.
  const sessionInTradingDay = (startMs: number, endMs: number, active: boolean): boolean =>
    startMs < dayEndMs && (active || endMs > dayStartMs)

  const sessions: SessionInfo[] = []
  const staffActualMs = new Map<string, number>()
  for (const clock of input.clocks ?? []) {
    const start = toDate(clock.clockIn)
    if (!start) continue
    const clockOut = toDate(clock.clockOut)
    const active =
      clockOut === null && (clock.isActive === undefined || clock.isActive === null || clock.isActive === true)
    const endMs = clockOut ? clockOut.getTime() : nowMs
    const startMs = start.getTime()
    if (!sessionInTradingDay(startMs, endMs, active)) continue
    const breaksMinutes = Math.max(0, safeNumber(clock.breaksMinutes))
    const staff = staffById.get(clock.staffId) ?? clock.staff ?? undefined
    const rate = rateForStaff(staff, clock.positionId, clock.position?.hourlyRate)
    const paidMsInDay = paidMsInWindow(startMs, endMs, breaksMinutes, dayStartMs, dayEndMs)
    sessions.push({
      clock,
      staffId: clock.staffId,
      staff,
      start,
      startMs,
      endMs,
      clockOut,
      active,
      awaitingCommit: false,
      breaksMinutes,
      rate,
      paidMsInDay,
      source: 'HOSPO',
      posSource: null,
      breakState: null,
      breakSinceLocal: null,
      locationName: null,
      roleOverride: null,
    })
    staffActualMs.set(clock.staffId, (staffActualMs.get(clock.staffId) ?? 0) + paidMsInDay)
  }

  // SwiftPOS clocks feed the same session pipeline (active rows clipped at
  // `now`; completed rows use their clock-out), clipped to the trading day
  // with breaks deducted. The HOSPO rate wins; the vendor payRate is a
  // fallback only when HOSPO resolves null.
  for (const candidate of swiftPosSurvivors) {
    const row = candidate.row
    const startMs = candidate.start.getTime()
    const active = candidate.clockOut === null
    const endMs = candidate.clockOut ? candidate.clockOut.getTime() : nowMs
    if (!sessionInTradingDay(startMs, endMs, active)) continue
    const breaksMinutes = Math.max(0, safeNumber(row.breaksMinutes))
    const staff = staffById.get(candidate.staffId)
    const hospoRate = hospoRateForSwiftPos(staff, row.role)
    const vendorRate =
      typeof row.payRate === 'number' && Number.isFinite(row.payRate) ? row.payRate : null
    const rate = hospoRate ?? vendorRate
    const paidMsInDay = paidMsInWindow(startMs, endMs, breaksMinutes, dayStartMs, dayEndMs)
    const clock: LiveStaffClockInput = {
      id: candidate.id,
      staffId: candidate.staffId,
      clockIn: candidate.start,
      clockOut: candidate.clockOut,
      isActive: active,
      breaksMinutes,
    }
    sessions.push({
      clock,
      staffId: candidate.staffId,
      staff,
      start: candidate.start,
      startMs,
      endMs,
      clockOut: candidate.clockOut,
      active,
      awaitingCommit: !active && candidate.awaitingCommit,
      breaksMinutes,
      rate,
      paidMsInDay,
      source: 'SWIFTPOS',
      posSource: candidate.source,
      breakState: active ? (row.breakState ?? null) : null,
      breakSinceLocal: active ? (row.breakSinceLocal ?? null) : null,
      locationName: row.locationName?.trim() || null,
      roleOverride: row.role?.trim() || null,
    })
    staffActualMs.set(
      candidate.staffId,
      (staffActualMs.get(candidate.staffId) ?? 0) + paidMsInDay,
    )
  }

  const sessionsByStaff = new Map<string, SessionInfo[]>()
  for (const session of sessions) {
    const list = sessionsByStaff.get(session.staffId) ?? []
    list.push(session)
    sessionsByStaff.set(session.staffId, list)
  }

  interface ShiftInfo {
    shift: LiveStaffShiftInput
    staffId: string
    staff: LiveStaffPerson | undefined
    startMs: number
    endMs: number
    paidHours: number
    rate: number | null
    plannedCostRaw: number | null
  }

  const shiftInfos: ShiftInfo[] = []
  for (const shift of input.shifts ?? []) {
    // Defensive: only PUBLISHED shifts count even if a caller passes drafts.
    if (shift.status && shift.status !== 'PUBLISHED') continue
    const window = shiftWindow(dayKey, shift.startTime, shift.endTime, timezone)
    if (!window) continue
    const staff = staffById.get(shift.staffId) ?? shift.staff ?? undefined
    const paid = shiftPaidHours({
      id: shift.id,
      staffId: shift.staffId,
      date: dayKey,
      startTime: shift.startTime,
      endTime: shift.endTime,
      breakMinutes: shift.breakMinutes ?? 0,
      positionId: shift.positionId ?? null,
    })
    const paidHours = Number.isFinite(paid) && paid > 0 ? paid : 0
    const rate = rateForStaff(staff, shift.positionId, shift.position?.hourlyRate)
    shiftInfos.push({
      shift,
      staffId: shift.staffId,
      staff,
      startMs: window.startMs,
      endMs: window.endMs,
      paidHours,
      rate,
      plannedCostRaw: rate === null ? null : paidHours * rate,
    })
  }

  const roster: LiveStaffRosterRow[] = shiftInfos
    .map((info) => {
      const staffSessions = sessionsByStaff.get(info.staffId) ?? []
      const overlapping = staffSessions.filter((session) =>
        overlaps(session.startMs, session.endMs, info.startMs, info.endMs),
      )
      const flags: LiveStaffShiftFlag[] = []
      if (overlapping.length > 0) {
        const earliest = overlapping.reduce((min, session) =>
          session.startMs < min.startMs ? session : min,
        )
        if (earliest.startMs > info.startMs + GRACE_MS) flags.push('LATE')
      } else if (nowMs >= info.startMs + GRACE_MS) {
        flags.push('NO_SHOW')
      }
      const role = roleNameFor(info.staff, info.shift.positionId, info.shift.position?.name)
      return {
        id: info.shift.id,
        staffId: info.staffId,
        name: fullName(info.staff) || 'UNKNOWN',
        role,
        startTime: info.shift.startTime,
        endTime: info.shift.endTime,
        paidHours: info.paidHours,
        hourlyRate: info.rate,
        plannedCost: info.plannedCostRaw === null ? null : round2(info.plannedCostRaw),
        ...(info.staff?.payHidden === true ? { payHidden: true } : {}),
        flags,
      }
    })
    .sort((a, b) => a.startTime.localeCompare(b.startTime) || a.name.localeCompare(b.name))

  const clockedIn: LiveStaffClockedRow[] = sessions
    .slice()
    .sort(
      (a, b) =>
        a.startMs - b.startMs ||
        (a.clock.id < b.clock.id ? -1 : a.clock.id > b.clock.id ? 1 : 0),
    )
    .map((session) => {
      const active = session.active
      const elapsedMs = Math.max(0, session.endMs - session.startMs)
      const breaksMs = session.breaksMinutes * 60_000
      const paidMs = Math.max(0, elapsedMs - breaksMs)
      const staff = session.staff ?? staffById.get(session.staffId)
      const staffShifts = shiftInfos.filter((info) => info.staffId === session.staffId)
      const overlapsAny = staffShifts.some((info) =>
        overlaps(session.startMs, session.endMs, info.startMs, info.endMs),
      )
      const flags: LiveStaffClockFlag[] = overlapsAny ? [] : ['OUTSIDE_ROSTER']
      const role =
        session.source === 'SWIFTPOS'
          ? roleNameFor(staff, null, session.roleOverride)
          : roleNameFor(staff, session.clock.positionId, session.clock.position?.name)
      const row: LiveStaffClockedRow = {
        id: session.clock.id,
        staffId: session.staffId,
        name: fullName(staff) || 'UNKNOWN',
        role,
        clockInAt: session.start.toISOString(),
        clockInLocal: formatLocalClock(session.startMs, timezone),
        status: active ? 'ACTIVE' : 'COMPLETED',
        elapsedHours: round2(elapsedMs / HOUR_MS),
        paidHours: round2(paidMs / HOUR_MS),
        source: session.source,
        flags,
        hourlyRate: session.rate,
        estimatedCost: session.rate === null ? null : round2((paidMs / HOUR_MS) * session.rate),
        ...(staff?.payHidden === true ? { payHidden: true } : {}),
      }
      if (!active) {
        if (session.clockOut) {
          row.clockOutAt = session.clockOut.toISOString()
          row.clockOutLocal = formatLocalClock(session.clockOut.getTime(), timezone)
        } else {
          row.clockOutAt = null
          row.clockOutLocal = null
        }
      }
      if (session.awaitingCommit) row.awaitingCommit = true
      if (session.source === 'SWIFTPOS') {
        row.posSource = session.posSource
        row.breakState = session.breakState
        row.breakSinceLocal = session.breakSinceLocal
        row.locationName = session.locationName
      }
      return row
    })

  const rosteredHoursRaw = shiftInfos.reduce((sum, info) => sum + info.paidHours, 0)
  const rosteredCostRaw = shiftInfos.reduce((sum, info) => sum + (info.plannedCostRaw ?? 0), 0)
  const actualHoursRaw = sessions.reduce((sum, session) => sum + session.paidMsInDay / HOUR_MS, 0)
  const actualCostRaw = sessions.reduce(
    (sum, session) => sum + (session.paidMsInDay / HOUR_MS) * (session.rate ?? 0),
    0,
  )

  let sales: LiveStaffSales | null = null
  if (input.sales) {
    const allRows = Array.isArray(input.sales.rows) ? input.sales.rows : []
    const byCode = new Map<string, LiveStaffPerson[]>()
    for (const person of staffById.values()) {
      const code = person.swiftPosId?.trim()
      if (!code) continue
      const key = code.toUpperCase()
      const list = byCode.get(key) ?? []
      list.push(person)
      byCode.set(key, list)
    }
    const matchedRows: LiveStaffSalesRow[] = []
    for (const row of allRows) {
      const clerkId = String(row.clerkId ?? '').trim()
      if (!clerkId) continue
      const candidates = byCode.get(clerkId.toUpperCase()) ?? []
      // Duplicate swiftPosId on several staff is reported as unattributed,
      // never silently attributed to one person.
      if (candidates.length !== 1) continue
      const person = candidates[0]
      const staffHours = (staffActualMs.get(person.id) ?? 0) / HOUR_MS
      const gross = round2(safeNumber(row.gross))
      matchedRows.push({
        clerkId,
        label: row.label ?? '',
        staffId: person.id,
        staffName: fullName(person) || person.id,
        gross,
        net: round2(safeNumber(row.net)),
        receipts: safeNumber(row.receipts),
        splh: staffHours > 0 ? round2(gross / staffHours) : null,
      })
    }
    matchedRows.sort((a, b) => b.gross - a.gross || a.label.localeCompare(b.label))
    const gross =
      input.sales.totals?.gross !== undefined && input.sales.totals?.gross !== null
        ? round2(safeNumber(input.sales.totals.gross))
        : round2(allRows.reduce((sum, row) => sum + safeNumber(row.gross), 0))
    const net =
      input.sales.totals?.net !== undefined && input.sales.totals?.net !== null
        ? round2(safeNumber(input.sales.totals.net))
        : round2(allRows.reduce((sum, row) => sum + safeNumber(row.net), 0))
    const receipts =
      input.sales.totals?.receipts !== undefined && input.sales.totals?.receipts !== null
        ? safeNumber(input.sales.totals.receipts)
        : allRows.reduce((sum, row) => sum + safeNumber(row.receipts), 0)
    const attributedGross = round2(matchedRows.reduce((sum, row) => sum + row.gross, 0))
    sales = {
      gross,
      net,
      receipts,
      attributedGross,
      truncated: input.sales.truncated === true,
      ...(input.sales.partial === true ? { partial: true } : {}),
      fetchedAt: input.sales.fetchedAt ?? null,
      splh: actualHoursRaw > 0 ? round2(attributedGross / actualHoursRaw) : null,
      rows: matchedRows,
    }
  }

  const totals: LiveStaffTotals = {
    rosteredHours: round2(rosteredHoursRaw),
    rosteredCost: round2(rosteredCostRaw),
    actualHours: round2(actualHoursRaw),
    actualCost: round2(actualCostRaw),
    varianceHours: round2(actualHoursRaw - rosteredHoursRaw),
    varianceCost: round2(actualCostRaw - rosteredCostRaw),
    labourPercent:
      sales && sales.gross > 0 ? round2((actualCostRaw / sales.gross) * 100) : null,
  }
  // Predicted labour %: same wage cost against confirmed + today's unconfirmed
  // (pending) sales (#629). Only emitted when the pending figure is usable and
  // confirmed sales exist; a zero confirmed gross still predicts from pending.
  const pendingSalesTotal = usablePendingSalesTotal(input.pendingSales)
  if (sales && pendingSalesTotal !== null) {
    const denominator = sales.gross + pendingSalesTotal
    totals.unconfirmedSalesGross = pendingSalesTotal
    totals.labourPercentIncludingUnconfirmed =
      denominator > 0 ? round2((actualCostRaw / denominator) * 100) : null
  }

  const ignoredKeys = ignoredClerkKeySet(input.ignoredClerkIds)

  let unlinkedClerks: number | undefined
  if (Array.isArray(input.lookups)) {
    const linkedCodes = new Set<string>()
    for (const person of staffById.values()) {
      const code = person.swiftPosId?.trim()
      if (code) linkedCodes.add(code.toUpperCase())
    }
    unlinkedClerks = input.lookups.filter((clerk) => {
      const id = String(clerk.clerkId ?? '').trim().toUpperCase()
      return id !== '' && !linkedCodes.has(id) && !ignoredKeys.has(id)
    }).length
  }

  const view: LiveStaffView = {
    venueId: input.venueId,
    venueName: input.venueName,
    date: dayKey,
    tradingDay,
    timezone,
    generatedAt: nowDate.toISOString(),
    fetchedAt: input.sales?.fetchedAt ?? null,
    posStatus: sales ? 'OK' : 'NOT_CONNECTED',
    access: input.access ?? { ...LIVE_STAFF_ALL_ACCESS },
    clockedIn,
    roster,
    totals,
    sales,
  }
  if (unlinkedClerks !== undefined) view.unlinkedClerks = unlinkedClerks
  if (input.appliedLocations) {
    const applied = normaliseAppliedLocationIds(input.appliedLocations)
    if (applied.length > 0) view.appliedLocations = applied
  }
  if (input.untaggedSwiftPosClocks && input.untaggedSwiftPosClocks > 0) {
    view.untaggedSwiftPosClocks = input.untaggedSwiftPosClocks
  }
  if (input.timeClock) {
    let timeClock = input.timeClock
    if (ignoredKeys.size > 0 && Array.isArray(timeClock.unmatchedClerks)) {
      timeClock = {
        ...timeClock,
        unmatchedClerks: timeClock.unmatchedClerks.filter((clerk) => {
          const key = String(clerk.clerk ?? '').trim().toUpperCase()
          return !key || !ignoredKeys.has(key)
        }),
      }
    }
    view.timeClock = copyTimeClockState(timeClock)
  }
  return view
}

function copyTimeClockState(state: LiveStaffTimeClockState): LiveStaffTimeClockState {
  const out: LiveStaffTimeClockState = { status: state.status }
  if (state.message !== undefined) out.message = state.message ?? null
  if (state.vendorCode !== undefined) out.vendorCode = state.vendorCode ?? null
  if (state.touchState !== undefined) out.touchState = state.touchState ?? null
  if (state.touchNote !== undefined) out.touchNote = state.touchNote ?? null
  if (state.fetchedAt !== undefined) out.fetchedAt = state.fetchedAt ?? null
  if (state.liveCount !== undefined) out.liveCount = state.liveCount
  if (state.committedOpenCount !== undefined) out.committedOpenCount = state.committedOpenCount
  if (state.committedClosedCount !== undefined) {
    out.committedClosedCount = state.committedClosedCount
  }
  if (state.finishedCount !== undefined) out.finishedCount = state.finishedCount
  if (state.matchedCount !== undefined) out.matchedCount = state.matchedCount
  if (state.truncatedLive !== undefined) out.truncatedLive = state.truncatedLive
  if (state.outOfLocationCount !== undefined) out.outOfLocationCount = state.outOfLocationCount
  if (state.unmappedLocationCount !== undefined) {
    out.unmappedLocationCount = state.unmappedLocationCount
  }
  if (state.unmatchedClerks !== undefined) {
    out.unmatchedClerks = state.unmatchedClerks.map((clerk) => ({
      clerk: clerk.clerk,
      clerkName: clerk.clerkName,
      sources: [...clerk.sources],
      reason: clerk.reason,
      candidateCount: clerk.candidateCount,
    }))
  }
  return out
}

/**
 * Remove every section/field the viewer is not permitted to see. The route
 * calls this server-side at the resolved venue so wages never reach the
 * browser for a viewer without team.payroll.view.
 *
 * - team.clocks.view  → clocked-in rows + actual/variance/labour totals
 * - team.roster.view  → roster rows + rostered totals
 * - team.payroll.view → hourly rates, estimated/planned/actual cost, variance $,
 *                       labour %
 * - ops.inventory.view → POS sales/SPLH section
 * - team.staff.view   → unlinked clerk count
 *
 * Per-person hidden pay (#453): a `payHidden` row loses its own wage fields
 * unless `options.canViewHiddenPay` is true; aggregate totals still include
 * the real rate.
 */
export function stripLiveStaffView(
  view: LiveStaffView,
  access: LiveStaffAccess,
  options: { canViewHiddenPay?: boolean } = {},
): LiveStaffView {
  const canViewHiddenPay = options.canViewHiddenPay === true
  const clockedIn: LiveStaffClockedRow[] = access.clocks
    ? view.clockedIn.map((row) => {
        const base: LiveStaffClockedRow = {
          id: row.id,
          staffId: row.staffId,
          name: row.name,
          role: row.role,
          clockInAt: row.clockInAt,
          clockInLocal: row.clockInLocal,
          status: row.status === 'COMPLETED' ? 'COMPLETED' : 'ACTIVE',
          elapsedHours: row.elapsedHours,
          paidHours: row.paidHours,
          source: row.source === 'SWIFTPOS' ? 'SWIFTPOS' : 'HOSPO',
          flags: [...row.flags],
        }
        if ('clockOutAt' in row) base.clockOutAt = row.clockOutAt ?? null
        if ('clockOutLocal' in row) base.clockOutLocal = row.clockOutLocal ?? null
        if (row.awaitingCommit === true) base.awaitingCommit = true
        if ('posSource' in row) base.posSource = row.posSource ?? null
        if ('breakState' in row) base.breakState = row.breakState ?? null
        if ('breakSinceLocal' in row) base.breakSinceLocal = row.breakSinceLocal ?? null
        if ('locationName' in row) base.locationName = row.locationName ?? null
        if (row.payHidden === true) base.payHidden = true
        // A hidden person's per-row wage figures stay hidden even when the
        // viewer has team.payroll.view; aggregate totals still include them.
        const rowHidden = row.payHidden === true && !canViewHiddenPay
        if (access.wages && !rowHidden) {
          base.hourlyRate = row.hourlyRate ?? null
          base.estimatedCost = row.estimatedCost ?? null
        }
        return base
      })
    : []

  const roster: LiveStaffRosterRow[] = access.roster
    ? view.roster.map((row) => {
        const base: LiveStaffRosterRow = {
          id: row.id,
          staffId: row.staffId,
          name: row.name,
          role: row.role,
          startTime: row.startTime,
          endTime: row.endTime,
          paidHours: row.paidHours,
          flags: [...row.flags],
        }
        if (row.payHidden === true) base.payHidden = true
        const rowHidden = row.payHidden === true && !canViewHiddenPay
        if (access.wages && !rowHidden) {
          base.hourlyRate = row.hourlyRate ?? null
          base.plannedCost = row.plannedCost ?? null
        }
        return base
      })
    : []

  const totals: LiveStaffTotals = {}
  if (access.roster) totals.rosteredHours = view.totals.rosteredHours ?? 0
  if (access.roster && access.wages) totals.rosteredCost = view.totals.rosteredCost ?? null
  if (access.clocks) totals.actualHours = view.totals.actualHours ?? 0
  if (access.clocks && access.wages) totals.actualCost = view.totals.actualCost ?? null
  if (access.roster && access.clocks) totals.varianceHours = view.totals.varianceHours ?? 0
  if (access.roster && access.clocks && access.wages) {
    totals.varianceCost = view.totals.varianceCost ?? null
  }
  if (access.wages && access.clocks && access.pos && view.sales !== null) {
    totals.labourPercent = view.totals.labourPercent ?? null
    if (view.totals.labourPercentIncludingUnconfirmed !== undefined) {
      totals.labourPercentIncludingUnconfirmed =
        view.totals.labourPercentIncludingUnconfirmed
    }
    if (view.totals.unconfirmedSalesGross !== undefined) {
      totals.unconfirmedSalesGross = view.totals.unconfirmedSalesGross
    }
  }

  const sales: LiveStaffSales | null =
    access.pos && view.sales
      ? {
          gross: view.sales.gross,
          net: view.sales.net,
          receipts: view.sales.receipts,
          attributedGross: view.sales.attributedGross,
          truncated: view.sales.truncated,
          ...(view.sales.partial === true ? { partial: true } : {}),
          fetchedAt: view.sales.fetchedAt,
          splh: view.sales.splh,
          rows: view.sales.rows.map((row) => ({
            clerkId: row.clerkId,
            label: row.label,
            staffId: row.staffId,
            staffName: row.staffName,
            gross: row.gross,
            net: row.net,
            receipts: row.receipts,
            splh: row.splh,
          })),
        }
      : null

  const out: LiveStaffView = {
    venueId: view.venueId,
    venueName: view.venueName,
    date: view.date,
    ...(view.tradingDay ? { tradingDay: { ...view.tradingDay } } : {}),
    timezone: view.timezone,
    generatedAt: view.generatedAt,
    fetchedAt: view.fetchedAt,
    posStatus: access.pos ? view.posStatus : 'NO_ACCESS',
    access: { ...access },
    clockedIn,
    roster,
    totals,
    sales,
  }
  if (access.pos && view.posMessage) out.posMessage = view.posMessage
  if (access.staff && typeof view.unlinkedClerks === 'number') {
    out.unlinkedClerks = view.unlinkedClerks
  }
  if (view.appliedLocations) out.appliedLocations = [...view.appliedLocations]
  if (typeof view.untaggedSwiftPosClocks === 'number' && view.untaggedSwiftPosClocks > 0) {
    out.untaggedSwiftPosClocks = view.untaggedSwiftPosClocks
  }
  if (access.clocks && view.timeClock) out.timeClock = copyTimeClockState(view.timeClock)
  if (view.sharedFrom !== undefined) out.sharedFrom = view.sharedFrom
  return out
}

/**
 * Compact per-venue projection for the ALL VENUES LIVE STAFF cards (#494) so the
 * response is not N full views. Per-venue wages/POS/clock fields were already
 * stripped server-side; completeness follows the POS half when the viewer can
 * see it (`posStatus` non-OK, a partial clerk-sales merge or a truncated report).
 */
export function compactLiveStaffView(view: LiveStaffView): LiveStaffCompactView {
  const sharedFrom = normaliseSharedFrom(view.sharedFrom)
  const posExpected = view.access.pos
  const truncated = posExpected && view.sales?.truncated === true
  const partial =
    posExpected && (view.posStatus !== 'OK' || !view.sales || view.sales.partial === true)
  const compact: LiveStaffCompactView = {
    venueId: view.venueId,
    venueName: view.venueName,
    sharedFrom,
    date: view.date,
    timezone: view.timezone,
    fetchedAt: view.fetchedAt,
    posStatus: view.posStatus,
    access: { ...view.access },
    clockedInCount: view.clockedIn.filter((row) => row.status !== 'COMPLETED').length,
    rosterCount: view.roster.length,
    totals: { ...view.totals },
    complete: !partial && !truncated,
    partial,
    truncated,
  }
  if (view.posMessage) compact.posMessage = view.posMessage
  if (posExpected && view.sales) compact.salesGross = view.sales.gross
  if (typeof view.unlinkedClerks === 'number') compact.unlinkedClerks = view.unlinkedClerks
  return compact
}

function sumFiniteNumbers(values: readonly (number | null | undefined)[]): number | null {
  let total = 0
  for (const value of values) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return null
    total += value
  }
  return round2(total)
}

/**
 * Combined LIVE STAFF totals for the contributing (OK, non-shared) venue
 * views. Hours/cost fields are only emitted when EVERY contributing venue
 * grants the matching access; cost, variance $ and labour % also require
 * wages, and labour % requires both the labour-cost and sales sides for every
 * contributing venue. Nothing leaks from a venue where the grant is missing.
 */
export function summariseLiveStaffCompactTotals(
  views: readonly LiveStaffCompactView[],
): LiveStaffAllVenuesTotals {
  const totals: LiveStaffAllVenuesTotals = {
    clockedInCount: views.reduce(
      (sum, view) => sum + (Number.isFinite(view.clockedInCount) ? view.clockedInCount : 0),
      0,
    ),
  }
  if (views.length === 0) return totals
  const allRoster = views.every((view) => view.access.roster)
  const allClocks = views.every((view) => view.access.clocks)
  const allWages = views.every((view) => view.access.wages)
  const allPos = views.every((view) => view.access.pos)

  if (allRoster) {
    const hours = sumFiniteNumbers(views.map((view) => view.totals.rosteredHours ?? 0))
    if (hours !== null) totals.rosteredHours = hours
    if (allWages) {
      const cost = sumFiniteNumbers(views.map((view) => view.totals.rosteredCost))
      if (cost !== null) totals.rosteredCost = cost
    }
  }
  if (allClocks) {
    const hours = sumFiniteNumbers(views.map((view) => view.totals.actualHours ?? 0))
    if (hours !== null) totals.actualHours = hours
    if (allWages) {
      const cost = sumFiniteNumbers(views.map((view) => view.totals.actualCost))
      if (cost !== null) totals.actualCost = cost
    }
  }
  if (allRoster && allClocks) {
    const variance = sumFiniteNumbers(views.map((view) => view.totals.varianceHours ?? 0))
    if (variance !== null) totals.varianceHours = variance
    if (allWages) {
      const cost = sumFiniteNumbers(views.map((view) => view.totals.varianceCost))
      if (cost !== null) totals.varianceCost = cost
    }
  }
  if (allPos) {
    const sales = sumFiniteNumbers(views.map((view) => view.salesGross))
    if (sales !== null) totals.salesGross = sales
  }
  if (
    allWages &&
    allClocks &&
    allPos &&
    typeof totals.actualCost === 'number' &&
    typeof totals.salesGross === 'number'
  ) {
    totals.labourPercent =
      totals.salesGross > 0 ? round2((totals.actualCost / totals.salesGross) * 100) : null
    // ALL VENUES predicted labour % is emitted only when EVERY contributing
    // venue has usable pending sales — never a partial prediction (#629).
    if (views.every((view) => typeof view.totals.unconfirmedSalesGross === 'number')) {
      const unconfirmed = sumFiniteNumbers(
        views.map((view) => view.totals.unconfirmedSalesGross),
      )
      if (unconfirmed !== null) {
        const denominator = totals.salesGross + unconfirmed
        totals.unconfirmedSalesGross = unconfirmed
        totals.labourPercentIncludingUnconfirmed =
          denominator > 0 ? round2((totals.actualCost / denominator) * 100) : null
      }
    }
  }
  return totals
}

/** Row metrics shared with the ALL VENUES freshness badge and total note. */
export function liveStaffAllVenuesMetrics(
  rows: readonly LiveStaffAllVenuesRow[],
): AllVenuesRowMetric[] {
  return rows.map((row) =>
    row.state === 'OK'
      ? {
          state: 'OK',
          complete: row.view.complete,
          partial: row.view.partial,
          truncated: row.view.truncated,
        }
      : { state: row.state },
  )
}

// ── Client-side response parsing ─────────────────────────────────────────────

export type LiveStaffFeedResult =
  | { status: 'OK'; view: LiveStaffView }
  | { status: 'ALL_VENUES'; view: LiveStaffAllVenuesView }
  | { status: 'NEEDS_VENUE'; message: string }
  | { status: 'NO_ACCESS' }
  | { status: 'ERROR'; message: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function text(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function num(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : 0
}

function numOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : null
}

function errorText(value: unknown, fallback: string): string {
  const message = text(value)
  return message || fallback
}

function normaliseSales(raw: unknown): LiveStaffSales | null {
  if (!isRecord(raw)) return null
  const rows: LiveStaffSalesRow[] = Array.isArray(raw.rows)
    ? raw.rows.flatMap((entry) => {
        if (!isRecord(entry)) return []
        return [
          {
            clerkId: text(entry.clerkId),
            label: text(entry.label),
            staffId: text(entry.staffId),
            staffName: text(entry.staffName),
            gross: num(entry.gross),
            net: num(entry.net),
            receipts: num(entry.receipts),
            splh: numOrNull(entry.splh),
          },
        ]
      })
    : []
  return {
    gross: num(raw.gross),
    net: num(raw.net),
    receipts: num(raw.receipts),
    attributedGross: num(raw.attributedGross),
    truncated: raw.truncated === true,
    ...(raw.partial === true ? { partial: true } : {}),
    fetchedAt: typeof raw.fetchedAt === 'string' && raw.fetchedAt.trim() ? raw.fetchedAt : null,
    splh: numOrNull(raw.splh),
    rows,
  }
}

function normaliseTimeClockState(raw: unknown): LiveStaffTimeClockState | null {
  if (!isRecord(raw)) return null
  const statusRaw = text(raw.status).toUpperCase()
  const status: LiveStaffTimeClockStatus =
    statusRaw === 'OK' ||
    statusRaw === 'NOT_CONNECTED' ||
    statusRaw === 'IDENTITY_BLOCKED' ||
    statusRaw === 'AUTH_FAILED' ||
    statusRaw === 'UNAVAILABLE' ||
    statusRaw === 'NOT_AVAILABLE'
      ? statusRaw
      : 'UNAVAILABLE'
  const state: LiveStaffTimeClockState = { status }
  if ('message' in raw) {
    state.message =
      typeof raw.message === 'string' && raw.message.trim() ? raw.message.trim() : null
  }
  if ('vendorCode' in raw) {
    const vendorRaw = text(raw.vendorCode).toUpperCase()
    state.vendorCode =
      vendorRaw === 'AUTH_REQUIRED' ||
      vendorRaw === 'AUTH_INVALID' ||
      vendorRaw === 'SCOPE_DENIED'
        ? vendorRaw
        : null
  }
  if ('touchState' in raw) {
    const touchRaw = text(raw.touchState).toLowerCase()
    state.touchState =
      touchRaw === 'live' ||
      touchRaw === 'snapshot' ||
      touchRaw === 'unavailable' ||
      touchRaw === 'unknown'
        ? touchRaw
        : null
  }
  if ('touchNote' in raw) {
    state.touchNote =
      typeof raw.touchNote === 'string' && raw.touchNote.trim() ? raw.touchNote.trim() : null
  }
  if ('fetchedAt' in raw) {
    state.fetchedAt =
      typeof raw.fetchedAt === 'string' && raw.fetchedAt.trim() ? raw.fetchedAt.trim() : null
  }
  if ('liveCount' in raw) state.liveCount = num(raw.liveCount)
  if ('committedOpenCount' in raw) state.committedOpenCount = num(raw.committedOpenCount)
  if ('committedClosedCount' in raw) state.committedClosedCount = num(raw.committedClosedCount)
  if ('finishedCount' in raw) state.finishedCount = num(raw.finishedCount)
  if ('matchedCount' in raw) state.matchedCount = num(raw.matchedCount)
  if ('truncatedLive' in raw) state.truncatedLive = raw.truncatedLive === true
  if ('outOfLocationCount' in raw) state.outOfLocationCount = num(raw.outOfLocationCount)
  if ('unmappedLocationCount' in raw) state.unmappedLocationCount = num(raw.unmappedLocationCount)
  if (Array.isArray(raw.unmatchedClerks)) {
    state.unmatchedClerks = raw.unmatchedClerks.flatMap((entry) => {
      if (!isRecord(entry)) return []
      const reasonRaw = text(entry.reason).toUpperCase()
      const reason: LiveStaffTimeClockUnmatchedClerk['reason'] =
        reasonRaw === 'AMBIGUOUS' || reasonRaw === 'MISSING_CLERK' ? reasonRaw : 'UNMATCHED'
      const sources = Array.isArray(entry.sources)
        ? entry.sources.filter(
            (source): source is 'live' | 'committed' | 'finished' =>
              source === 'live' || source === 'committed' || source === 'finished',
          )
        : []
      return [
        {
          clerk: text(entry.clerk),
          clerkName:
            typeof entry.clerkName === 'string' && entry.clerkName.trim()
              ? entry.clerkName.trim()
              : null,
          sources,
          reason,
          candidateCount: num(entry.candidateCount),
        },
      ]
    })
  }
  return state
}

function normaliseLiveStaffAccess(raw: unknown): LiveStaffAccess {
  const accessRaw = isRecord(raw) ? raw : {}
  return {
    clocks: accessRaw.clocks === true,
    roster: accessRaw.roster === true,
    wages: accessRaw.wages === true,
    pos: accessRaw.pos === true,
    staff: accessRaw.staff === true,
  }
}

function normaliseLiveStaffTotals(raw: unknown): LiveStaffTotals {
  const totalsRaw = isRecord(raw) ? raw : {}
  const totals: LiveStaffTotals = {}
  if ('rosteredHours' in totalsRaw) totals.rosteredHours = num(totalsRaw.rosteredHours)
  if ('rosteredCost' in totalsRaw) totals.rosteredCost = numOrNull(totalsRaw.rosteredCost)
  if ('actualHours' in totalsRaw) totals.actualHours = num(totalsRaw.actualHours)
  if ('actualCost' in totalsRaw) totals.actualCost = numOrNull(totalsRaw.actualCost)
  if ('varianceHours' in totalsRaw) totals.varianceHours = num(totalsRaw.varianceHours)
  if ('varianceCost' in totalsRaw) totals.varianceCost = numOrNull(totalsRaw.varianceCost)
  if ('labourPercent' in totalsRaw) totals.labourPercent = numOrNull(totalsRaw.labourPercent)
  if ('labourPercentIncludingUnconfirmed' in totalsRaw) {
    totals.labourPercentIncludingUnconfirmed = numOrNull(
      totalsRaw.labourPercentIncludingUnconfirmed,
    )
  }
  if ('unconfirmedSalesGross' in totalsRaw) {
    totals.unconfirmedSalesGross = num(totalsRaw.unconfirmedSalesGross)
  }
  return totals
}

function normaliseLiveStaffPosStatus(raw: unknown): LiveStaffPosStatus {
  const rawStatus = text(raw).toUpperCase()
  return rawStatus === 'OK' ||
    rawStatus === 'NO_ACCESS' ||
    rawStatus === 'NOT_CONNECTED' ||
    rawStatus === 'IDENTITY_BLOCKED' ||
    rawStatus === 'AUTH_FAILED' ||
    rawStatus === 'UNAVAILABLE'
    ? rawStatus
    : 'UNAVAILABLE'
}

function normaliseLiveStaffCompactView(o: Record<string, unknown>): LiveStaffCompactView {
  const view: LiveStaffCompactView = {
    venueId: text(o.venueId),
    venueName: text(o.venueName),
    sharedFrom: normaliseSharedFrom(o.sharedFrom),
    date: text(o.date),
    timezone: text(o.timezone) || 'Pacific/Auckland',
    fetchedAt: typeof o.fetchedAt === 'string' && o.fetchedAt.trim() ? o.fetchedAt : null,
    posStatus: normaliseLiveStaffPosStatus(o.posStatus),
    access: normaliseLiveStaffAccess(o.access),
    clockedInCount: num(o.clockedInCount),
    rosterCount: num(o.rosterCount),
    totals: normaliseLiveStaffTotals(o.totals),
    complete: o.complete === true,
    partial: o.partial === true,
    truncated: o.truncated === true,
  }
  if (typeof o.posMessage === 'string' && o.posMessage.trim()) view.posMessage = o.posMessage.trim()
  if ('salesGross' in o) view.salesGross = numOrNull(o.salesGross)
  if (typeof o.unlinkedClerks === 'number' && Number.isFinite(o.unlinkedClerks)) {
    view.unlinkedClerks = o.unlinkedClerks
  }
  return view
}

function parseAllVenuesLiveStaffTotals(raw: Record<string, unknown>): LiveStaffAllVenuesTotals {
  const totals: LiveStaffAllVenuesTotals = { clockedInCount: num(raw.clockedInCount) }
  if ('rosteredHours' in raw) totals.rosteredHours = num(raw.rosteredHours)
  if ('rosteredCost' in raw) totals.rosteredCost = numOrNull(raw.rosteredCost)
  if ('actualHours' in raw) totals.actualHours = num(raw.actualHours)
  if ('actualCost' in raw) totals.actualCost = numOrNull(raw.actualCost)
  if ('varianceHours' in raw) totals.varianceHours = num(raw.varianceHours)
  if ('varianceCost' in raw) totals.varianceCost = numOrNull(raw.varianceCost)
  if ('labourPercent' in raw) totals.labourPercent = numOrNull(raw.labourPercent)
  if ('labourPercentIncludingUnconfirmed' in raw) {
    totals.labourPercentIncludingUnconfirmed = numOrNull(
      raw.labourPercentIncludingUnconfirmed,
    )
  }
  if ('unconfirmedSalesGross' in raw) {
    totals.unconfirmedSalesGross = num(raw.unconfirmedSalesGross)
  }
  if ('salesGross' in raw) totals.salesGross = num(raw.salesGross)
  return totals
}

function parseAllVenuesLiveStaff(o: Record<string, unknown>): LiveStaffFeedResult {
  if (!Array.isArray(o.venues)) {
    return { status: 'ERROR', message: 'LIVE STAFF RESPONSE WAS INCOMPLETE' }
  }
  const venues: LiveStaffAllVenuesRow[] = []
  for (const entry of o.venues) {
    if (!isRecord(entry)) continue
    const stateText = text(entry.state).toUpperCase()
    const venueId = text(entry.venueId)
    const venueName = text(entry.venueName)
    const sharedFrom = normaliseSharedFrom(entry.sharedFrom)
    if (stateText === 'OK') {
      const view = normaliseLiveStaffCompactView(entry)
      venues.push({
        state: 'OK',
        sharedFrom: normaliseSharedFrom(view.sharedFrom) ?? sharedFrom,
        view,
      })
      continue
    }
    const errorState = isAllVenuesErrorState(stateText) ? stateText : 'ERROR'
    venues.push({
      state: errorState,
      venueId,
      venueName,
      sharedFrom,
      error: text(entry.error) || text(entry.message) || null,
    })
  }
  const metrics = liveStaffAllVenuesMetrics(venues)
  const contributing = venues.flatMap((row) =>
    row.state === 'OK' && !row.sharedFrom ? [row.view] : [],
  )
  const totals = isRecord(o.totals)
    ? parseAllVenuesLiveStaffTotals(o.totals)
    : summariseLiveStaffCompactTotals(contributing)
  const appliedLocations = normaliseAppliedLocationIds(o.appliedLocations)
  return {
    status: 'ALL_VENUES',
    view: {
      generatedAt: text(o.generatedAt),
      refreshMinutes: numOrNull(o.refreshMinutes) ?? smallestRefreshMinutes([]),
      ...(appliedLocations.length > 0 ? { appliedLocations } : {}),
      venues,
      totals,
      partial: typeof o.partial === 'boolean' ? o.partial : allVenuesPartial(metrics),
      complete: typeof o.complete === 'boolean' ? o.complete : allVenuesComplete(metrics),
      truncated: typeof o.truncated === 'boolean' ? o.truncated : allVenuesTruncated(metrics),
    },
  }
}

function normaliseLiveStaffView(o: Record<string, unknown>): LiveStaffView {
  const access = normaliseLiveStaffAccess(o.access)
  const clockedIn: LiveStaffClockedRow[] = Array.isArray(o.clockedIn)
    ? o.clockedIn.flatMap((entry, index) => {
        if (!isRecord(entry)) return []
        const statusRaw = text(entry.status).toUpperCase()
        const row: LiveStaffClockedRow = {
          id: text(entry.id) || `clock-${index}`,
          staffId: text(entry.staffId),
          name: text(entry.name),
          role: typeof entry.role === 'string' && entry.role.trim() ? entry.role.trim() : null,
          clockInAt: text(entry.clockInAt),
          clockInLocal: text(entry.clockInLocal),
          status: statusRaw === 'COMPLETED' ? 'COMPLETED' : 'ACTIVE',
          elapsedHours: num(entry.elapsedHours),
          paidHours: num(entry.paidHours),
          source: text(entry.source).toUpperCase() === 'SWIFTPOS' ? 'SWIFTPOS' : 'HOSPO',
          flags: Array.isArray(entry.flags)
            ? entry.flags.filter((flag): flag is LiveStaffClockFlag => flag === 'OUTSIDE_ROSTER')
            : [],
        }
        if ('clockOutAt' in entry) {
          row.clockOutAt =
            typeof entry.clockOutAt === 'string' && entry.clockOutAt.trim()
              ? entry.clockOutAt.trim()
              : null
        }
        if ('clockOutLocal' in entry) {
          row.clockOutLocal =
            typeof entry.clockOutLocal === 'string' && entry.clockOutLocal.trim()
              ? entry.clockOutLocal.trim()
              : null
        }
        if (entry.awaitingCommit === true) row.awaitingCommit = true
        if ('posSource' in entry) {
          const posSource = text(entry.posSource).toUpperCase()
          row.posSource =
            posSource === 'LIVE' || posSource === 'SNAPSHOT' || posSource === 'COMMITTED'
              ? posSource
              : null
        }
        if ('breakState' in entry) {
          const breakState = text(entry.breakState).toUpperCase()
          row.breakState =
            breakState === 'WORKING' || breakState === 'ON_BREAK' ? breakState : null
        }
        if ('breakSinceLocal' in entry) {
          row.breakSinceLocal =
            typeof entry.breakSinceLocal === 'string' && entry.breakSinceLocal.trim()
              ? entry.breakSinceLocal.trim()
              : null
        }
        if ('locationName' in entry) {
          row.locationName =
            typeof entry.locationName === 'string' && entry.locationName.trim()
              ? entry.locationName.trim()
              : null
        }
        if ('hourlyRate' in entry) row.hourlyRate = numOrNull(entry.hourlyRate)
        if ('estimatedCost' in entry) row.estimatedCost = numOrNull(entry.estimatedCost)
        if (entry.payHidden === true) row.payHidden = true
        return [row]
      })
    : []
  const roster: LiveStaffRosterRow[] = Array.isArray(o.roster)
    ? o.roster.flatMap((entry, index) => {
        if (!isRecord(entry)) return []
        const row: LiveStaffRosterRow = {
          id: text(entry.id) || `shift-${index}`,
          staffId: text(entry.staffId),
          name: text(entry.name),
          role: typeof entry.role === 'string' && entry.role.trim() ? entry.role.trim() : null,
          startTime: text(entry.startTime),
          endTime: text(entry.endTime),
          paidHours: num(entry.paidHours),
          flags: Array.isArray(entry.flags)
            ? entry.flags.filter(
                (flag): flag is LiveStaffShiftFlag => flag === 'LATE' || flag === 'NO_SHOW',
              )
            : [],
        }
        if ('hourlyRate' in entry) row.hourlyRate = numOrNull(entry.hourlyRate)
        if ('plannedCost' in entry) row.plannedCost = numOrNull(entry.plannedCost)
        if (entry.payHidden === true) row.payHidden = true
        return [row]
      })
    : []
  const totals = normaliseLiveStaffTotals(o.totals)
  const posStatus = normaliseLiveStaffPosStatus(o.posStatus)
  const date = text(o.date)
  const tradingDayRaw = isRecord(o.tradingDay) ? o.tradingDay : {}
  const tradingDayDate = text(tradingDayRaw.date) || date
  const tradingDayStart = resolveSwiftPosTradingDayStart(tradingDayRaw.start)
  const tradingDay: LiveStaffTradingDay = {
    date: tradingDayDate,
    start: tradingDayStart,
    label:
      text(tradingDayRaw.label) ||
      (tradingDayDate ? swiftPosTradingDayCaption(tradingDayDate, tradingDayStart) : ''),
  }

  const view: LiveStaffView = {
    venueId: text(o.venueId),
    venueName: text(o.venueName),
    date,
    tradingDay,
    timezone: text(o.timezone) || 'Pacific/Auckland',
    generatedAt: text(o.generatedAt),
    fetchedAt: typeof o.fetchedAt === 'string' && o.fetchedAt.trim() ? o.fetchedAt : null,
    posStatus,
    access,
    clockedIn,
    roster,
    totals,
    sales: normaliseSales(o.sales),
  }
  if (typeof o.posMessage === 'string' && o.posMessage.trim()) view.posMessage = o.posMessage.trim()
  if (typeof o.unlinkedClerks === 'number' && Number.isFinite(o.unlinkedClerks)) {
    view.unlinkedClerks = o.unlinkedClerks
  }
  if ('appliedLocations' in o) {
    const applied = normaliseAppliedLocationIds(o.appliedLocations)
    if (applied.length > 0) view.appliedLocations = applied
  }
  if (typeof o.untaggedSwiftPosClocks === 'number' && Number.isFinite(o.untaggedSwiftPosClocks) && o.untaggedSwiftPosClocks > 0) {
    view.untaggedSwiftPosClocks = Math.trunc(o.untaggedSwiftPosClocks)
  }
  const timeClock = normaliseTimeClockState(o.timeClock)
  if (timeClock) view.timeClock = timeClock
  return view
}

/**
 * Classify a response from `GET /api/admin/dashboard/live-staff`:
 * 200 view, `needsVenue` / `VENUE_REQUIRED` → NEEDS_VENUE, 401/403 → NO_ACCESS,
 * everything else → ERROR. A malformed 200 is an ERROR (never a fake empty view).
 */
export function parseLiveStaffResponse(status: number, body: unknown): LiveStaffFeedResult {
  if (status === 401 || status === 403) return { status: 'NO_ACCESS' }
  const o = isRecord(body) ? body : null
  if (
    o &&
    (o.needsVenue === true ||
      o.code === 'VENUE_REQUIRED' ||
      o.reason === 'SELECT_VENUE')
  ) {
    return {
      status: 'NEEDS_VENUE',
      message: errorText(o.error, 'SELECT A VENUE IN THE LEFT PANEL'),
    }
  }
  if (status === 200 && o) {
    if (text(o.state).toUpperCase() === 'ALL_VENUES') return parseAllVenuesLiveStaff(o)
    return { status: 'OK', view: normaliseLiveStaffView(o) }
  }
  return {
    status: 'ERROR',
    message: errorText(o?.error, 'COULD NOT LOAD LIVE STAFF'),
  }
}
