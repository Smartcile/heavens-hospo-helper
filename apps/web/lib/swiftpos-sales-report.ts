// SwiftPOS date-range sales reports (#541).
//
// Pure and client-safe: query validation/whitelist, venue-trading-day date
// presets, display formatting, warning copy and inline-SVG chart series shared
// by `GET /api/admin/swiftpos/sales/report` and the `/admin/sales` page.
// Vendor I/O stays in `lib/swiftpos.server.ts` / the route; nothing here reads
// Prisma or the network.

import {
  isSalesDateKey,
  salesDateRangeError,
  salesRangeDays,
  salesRangeWarning,
} from './swiftpos'
import { addTradingDays, venueLocalClock } from './swiftpos-trading-day'
import {
  parseGroupedPromotionPricing,
  parseGroupedSalesDiscounts,
  type SwiftPosGroupedSalesAdjustments,
  type SwiftPosGroupedSalesRow,
  type SwiftPosGroupedSalesTotals,
  type SwiftPosPromotionPricing,
  type SwiftPosSalesDiscount,
} from './swiftpos-grouped'
import {
  normaliseAppliedLocationIds,
  type SwiftPosLocationScopeInfo,
  type SwiftPosLocationScopeSource,
} from './swiftpos-location-filter'
import type { MasterGroupAttributionStatus } from './swiftpos-master-groups'
import type { SalesReportBudgetBlock } from './swiftpos-sales-report-budget'

/** The vendor's `/api/analytics/sales` `groupBy` whitelist (SwiftDOSnet §5.2). */
export const SWIFTPOS_SALES_REPORT_GROUPS = [
  'day',
  'week',
  'month',
  'hour',
  'dow',
  'location',
  'terminal',
  'clerk',
  'membertype',
  'product',
  'category',
  'printgroup',
  'media',
] as const

export type SwiftPosSalesReportGroupBy = (typeof SWIFTPOS_SALES_REPORT_GROUPS)[number]

export const SWIFTPOS_SALES_REPORT_DEFAULT_GROUP_BY: SwiftPosSalesReportGroupBy = 'day'

export const SWIFTPOS_SALES_REPORT_GROUP_LABELS: Record<SwiftPosSalesReportGroupBy, string> = {
  day: 'DAY',
  week: 'WEEK',
  month: 'MONTH',
  hour: 'HOUR',
  dow: 'DAY OF WEEK',
  location: 'LOCATION',
  terminal: 'TERMINAL',
  clerk: 'CLERK',
  membertype: 'MEMBER TYPE',
  product: 'PRODUCT',
  category: 'CATEGORY',
  printgroup: 'PRINT GROUP',
  media: 'TENDER / MEDIA',
}

export const SWIFTPOS_SALES_REPORT_GROUP_BY_ERROR = `GROUPBY MUST BE ONE OF ${SWIFTPOS_SALES_REPORT_GROUPS.map((g) => g.toUpperCase()).join(', ')}`

const TEMPORAL_GROUPS: ReadonlySet<string> = new Set(['day', 'week', 'month', 'hour', 'dow'])

export function isSalesReportGroupBy(value: string): value is SwiftPosSalesReportGroupBy {
  return (SWIFTPOS_SALES_REPORT_GROUPS as readonly string[]).includes(value)
}

/** Day/week/month/hour/dow are temporal buckets; the rest are ranked dimensions. */
export function isTemporalSalesReportGroup(groupBy: string): boolean {
  return TEMPORAL_GROUPS.has(groupBy.trim().toLowerCase())
}

export function salesReportGroupLabel(groupBy: string): string {
  const key = groupBy.trim().toLowerCase()
  return isSalesReportGroupBy(key) ? SWIFTPOS_SALES_REPORT_GROUP_LABELS[key] : key.toUpperCase()
}

/** Hard cap for a report range — one year including a leap day. */
export const SWIFTPOS_SALES_REPORT_MAX_RANGE_DAYS = 366

/**
 * Validate a report date range: real `YYYY-MM-DD` dates, ordered, and within
 * the max range. The >31-day wide-range warning is advisory and lives in
 * `salesReportWarnings` (never a block).
 */
