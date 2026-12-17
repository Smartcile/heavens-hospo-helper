// Dashboard COVERS vs BOOKINGS brain (#371).
//
// Pure and Prisma-free (client-safe): shared by the dashboard covers route and
// the COVERS widget, exactly like the SwiftPOS sales-summary classifier. Covers
// are a receipt-header fact from SwiftDOSnet's `/api/analytics/covers`; a
// counter or takeaway receipt carries none, so a head-count is never invented
// from receipts, and zero covers stays zero (`spend per cover` becomes null,
// never NaN/0). Walk-ins are the signed difference POS covers − booked pax, so
// POS covers below booked pax (no-shows / counter sales) show as a negative
// number rather than being silently clamped to zero.

import type { CoversRow } from './swiftpos-covers'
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

/** Booking statuses that do NOT count toward booked pax. */
export const BOOKED_PAX_BOOKING_EXCLUDED_STATUSES = ['CANCELLED', 'NO_SHOW'] as const
/**
 * A BEO pushed into bookings (`source: EVENT`) duplicates `Event.guestCount`,
 * so the booking row is excluded from booked pax and the event is counted once.
 */
export const BOOKED_PAX_BOOKING_EXCLUDED_SOURCES = ['EVENT'] as const
/** Only real (confirmed or later) events count — never ENQUIRY/DRAFT/TENTATIVE/CANCELLED. */
export const BOOKED_PAX_EVENT_STATUSES = ['CONFIRMED', 'IN_PROGRESS', 'COMPLETED'] as const

/**
 * Prisma `where` for the booking half of booked pax. Kept here so the route and
 * its tests share one definition of "excluded" (cancelled/no-show, event push).
 */
export function bookedPaxBookingWhere(venueId: string, day: Date) {
  return {
    venueId,
    deletedAt: null,
    date: day,
    status: { notIn: [...BOOKED_PAX_BOOKING_EXCLUDED_STATUSES] },
    source: { notIn: [...BOOKED_PAX_BOOKING_EXCLUDED_SOURCES] },
  }
}

/** Prisma `where` for the event half of booked pax (confirmed/in-progress/completed only). */
export function bookedPaxEventWhere(venueId: string, day: Date) {
  return {
    venueId,
    deletedAt: null,
    eventDate: day,
    status: { in: [...BOOKED_PAX_EVENT_STATUSES] },
  }
}

/** Sum the two aggregate halves defensively; null/NaN contributes 0. */
export function sumBookedPax(
  bookingsPax: number | null | undefined,
  eventsPax: number | null | undefined,
): number {
  const clean = (value: number | null | undefined): number =>
    typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0
  return clean(bookingsPax) + clean(eventsPax)
}

export type CoversPosTotals = Pick<
  CoversRow,
  'adultCovers' | 'childCovers' | 'covers' | 'receipts' | 'coversPerReceipt' | 'gross' | 'avgSpendPerCover'
>

export interface CoversOverviewInput {
  /** Vendor receipt-header totals, or null when no vendor report is available. */
  pos: CoversPosTotals | null
  /** Local booked pax (bookings + confirmed events), or null when unreadable. */
  bookedPax: number | null
  partial?: boolean
  truncated?: boolean
  fetchedAt?: string | null
}

export interface CoversOverview {
  bookedPax: number | null
  posCovers: number | null
  adultCovers: number | null
  childCovers: number | null
  receipts: number | null
  gross: number | null
  coversPerReceipt: number | null
  /** Gross ÷ covers, 2dp — null at zero covers (never divide by zero or invent heads). */
  spendPerCover: number | null
  /** POS covers − booked pax (signed, never clamped); null when either half is missing. */
  walkIns: number | null
  /** POS recorded receipts but zero covers — counter/takeaway only. */
  counterOnly: boolean
  partial: boolean
  truncated: boolean
  complete: boolean
  fetchedAt: string | null
}

function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** Spend per cover rounded to 2dp; null when covers is zero or non-finite. */
export function spendPerCover(gross: number, covers: number): number | null {
  if (!Number.isFinite(gross) || !Number.isFinite(covers) || covers <= 0) return null
  return Math.round((gross / covers) * 100) / 100
}

/** Signed POS covers − booked pax; null when either side is unknown. */
export function walkInDifference(
  posCovers: number | null,
  bookedPax: number | null,
): number | null {
  if (posCovers === null || bookedPax === null) return null
  if (!Number.isFinite(posCovers) || !Number.isFinite(bookedPax)) return null
  return posCovers - bookedPax
}

