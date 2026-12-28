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
import {
  computeBudgetAchievement,
  parseSalesPacePayload,
  type SalesPacePayload,
} from './sales-pace'
import {
  normaliseAppliedLocationIds,
  type SwiftPosLocationScopeInfo,
  type SwiftPosLocationScopeSource,
} from './swiftpos-location-filter'
import {
  normaliseMasterGroupAttributionStatus,
  type MasterGroupAttributionStatus,
} from './swiftpos-master-groups'
import {
  normalisePendingSales,
  normaliseSwiftPosExcludedTableNumbers,
  type PendingSalesSummary,
} from './swiftpos-pending-sales'
import {
  allVenuesComplete,
  allVenuesPartial,
  allVenuesTruncated,
  isAllVenuesErrorState,
  normaliseSharedFrom,
  smallestRefreshMinutes,
  sumGroupedTotals,
  type AllVenuesErrorRow,
  type AllVenuesRowMetric,
} from './dashboard-all-venues'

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
  /** Shared SwiftPOS source venue name when this venue is a receiver (#626); else null. */
  sharedFrom: string | null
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
  /** Effective location scope (#552): explicit filter, configured auto-scope, or ALL. */
  locationScope?: SwiftPosLocationScopeInfo
  /** Additive master-group attribution metadata (#552); absent on older servers. */
  masterGroupAttribution?: MasterGroupAttributionStatus
  /** Additive PENDING SALES block (#558); absent on older servers. */
  pendingSales?: PendingSalesSummary
  /** Additive pace/hourly/budget block returned only when requested with `?pace=1` (#370). */
  pace?: SalesPacePayload
}

/** Raw per-venue OK payload row served inside an ALL VENUES summary response. */
export type SwiftPosSalesVenueOkRow = SwiftPosSalesSummaryView & {
  state: 'OK'
  sharedFrom: string | null
}

/** Raw per-venue error payload row served inside an ALL VENUES summary response. */
export interface SwiftPosSalesVenueErrorRow {
  state: 'NO_ACCESS' | 'NOT_CONFIGURED' | 'AUTH_FAILED' | 'ERROR'
  venueId: string
  venueName: string
  sharedFrom: string | null
  error: string
  date?: string
  timezone?: string
  tradingDay?: SwiftPosSalesSummaryTradingDay
  refreshMinutes?: number
  appliedLocations?: number[]
  authFailed?: boolean
  vendorCode?: unknown
  identity?: unknown
}

export type SwiftPosSalesVenueRow = SwiftPosSalesVenueOkRow | SwiftPosSalesVenueErrorRow

/** One parsed venue row in an ALL VENUES summary response. */
export type SwiftPosSalesAllVenuesRow =
  | { state: 'OK'; sharedFrom: string | null; view: SwiftPosSalesSummaryView }
  | AllVenuesErrorRow

export interface SwiftPosSalesSummaryAllVenuesView {
  generatedAt: string
  refreshMinutes: number
  appliedLocations?: number[]
  venues: SwiftPosSalesAllVenuesRow[]
  /** Grand total over the successful, non-shared venues; avg recomputed. */
  totals: SwiftPosGroupedSalesTotals
  partial: boolean
  complete: boolean
  truncated: boolean
}

/** Combined month-to-date block across the venues that have a month budget. */
export interface SalesSummaryAllVenuesMonthToDate {
  from: string
  to: string
  /** Latest month end across the budgeted venues; null on legacy payloads. */
  monthEnd: string | null
  budgetAmount: number | null
  /** Summed whole-month BudgetPeriod targets across the venues with a month budget. */
  monthTarget: number | null
  /** Summed whole-month REVENUE allocations across the venues with a month budget. */
  monthAllocated: number | null
  actualGross: number | null
  salesOk: boolean
  salesPartial: boolean
  achievedPercent: number | null
}