export function salesReportDateRangeError(from: string, to: string): string | null {
  const error = salesDateRangeError(from, to)
  if (error) return error
  const days = salesRangeDays(from, to)
  if (days > SWIFTPOS_SALES_REPORT_MAX_RANGE_DAYS) {
    return `DATE RANGE TOO WIDE — ${days} DAYS (MAX ${SWIFTPOS_SALES_REPORT_MAX_RANGE_DAYS})`
  }
  return null
}

export interface SalesReportQuery {
  from: string
  to: string
  groupBy: SwiftPosSalesReportGroupBy
  defaulted: boolean
}

export type SalesReportQueryParseResult =
  | { ok: true; query: SalesReportQuery }
  | { ok: false; error: string }

function readSingle(
  params: URLSearchParams,
  key: string,
  label: string,
): { ok: true; value: string } | { ok: false; error: string } {
  const values = params.getAll(key)
  if (values.length > 1) {
    return { ok: false, error: `${label} MUST BE A SINGLE VALUE — REPEATED VALUES ARE NOT ALLOWED` }
  }
  return { ok: true, value: (values.length === 1 ? values[0] : '').trim() }
}

/**
 * Parse and validate `from`/`to`/`groupBy` for the report route. Blank dates
 * default to the venue-local trading day (`options.today`); unknown/repeated
 * groupBy or bad/over-wide dates are strict 400s. `location` is validated by
 * the shared location-filter parser (`parseLocationFilterParams`), and
 * `venueId`/`refresh` are left for the route.
 */
export function parseSalesReportQuery(
  params: URLSearchParams,
  options: { today: string },
): SalesReportQueryParseResult {
  if (!isSalesDateKey(options.today)) {
    return { ok: false, error: 'TODAY MUST BE A YYYY-MM-DD DATE' }
  }
  const fromRaw = readSingle(params, 'from', 'FROM')
  if (!fromRaw.ok) return fromRaw
  const toRaw = readSingle(params, 'to', 'TO')
  if (!toRaw.ok) return toRaw
  const groupRaw = readSingle(params, 'groupBy', 'GROUPBY')
  if (!groupRaw.ok) return groupRaw

  const groupBy = (groupRaw.value.toLowerCase() || SWIFTPOS_SALES_REPORT_DEFAULT_GROUP_BY) as string
  if (!isSalesReportGroupBy(groupBy)) {
    return { ok: false, error: SWIFTPOS_SALES_REPORT_GROUP_BY_ERROR }
  }

  const from = fromRaw.value || options.today
  const to = toRaw.value || options.today
  const error = salesReportDateRangeError(from, to)
  if (error) return { ok: false, error }
  return {
    ok: true,
    query: { from, to, groupBy, defaulted: !fromRaw.value || !toRaw.value },
  }
}

// ── Venue-trading-day date presets ────────────────────────────────────────────

export type SalesDatePresetKey = 'today' | 'yesterday' | 'last7' | 'last30' | 'thisMonth' | 'lastMonth'
export type SalesDatePreset = SalesDatePresetKey | 'custom'

export const SALES_DATE_PRESETS: ReadonlyArray<{ key: SalesDatePresetKey; label: string }> = [
  { key: 'today', label: 'TODAY' },
  { key: 'yesterday', label: 'YESTERDAY' },
  { key: 'last7', label: 'LAST 7 DAYS' },
  { key: 'last30', label: 'LAST 30 DAYS' },
  { key: 'thisMonth', label: 'THIS MONTH' },
  { key: 'lastMonth', label: 'LAST MONTH' },
]

/**
 * Resolve a preset from the venue's current trading-day key (`today`, from the
 * report API) rather than the browser clock. Returns empty strings for an
 * invalid/missing key so the date inputs stay untouched.
 */