/** Build the covers-vs-bookings overview from the vendor totals + local booked pax. */
export function buildCoversOverview(input: CoversOverviewInput): CoversOverview {
  const pos = input.pos
  const bookedPax = finiteOrNull(input.bookedPax)
  const posCovers = pos ? finiteOrNull(pos.covers) : null
  const receipts = pos ? finiteOrNull(pos.receipts) : null
  const gross = pos ? finiteOrNull(pos.gross) : null
  const partial = input.partial === true || (pos !== null && bookedPax === null)
  const truncated = input.truncated === true
  const counterOnly = receipts !== null && posCovers !== null && receipts > 0 && posCovers === 0
  const complete = pos !== null && bookedPax !== null && !partial && !truncated
  return {
    bookedPax,
    posCovers,
    adultCovers: pos ? finiteOrNull(pos.adultCovers) : null,
    childCovers: pos ? finiteOrNull(pos.childCovers) : null,
    receipts,
    gross,
    coversPerReceipt: pos ? finiteOrNull(pos.coversPerReceipt) : null,
    spendPerCover: posCovers !== null && gross !== null ? spendPerCover(gross, posCovers) : null,
    walkIns: walkInDifference(posCovers, bookedPax),
    counterOnly,
    partial,
    truncated,
    complete,
    fetchedAt: input.fetchedAt ?? null,
  }
}

export interface CoversVsBookingsTradingDay {
  date: string
  start: string
  label: string
}

export interface CoversVsBookingsView extends Omit<CoversOverview, 'fetchedAt'> {
  venueId: string
  venueName: string
  /** Venue-local trading-day date key (YYYY-MM-DD). */
  date: string
  timezone: string
  tradingDay: CoversVsBookingsTradingDay
  refreshMinutes: number
  /** Original vendor read time (ISO), preserved across cache hits. */
  fetchedAt: string
  cached: boolean
  /** Sorted SwiftPOS Location_Number ids applied by the server (#443); empty = all. */
  appliedLocations?: number[]
}

/** Combined (grand-total) figures across the successful, non-shared venues. */
export interface CoversAllVenuesTotals {
  bookedPax: number | null
  posCovers: number | null
  adultCovers: number | null
  childCovers: number | null
  receipts: number | null
  gross: number | null
  coversPerReceipt: number | null
  spendPerCover: number | null
  walkIns: number | null
  counterOnly: boolean
}

/** One parsed venue row in an ALL VENUES covers response. */
export type CoversAllVenuesRow =
  | { state: 'OK'; sharedFrom: string | null; view: CoversVsBookingsView }
  | AllVenuesErrorRow

/** Raw per-venue OK payload row served inside an ALL VENUES covers response. */
export type CoversVsBookingsVenueOkRow = CoversVsBookingsView & {
  state: 'OK'
  sharedFrom: string | null
}

/** Raw per-venue payload row served inside an ALL VENUES covers response. */
export type CoversVsBookingsVenueRow = CoversVsBookingsVenueOkRow | AllVenuesErrorRow

export interface CoversAllVenuesView {
  generatedAt: string
  refreshMinutes: number
  appliedLocations?: number[]
  venues: CoversAllVenuesRow[]
  totals: CoversAllVenuesTotals
  partial: boolean
  complete: boolean
  truncated: boolean
}

export type CoversVsBookingsResult =
  | { status: 'OK'; view: CoversVsBookingsView }
  | { status: 'ALL_VENUES'; view: CoversAllVenuesView }
  | { status: 'SELECT_VENUE'; message: string }
  | { status: 'NOT_CONFIGURED'; message: string }
  | { status: 'AUTH_FAILED'; message: string; authFailed: boolean }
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

function numOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'string' && value.trim() === '') return null
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : null
}

/** Row metrics shared with the ALL VENUES freshness badge and total note. */
export function coversAllVenuesMetrics(
  rows: readonly CoversAllVenuesRow[],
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

function sumFiniteOrNull(values: readonly (number | null | undefined)[]): number | null {
  if (values.length === 0) return null
  let sum = 0
  for (const value of values) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return null
    sum += value
  }
  return Math.round(sum * 100) / 100
}

const EMPTY_ALL_VENUES_TOTALS: CoversAllVenuesTotals = {
  bookedPax: null,
  posCovers: null,
  adultCovers: null,
  childCovers: null,
  receipts: null,
  gross: null,
  coversPerReceipt: null,
  spendPerCover: null,
  walkIns: null,
  counterOnly: false,
}

