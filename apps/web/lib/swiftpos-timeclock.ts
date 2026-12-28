// Pure parser + matcher for SwiftPOS time-clock data (#397).
//
// SwiftDOSnet `GET /api/timeclock?from=&to=` (Smartcile/SwiftDOSnet#64)
// returns two sets behind one envelope, plus an additive optional third list:
//   - `live`      Touch / Table Tracking ClerkTimeClockTable rows with
//                 ClockOff IS NULL (read-only; source `live` or `snapshot` when
//                 the vendor fell back to the mirrored snapshot)
//   - `committed` main-DB ClerkTimeClockTable rows in the date range (imported
//                 idempotently into HOSPO `TimeClock`)
//   - `finished`  optional (#445, paired Smartcile/SwiftDOSnet#81): Touch rows
//                 clocked out at the POS (`ClockOff IS NOT NULL`) that are not
//                 yet committed — read-only "awaiting commit", never imported.
//                 Older builds omit the field (`finishedSupported: false`).
// Timestamps are UNZONED venue-local wall-clock strings per contract §9
// (`yyyy-MM-dd HH:mm:ss`) — never `new Date(raw)` on those strings; parse them
// against the venue timezone instead.
//
// Prisma-free and client-safe: `lib/swiftpos-timeclock.server.ts` does the DB
// and network work.

import { classifyBreakMinutes } from './nz-payroll'
import {
  SWIFTPOS_AUTH_FAILED_MESSAGE,
  normaliseSwiftPosBuild,
  type SwiftPosVendorAuthCode,
} from './swiftpos-connection'
import { localDateKey, localTimeParts, zonedTimeToUtc } from './weather'
import { numericLocationKey } from './swiftpos-location-filter'
import {
  resolveScopedClockLocation,
  SWIFTPOS_LOCATION_SAMPLE_LIMIT,
  type SwiftPosLocationScopeContext,
  type SwiftPosLocationScopeView,
  type SwiftPosLocationSkipGroup,
  type SwiftPosLocationSkipSample,
  type SwiftPosLocationSkipSource,
  type SwiftPosLocationSkipSummary,
  type SwiftPosLocationSkipVerdict,
} from './swiftpos-venue-locations'

export const SWIFTPOS_TIMECLOCK_NO_LIVE_MESSAGE = 'NO LIVE CLOCKS — COMMIT IN TOUCH (POS KEY #145)'
export const SWIFTPOS_TIMECLOCK_NO_COMMITTED_MESSAGE =
  'NO COMMITTED CLOCKS YET — COMMIT IN TOUCH (POS KEY #145)'
export const SWIFTPOS_TIMECLOCK_FINISHED_UNSUPPORTED_MESSAGE =
  'CLOCKED-OUT TOUCH SHIFTS NOT REPORTED BY THIS SWIFTDOSNET BUILD'
export const SWIFTPOS_TIMECLOCK_NO_FINISHED_MESSAGE =
  'NO CLOCKED-OUT TOUCH SHIFTS AWAITING COMMIT.'
export const SWIFTPOS_STAFF_SYNC_HREF = '/admin/settings?tab=swiftpos'
export const SWIFTPOS_TIMECLOCK_NOT_AVAILABLE_MESSAGE =
  'SWIFTPOS TIME CLOCK IS NOT AVAILABLE ON THIS SWIFTDOSNET BUILD'

// ── Vendor auth-code copy (#427) ───────────────────────────────────────
// A time-clock 401/403 is surfaced with the vendor's reason so an operator is
// not told to check a token that still authenticates sales, lookups and staff
// sync. Unknown / missing codes keep the shared generic message.

export const SWIFTPOS_TIMECLOCK_SCOPE_DENIED_MESSAGE =
  'TOKEN NOT ALLOWED FOR TIME CLOCK — CHECK ITS SCOPE (SCOPE_DENIED)'
export const SWIFTPOS_TIMECLOCK_AUTH_INVALID_MESSAGE =
  'TIME CLOCK REJECTED THE SWIFTPOS TOKEN — CHECK OR ROTATE IT (AUTH_INVALID)'
export const SWIFTPOS_TIMECLOCK_AUTH_REQUIRED_MESSAGE =
  'TIME CLOCK REQUIRES A SWIFTPOS TOKEN — SET IT IN SETTINGS → SWIFT POS (AUTH_REQUIRED)'

/** Operator copy for the vendor auth code on the SwiftPOS time-clock read. */
export function swiftPosTimeClockAuthMessage(
  code: SwiftPosVendorAuthCode | null | undefined,
): string {
  if (code === 'SCOPE_DENIED') return SWIFTPOS_TIMECLOCK_SCOPE_DENIED_MESSAGE
  if (code === 'AUTH_INVALID') return SWIFTPOS_TIMECLOCK_AUTH_INVALID_MESSAGE
  if (code === 'AUTH_REQUIRED') return SWIFTPOS_TIMECLOCK_AUTH_REQUIRED_MESSAGE
  return SWIFTPOS_AUTH_FAILED_MESSAGE
}

// ── Build-aware failure copy (#435) ───────────────────────────────────
// A 404 NOT_AVAILABLE or 403 SCOPE_DENIED names the running SwiftDOSnet build
// so a stale container is obvious; an unknown build hints at v2.2.1 or newer.
// The base constants/messages stay, and AUTH_INVALID / AUTH_REQUIRED copy is
// unchanged.

export const SWIFTPOS_TIMECLOCK_BUILD_UNKNOWN_SUFFIX =
  '— SWIFTDOSNET BUILD UNKNOWN (CHECK v2.2.1 OR NEWER)'

/** `— BUILD <build>` when known (sanitised), else the stale-build hint. */
export function swiftPosTimeClockBuildSuffix(build: string | null | undefined): string {
  const label = normaliseSwiftPosBuild(build)
  return label ? `— BUILD ${label}` : SWIFTPOS_TIMECLOCK_BUILD_UNKNOWN_SUFFIX
}

/**
 * Build-aware timeclock failure copy (#435) for the admin route and the
 * LIVE_STAFF widget loader. Only `NOT_AVAILABLE` (vendor 404) and
 * `SCOPE_DENIED` (vendor 403) append the build suffix; `AUTH_INVALID` /
 * `AUTH_REQUIRED` / unknown codes keep the base `swiftPosTimeClockAuthMessage`.
 */
export function swiftPosTimeClockFailureMessage(
  code: 'NOT_AVAILABLE' | SwiftPosVendorAuthCode | null | undefined,
  build: string | null | undefined,
): string {
  if (code === 'NOT_AVAILABLE') {
    return `${SWIFTPOS_TIMECLOCK_NOT_AVAILABLE_MESSAGE} ${swiftPosTimeClockBuildSuffix(build)}`
  }
  if (code === 'SCOPE_DENIED') {
    return `${SWIFTPOS_TIMECLOCK_SCOPE_DENIED_MESSAGE} ${swiftPosTimeClockBuildSuffix(build)}`
  }
  return swiftPosTimeClockAuthMessage(
    code === 'AUTH_INVALID' || code === 'AUTH_REQUIRED' ? code : null,
  )
}