/** Combined SALES VS BUDGET totals across the successful, non-shared venues. */
export interface SalesSummaryAllVenuesPaceSummary {
  contributingVenues: number
  totalSales: number
  /** Sum of today's budgets across contributing venues with a budget; null when none. */
  totalBudget: number | null
  todayAchievementPercent: number | null
  monthToDate: SalesSummaryAllVenuesMonthToDate | null
}

export type SwiftPosSalesSummaryResult =
  | { status: 'OK'; view: SwiftPosSalesSummaryView }
  | { status: 'ALL_VENUES'; view: SwiftPosSalesSummaryAllVenuesView }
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

function normaliseLocationScope(raw: unknown): SwiftPosLocationScopeInfo | null {
  if (!isRecord(raw)) return null
  const sourceText = text(raw.source).toUpperCase()
  const source: SwiftPosLocationScopeSource | null =
    sourceText === 'EXPLICIT' || sourceText === 'CONFIGURED' || sourceText === 'ALL'
      ? sourceText
      : null
  if (!source) return null
  const locations = normaliseAppliedLocationIds(raw.locations)
  return { source, locations: source === 'ALL' ? [] : locations }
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
  const appliedLocations = normaliseAppliedLocationIds(o.appliedLocations)
  const locationScope = normaliseLocationScope(o.locationScope)
  const masterGroupAttribution = normaliseMasterGroupAttributionStatus(o.masterGroupAttribution)
  const pendingSales = normalisePendingSales(o.pendingSales)
  const sharedFrom = normaliseSharedFrom(o.sharedFrom)
  return {
    venueId: text(o.venueId),
    venueName: text(o.venueName),
    sharedFrom,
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
    ...(locationScope ? { locationScope } : {}),
    ...(masterGroupAttribution ? { masterGroupAttribution } : {}),
    ...(pendingSales ? { pendingSales } : {}),
    ...(pace ? { pace } : {}),
  }
}

/** Row metrics shared with the ALL VENUES freshness badge and total note. */
export function salesAllVenuesMetrics(
  rows: readonly SwiftPosSalesAllVenuesRow[],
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

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.round(value * 100) / 100
}

/** Sum finite numbers across venues; null when none carry a value. */
function sumOptional(values: readonly (number | null | undefined)[]): number | null {
  const present = values.filter(
    (value): value is number => typeof value === 'number' && Number.isFinite(value),
  )
  if (present.length === 0) return null
  return round2(present.reduce((sum, value) => sum + value, 0))
}

/**
 * Combined SALES VS BUDGET figures for the ALL VENUES breakdown. Only OK,
 * non-shared venues contribute. Today's sales sum across every contributing
 * venue; today's budget sums only the venues that have a budget for today;
 * achievement % compares the summed sales against that summed budget. The
 * month-to-date block sums venues with a month budget (and is unavailable when
 * any of those venue month reads failed). No combined pace badge is produced —
 * elapsed fraction is per venue trading day.
 */