/**
 * Combined grand-total figures for the ALL VENUES covers breakdown: sum
 * covers/receipts/gross/booked pax across the contributing venue views and
 * recompute ratios through `buildCoversOverview`. Callers pass only OK,
 * non-shared venue views; walk-ins stay signed and become null when either
 * side is unknown.
 */
export function sumCoversVenueTotals(
  views: readonly CoversVsBookingsView[],
): CoversAllVenuesTotals {
  if (views.length === 0) return { ...EMPTY_ALL_VENUES_TOTALS }
  const bookedPax = sumFiniteOrNull(views.map((view) => view.bookedPax))
  const posCovers = sumFiniteOrNull(views.map((view) => view.posCovers))
  const receipts = sumFiniteOrNull(views.map((view) => view.receipts))
  const gross = sumFiniteOrNull(views.map((view) => view.gross))
  const adultCovers = sumFiniteOrNull(views.map((view) => view.adultCovers ?? 0))
  const childCovers = sumFiniteOrNull(views.map((view) => view.childCovers ?? 0))
  const pos =
    posCovers !== null && receipts !== null && gross !== null
      ? {
          adultCovers: adultCovers ?? 0,
          childCovers: childCovers ?? 0,
          covers: posCovers,
          receipts,
          coversPerReceipt: receipts > 0 ? Math.round((posCovers / receipts) * 100) / 100 : null,
          gross,
          avgSpendPerCover: posCovers > 0 ? Math.round((gross / posCovers) * 100) / 100 : null,
        }
      : null
  const overview = buildCoversOverview({ pos, bookedPax })
  return {
    bookedPax: overview.bookedPax,
    posCovers: overview.posCovers,
    adultCovers: overview.adultCovers,
    childCovers: overview.childCovers,
    receipts: overview.receipts,
    gross: overview.gross,
    coversPerReceipt: overview.coversPerReceipt,
    spendPerCover: overview.spendPerCover,
    walkIns: overview.walkIns,
    counterOnly: overview.counterOnly,
  }
}

function parseAllVenuesCoversTotals(raw: Record<string, unknown>): CoversAllVenuesTotals {
  return {
    bookedPax: numOrNull(raw.bookedPax),
    posCovers: numOrNull(raw.posCovers),
    adultCovers: numOrNull(raw.adultCovers),
    childCovers: numOrNull(raw.childCovers),
    receipts: numOrNull(raw.receipts),
    gross: numOrNull(raw.gross),
    coversPerReceipt: numOrNull(raw.coversPerReceipt),
    spendPerCover: numOrNull(raw.spendPerCover),
    walkIns: numOrNull(raw.walkIns),
    counterOnly: raw.counterOnly === true,
  }
}

function normaliseCoversView(o: Record<string, unknown>): CoversVsBookingsView | null {
  const date = text(o.date)
  const fetchedAt = text(o.fetchedAt)
  if (!date || !fetchedAt) return null
  const tradingDayRaw = isRecord(o.tradingDay) ? o.tradingDay : {}
  const tradingDay: CoversVsBookingsTradingDay = {
    date: text(tradingDayRaw.date) || date,
    start: text(tradingDayRaw.start) || '06:00',
    label: text(tradingDayRaw.label) || `TRADING DAY ${date}`,
  }
  const appliedLocations = normaliseAppliedLocationIds(o.appliedLocations)
  return {
    venueId: text(o.venueId),
    venueName: text(o.venueName),
    date,
    timezone: text(o.timezone) || 'Pacific/Auckland',
    tradingDay,
    refreshMinutes: numOrNull(o.refreshMinutes) ?? 5,
    fetchedAt,
    cached: o.cached === true,
    bookedPax: numOrNull(o.bookedPax),
    posCovers: numOrNull(o.posCovers),
    adultCovers: numOrNull(o.adultCovers),
    childCovers: numOrNull(o.childCovers),
    receipts: numOrNull(o.receipts),
    gross: numOrNull(o.gross),
    coversPerReceipt: numOrNull(o.coversPerReceipt),
    spendPerCover: numOrNull(o.spendPerCover),
    walkIns: numOrNull(o.walkIns),
    counterOnly: o.counterOnly === true,
    partial: o.partial === true,
    truncated: o.truncated === true,
    complete: o.complete === true,
    ...(appliedLocations.length > 0 ? { appliedLocations } : {}),
  }
}

