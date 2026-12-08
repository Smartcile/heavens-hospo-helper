// Pure projection for the admin LIVE parking board (#215).
//
// The board answers three questions per FTP 4-hour type:
//   1. which cars are parked right now (plate, credential, claimed/expires)
//   2. how full the app-side shared slot pool is, and when the next slot frees
//   3. how much unmet demand hit the app today (SLOT_LIMIT, the app soft limit)
//      and the vendor's hard limit (EXHAUSTED)
//
// The 90-minute Scan2Pay path has no type and no claim row, so it is excluded
// by construction: only `FtpClaim` rows with a live type can appear here.
//
// Prisma-free: the server half lives in `parking-live.server.ts`. A type with
// `logPlates` off is counts-only and NEVER carries a plate string.

import { DEFAULT_FOUR_HOUR_MINUTES } from './ftp-settings'
import { activeSlotSessions, claimSlotState, type CapacityClaim } from './parking-capacity'
import { wallClockParts } from './parking'
import { parkingTypeWindowState, type ParkingWindowState } from './parking-window'

/** The "today plus last hour" window the unmet-demand counters use. */
export const LIVE_HIT_LOOKBACK_MINUTES = 60
export const SOFT_LIMIT_STATUS = 'SLOT_LIMIT'
export const HARD_LIMIT_STATUS = 'EXHAUSTED'

/** A claim row trimmed to what the live board needs. */
export interface ParkingLiveClaim extends CapacityClaim {
  id: string
  typeId: string | null
  credentialKind: string
  licensePlate: string | null
  status: string
  validUntil?: string | null
  message?: string | null
}

/** A type row trimmed to what the live board needs. */
export interface ParkingLiveTypeRow {
  id: string
  name: string
  credentialMode?: string | null
  isActive: boolean
  showOnKiosk: boolean
  durationMinutes?: number | null
  slotLimit?: number | null
  logPlates: boolean
  sortOrder?: number | null
  availableFrom?: Date | string | null
  availableUntil?: Date | string | null
}

export interface ParkingLiveCar {
  claimId: string
  /** Null when the type does not log plates — never a plate string. */
  plate: string | null
  credentialKind: string
  claimedAt: string
  expiresAt: string
  /** A fresh PENDING row is still starting with vPermit. */
  starting: boolean
  /** The vendor's own validity label, when it returned one. */
  validUntil: string | null
}

export interface ParkingLiveType {
  id: string
  name: string
  credentialMode: 'MEMBER' | 'PIN'
  isActive: boolean
  showOnKiosk: boolean
  windowState: ParkingWindowState
  durationMinutes: number
  slotLimit: number | null
  logPlates: boolean
  used: number
  remaining: number | null
  full: boolean
  nextFreeAt: string | null
  softHitsToday: number
  hardHitsToday: number
  lastClaimAt: string | null
  lastHardLimitMessage: string | null
  active: ParkingLiveCar[]
}

export interface ParkingLiveTotals {
  types: number
  parked: number
  starting: number
  capacity: number | null
  remaining: number | null
  fullTypes: number
  softHitsToday: number
  hardHitsToday: number
}

export interface ParkingLiveBoard {
  generatedAt: string
  timezone: string
  types: ParkingLiveType[]
  totals: ParkingLiveTotals
}

export interface BuildParkingLiveBoardInput {
  timezone?: string | null
  types: ParkingLiveTypeRow[]
  claims: ParkingLiveClaim[]
  now?: Date
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value)
}

function durationOf(value: number | null | undefined): number {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_FOUR_HOUR_MINUTES
}

/**
 * The instant the venue's current local day began. `@db.Date`-style maths do
 * not help here: `now` is a real instant, so the wall clock is reinterpreted as
 * UTC and the offset is removed. A DST transition inside the day can shift this
 * by the hour, which only widens/narrows a "today" count by an hour.
 */
export function venueStartOfDay(now: Date, timezone: string): Date {
  const parts = wallClockParts(now, timezone)
  const [year, month, day] = parts.date.split('-').map(Number)
  const [hour, minute, second] = parts.time.split(':').map(Number)
  const wallMs = Date.UTC(year, month - 1, day, hour, minute, second)
  const offset = wallMs - now.getTime()
  return new Date(Date.UTC(year, month - 1, day) - offset)
}