export type SwiftPosTimeClockFailureState = 'AUTH_FAILED' | 'NOT_AVAILABLE' | 'UNAVAILABLE'

/**
 * HTTP 200 failure envelope for `GET /api/admin/swiftpos/timeclock` (#427).
 * Returning 200 keeps a proxy/edge from replacing the JSON body with its own
 * error page; `state` carries the diagnosis.
 */
export interface SwiftPosTimeClockFailureResponse {
  state: SwiftPosTimeClockFailureState
  error: string
  authFailed?: true
  vendorCode?: SwiftPosVendorAuthCode
}

const TIMECLOCK_FAILURE_STATES: readonly string[] = [
  'AUTH_FAILED',
  'NOT_AVAILABLE',
  'UNAVAILABLE',
]

export function isSwiftPosTimeClockFailureResponse(
  raw: unknown,
): raw is SwiftPosTimeClockFailureResponse {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const record = raw as Record<string, unknown>
  if (record.authFailed === true) return true
  return typeof record.state === 'string' && TIMECLOCK_FAILURE_STATES.includes(record.state)
}

export type SwiftPosTouchState = 'live' | 'snapshot' | 'unavailable' | 'unknown'
export type SwiftPosClockRowSource = 'live' | 'snapshot' | 'committed'
export type SwiftPosClockSourceFilter = 'ALL' | 'HOSPO' | 'SWIFTPOS'

export interface SwiftPosTimeClockBreakPair {
  start: string | null
  end: string | null
}

/** One vendor time-clock row (camel/Pascal tolerant parse). */
export interface SwiftPosTimeClockRow {
  /** Vendor `ID` (int PK, stored as text — 64-bit safe). */
  id: string | null
  /** Vendor `ClockingGUID` (preferred import identity). */
  clockingGuid: string | null
  source: SwiftPosClockRowSource
  /** Clerk number (SwiftPOS `Clerk`); matched to `Staff.swiftPosId`. */
  clerk: string | null
  clerkName: string | null
  /** Raw venue-local wall-clock strings (`yyyy-MM-dd HH:mm:ss`). */
  clockOn: string | null
  clockOff: string | null
  breaks: SwiftPosTimeClockBreakPair[]
  location: string | null
  locationName: string | null
  roleId: string | null
  role: string | null
  payRate: number | null
  shiftNotes: string | null
}

export interface SwiftPosTimeClockReport {
  touchState: SwiftPosTouchState
  touchNote: string | null
  salesProvider: string | null
  live: SwiftPosTimeClockRow[]
  committed: SwiftPosTimeClockRow[]
  /** Closed Touch rows awaiting commit (#445) — empty when unsupported. */
  finished: SwiftPosTimeClockRow[]
  truncated: { live: boolean; committed: boolean; finished: boolean }
  /** False when the vendor build does not report `finished` at all (#445). */
  finishedSupported: boolean
}

// ── Tolerant field readers ─────────────────────────────────────────────

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function reader(o: Record<string, unknown> | null | undefined) {
  const map = new Map<string, unknown>()
  if (o) {
    for (const [key, value] of Object.entries(o)) {
      const lower = key.trim().toLowerCase()
      if (!map.has(lower)) map.set(lower, value)
    }
  }
  return (...names: string[]): unknown => {
    for (const name of names) {
      const value = map.get(name.toLowerCase())
      if (value !== undefined && value !== null) return value
    }
    return undefined
  }
}

function text(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed || null
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return null
}

function numberOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value.trim())
    return Number.isFinite(n) ? n : null
  }
  return null
}

function flag(value: unknown): boolean {
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') return value.trim().toLowerCase() === 'true'
  return false
}

function parseBreakPairs(get: (...names: string[]) => unknown): SwiftPosTimeClockBreakPair[] {
  const raw = get('breaks')
  const pairs: SwiftPosTimeClockBreakPair[] = []
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      const o = asRecord(entry)
      if (!o) continue
      const r = reader(o)
      const start = text(r('start', 'breakStart', 'from'))
      const end = text(r('end', 'breakEnd', 'to'))
      if (start || end) pairs.push({ start, end })
    }
    return pairs
  }
  // Tolerant fallback: flat BreakStart1..3 / BreakEnd1..3 columns.
  for (let i = 1; i <= 3; i += 1) {
    const start = text(get(`breakStart${i}`))
    const end = text(get(`breakEnd${i}`))
    if (start || end) pairs.push({ start, end })
  }
  return pairs
}

function parseRow(raw: unknown, defaultSource: SwiftPosClockRowSource): SwiftPosTimeClockRow | null {
  const o = asRecord(raw)
  if (!o) return null
  const get = reader(o)
  const rawSource = text(get('source'))?.toLowerCase()
  const source: SwiftPosClockRowSource =
    rawSource === 'live' || rawSource === 'snapshot' || rawSource === 'committed'
      ? rawSource
      : defaultSource
  return {
    id: text(get('id')),
    clockingGuid: text(get('clockingGuid', 'clocking_guid')),
    source,
    clerk: text(get('clerk', 'clerkId', 'clerkNumber')),
    clerkName: text(get('clerkName', 'clerk_name')),
    clockOn: text(get('clockOn', 'clockIn', 'clock_on')),
    clockOff: text(get('clockOff', 'clockOut', 'clock_off')),
    breaks: parseBreakPairs(get),
    location: text(get('location', 'locationId', 'locationNumber')),
    locationName: text(get('locationName', 'location_name')),
    roleId: text(get('roleId', 'role_id')),
    role: text(get('role', 'roleName', 'role_name')),
    payRate: numberOrNull(get('payRate', 'pay_rate')),
    shiftNotes: text(get('shiftNotes', 'shift_notes', 'notes')),
  }
}

function parseRows(value: unknown, defaultSource: SwiftPosClockRowSource): SwiftPosTimeClockRow[] {
  if (!Array.isArray(value)) return []
  const out: SwiftPosTimeClockRow[] = []
  for (const entry of value) {
    const row = parseRow(entry, defaultSource)
    if (row) out.push(row)
  }
  return out
}

/**
 * Tolerant parser for `GET /api/timeclock` (camel/Pascal, missing fields).
 * A malformed / non-object body yields an empty UNKNOWN report rather than
 * throwing — the route fails soft when the vendor build has no endpoint.
 */