export function salesDatePresetRange(
  preset: SalesDatePresetKey,
  today: string,
): { from: string; to: string } {
  if (!isSalesDateKey(today)) return { from: '', to: '' }
  switch (preset) {
    case 'today':
      return { from: today, to: today }
    case 'yesterday': {
      const key = addTradingDays(today, -1)
      return { from: key, to: key }
    }
    case 'last7':
      return { from: addTradingDays(today, -6), to: today }
    case 'last30':
      return { from: addTradingDays(today, -29), to: today }
    case 'thisMonth':
      return { from: `${today.slice(0, 8)}01`, to: today }
    case 'lastMonth': {
      const lastDay = addTradingDays(`${today.slice(0, 8)}01`, -1)
      return { from: `${lastDay.slice(0, 8)}01`, to: lastDay }
    }
  }
}

// ── Warnings / caveats ────────────────────────────────────────────────────────

export interface SalesReportWarningOptions {
  from: string
  to: string
  groupBy: string
  appliedLocations: readonly number[]
  configuredLocationCount: number
  /**
   * False when the venue's configured list covers every cached lookup location
   * (so the vendor all-location read already equals the configured set).
   * Defaults to true when omitted.
   */
  hasUnscopedConfiguredLocations?: boolean
  /** True when location rows/totals were restricted to configured locations. */
  locationSubsetRestricted?: boolean
  /**
   * True when the venue configured locations auto-scoped this non-location
   * read (#552) — replaces the "counts every location" warning with a scoped
   * notice.
   */
  configuredScopeApplied?: boolean
  /** Out-of-range `day` rows hidden by the range clip (#578). Vendor totals are unchanged. */
  outsideRangeCount?: number
}

export function salesReportWarnings(options: SalesReportWarningOptions): string[] {
  const warnings: string[] = []
  const wide = salesRangeWarning(options.from, options.to)
  if (wide) warnings.push(wide)
  const outsideCount = options.outsideRangeCount ?? 0
  if (outsideCount > 0) {
    warnings.push(
      `${outsideCount} DAY ROW${outsideCount === 1 ? '' : 'S'} OUTSIDE ${options.from.slice(5)}..${options.to.slice(5)} HIDDEN — DAY BUCKETS USE SOLD TIME, TOTALS USE RECEIPT TIME`,
    )
  }
  if (
    options.configuredLocationCount > 0 &&
    options.appliedLocations.length === 0 &&
    options.groupBy !== 'location' &&
    options.hasUnscopedConfiguredLocations !== false
  ) {
    warnings.push(
      options.configuredScopeApplied
        ? `VENUE LOCATIONS CONFIGURED (${options.configuredLocationCount}) — NO LOCATION FILTER SELECTED; THIS ${options.groupBy.toUpperCase()} BREAKDOWN IS LIMITED TO THE VENUE CONFIGURED LOCATIONS.`
        : `VENUE LOCATIONS CONFIGURED (${options.configuredLocationCount}) — NO LOCATION FILTER SELECTED; THIS ${options.groupBy.toUpperCase()} BREAKDOWN COUNTS EVERY LOCATION ON THE SWIFTPOS CONNECTION.`,
    )
  }
  if (options.locationSubsetRestricted) {
    warnings.push(
      'LOCATION ROWS AND TOTALS ARE LIMITED TO THE VENUE CONFIGURED LOCATIONS — HEADER ADJUSTMENTS CANNOT BE ATTRIBUTED TO THAT SUBSET.',
    )
  }
  return warnings
}

// ── Response shape shared by the route, client and tests ──────────────────────

export interface SalesReportLocationOption {
  id: string
  name: string
}

export interface SalesReportTradingDay {
  date: string
  start: string
  label: string
  defaulted: boolean
}

/** Out-of-range `day` rows hidden from the table (#578). Vendor totals still include them. */
export interface SalesReportOutsideRange {
  count: number
  gross: number
}