/** Midnight, or one hour ago — whichever is earlier, so a 00:30 check keeps 23:30. */
export function liveHitWindowStart(now: Date, timezone: string): Date {
  const lookback = now.getTime() - LIVE_HIT_LOOKBACK_MINUTES * 60_000
  return new Date(Math.min(venueStartOfDay(now, timezone).getTime(), lookback))
}

/**
 * The one claim query's window: the earlier of the longest type duration,
 * midnight and the hit lookback. That covers every parked car, every today
 * limit hit and the last hour across midnight in a single read.
 */
export function liveClaimQuerySince(
  now: Date,
  timezone: string,
  maxDurationMinutes: number | null | undefined,
): Date {
  const rolling = now.getTime() - durationOf(maxDurationMinutes) * 60_000
  return new Date(
    Math.min(
      venueStartOfDay(now, timezone).getTime(),
      rolling,
      liveHitWindowStart(now, timezone).getTime(),
    ),
  )
}

function latestClaimAt(rows: ParkingLiveClaim[]): Date | null {
  let latest: Date | null = null
  for (const row of rows) {
    if (row.status !== 'PENDING' && row.status !== 'CONFIRMED' && row.status !== 'MANUAL_CONFIRMED') {
      continue
    }
    const at = toDate(row.createdAt)
    if (Number.isNaN(at.getTime())) continue
    if (!latest || at > latest) latest = at
  }
  return latest
}

function buildType(
  type: ParkingLiveTypeRow,
  rows: ParkingLiveClaim[],
  dayKey: string,
  hitStart: Date,
  midnight: Date,
  now: Date,
): ParkingLiveType | null {
  const duration = durationOf(type.durationMinutes)
  const state = claimSlotState({
    claims: rows,
    durationMinutes: duration,
    limit: type.slotLimit,
    now,
  })
  const sessions = activeSlotSessions({ claims: rows, durationMinutes: duration, now })
  const hasTodayActivity = rows.some((row) => {
    const at = toDate(row.createdAt)
    return !Number.isNaN(at.getTime()) && at >= midnight
  })
  // A retired type stays while its cars are still parked or anyone touched it
  // today. A car claimed at 23:30 must not vanish from the board at 00:00.
  if (!type.isActive && !hasTodayActivity && sessions.length === 0) return null

  const active = sessions
    .map((session) => ({
      claimId: session.claim.id,
      plate: type.logPlates ? session.claim.licensePlate : null,
      credentialKind: session.claim.credentialKind,
      claimedAt: session.createdAt.toISOString(),
      expiresAt: session.expiresAt.toISOString(),
      starting: session.pending,
      validUntil: session.claim.validUntil ?? null,
    }))
    .sort((a, b) => b.claimedAt.localeCompare(a.claimedAt))

  let softHitsToday = 0
  let hardHitsToday = 0
  let lastHardLimitMessage: string | null = null
  let lastHardAt = 0
  for (const row of rows) {
    const at = toDate(row.createdAt)
    if (Number.isNaN(at.getTime()) || at < hitStart) continue
    if (row.status === SOFT_LIMIT_STATUS) {
      softHitsToday += 1
      continue
    }
    if (row.status === HARD_LIMIT_STATUS) {
      hardHitsToday += 1
      if (at.getTime() >= lastHardAt) {
        lastHardAt = at.getTime()
        lastHardLimitMessage = row.message?.trim() || null
      }
    }
  }

  const lastAt = latestClaimAt(rows)

  return {
    id: type.id,
    name: type.name,
    credentialMode: type.credentialMode === 'PIN' ? 'PIN' : 'MEMBER',
    isActive: type.isActive,
    showOnKiosk: type.showOnKiosk,
    windowState: parkingTypeWindowState(
      {
        availableFrom: type.availableFrom ?? null,
        availableUntil: type.availableUntil ?? null,
      },
      dayKey,
    ),
    durationMinutes: duration,
    slotLimit: state.limit,
    logPlates: type.logPlates,
    used: state.used,
    remaining: state.remaining,
    full: state.full,
    nextFreeAt: state.nextFreeAt?.toISOString() ?? null,
    softHitsToday,
    hardHitsToday,
    lastClaimAt: lastAt?.toISOString() ?? null,
    // A counts-only type never exposes vendor text: it can echo the plate.
    lastHardLimitMessage: type.logPlates ? lastHardLimitMessage : null,
    active,
  }
}