export function parseTimeClockReport(raw: unknown): SwiftPosTimeClockReport {
  const root = asRecord(raw)
  if (!root) {
    return {
      touchState: 'unknown',
      touchNote: null,
      salesProvider: null,
      live: [],
      committed: [],
      finished: [],
      truncated: { live: false, committed: false, finished: false },
      finishedSupported: false,
    }
  }
  const get = reader(root)
  const sources = asRecord(get('sources'))
  const sget = reader(sources)
  const touch = asRecord(sget('touch'))
  const tget = reader(touch)
  const sales = asRecord(sget('sales'))
  const salesProvider = text(reader(sales)('provider'))

  const live = parseRows(get('live'), 'live')
  const committed = parseRows(get('committed'), 'committed')
  // `finished` is additive (#445, paired SwiftDOSnet#81): older builds omit the
  // field entirely. A present array (even empty) means the build supports it.
  const rawFinished = get('finished')
  const finishedSupported = Array.isArray(rawFinished)
  const finished = parseRows(rawFinished, 'live')

  const rawState = text(tget('state'))?.toLowerCase()
  let touchState: SwiftPosTouchState =
    rawState === 'live' || rawState === 'snapshot' || rawState === 'unavailable'
      ? rawState
      : 'unknown'
  if (touchState === 'unknown') {
    // No explicit source marker — derive conservatively from the row markers.
    if (live.some((row) => row.source === 'snapshot')) touchState = 'snapshot'
    else if (live.some((row) => row.source === 'live')) touchState = 'live'
  }
  const touchNote = text(tget('note'))

  const truncatedRaw = get('truncated')
  const truncatedRecord = asRecord(truncatedRaw)
  let truncated: { live: boolean; committed: boolean; finished: boolean }
  if (truncatedRecord) {
    const tr = reader(truncatedRecord)
    truncated = {
      live: flag(tr('live')),
      committed: flag(tr('committed')),
      finished: flag(tr('finished')),
    }
  } else if (typeof truncatedRaw === 'boolean') {
    truncated = { live: truncatedRaw, committed: truncatedRaw, finished: truncatedRaw }
  } else {
    truncated = { live: false, committed: false, finished: false }
  }

  return {
    touchState,
    touchNote,
    salesProvider,
    live,
    committed,
    finished,
    truncated,
    finishedSupported,
  }
}

// ── Wall-clock ↔ venue-local time ──────────────────────────────────────

const LOCAL_WALL_CLOCK_RE =
  /^(\d{4})-(\d{1,2})-(\d{1,2})[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?$/
const EXPLICIT_ZONE_RE = /(?:Z|[+-]\d{2}:?\d{2})$/i

/**
 * Parse an unzoned venue-local wall-clock string against `timezone`. Never
 * calls `new Date(raw)` on a value without an explicit offset — that would
 * reinterpret the wall clock as UTC. A value that already carries `Z` or an
 * offset is unambiguous and parsed directly.
 */
export function parseWallClockInstant(raw: string | null | undefined, timezone: string): Date | null {
  const value = typeof raw === 'string' ? raw.trim() : ''
  if (!value) return null
  if (EXPLICIT_ZONE_RE.test(value)) {
    // Normalise `YYYY-MM-DD HH:mm:ss+offset` to the ISO `T` form first.
    const iso = value.replace(/^(\d{4}-\d{2}-\d{2}) /, '$1T')
    const parsed = new Date(iso)
    return Number.isNaN(parsed.getTime()) ? null : parsed
  }
  const match = LOCAL_WALL_CLOCK_RE.exec(value)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = match[6] ? Number(match[6]) : 0
  const millis = match[7] ? Math.round(Number(`0.${match[7]}`) * 1000) : 0
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return null
  }
  const calendarCheck = new Date(Date.UTC(year, month - 1, day))
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  ) {
    return null
  }
  const dateKey = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  const hhmm = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
  try {
    const base = zonedTimeToUtc(dateKey, hhmm, timezone)
    return new Date(base.getTime() + second * 1000 + millis)
  } catch {
    return null
  }
}

/** Venue-local `HH:mm` for an instant (empty string for an invalid date). */
export function formatVenueHm(instant: Date, timezone: string): string {
  if (Number.isNaN(instant.getTime())) return ''
  try {
    const parts = localTimeParts(instant, timezone)
    return `${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}`
  } catch {
    return ''
  }
}

function venueDayKey(instant: Date, timezone: string): string {
  return localDateKey(instant, timezone)
}

// ── Break / worked minutes ─────────────────────────────────────────────

/** Total clocked break minutes from the vendor's break pairs (complete pairs only). */
export function breakMinutesFromPairs(
  pairs: readonly SwiftPosTimeClockBreakPair[],
  timezone: string,
): number {
  let totalMs = 0
  for (const pair of pairs) {
    if (!pair.start || !pair.end) continue
    const start = parseWallClockInstant(pair.start, timezone)
    const end = parseWallClockInstant(pair.end, timezone)
    if (!start || !end) continue
    const ms = end.getTime() - start.getTime()
    if (Number.isFinite(ms) && ms > 0) totalMs += ms
  }
  return Math.round(totalMs / 60000)
}

/**
 * Worked minutes for a span, classified with the same NZ break rule as the
 * payslip (`classifyBreakMinutes`) — rest breaks are paid, meal/surplus unpaid.
 */
export function workedMinutesFromSpan(spanMinutes: number, breaksMinutes: number): number {
  const total = Math.max(0, spanMinutes)
  const breaks = Math.min(Math.max(0, breaksMinutes || 0), total)
  const { unpaidMinutes } = classifyBreakMinutes(breaks, total)
  return Math.round(Math.max(0, total - unpaidMinutes))
}

// ── Clerk matching + vendor identity ───────────────────────────────────

/** Trim + uppercase, the same rule as the live-staff clerk-sales matcher. */
export function normaliseClerkCode(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  const textValue = String(value).trim().toUpperCase()
  return textValue || null
}

const EMPTY_GUID_RE = /^0{8}-0{4}-0{4}-0{4}-0{12}$/

/**
 * Lowercased `ClockingGUID` when present, non-empty and not the all-zero GUID;
 * null otherwise. This is the only identity that is safe to compare across
 * Touch and committed/local databases (#445) — vendor `ID` values do not.
 */
export function nonEmptyClockingGuid(
  row: Pick<SwiftPosTimeClockRow, 'clockingGuid'>,
): string | null {
  const guid = typeof row.clockingGuid === 'string' ? row.clockingGuid.trim().toLowerCase() : ''
  if (guid && !EMPTY_GUID_RE.test(guid)) return guid
  return null
}

/**
 * Stable import key: `ClockingGUID` (lowercased) when present and non-empty,
 * else the vendor `ID` when absent. Null when neither exists.
 */
export function clockingKey(
  row: Pick<SwiftPosTimeClockRow, 'clockingGuid' | 'id'>,
): string | null {
  const guid = nonEmptyClockingGuid(row)
  if (guid) return guid
  const id = typeof row.id === 'string' ? row.id.trim() : ''
  return id || null
}

export interface SwiftPosClockStaffRef {
  id: string
  firstName: string
  lastName: string
  swiftPosId: string | null
}

export type ClerkMatchResult =
  | { status: 'MATCHED'; staff: SwiftPosClockStaffRef }
  | { status: 'AMBIGUOUS'; candidates: SwiftPosClockStaffRef[] }
  | { status: 'UNMATCHED' }
  | { status: 'NO_CLERK' }