export interface SalesReportView {
  venueId: string
  venueName: string
  sharedFrom: string | null
  from: string
  to: string
  groupBy: string
  timezone: string
  /** Venue-local current trading-day key used for blank-date defaults/presets. */
  today: string
  tradingDay: SalesReportTradingDay
  locationOptions: SalesReportLocationOption[]
  appliedLocations: number[]
  /** Effective location scope (#552): explicit filter, auto-applied configured locations, or ALL. */
  locationScope?: SwiftPosLocationScopeInfo
  /** Additive master-group attribution metadata (#552). */
  masterGroupAttribution?: MasterGroupAttributionStatus
  /** Additive day-range clip metadata (#578). */
  outsideRange?: SalesReportOutsideRange
  /** Additive actual-vs-budget block (#625); present on `groupBy=day` only. */
  budget?: SalesReportBudgetBlock
  filter?: { locations: number[] }
  rows: SwiftPosGroupedSalesRow[]
  totals: SwiftPosGroupedSalesTotals
  totalsSource: 'VENDOR' | 'ROWS'
  /** Additive header residual (#84); null when the vendor build omitted it. */
  adjustments: SwiftPosGroupedSalesAdjustments | null
  /**
   * Additive applied-discount breakdown (#671, SwiftDOSnet #108); array when
   * the vendor returned it (empty = nothing matched), null when omitted.
   */
  discounts?: SwiftPosSalesDiscount[] | null
  /** Additive promotion-pricing estimate (#671, SwiftDOSnet #107); null when omitted. */
  promotionPricing?: SwiftPosPromotionPricing | null
  truncated: boolean
  partial: boolean
  complete: boolean
  warnings: string[]
  fetchedAt: string
  cached: boolean
}

// ── Applied discounts / promotion pricing (#671) ─────────────────────────────

/**
 * Tolerant client parse of the additive `discounts` block (#671). Returns null
 * when absent/malformed (older builds / restricted location subset); an empty
 * array is a real "nothing matched" answer.
 */
export function normaliseSalesReportDiscounts(raw: unknown): SwiftPosSalesDiscount[] | null {
  return parseGroupedSalesDiscounts(raw)
}

/** Tolerant client parse of the additive `promotionPricing` block (#671). */
export function normaliseSalesReportPromotionPricing(
  raw: unknown,
): SwiftPosPromotionPricing | null {
  return parseGroupedPromotionPricing(raw)
}

const SALES_REPORT_DISCOUNT_KIND_LABELS: Record<string, string> = {
  promotion: 'PROMOTION',
  discount: 'DISCOUNT',
  mixmatch: 'MIX & MATCH',
}

/** Display label for a discount bucket kind (`promotion | discount | mixmatch`). */
export function salesReportDiscountKindLabel(kind: string): string {
  const key = kind.trim().toLowerCase()
  return SALES_REPORT_DISCOUNT_KIND_LABELS[key] ?? key.toUpperCase()
}

/**
 * Tolerant client parse of the additive `outsideRange` metadata (#578).
 * Returns null when absent or malformed.
 */
export function normaliseSalesReportOutsideRange(
  raw: unknown,
): SalesReportOutsideRange | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  const count = Number(o.count)
  if (!Number.isFinite(count) || count < 0) return null
  const gross = Number(o.gross)
  return {
    count: Math.floor(count),
    gross: Number.isFinite(gross) ? round2(gross) : 0,
  }
}

/**
 * Clip `groupBy=day` rows to the requested `from..to` range (#578). The vendor
 * filters by receipt time but buckets day rows by line sold time, so sparse
 * out-of-range day buckets can leak into a response. Hidden rows are counted
 * (with their gross) and returned as `outsideRange`; vendor totals are never
 * touched — they remain the receipt-range truth. Other groupBy values and
 * non-date keys are left untouched.
 */
export function clipSalesReportDayRows<T extends Pick<SwiftPosGroupedSalesRow, 'key' | 'gross'>>(
  rows: readonly T[],
  options: { from: string; to: string; groupBy: string },
): { rows: T[]; outsideRange: SalesReportOutsideRange } {
  const group = options.groupBy.trim().toLowerCase()
  if (
    group !== 'day' ||
    !isSalesDateKey(options.from) ||
    !isSalesDateKey(options.to) ||
    options.from > options.to
  ) {
    return { rows: [...rows], outsideRange: { count: 0, gross: 0 } }
  }
  const kept: T[] = []
  let count = 0
  let gross = 0
  for (const row of rows) {
    const key = typeof row.key === 'string' ? row.key.trim() : ''
    if (!isSalesDateKey(key) || (key >= options.from && key <= options.to)) {
      kept.push(row)
      continue
    }
    count += 1
    gross += typeof row.gross === 'number' && Number.isFinite(row.gross) ? row.gross : 0
  }
  return { rows: kept, outsideRange: { count, gross: round2(gross) } }
}

