// Dashboard SwiftPOS sales-by-location widget brain (#315).
//
// Pure and Prisma-free: the server route shapes the response, this file
// classifies it for the browser and filters location rows client-side. The
// location selection is persisted per staff member in `Staff.dashboardLayout`
// (`settings.swiftposSales.locations`, empty = all).

import {
  sumGroupedSalesRows,
  type SwiftPosGroupedSalesRow,
  type SwiftPosGroupedSalesTotals,
} from './swiftpos-grouped'
import { parseSalesPacePayload, type SalesPacePayload } from './sales-pace'

export type SwiftPosSalesSummaryState =
  | 'OK'
  | 'NOT_CONFIGURED'
  | 'SELECT_VENUE'
  | 'AUTH_FAILED'
  | 'ERROR'

export interface SwiftPosLocationOption {
  id: string
  name: string
}

export interface SwiftPosSalesSummaryTradingDay {
  date: string
  start: string
  label: string
}

export interface SwiftPosSalesSummaryView {
  venueId: string
  venueName: string
  /** Venue-local trading-day date key (YYYY-MM-DD). */
  date: string
  timezone: string
  tradingDay: SwiftPosSalesSummaryTradingDay
  /** Vendor read time (ISO), preserved across cache hits. */
  fetchedAt: string
  /** True when the route answered from its short vendor cache. */
  cached: boolean
  refreshMinutes: number
  rows: SwiftPosGroupedSalesRow[]
  /** Vendor full-set totals (GST-inclusive gross, net, receipts). */
  totals: SwiftPosGroupedSalesTotals
  locationOptions: SwiftPosLocationOption[]
  /** The vendor row cap was reached (declared or inferred). */
  truncated: boolean
  /** True when totals are known incomplete (rows capped without vendor totals). */
  partial: boolean
  complete: boolean
  /** Sorted SwiftPOS Location_Number ids applied by the server (#443); empty = all. */
  appliedLocations?: number[]
  /** Additive pace/hourly/budget block returned only when requested with `?pace=1` (#370). */
  pace?: SalesPacePayload
}

export type SwiftPosSalesSummaryResult =
  | { status: 'OK'; view: SwiftPosSalesSummaryView }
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

function num(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : 0
}

function numOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'string' && value.trim() === '') return null
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : null
}

function normaliseRows(raw: unknown): SwiftPosGroupedSalesRow[] {
  if (!Array.isArray(raw)) return []
  const rows: SwiftPosGroupedSalesRow[] = []
  for (const entry of raw) {
    if (!isRecord(entry)) continue
    const key = text(entry.key)
    if (!key) continue
    rows.push({
      key,
      label: text(entry.label),
      gross: num(entry.gross),
      net: num(entry.net),
      gst: num(entry.gst),
      receipts: num(entry.receipts),
      qty: num(entry.qty),
      avg: numOrNull(entry.avg),
    })
  }
  return rows
}

function normaliseTotals(raw: unknown): SwiftPosGroupedSalesTotals {
  const o = isRecord(raw) ? raw : {}
  return {
    gross: num(o.gross),
    net: num(o.net),
    gst: num(o.gst),
    receipts: num(o.receipts),
    qty: num(o.qty),
    avg: numOrNull(o.avg),
  }
}

function normaliseAppliedLocations(raw: unknown): number[] {
  if (!Array.isArray(raw)) return []
  const ids = new Set<number>()
  for (const entry of raw) {
    const n = typeof entry === 'number' ? entry : Number(String(entry).trim())
    if (!Number.isSafeInteger(n) || n < 1) continue
    ids.add(n)
  }
  return [...ids].sort((a, b) => a - b)
}

function normaliseLocationOptions(raw: unknown): SwiftPosLocationOption[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const options: SwiftPosLocationOption[] = []
  for (const entry of raw) {
    if (!isRecord(entry)) continue
    const id = text(entry.id)
    if (!id || seen.has(id)) continue
    seen.add(id)
    options.push({ id, name: text(entry.name) })
  }
  return options
}