export function buildStaffClerkIndex(
  staff: readonly SwiftPosClockStaffRef[],
): Map<string, SwiftPosClockStaffRef[]> {
  const index = new Map<string, SwiftPosClockStaffRef[]>()
  for (const person of staff) {
    const code = normaliseClerkCode(person.swiftPosId)
    if (!code) continue
    const list = index.get(code) ?? []
    list.push(person)
    index.set(code, list)
  }
  return index
}

export function matchClerkCode(
  index: Map<string, SwiftPosClockStaffRef[]>,
  clerk: string | null | undefined,
): ClerkMatchResult {
  const code = normaliseClerkCode(clerk)
  if (!code) return { status: 'NO_CLERK' }
  const matches = index.get(code) ?? []
  if (matches.length === 0) return { status: 'UNMATCHED' }
  if (matches.length > 1) return { status: 'AMBIGUOUS', candidates: matches }
  return { status: 'MATCHED', staff: matches[0] }
}

export function staffDisplayName(person: Pick<SwiftPosClockStaffRef, 'firstName' | 'lastName'>): string {
  return `${person.firstName} ${person.lastName}`.trim()
}

// ── Classification (live view + committed import candidates) ───────────

export type SwiftPosLiveBreakState = 'WORKING' | 'ON_BREAK' | 'UNKNOWN'

export interface SwiftPosLiveClock {
  id: string | null
  clockingGuid: string | null
  source: 'live' | 'snapshot'
  clerk: string
  clerkName: string | null
  staffId: string
  staffName: string
  /** ISO instant of clock-on (venue wall clock resolved to UTC). */
  clockOn: string
  /** Venue-local HH:mm. */
  clockOnLocal: string
  elapsedMinutes: number
  breakState: SwiftPosLiveBreakState
  breakSinceLocal: string | null
  /** Completed break minutes from the vendor break pairs (#419, additive). */
  breaksMinutes: number
  /** Vendor pay rate when supplied (#419, additive; fallback only). */
  payRate: number | null
  location: string | null
  locationName: string | null
  role: string | null
  roleId: string | null
}

export type SwiftPosUnmatchedSource = 'live' | 'committed' | 'finished'

export interface SwiftPosUnmatchedClerk {
  clerk: string
  clerkName: string | null
  sources: SwiftPosUnmatchedSource[]
  reason: 'UNMATCHED' | 'AMBIGUOUS' | 'MISSING_CLERK'
  /** Number of staff carrying the same `swiftPosId` when AMBIGUOUS. */
  candidateCount: number
}

/**
 * A Touch clock that was clocked out at the POS but is not yet committed to
 * the main database (#445). Display-only: never imported into HOSPO.
 */
export interface SwiftPosFinishedClock {
  /** Touch `ID` (display only — never compared with committed/local ids). */
  id: string | null
  clockingGuid: string | null
  source: 'live' | 'snapshot'
  clerk: string
  clerkName: string | null
  staffId: string
  staffName: string
  /** ISO instant of clock-on (venue wall clock resolved to UTC). */
  clockOn: string
  /** ISO instant of clock-off (venue wall clock resolved to UTC). */
  clockOff: string
  clockOnLocal: string
  clockOffLocal: string
  breaksMinutes: number
  /** Paid minutes for the closed span, same NZ break rule as the payslip. */
  workedMinutes: number
  location: string | null
  locationName: string | null
  role: string | null
  roleId: string | null
  /** Vendor pay rate when supplied (additive; live-staff fallback only, #627). */
  payRate?: number | null
  /** No usable ClockingGUID — dedupe used clerk + clockOn; may duplicate. */
  noGuid: boolean
}

export interface SwiftPosCommittedClockCandidate {
  swiftPosClockId: string
  clockingGuid: string | null
  vendorId: string | null
  clerk: string
  clerkName: string | null
  staffId: string
  staffName: string
  clockIn: Date
  clockOut: Date | null
  breaksMinutes: number
  note: string | null
  /** Vendor location snapshot from the clock row (#483). */
  location?: string | null
  locationName?: string | null
  /** Vendor role/rate for the completed live-staff row (#627, additive). */
  role?: string | null
  payRate?: number | null
}

/** A matched committed row still open at the POS — waits for ClockOff before import. */
export interface SwiftPosPendingImportRow {
  swiftPosClockId: string
  clerk: string
  clerkName: string | null
  staffName: string
  clockIn: string
  /** Additive (#419): matched-open fields for the LIVE_STAFF widget. */
  staffId: string
  role: string | null
  /** Vendor timeclock `location` string (Location_Number or name, #443). */
  location?: string | null
  locationName: string | null
  clockOnLocal: string
  breaksMinutes: number
  breakState: 'WORKING' | 'ON_BREAK'
  breakSinceLocal: string | null
  payRate?: number | null
}

export type SwiftPosInvalidCommittedReason =
  | 'MISSING_ID'
  | 'MISSING_CLERK'
  | 'MISSING_CLOCK_ON'
  | 'INVALID_CLOCK_OFF'

export interface SwiftPosInvalidCommittedRow {
  swiftPosClockId: string | null
  clerk: string | null
  clerkName: string | null
  reason: SwiftPosInvalidCommittedReason
}

export interface SwiftPosTimeClockClassification {
  live: SwiftPosLiveClock[]
  /** Closed committed rows ready to import. */
  committed: SwiftPosCommittedClockCandidate[]
  /** Matched committed rows with no ClockOff yet — reported, not imported. */
  pendingCommitted: SwiftPosPendingImportRow[]
  /** Closed Touch rows awaiting commit — read-only, never imported (#445). */
  finished: SwiftPosFinishedClock[]
  /** False when the vendor build did not report `finished` (#445). */
  finishedSupported: boolean
  unmatchedClerks: SwiftPosUnmatchedClerk[]
  invalidCommitted: SwiftPosInvalidCommittedRow[]
  duplicatesDropped: number
  rowsOutsideRange: number
  /** Shared-family rows belonging to OTHER / AMBIGUOUS locations — skipped (#483). */
  outOfLocation: SwiftPosLocationSkipSummary
  /** Shared-family rows with UNMAPPED / NO_LOCATION — skipped, never imported (#483). */
  unmappedLocation: SwiftPosLocationSkipSummary
}

function openBreakSince(
  pairs: readonly SwiftPosTimeClockBreakPair[],
  timezone: string,
  now: Date,
): Date | null {
  let latest: Date | null = null
  for (const pair of pairs) {
    if (!pair.start) continue
    const start = parseWallClockInstant(pair.start, timezone)
    if (!start || start.getTime() > now.getTime()) continue
    const end = pair.end ? parseWallClockInstant(pair.end, timezone) : null
    if (!pair.end || !end || end.getTime() > now.getTime()) {
      if (!latest || start.getTime() > latest.getTime()) latest = start
    }
  }
  return latest
}