// ── Formatting / display helpers ──────────────────────────────────────────────

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.round(value * 100) / 100
}

export function formatSalesReportMoney(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return `$${value.toFixed(2)}`
}

export function formatSalesReportSignedMoney(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  if (value > 0) return `+$${value.toFixed(2)}`
  if (value < 0) return `-$${Math.abs(value).toFixed(2)}`
  return '$0.00'
}

export function formatSalesReportCount(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return Number.isInteger(value) ? String(value) : value.toFixed(2)
}

/** Row share of total gross as `12.3%`; `—` at a zero total (never 0/NaN). */
export function formatSalesReportShare(rowGross: number, totalGross: number): string {
  if (!Number.isFinite(rowGross) || !Number.isFinite(totalGross) || totalGross === 0) return '—'
  return `${((rowGross / totalGross) * 100).toFixed(1)}%`
}

/** Vendor avg when present, else gross ÷ receipts (null at zero receipts). */
export function salesReportAverage(
  totals: Pick<SwiftPosGroupedSalesTotals, 'gross' | 'receipts' | 'avg'>,
): number | null {
  if (totals.avg !== null && Number.isFinite(totals.avg)) return totals.avg
  if (!Number.isFinite(totals.gross) || !Number.isFinite(totals.receipts) || totals.receipts <= 0) {
    return null
  }
  return round2(totals.gross / totals.receipts)
}

/**
 * `totals.gross + adjustments.gross` (receipt-header total), or null when
 * absent or when totals were summed from rows/a restricted subset (`ROWS`) —
 * combining row-summed totals with a full-set header residual is not a
 * receipt-header reconciliation.
 */
export function reconciledHeaderGross(
  totalsGross: number,
  adjustments: SwiftPosGroupedSalesAdjustments | null | undefined,
  totalsSource: 'VENDOR' | 'ROWS' = 'VENDOR',
): number | null {
  if (!adjustments || totalsSource === 'ROWS') return null
  return round2(totalsGross + adjustments.gross)
}

export function salesReportRowLabel(
  row: Pick<SwiftPosGroupedSalesRow, 'key' | 'label'>,
  locationOptions?: readonly SalesReportLocationOption[],
): string {
  const label = row.label.trim()
  if (label) return label
  const option = locationOptions?.find((entry) => entry.id === row.key)
  if (option?.name.trim()) return option.name.trim()
  return row.key.trim() || '—'
}

/** Tolerant client parse of the additive `locationScope` metadata (#552). */
export function normaliseSalesReportLocationScope(
  raw: unknown,
): SwiftPosLocationScopeInfo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  const sourceText = typeof o.source === 'string' ? o.source.trim().toUpperCase() : ''
  const source: SwiftPosLocationScopeSource | null =
    sourceText === 'EXPLICIT' || sourceText === 'CONFIGURED' || sourceText === 'ALL'
      ? sourceText
      : null
  if (!source) return null
  const locations = normaliseAppliedLocationIds(o.locations)
  return { source, locations: source === 'ALL' ? [] : locations }
}

/**
 * Locations that scope the report's numbers: the server's effective scope
 * (`locationScope`) when present, else the explicit `appliedLocations` for
 * older payloads. ALL scope → `[]` (renders `ALL LOCATIONS`).
 */
export function salesReportScopeLocationIds(
  view: Pick<SalesReportView, 'locationScope' | 'appliedLocations'>,
): string[] {
  if (view.locationScope) {
    return view.locationScope.source === 'ALL'
      ? []
      : view.locationScope.locations.map((id) => String(id))
  }
  return view.appliedLocations.map((id) => String(id))
}

export type SalesReportStatus = 'COMPLETE' | 'PARTIAL' | 'TRUNCATED'