function parseAllVenuesCovers(o: Record<string, unknown>): CoversVsBookingsResult {
  if (!Array.isArray(o.venues)) {
    return { status: 'ERROR', message: 'COVERS RESPONSE WAS INCOMPLETE' }
  }
  const venues: CoversAllVenuesRow[] = []
  for (const entry of o.venues) {
    if (!isRecord(entry)) continue
    const stateText = text(entry.state).toUpperCase()
    const venueId = text(entry.venueId)
    const venueName = text(entry.venueName)
    const sharedFrom = normaliseSharedFrom(entry.sharedFrom)
    if (stateText === 'OK') {
      const view = normaliseCoversView(entry)
      if (!view) {
        venues.push({
          state: 'ERROR',
          venueId,
          venueName,
          sharedFrom,
          error: 'COVERS RESPONSE WAS INCOMPLETE',
        })
        continue
      }
      venues.push({ state: 'OK', sharedFrom, view })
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
  const metrics = coversAllVenuesMetrics(venues)
  const contributing = venues.flatMap((row) =>
    row.state === 'OK' && !row.sharedFrom ? [row.view] : [],
  )
  const totals = isRecord(o.totals)
    ? parseAllVenuesCoversTotals(o.totals)
    : sumCoversVenueTotals(contributing)
  const appliedLocations = normaliseAppliedLocationIds(o.appliedLocations)
  const refreshMinutes =
    numOrNull(o.refreshMinutes) ??
    smallestRefreshMinutes(
      venues.map((row) =>
        row.state === 'OK' ? { refreshMinutes: row.view.refreshMinutes } : { refreshMinutes: null },
      ),
    )
  return {
    status: 'ALL_VENUES',
    view: {
      generatedAt: text(o.generatedAt),
      refreshMinutes,
      ...(appliedLocations.length > 0 ? { appliedLocations } : {}),
      venues,
      totals,
      partial: typeof o.partial === 'boolean' ? o.partial : allVenuesPartial(metrics),
      complete: typeof o.complete === 'boolean' ? o.complete : allVenuesComplete(metrics),
      truncated: typeof o.truncated === 'boolean' ? o.truncated : allVenuesTruncated(metrics),
    },
  }
}

/**
 * Classify a response from `GET /api/admin/dashboard/covers`. Expected vendor
 * states are 200 `{ state }`; 401/403 is NO_ACCESS; a 502/unavailable response
 * is ERROR (never a fake empty report). A malformed 200 OK payload is ERROR.
 */
export function parseCoversResponse(status: number, body: unknown): CoversVsBookingsResult {
  if (status === 401 || status === 403) return { status: 'NO_ACCESS' }
  const o = isRecord(body) ? body : null
  if (!o) {
    return { status: 'ERROR', message: `COULD NOT LOAD COVERS VS BOOKINGS (HTTP ${status})` }
  }
  const state = text(o.state).toUpperCase()
  const message = text(o.error) || text(o.message)
  if (status < 200 || status >= 300) {
    return {
      status: 'ERROR',
      message: message || `COULD NOT LOAD COVERS VS BOOKINGS (HTTP ${status})`,
    }
  }
  if (state === 'ALL_VENUES') return parseAllVenuesCovers(o)
  if (state === 'SELECT_VENUE' || o.needsVenue === true || o.code === 'VENUE_REQUIRED') {
    return {
      status: 'SELECT_VENUE',
      message: message || 'SELECT A VENUE IN THE LEFT PANEL',
    }
  }
  if (state === 'NOT_CONFIGURED') {
    return {
      status: 'NOT_CONFIGURED',
      message:
        message || 'SWIFT POS NOT CONNECTED — SET THE SWIFTDOSNET URL IN SETTINGS → SWIFT POS',
    }
  }
  if (state === 'AUTH_FAILED') {
    return {
      status: 'AUTH_FAILED',
      message: message || 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN',
      authFailed: o.authFailed === true,
    }
  }
  if (state === 'ERROR') {
    return { status: 'ERROR', message: message || 'COULD NOT LOAD COVERS VS BOOKINGS' }
  }
  if (state !== 'OK') {
    return { status: 'ERROR', message: message || 'COULD NOT LOAD COVERS VS BOOKINGS' }
  }
  const view = normaliseCoversView(o)
  if (!view) {
    return { status: 'ERROR', message: 'COVERS RESPONSE WAS INCOMPLETE' }
  }
  return { status: 'OK', view }
}