export interface ClassifyTimeClockArgs {
  report: SwiftPosTimeClockReport
  staff: readonly SwiftPosClockStaffRef[]
  timezone: string
  /** Inclusive venue-local YYYY-MM-DD range (committed rows only). */
  from: string
  to: string
  now: Date
  /** Ignored clerk codes (#444) — never listed as unmatched clerks. */
  ignoredClerkIds?: Iterable<string>
  /**
   * Shared-family location ownership (#483). Omitted or SINGLE mode = today's
   * behaviour (every row OWN); SHARED mode filters rows BEFORE clerk matching.
   */
  locationScope?: SwiftPosLocationScopeContext | null
}

function locationSampleClockOn(raw: string | null | undefined, timezone: string): string | null {
  const textValue = typeof raw === 'string' ? raw.trim() : ''
  if (!textValue) return null
  const parsed = parseWallClockInstant(textValue, timezone)
  return parsed ? formatVenueHm(parsed, timezone) : textValue
}

interface LocationSkipEntry {
  location: string | null
  locationName: string | null
  verdict: SwiftPosLocationSkipVerdict
  venueId: string | null
  venueName: string | null
  venueNames: string[]
  sample: SwiftPosLocationSkipSample
}

function createLocationSkipCollector() {
  const groups = new Map<string, SwiftPosLocationSkipGroup>()
  let count = 0
  return {
    add(entry: LocationSkipEntry) {
      count += 1
      const locationKey = entry.location
        ? numericLocationKey(entry.location)
        : entry.locationName
          ? `NAME:${entry.locationName.toUpperCase()}`
          : ''
      const groupKey = `${entry.verdict}|${locationKey}|${entry.venueId ?? ''}|${entry.venueNames.join('&')}`
      const existing = groups.get(groupKey)
      if (!existing) {
        groups.set(groupKey, {
          location: entry.location,
          locationName: entry.locationName,
          verdict: entry.verdict,
          venueId: entry.venueId,
          venueName: entry.venueName,
          venueNames: entry.venueNames,
          count: 1,
          samples: [entry.sample],
        })
        return
      }
      existing.count += 1
      if (!existing.location && entry.location) existing.location = entry.location
      if (!existing.locationName && entry.locationName) existing.locationName = entry.locationName
      if (existing.samples.length < SWIFTPOS_LOCATION_SAMPLE_LIMIT) {
        existing.samples.push(entry.sample)
      }
    },
    summary(): SwiftPosLocationSkipSummary {
      const list = [...groups.values()].sort(
        (a, b) =>
          b.count - a.count ||
          (a.location ?? '').localeCompare(b.location ?? '') ||
          a.verdict.localeCompare(b.verdict),
      )
      return { count, groups: list }
    },
  }
}

/**
 * Match live + committed + finished rows to HOSPO staff, resolve wall-clock
 * times, filter committed rows to the chosen venue-local date range, and
 * collect unmatched / ambiguous clerks plus invalid committed rows.
 *
 * Live open clocks are NOT date-clipped (an overnight open shift from
 * yesterday still shows on shift now). Finished Touch rows (#445) use the
 * overlap rule — included when clock-on OR clock-off falls in the range —
 * and are deduped against committed rows by ClockingGUID (or clerk + clockOn
 * when the Touch row has no GUID). Local `TimeClock.swiftPosClockId` dedupe is
 * applied by the server after its local lookup via `filterFinishedAgainstLocal`.
 *
 * Shared SwiftPOS families (#483): when `locationScope` is in SHARED mode every
 * live/committed/finished row is classified by its vendor location BEFORE
 * clerk matching and before unmatched-clerk recording. Rows belonging to
 * another venue (`OTHER`/`AMBIGUOUS` → `outOfLocation`) or no claimed venue
 * (`UNMAPPED`/`NO_LOCATION` → `unmappedLocation`) are skipped and reported,
 * never imported and never listed as unmatched clerks.
 */