/**
 * Group the claim rows per type and project the live board. No N+1: the caller
 * loads every type and every claim in two queries and this function does one
 * in-memory pass.
 */
export function buildParkingLiveBoard(input: BuildParkingLiveBoardInput): ParkingLiveBoard {
  const now = input.now ?? new Date()
  const timezone = input.timezone || 'Pacific/Auckland'
  const dayKey = wallClockParts(now, timezone).date
  const hitStart = liveHitWindowStart(now, timezone)
  const midnight = venueStartOfDay(now, timezone)

  const claimsByType = new Map<string, ParkingLiveClaim[]>()
  for (const claim of input.claims) {
    if (!claim.typeId) continue
    const list = claimsByType.get(claim.typeId) ?? []
    list.push(claim)
    claimsByType.set(claim.typeId, list)
  }

  const projected: ParkingLiveType[] = []
  for (const type of input.types) {
    const row = buildType(
      type,
      claimsByType.get(type.id) ?? [],
      dayKey,
      hitStart,
      midnight,
      now,
    )
    if (row) projected.push(row)
  }

  const orderOf = new Map(input.types.map((type) => [type.id, type.sortOrder ?? 0]))
  projected.sort((a, b) => {
    if (a.isActive !== b.isActive) return a.isActive ? -1 : 1
    const order = (orderOf.get(a.id) ?? 0) - (orderOf.get(b.id) ?? 0)
    if (order !== 0) return order
    if (a.used !== b.used) return b.used - a.used
    return a.name.localeCompare(b.name)
  })

  const limited = projected.filter((type) => type.slotLimit != null)
  const capacity =
    limited.length === 0
      ? null
      : limited.reduce((sum, type) => sum + (type.slotLimit ?? 0), 0)
  const remaining =
    limited.length === 0
      ? null
      : limited.reduce((sum, type) => sum + (type.remaining ?? 0), 0)

  return {
    generatedAt: now.toISOString(),
    timezone,
    types: projected,
    totals: {
      types: projected.length,
      parked: projected.reduce((sum, type) => sum + type.active.length, 0),
      starting: projected.reduce(
        (sum, type) => sum + type.active.filter((car) => car.starting).length,
        0,
      ),
      capacity,
      remaining,
      fullTypes: projected.filter((type) => type.full).length,
      softHitsToday: projected.reduce((sum, type) => sum + type.softHitsToday, 0),
      hardHitsToday: projected.reduce((sum, type) => sum + type.hardHitsToday, 0),
    },
  }
}

/** Case-insensitive plate / type narrowing for the board toolbar. */
export function filterLiveBoardTypes(
  types: ParkingLiveType[],
  options: { query?: string; typeId?: string | null } = {},
): ParkingLiveType[] {
  const query = (options.query ?? '').trim().toUpperCase()
  return types
    .filter((type) => !options.typeId || type.id === options.typeId)
    .map((type) => ({
      ...type,
      active: query
        ? type.active.filter((car) => (car.plate ?? '').toUpperCase().includes(query))
        : type.active,
    }))
    .filter((type) => !query || type.active.length > 0)
}

/** Bar width; `null` when the type has no app limit. At/over 100% is danger. */
export function liveUsagePercent(used: number, limit: number | null): number | null {
  if (limit == null || limit <= 0) return null
  return Math.min(100, Math.round((used / limit) * 100))
}

/** Venue-local `HH:mm` for a stored instant. */
export function formatLiveClock(
  value: Date | string | null | undefined,
  timezone: string,
): string {
  if (!value) return ''
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return wallClockParts(date, timezone || 'Pacific/Auckland').time.slice(0, 5)
}

/** Venue-local `DD-MM HH:mm`, so a claim made before midnight stays readable. */
export function formatLiveMoment(
  value: Date | string | null | undefined,
  timezone: string,
): string {
  if (!value) return ''
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const parts = wallClockParts(date, timezone || 'Pacific/Auckland')
  return `${parts.date.slice(8, 10)}-${parts.date.slice(5, 7)} ${parts.time.slice(0, 5)}`
}