/** Shared completeness badge: truncation wins over partial, then complete. */
export function salesReportStatus(report: {
  truncated: boolean
  partial: boolean
  complete: boolean
}): SalesReportStatus {
  if (report.truncated) return 'TRUNCATED'
  if (report.partial || !report.complete) return 'PARTIAL'
  return 'COMPLETE'
}

/** Venue-local `YYYY-MM-DD HH:mm` fetch caption (server timezone never used). */
export function formatSalesReportFetchedAt(
  iso: string | null | undefined,
  timezone?: string | null,
): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  const clock = venueLocalClock(date, timezone?.trim() || 'Pacific/Auckland')
  return `${clock.dateKey} ${String(clock.hour).padStart(2, '0')}:${String(clock.minute).padStart(2, '0')}`
}

// ── Chart series ──────────────────────────────────────────────────────────────

export const SWIFTPOS_SALES_REPORT_CHART_MAX_BARS = 20

export interface SalesReportChartPoint {
  key: string
  label: string
  gross: number
  receipts: number
}

export interface SalesReportChartSeries {
  mode: 'temporal' | 'ranked'
  points: SalesReportChartPoint[]
  /** Non-temporal rows not charted (top-N by gross). */
  hiddenCount: number
  maxGross: number
}

function temporalSortValue(key: string, groupBy: string): number | string {
  if (groupBy === 'hour' || groupBy === 'dow') {
    const numeric = Number(key)
    if (Number.isFinite(numeric)) return numeric
  }
  return key
}

function compareTemporalKeys(aKey: string, bKey: string, groupBy: string): number {
  const av = temporalSortValue(aKey, groupBy)
  const bv = temporalSortValue(bKey, groupBy)
  if (typeof av === 'number' && typeof bv === 'number') return av - bv
  return String(av).localeCompare(String(bv))
}

/**
 * Sort temporal rows (`day`/`week`/`month`/`hour`/`dow`) the same way the
 * chart does. A multi-location merge preserves first-seen key order, so the
 * table needs this even when the chart already sorts its own series.
 * Non-temporal dimensions are returned in their existing order.
 */
export function sortSalesReportRows<T extends Pick<SwiftPosGroupedSalesRow, 'key'>>(
  rows: readonly T[],
  groupBy: string,
): T[] {
  const normalizedGroup = groupBy.trim().toLowerCase()
  if (!isTemporalSalesReportGroup(normalizedGroup)) return [...rows]
  return [...rows].sort((a, b) => compareTemporalKeys(a.key, b.key, normalizedGroup))
}

/**
 * Build chart points. Temporal groups keep every bucket in chronological /
 * numeric order; non-temporal dimensions rank by gross (top `maxBars`, with
 * `hiddenCount` reported). Negative/zero gross stays in the series (bars draw
 * only positive values; titles still carry the real figure).
 */
export function buildSalesReportChart(
  rows: readonly SwiftPosGroupedSalesRow[],
  groupBy: string,
  options: { maxBars?: number } = {},
): SalesReportChartSeries {
  const normalizedGroup = groupBy.trim().toLowerCase()
  const temporal = isTemporalSalesReportGroup(normalizedGroup)
  const points: SalesReportChartPoint[] = rows.map((row) => ({
    key: row.key,
    label: row.label.trim() || row.key,
    gross: row.gross,
    receipts: row.receipts,
  }))
  if (temporal) {
    points.sort((a, b) => compareTemporalKeys(a.key, b.key, normalizedGroup))
  } else {
    points.sort((a, b) => b.gross - a.gross || a.label.localeCompare(b.label))
  }
  const maxBars = Math.max(1, options.maxBars ?? SWIFTPOS_SALES_REPORT_CHART_MAX_BARS)
  const visible = temporal ? points : points.slice(0, maxBars)
  const maxGross = visible.reduce((max, point) => Math.max(max, point.gross), 0)
  return {
    mode: temporal ? 'temporal' : 'ranked',
    points: visible,
    hiddenCount: points.length - visible.length,
    maxGross,
  }
}