export function classifyTimeClockReport(args: ClassifyTimeClockArgs): SwiftPosTimeClockClassification {
  const { report, staff, timezone, from, to, now } = args
  const index = buildStaffClerkIndex(staff)
  const unmatched = new Map<string, SwiftPosUnmatchedClerk>()
  const ignoredKeys = new Set<string>()
  for (const id of args.ignoredClerkIds ?? []) {
    const key = normaliseClerkCode(String(id ?? ''))
    if (key) ignoredKeys.add(key)
  }

  const locationScope = args.locationScope ?? null
  const outOfLocationCollector = createLocationSkipCollector()
  const unmappedLocationCollector = createLocationSkipCollector()
  const recordSkippedRow = (
    row: SwiftPosTimeClockRow,
    source: SwiftPosLocationSkipSource,
    verdict: SwiftPosLocationSkipVerdict,
  ) => {
    const location = row.location?.trim() || null
    const locationName = row.locationName?.trim() || null
    const key = location ? numericLocationKey(location) : ''
    let venueId: string | null = null
    let venueName: string | null = null
    let venueNames: string[] = []
    if (verdict === 'OTHER' && key && locationScope) {
      const owner = locationScope.ownership.byLocation.get(key)
      venueId = owner?.venueId ?? null
      venueName = owner?.venueName ?? null
    } else if (verdict === 'AMBIGUOUS' && key && locationScope) {
      const conflict = locationScope.ownership.conflicts.find((entry) => entry.locationKey === key)
      venueNames = conflict ? [...conflict.venueNames] : []
    }
    const sample: SwiftPosLocationSkipSample = {
      clerk: row.clerk?.trim() || null,
      clerkName: row.clerkName,
      clockOn: locationSampleClockOn(row.clockOn, timezone),
      source,
    }
    const target =
      verdict === 'OTHER' || verdict === 'AMBIGUOUS'
        ? outOfLocationCollector
        : unmappedLocationCollector
    target.add({ location, locationName, verdict, venueId, venueName, venueNames, sample })
  }
  const filterByLocation = (
    rows: readonly SwiftPosTimeClockRow[],
    source: SwiftPosLocationSkipSource,
  ): SwiftPosTimeClockRow[] => {
    if (!locationScope || locationScope.mode === 'SINGLE') return [...rows]
    const kept: SwiftPosTimeClockRow[] = []
    for (const row of rows) {
      const verdict = resolveScopedClockLocation(row, locationScope)
      if (verdict === 'OWN') {
        kept.push(row)
        continue
      }
      recordSkippedRow(row, source, verdict)
    }
    return kept
  }
  const liveSourceRows = filterByLocation(report.live, 'live')
  const committedSourceRows = filterByLocation(report.committed, 'committed')
  const finishedSourceRows = filterByLocation(report.finished, 'finished')

  const recordUnmatched = (
    row: SwiftPosTimeClockRow,
    kind: SwiftPosUnmatchedSource,
    match: ClerkMatchResult,
  ) => {
    const code = normaliseClerkCode(row.clerk)
    if (!code) return
    if (ignoredKeys.has(code)) return
    if (match.status !== 'UNMATCHED' && match.status !== 'AMBIGUOUS') return
    const existing = unmatched.get(code)
    const reason: 'UNMATCHED' | 'AMBIGUOUS' = match.status === 'AMBIGUOUS' ? 'AMBIGUOUS' : 'UNMATCHED'
    const candidateCount = match.status === 'AMBIGUOUS' ? match.candidates.length : 0
    if (!existing) {
      unmatched.set(code, {
        clerk: row.clerk?.trim() || code,
        clerkName: row.clerkName,
        sources: [kind],
        reason,
        candidateCount,
      })
      return
    }
    if (!existing.sources.includes(kind)) existing.sources.push(kind)
    if (!existing.clerkName && row.clerkName) existing.clerkName = row.clerkName
    if (reason === 'AMBIGUOUS') {
      existing.reason = 'AMBIGUOUS'
      existing.candidateCount = Math.max(existing.candidateCount, candidateCount)
    }
  }

  const recordMissingClerk = (row: SwiftPosTimeClockRow, kind: SwiftPosUnmatchedSource) => {
    const identity =
      row.id ?? row.clockingGuid ?? row.clockOn ?? row.clerkName ?? String(unmatched.size)
    const key = `${kind}:missing:${identity}`
    if (unmatched.has(key)) return
    unmatched.set(key, {
      clerk: '',
      clerkName: row.clerkName,
      sources: [kind],
      reason: 'MISSING_CLERK',
      candidateCount: 0,
    })
  }

  // Live open clocks (Touch / snapshot): read-only, no date clip.
  const live: SwiftPosLiveClock[] = []
  for (const row of liveSourceRows) {
    if (row.clockOff) continue // tolerate a closed row leaking into `live`
    const match = matchClerkCode(index, row.clerk)
    if (match.status !== 'MATCHED') {
      if (match.status === 'NO_CLERK') recordMissingClerk(row, 'live')
      else recordUnmatched(row, 'live', match)
      continue
    }
    const clockOn = parseWallClockInstant(row.clockOn, timezone)
    if (!clockOn) continue
    const breakSince = openBreakSince(row.breaks, timezone, now)
    const elapsedMinutes = Math.max(0, Math.round((now.getTime() - clockOn.getTime()) / 60000))
    live.push({
      id: row.id,
      clockingGuid: row.clockingGuid,
      source: row.source === 'snapshot' ? 'snapshot' : 'live',
      clerk: row.clerk?.trim() || '',
      clerkName: row.clerkName,
      staffId: match.staff.id,
      staffName: staffDisplayName(match.staff),
      clockOn: clockOn.toISOString(),
      clockOnLocal: formatVenueHm(clockOn, timezone),
      elapsedMinutes,
      breakState: breakSince ? 'ON_BREAK' : 'WORKING',
      breakSinceLocal: breakSince ? formatVenueHm(breakSince, timezone) : null,
      breaksMinutes: breakMinutesFromPairs(row.breaks, timezone),
      payRate: row.payRate,
      location: row.location,
      locationName: row.locationName,
      role: row.role,
      roleId: row.roleId,
    })
  }
  live.sort((a, b) => a.clockOn.localeCompare(b.clockOn))

  // Committed rows: dedupe by vendor identity first (prefer a closed row).
  const committedByKey = new Map<string, SwiftPosTimeClockRow>()
  let duplicatesDropped = 0
  for (const row of committedSourceRows) {
    const key = clockingKey(row)
    if (!key) continue
    const existing = committedByKey.get(key)
    if (!existing) {
      committedByKey.set(key, row)
      continue
    }
    duplicatesDropped += 1
    if (!existing.clockOff && row.clockOff) committedByKey.set(key, row)
  }

  const committed: SwiftPosCommittedClockCandidate[] = []
  const pendingCommitted: SwiftPosPendingImportRow[] = []
  const invalidCommitted: SwiftPosInvalidCommittedRow[] = []
  let rowsOutsideRange = 0

  // Preserve the original report order for the deduped rows.
  for (const row of committedSourceRows) {
    const key = clockingKey(row)
    if (!key) {
      invalidCommitted.push({
        swiftPosClockId: null,
        clerk: row.clerk,
        clerkName: row.clerkName,
        reason: 'MISSING_ID',
      })
      continue
    }
    if (committedByKey.get(key) !== row) continue

    if (!row.clerk?.trim()) {
      invalidCommitted.push({
        swiftPosClockId: key,
        clerk: null,
        clerkName: row.clerkName,
        reason: 'MISSING_CLERK',
      })
      continue
    }

    const clockIn = parseWallClockInstant(row.clockOn, timezone)
    if (!clockIn) {
      invalidCommitted.push({
        swiftPosClockId: key,
        clerk: row.clerk,
        clerkName: row.clerkName,
        reason: 'MISSING_CLOCK_ON',
      })
      continue
    }

    const dayKey = venueDayKey(clockIn, timezone)
    if (dayKey < from || dayKey > to) {
      rowsOutsideRange += 1
      continue
    }

    const match = matchClerkCode(index, row.clerk)
    if (match.status !== 'MATCHED') {
      recordUnmatched(row, 'committed', match)
      continue
    }

    let clockOut: Date | null = null
    if (row.clockOff) {
      clockOut = parseWallClockInstant(row.clockOff, timezone)
      if (!clockOut) {
        invalidCommitted.push({
          swiftPosClockId: key,
          clerk: row.clerk,
          clerkName: row.clerkName,
          reason: 'INVALID_CLOCK_OFF',
        })
        continue
      }
    }

    // A still-open committed row must NOT import as an active HOSPO session
    // (that would block the worker clock-in and look "clocked in" on costs).
    // The live ON SHIFT NOW strip covers open clocks; import waits for ClockOff.
    if (!clockOut) {
      const breakSince = openBreakSince(row.breaks, timezone, now)
      pendingCommitted.push({
        swiftPosClockId: key,
        clerk: row.clerk.trim(),
        clerkName: row.clerkName,
        staffName: staffDisplayName(match.staff),
        clockIn: clockIn.toISOString(),
        staffId: match.staff.id,
        role: row.role,
        location: row.location,
        locationName: row.locationName,
        clockOnLocal: formatVenueHm(clockIn, timezone),
        breaksMinutes: breakMinutesFromPairs(row.breaks, timezone),
        breakState: breakSince ? 'ON_BREAK' : 'WORKING',
        breakSinceLocal: breakSince ? formatVenueHm(breakSince, timezone) : null,
        payRate: row.payRate,
      })
      continue
    }

    const breaksMinutes = breakMinutesFromPairs(row.breaks, timezone)
    committed.push({
      swiftPosClockId: key,
      clockingGuid: row.clockingGuid?.trim() || null,
      vendorId: row.id,
      clerk: row.clerk.trim(),
      clerkName: row.clerkName,
      staffId: match.staff.id,
      staffName: staffDisplayName(match.staff),
      clockIn,
      clockOut,
      breaksMinutes,
      note: row.shiftNotes?.trim() || null,
      location: row.location?.trim() || null,
      locationName: row.locationName?.trim() || null,
      role: row.role?.trim() || null,
      payRate: row.payRate,
    })
  }

  // Finished Touch clocks (#445): closed at the POS but not yet committed.
  // Dedupe against committed rows by ClockingGUID (all committed rows,
  // including pending/invalid). A row with no usable GUID falls back to
  // normalised clerk + clock-on wall-clock equality and is flagged `noGuid`.
  // Never compare Touch `id` with committed ids — they come from different
  // databases.
  const committedGuids = new Set<string>()
  const committedClerkStamps = new Set<string>()
  for (const row of committedSourceRows) {
    const guid = nonEmptyClockingGuid(row)
    if (guid) committedGuids.add(guid)
    const clerkCode = normaliseClerkCode(row.clerk)
    if (clerkCode) {
      const clockIn = parseWallClockInstant(row.clockOn, timezone)
      if (clockIn) committedClerkStamps.add(`${clerkCode}|${clockIn.getTime()}`)
    }
  }

  const finished: SwiftPosFinishedClock[] = []
  const seenFinishedGuids = new Set<string>()
  const seenFinishedStamps = new Set<string>()
  for (const row of finishedSourceRows) {
    if (!row.clockOff) continue // finished rows are closed by definition
    const clockOn = parseWallClockInstant(row.clockOn, timezone)
    const clockOff = parseWallClockInstant(row.clockOff, timezone)
    if (!clockOn || !clockOff) continue
    const onDay = venueDayKey(clockOn, timezone)
    const offDay = venueDayKey(clockOff, timezone)
    // Overlap rule: include when either endpoint's venue-local day falls in
    // the selected range, so overnight shifts (in yesterday, out today) show.
    if (onDay > to || offDay < from) continue

    const guid = nonEmptyClockingGuid(row)
    const clerkCode = normaliseClerkCode(row.clerk)
    const stampKey = clerkCode ? `${clerkCode}|${clockOn.getTime()}` : null
    if (guid) {
      if (committedGuids.has(guid) || seenFinishedGuids.has(guid)) continue
      seenFinishedGuids.add(guid)
    } else if (stampKey) {
      if (committedClerkStamps.has(stampKey) || seenFinishedStamps.has(stampKey)) continue
      seenFinishedStamps.add(stampKey)
    }

    const match = matchClerkCode(index, row.clerk)
    if (match.status !== 'MATCHED') {
      if (match.status === 'NO_CLERK') recordMissingClerk(row, 'finished')
      else recordUnmatched(row, 'finished', match)
      continue
    }

    const breaksMinutes = breakMinutesFromPairs(row.breaks, timezone)
    const spanMinutes = Math.max(0, Math.round((clockOff.getTime() - clockOn.getTime()) / 60000))
    finished.push({
      id: row.id,
      clockingGuid: row.clockingGuid,
      source: row.source === 'snapshot' ? 'snapshot' : 'live',
      clerk: row.clerk?.trim() || '',
      clerkName: row.clerkName,
      staffId: match.staff.id,
      staffName: staffDisplayName(match.staff),
      clockOn: clockOn.toISOString(),
      clockOff: clockOff.toISOString(),
      clockOnLocal: formatVenueHm(clockOn, timezone),
      clockOffLocal: formatVenueHm(clockOff, timezone),
      breaksMinutes,
      workedMinutes: workedMinutesFromSpan(spanMinutes, breaksMinutes),
      location: row.location,
      locationName: row.locationName,
      role: row.role,
      roleId: row.roleId,
      payRate: row.payRate,
      noGuid: !guid,
    })
  }
  finished.sort(
    (a, b) =>
      b.clockOff.localeCompare(a.clockOff) ||
      b.clockOn.localeCompare(a.clockOn) ||
      a.staffName.localeCompare(b.staffName),
  )

  const unmatchedClerks = [...unmatched.values()].sort((a, b) => a.clerk.localeCompare(b.clerk))

  return {
    live,
    committed,
    pendingCommitted,
    finished,
    finishedSupported: report.finishedSupported,
    unmatchedClerks,
    invalidCommitted,
    duplicatesDropped,
    rowsOutsideRange,
    outOfLocation: outOfLocationCollector.summary(),
    unmappedLocation: unmappedLocationCollector.summary(),
  }
}