export function summariseAllVenuesSalesPace(
  rows: readonly SwiftPosSalesAllVenuesRow[],
): SalesSummaryAllVenuesPaceSummary {
  const contributing = rows.flatMap((row) =>
    row.state === 'OK' && !row.sharedFrom ? [row.view] : [],
  )
  const totalSales = round2(
    contributing.reduce((sum, view) => sum + view.totals.gross, 0),
  )
  const budgeted = contributing.filter(
    (view) => view.pace?.budgetAccess === true && view.pace?.budget != null,
  )
  const totalBudget =
    budgeted.length > 0
      ? round2(budgeted.reduce((sum, view) => sum + (view.pace?.budget?.amount ?? 0), 0))
      : null
  const todayAchievementPercent =
    totalBudget !== null
      ? computeBudgetAchievement({ actualGross: totalSales, budgetAmount: totalBudget })
          .achievedPercent
      : null

  const mtdBudgeted = contributing.flatMap((view) => {
    const mtd = view.pace?.budgetAccess ? view.pace.monthToDate : null
    return mtd && mtd.budgetAmount !== null ? [mtd] : []
  })
  let monthToDate: SalesSummaryAllVenuesMonthToDate | null = null
  if (mtdBudgeted.length > 0) {
    const from = mtdBudgeted.map((mtd) => mtd.from).sort()[0]
    const to = mtdBudgeted.map((mtd) => mtd.to).sort().slice(-1)[0]
    const budgetAmount = round2(
      mtdBudgeted.reduce((sum, mtd) => sum + (mtd.budgetAmount ?? 0), 0),
    )
    const salesOk = mtdBudgeted.every((mtd) => mtd.salesOk && mtd.actualGross !== null)
    const actualGross = salesOk
      ? round2(mtdBudgeted.reduce((sum, mtd) => sum + (mtd.actualGross ?? 0), 0))
      : null
    const achievedPercent =
      actualGross !== null
        ? computeBudgetAchievement({ actualGross, budgetAmount }).achievedPercent
        : null
    // Whole-month figures (#624): summed across venues that already have a
    // month budget (venues without one are left out). Legacy payloads without
    // the fields contribute nothing, so the combined figure is null.
    const monthEnds = mtdBudgeted
      .map((mtd) => mtd.monthEnd)
      .filter((key): key is string => typeof key === 'string' && key.length > 0)
      .sort()
    monthToDate = {
      from,
      to,
      monthEnd: monthEnds.length > 0 ? monthEnds[monthEnds.length - 1] : null,
      budgetAmount,
      monthTarget: sumOptional(mtdBudgeted.map((mtd) => mtd.monthTarget)),
      monthAllocated: sumOptional(mtdBudgeted.map((mtd) => mtd.monthAllocated)),
      actualGross,
      salesOk,
      salesPartial: mtdBudgeted.some((mtd) => mtd.salesPartial === true),
      achievedPercent,
    }
  }

  return {
    contributingVenues: contributing.length,
    totalSales,
    totalBudget,
    todayAchievementPercent,
    monthToDate,
  }
}

const PENDING_FRESHNESS_RANK: Record<PendingSalesSummary['freshness']['level'], number> = {
  LIVE: 0,
  SNAPSHOT: 1,
  UNKNOWN: 2,
  STALE: 3,
}

function combinePendingFreshness(
  blocks: readonly PendingSalesSummary[],
): PendingSalesSummary['freshness'] {
  let chosen = blocks[0].freshness
  let rank = PENDING_FRESHNESS_RANK[chosen.level] ?? 0
  for (const block of blocks.slice(1)) {
    const nextRank = PENDING_FRESHNESS_RANK[block.freshness.level] ?? 0
    if (nextRank > rank) {
      chosen = block.freshness
      rank = nextRank
    }
  }
  return chosen
}

/**
 * Combined ALL VENUES PENDING SALES block (#558) computed client-side from
 * OK, non-shared venue rows (same double-count rule as the combined totals).
 * Returns null when no contributing venue carries a `pendingSales` block, so
 * legacy ALL VENUES payloads render unchanged.
 */