function normaliseView(o: Record<string, unknown>): SwiftPosSalesSummaryView {
  const date = text(o.date)
  const tradingDayRaw = isRecord(o.tradingDay) ? o.tradingDay : {}
  const tradingDay: SwiftPosSalesSummaryTradingDay = {
    date: text(tradingDayRaw.date) || date,
    start: text(tradingDayRaw.start) || '06:00',
    label: text(tradingDayRaw.label) || `TRADING DAY ${date}`,
  }
  const pace = parseSalesPacePayload(o.pace)
  const appliedLocations = normaliseAppliedLocations(o.appliedLocations)
  return {
    venueId: text(o.venueId),
    venueName: text(o.venueName),
    date,
    timezone: text(o.timezone) || 'Pacific/Auckland',
    tradingDay,
    fetchedAt: text(o.fetchedAt),
    cached: o.cached === true,
    refreshMinutes: num(o.refreshMinutes),
    rows: normaliseRows(o.rows),
    totals: normaliseTotals(o.totals),
    locationOptions: normaliseLocationOptions(o.locationOptions),
    truncated: o.truncated === true,
    partial: o.partial === true,
    complete: o.complete === true,
    ...(appliedLocations.length > 0 ? { appliedLocations } : {}),
    ...(pace ? { pace } : {}),
  }
}

/**
 * Classify a response from `GET /api/admin/swiftpos/sales/summary`. Expected
 * vendor states are 200 `{ state }`; 401/403 is NO_ACCESS; everything else is
 * ERROR. A malformed 200 OK payload is an ERROR, never a fake empty report.
 */
export function parseSalesSummaryResponse(
  status: number,
  body: unknown,
): SwiftPosSalesSummaryResult {
  if (status === 401 || status === 403) return { status: 'NO_ACCESS' }
  const o = isRecord(body) ? body : null
  if (!o) {
    return { status: 'ERROR', message: `COULD NOT LOAD SWIFT POS SALES (HTTP ${status})` }
  }
  const state = text(o.state).toUpperCase()
  const message = text(o.error) || text(o.message)
  if (status < 200 || status >= 300) {
    return {
      status: 'ERROR',
      message: message || `COULD NOT LOAD SWIFT POS SALES (HTTP ${status})`,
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
      message: message || 'SWIFT POS NOT CONNECTED — SET THE SWIFTDOSNET URL IN SETTINGS → SWIFT POS',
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
    return { status: 'ERROR', message: message || 'COULD NOT LOAD SWIFT POS SALES' }
  }
  if (state !== 'OK') {
    return { status: 'ERROR', message: message || 'COULD NOT LOAD SWIFT POS SALES' }
  }
  const view = normaliseView(o)
  if (!view.date || !view.fetchedAt) {
    return { status: 'ERROR', message: 'SWIFT POS SALES RESPONSE WAS INCOMPLETE' }
  }
  return { status: 'OK', view }
}

/** Toggle one location chip; an empty selection means ALL locations. */
export function toggleLocationFilter(current: readonly string[], id: string): string[] {
  const normalised = current.map((v) => v.trim()).filter(Boolean)
  if (normalised.includes(id)) return normalised.filter((value) => value !== id)
  return [...normalised, id]
}

export interface LocationSalesSelection {
  rows: SwiftPosGroupedSalesRow[]
  totals: SwiftPosGroupedSalesTotals
  filtered: boolean
  partial: boolean
}

/**
 * Filter the payload's location rows client-side. With no selection the
 * vendor `totals` are used untouched (authoritative even on a truncated row
 * page). With a selection the totals are summed from the selected rows only —
 * never from the all-location vendor totals — and a truncated page makes that
 * subset partial.
 */
export function selectLocationSales(
  view: Pick<SwiftPosSalesSummaryView, 'rows' | 'totals' | 'truncated' | 'partial'>,
  selectedLocations: readonly string[],
): LocationSalesSelection {
  const selected = new Set(selectedLocations.map((id) => id.trim()).filter(Boolean))
  if (selected.size === 0) {
    return {
      rows: view.rows,
      totals: view.totals,
      filtered: false,
      partial: view.partial,
    }
  }
  const rows = view.rows.filter((row) => selected.has(row.key))
  return {
    rows,
    totals: sumGroupedSalesRows(rows),
    filtered: true,
    partial: view.partial || view.truncated,
  }
}

/** Average sale per receipt, null at zero receipts. */
export function averagePerReceipt(totals: Pick<SwiftPosGroupedSalesTotals, 'gross' | 'receipts' | 'avg'>): number | null {
  if (typeof totals.avg === 'number' && Number.isFinite(totals.avg)) return totals.avg
  if (totals.receipts > 0) return Math.round((totals.gross / totals.receipts) * 100) / 100
  return null
}