/** Lowercased GUID lookup keys for finished rows (never Touch `id`). */
export function finishedClockingKeys(
  rows: readonly Pick<SwiftPosFinishedClock, 'clockingGuid'>[],
): string[] {
  const keys = new Set<string>()
  for (const row of rows) {
    const guid = nonEmptyClockingGuid(row)
    if (guid) keys.add(guid)
  }
  return [...keys]
}

/**
 * Drop finished Touch rows that are already imported locally (an existing
 * local `TimeClock.swiftPosClockId`). Only a real ClockingGUID can match —
 * Touch `id` and local/committed ids come from different databases (#445).
 */
export function filterFinishedAgainstLocal(
  finished: readonly SwiftPosFinishedClock[],
  localClockKeys: Iterable<string>,
): SwiftPosFinishedClock[] {
  const keys = new Set<string>()
  for (const key of localClockKeys) {
    const value = typeof key === 'string' ? key.trim().toLowerCase() : ''
    if (value) keys.add(value)
  }
  if (keys.size === 0) return [...finished]
  return finished.filter((row) => {
    const guid = nonEmptyClockingGuid(row)
    if (!guid) return true
    return !keys.has(guid)
  })
}

// ── Idempotent import planner ──────────────────────────────────────────

export type SwiftPosTimeClockApproval = 'PENDING' | 'APPROVED' | 'REJECTED'

export interface ExistingTimeClockImportRow {
  id: string
  swiftPosClockId: string | null
  approvalStatus: string
  deletedAt: Date | null
  clockOut: Date | null
  breaksMinutes: number
  note: string | null
  isActive: boolean
  /** A manager edit exists (TimeClockEdit row) — never overwrite it on re-sync. */
  edited?: boolean
}

export type SwiftPosImportSkipReason = 'APPROVED' | 'REJECTED' | 'DELETED' | 'EDITED' | 'INVALID'

export interface SwiftPosImportSkippedRow {
  swiftPosClockId: string | null
  clerk: string | null
  clerkName: string | null
  staffName: string | null
  reason: SwiftPosImportSkipReason
}

export interface SwiftPosTimeClockImportUpdate {
  existingId: string
  swiftPosClockId: string
  data: {
    clockOut: Date | null
    isActive: boolean
    breaksMinutes: number
    note: string | null
  }
}

export interface SwiftPosTimeClockImportPlan {
  creates: SwiftPosCommittedClockCandidate[]
  updates: SwiftPosTimeClockImportUpdate[]
  unchanged: number
  skipped: SwiftPosImportSkippedRow[]
}