export function combineAllVenuesPendingSales(
  rows: readonly SwiftPosSalesAllVenuesRow[],
): PendingSalesSummary | null {
  const contributing = rows.flatMap((row) =>
    row.state === 'OK' && !row.sharedFrom && row.view.pendingSales
      ? [{ view: row.view, pending: row.view.pendingSales }]
      : [],
  )
  if (contributing.length === 0) return null
  const available = contributing.filter((entry) => entry.pending.available)
  const failed = contributing.filter((entry) => !entry.pending.available)
  const excludedTableNumbers = normaliseSwiftPosExcludedTableNumbers(
    contributing.flatMap((entry) => entry.pending.excludedTableNumbers),
  )
  const tradingDay =
    available.find((entry) => entry.pending.tradingDay)?.pending.tradingDay ??
    contributing.find((entry) => entry.pending.tradingDay)?.pending.tradingDay
  if (available.length === 0) {
    const first = failed[0].pending
    return {
      available: false,
      ...(first.error ? { error: first.error } : {}),
      ...(tradingDay ? { tradingDay } : {}),
      total: 0,
      tableCount: 0,
      excludedTotal: 0,
      excludedTableCount: 0,
      excludedTableNumbers,
      noLocationCount: 0,
      tables: [],
      fetchedAt: null,
      freshness: combinePendingFreshness(failed.map((entry) => entry.pending)),
    }
  }
  const tables = available.flatMap(({ view, pending }) => {
    const venueLabel = view.venueName || view.venueId
    return pending.tables.map((table) => ({
      ...table,
      tableKey: `${view.venueId || venueLabel}:${table.tableKey}`,
      label: venueLabel ? `${venueLabel} · ${table.label}` : table.label,
    }))
  })
  tables.sort((a, b) => {
    const aOpened = a.opened.trim()
    const bOpened = b.opened.trim()
    if (aOpened !== bOpened) {
      if (!aOpened) return 1
      if (!bOpened) return -1
      return aOpened < bOpened ? -1 : 1
    }
    return a.label.localeCompare(b.label)
  })
  const fetchedTimes = available
    .map((entry) => entry.pending.fetchedAt)
    .filter((value): value is string => Boolean(value))
    .sort()
  const firstFailure = failed[0]?.pending
  const failedNames = failed
    .map((entry) => entry.view.venueName || entry.view.venueId)
    .filter(Boolean)
  const error =
    failed.length > 0
      ? `PENDING SALES UNAVAILABLE FOR ${
          failedNames.join(', ') || `${failed.length} VENUE${failed.length === 1 ? '' : 'S'}`
        }${firstFailure?.error ? ` — ${firstFailure.error}` : ''}`
      : undefined
  return {
    available: true,
    ...(error ? { error } : {}),
    ...(tradingDay ? { tradingDay } : {}),
    total: round2(available.reduce((sum, entry) => sum + entry.pending.total, 0)),
    tableCount: available.reduce((sum, entry) => sum + entry.pending.tableCount, 0),
    excludedTotal: round2(available.reduce((sum, entry) => sum + entry.pending.excludedTotal, 0)),
    excludedTableCount: available.reduce(
      (sum, entry) => sum + entry.pending.excludedTableCount,
      0,
    ),
    excludedTableNumbers,
    noLocationCount: available.reduce((sum, entry) => sum + entry.pending.noLocationCount, 0),
    tables,
    fetchedAt: fetchedTimes[0] ?? null,
    // A failed venue block still contributes its freshness marker (e.g. STALE /
    // UNKNOWN) so the combined block never looks live when part of it is not.
    freshness: combinePendingFreshness(contributing.map((entry) => entry.pending)),
  }
}

function parseAllVenuesSales(o: Record<string, unknown>): SwiftPosSalesSummaryResult {
  if (!Array.isArray(o.venues)) {
    return { status: 'ERROR', message: 'SWIFT POS SALES RESPONSE WAS INCOMPLETE' }
  }
  const venues: SwiftPosSalesAllVenuesRow[] = []
  for (const entry of o.venues) {
    if (!isRecord(entry)) continue
    const stateText = text(entry.state).toUpperCase()
    const venueId = text(entry.venueId)
    const venueName = text(entry.venueName)
    const sharedFrom = normaliseSharedFrom(entry.sharedFrom)
    if (stateText === 'OK') {
      const view = normaliseView(entry)
      if (!view.date || !view.fetchedAt) {
        venues.push({
          state: 'ERROR',
          venueId,
          venueName,
          sharedFrom,
          error: 'SWIFT POS SALES RESPONSE WAS INCOMPLETE',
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
  const metrics = salesAllVenuesMetrics(venues)
  const contributingTotals = venues.flatMap((row) =>
    row.state === 'OK' && !row.sharedFrom ? [row.view.totals] : [],
  )
  const totals = isRecord(o.totals)
    ? normaliseTotals(o.totals)
    : sumGroupedTotals(contributingTotals)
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
  if (state === 'ALL_VENUES') return parseAllVenuesSales(o)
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
