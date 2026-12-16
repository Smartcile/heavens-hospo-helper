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

export type CoversVsBookingsResult =
  | { status: 'OK'; view: CoversVsBookingsView }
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
  const date = text(o.date)
  const fetchedAt = text(o.fetchedAt)
  if (!date || !fetchedAt) {
    return { status: 'ERROR', message: 'COVERS RESPONSE WAS INCOMPLETE' }
  }
  const tradingDayRaw = isRecord(o.tradingDay) ? o.tradingDay : {}
  const tradingDay: CoversVsBookingsTradingDay = {
    date: text(tradingDayRaw.date) || date,
    start: text(tradingDayRaw.start) || '06:00',
    label: text(tradingDayRaw.label) || `TRADING DAY ${date}`,
  }
  const appliedLocations = normaliseAppliedLocationIds(o.appliedLocations)
  return {
    status: 'OK',
    view: {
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
    },
  }
}