/**
 * Decide what an idempotent re-sync writes:
 * - new key → create (`source: SWIFTPOS`, `approvalStatus: PENDING`)
 * - existing PENDING → update clockOut / breaks / note (isActive follows
 *   clockOut) in place only when something changed
 * - existing APPROVED / REJECTED / soft-deleted / manager-edited → skip and
 *   report, never overwrite silently.
 */
export function planTimeClockImport(
  candidates: readonly SwiftPosCommittedClockCandidate[],
  existingRows: readonly ExistingTimeClockImportRow[],
): SwiftPosTimeClockImportPlan {
  const existingByKey = new Map<string, ExistingTimeClockImportRow>()
  for (const row of existingRows) {
    const key = row.swiftPosClockId?.trim()
    if (key && !existingByKey.has(key)) existingByKey.set(key, row)
  }

  const creates: SwiftPosCommittedClockCandidate[] = []
  const updates: SwiftPosTimeClockImportUpdate[] = []
  const skipped: SwiftPosImportSkippedRow[] = []
  let unchanged = 0
  const seen = new Set<string>()

  for (const candidate of candidates) {
    if (seen.has(candidate.swiftPosClockId)) continue
    seen.add(candidate.swiftPosClockId)

    const existing = existingByKey.get(candidate.swiftPosClockId)
    if (!existing) {
      creates.push(candidate)
      continue
    }
    if (existing.deletedAt) {
      skipped.push({
        swiftPosClockId: candidate.swiftPosClockId,
        clerk: candidate.clerk,
        clerkName: candidate.clerkName,
        staffName: candidate.staffName,
        reason: 'DELETED',
      })
      continue
    }
    if (existing.approvalStatus === 'APPROVED' || existing.approvalStatus === 'REJECTED') {
      skipped.push({
        swiftPosClockId: candidate.swiftPosClockId,
        clerk: candidate.clerk,
        clerkName: candidate.clerkName,
        staffName: candidate.staffName,
        reason: existing.approvalStatus,
      })
      continue
    }
    if (existing.edited) {
      skipped.push({
        swiftPosClockId: candidate.swiftPosClockId,
        clerk: candidate.clerk,
        clerkName: candidate.clerkName,
        staffName: candidate.staffName,
        reason: 'EDITED',
      })
      continue
    }
    const next = {
      clockOut: candidate.clockOut,
      isActive: candidate.clockOut === null,
      breaksMinutes: candidate.breaksMinutes,
      note: candidate.note,
    }
    const same =
      (existing.clockOut?.getTime() ?? null) === (next.clockOut?.getTime() ?? null) &&
      existing.breaksMinutes === next.breaksMinutes &&
      (existing.note ?? null) === next.note &&
      existing.isActive === next.isActive
    if (same) {
      unchanged += 1
      continue
    }
    updates.push({
      existingId: existing.id,
      swiftPosClockId: candidate.swiftPosClockId,
      data: next,
    })
  }

  return { creates, updates, unchanged, skipped }
}

// ── Route query validation + response shape ────────────────────────────

export type TimeClockRangeResult =
  | { ok: true; from: string; to: string }
  | { ok: false; error: string }

const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/
/** Inclusive day-range cap for one SwiftDOSnet time-clock read. */
export const SWIFTPOS_TIMECLOCK_MAX_RANGE_DAYS = 366

function isValidDateKey(value: string): boolean {
  const match = DATE_KEY_RE.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const check = new Date(Date.UTC(year, month - 1, day))
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  )
}

/** Validate `from`/`to` (`YYYY-MM-DD`, inclusive, blank = fallbackDay). */
export function validateTimeClockRange(
  fromRaw: string | null | undefined,
  toRaw: string | null | undefined,
  fallbackDay: string,
): TimeClockRangeResult {
  const from = typeof fromRaw === 'string' && fromRaw.trim() ? fromRaw.trim() : fallbackDay
  const to = typeof toRaw === 'string' && toRaw.trim() ? toRaw.trim() : fallbackDay
  if (!isValidDateKey(from) || !isValidDateKey(to)) {
    return { ok: false, error: 'FROM AND TO MUST BE YYYY-MM-DD DATES' }
  }
  if (from > to) return { ok: false, error: 'FROM MUST NOT BE AFTER TO' }
  const fromMs = Date.parse(`${from}T00:00:00.000Z`)
  const toMs = Date.parse(`${to}T00:00:00.000Z`)
  const inclusiveDays = Math.round((toMs - fromMs) / 86_400_000) + 1
  if (inclusiveDays > SWIFTPOS_TIMECLOCK_MAX_RANGE_DAYS) {
    return {
      ok: false,
      error: `DATE RANGE TOO WIDE — MAX ${SWIFTPOS_TIMECLOCK_MAX_RANGE_DAYS} DAYS`,
    }
  }
  return { ok: true, from, to }
}

/** Legacy misattribution report (#483): a clock key already owned by another family venue. */
export interface SwiftPosImportedElsewhereRow {
  swiftPosClockId: string
  venueId: string
  venueName: string | null
  clerk: string | null
  clerkName: string | null
  staffName: string | null
}

export interface SwiftPosImportedElsewhereSummary {
  count: number
  rows: SwiftPosImportedElsewhereRow[]
}

export interface SwiftPosTimeClockImportSummary {
  committed: number
  created: number
  updated: number
  unchanged: number
  /** Concurrent-create races (P2002) — another request created the row. */
  raceSkipped: number
  skipped: SwiftPosImportSkippedRow[]
  /** Matched committed rows still awaiting ClockOff at the POS (not imported). */
  pending: SwiftPosPendingImportRow[]
  truncated: boolean
  /** Keys already present on another family venue — not created here (#483). */
  importedElsewhere?: SwiftPosImportedElsewhereSummary
}

export interface SwiftPosTimeClockResponse {
  venueId: string
  venueName: string
  from: string
  to: string
  timezone: string
  fetchedAt: string
  cached: boolean
  touch: { state: SwiftPosTouchState; note: string | null }
  live: SwiftPosLiveClock[]
  liveTruncated: boolean
  /** Closed Touch rows awaiting commit — read-only, never imported (#445). */
  finished: SwiftPosFinishedClock[]
  finishedTruncated: boolean
  /** False when the vendor build does not report `finished` (#445). */
  finishedSupported: boolean
  unmatchedClerks: SwiftPosUnmatchedClerk[]
  /** Shared-family location ownership + warnings (#483, additive). */
  locationScope?: SwiftPosLocationScopeView
  /** Shared-family rows skipped for another venue / ambiguous location (#483). */
  outOfLocation?: SwiftPosLocationSkipSummary
  /** Shared-family rows skipped for an unclaimed / missing location (#483). */
  unmappedLocation?: SwiftPosLocationSkipSummary
  import: SwiftPosTimeClockImportSummary
}
