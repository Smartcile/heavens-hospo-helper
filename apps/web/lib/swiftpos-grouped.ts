// SwiftPOS grouped sales (`GET /api/analytics/sales?groupBy=location|hour|...`)
// (#315, shared with #370). Pure and Prisma-free: the server fetch in
// `lib/swiftpos.server.ts` returns a parsed report, the cached summary route
// shapes it, and the dashboard widget/filter helpers read the same types.
//
// Vendor contract (SwiftDOSnet docs §5.2/§7): rows are
// `{ key, label, gross, net, gst, receipts, qty, avg }` with `totals` always
// covering the full filtered set, `truncated` authoritative and an additive
// nullable `adjustments: { gross, net, gst }` header residual (#84: receipt
// header Sale_Total minus counted revenue lines — Tips Held + rounding; omitted
// on older builds and with product/category line filters). Non-temporal groups
// (location) cap at 1,000 rows, so truncated rows must never be summed into a
// "complete" total — the vendor `totals` wins.

import { SWIFTPOS_SALES_ROW_CAP } from './swiftpos'

export interface SwiftPosGroupedSalesRow {
  key: string
  label: string
  /** GST-inclusive sales. */
  gross: number
  net: number
  gst: number
  receipts: number
  qty: number
  /** Vendor-provided average; null when absent/null (never coerced to 0). */
  avg: number | null
}

export interface SwiftPosGroupedSalesTotals {
  gross: number
  net: number
  gst: number
  receipts: number
  qty: number
  avg: number | null
}

/**
 * Additive receipt-header residual (#84): `totals.gross + adjustments.gross =
 * SUM(Sale_Total)` over the matching receipts. At this venue it is Tips Held
 * plus cent rounding. Absent/null on older vendor builds (or with product /
 * category line filters) — never invented locally.
 */
export interface SwiftPosGroupedSalesAdjustments {
  gross: number
  net: number
  gst: number
}

/** Vendor echo value when master-group attributed-location mode is active (#552). */
export const SWIFTPOS_GROUPED_ATTRIBUTION_MASTERGROUP = 'mastergroup'

export interface SwiftPosGroupedSalesReport {
  groupBy: string
  rows: SwiftPosGroupedSalesRow[]
  /** Vendor full-set totals, or null when the response omitted them. */
  totals: SwiftPosGroupedSalesTotals | null
  /** Additive header residual; null/absent must keep working (older builds). */
  adjustments: SwiftPosGroupedSalesAdjustments | null
  /**
   * Additive #552 echo (`attribution: "mastergroup"`) when the vendor applied
   * the caller-supplied `attribute` map; null/absent when no map was sent or an
   * older build ignored the parameter (fail-soft signal).
   */
  attribution: string | null
  truncated: boolean
  /** True when the response `groupBy` is missing or differs from requested. */
  groupByMismatch: boolean
}

/** True only for the SwiftDOSnet `attribution: "mastergroup"` echo. */
export function isMasterGroupAttributionEcho(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    value.trim().toLowerCase() === SWIFTPOS_GROUPED_ATTRIBUTION_MASTERGROUP
  )
}

function num(v: unknown): number {
  const n = typeof v === 'number' ? v : parseFloat(String(v))
  return Number.isFinite(n) ? n : 0
}

function ratio(v: unknown): number | null {
  if (v === null || v === undefined) return null
  if (typeof v === 'string' && v.trim() === '') return null
  const n = typeof v === 'number' ? v : Number(String(v))
  return Number.isFinite(n) ? n : null
}

function round2(n: number): number {
  if (!Number.isFinite(n)) return 0
  return Math.round(n * 100) / 100
}

function str(v: unknown): string {
  if (typeof v === 'string') return v.trim()
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  return ''
}

/** Read a field that may arrive camelCase or PascalCase (ASP.NET JSON). */
function pick(o: Record<string, unknown>, ...keys: string[]): unknown {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null) return o[k]
  return undefined
}

function parseTruncated(value: unknown, rawRowCount: number, hasRowsArray: boolean): boolean {
  if (value === true || value === false) return value
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase()
    if (text === 'true') return true
    if (text === 'false') return false
  }
  return hasRowsArray && rawRowCount >= SWIFTPOS_SALES_ROW_CAP
}

function parseGroupedRow(raw: unknown): SwiftPosGroupedSalesRow | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  const key = str(pick(o, 'key', 'Key'))
  if (!key) return null
  return {
    key,
    label: str(pick(o, 'label', 'Label')),
    gross: num(pick(o, 'gross', 'Gross')),
    net: num(pick(o, 'net', 'Net')),
    gst: num(pick(o, 'gst', 'Gst')),
    receipts: num(pick(o, 'receipts', 'Receipts')),
    qty: num(pick(o, 'qty', 'Qty')),
    avg: ratio(pick(o, 'avg', 'Avg')),
  }
}

const GROUPED_TOTAL_FIELDS: ReadonlyArray<readonly [string, string]> = [
  ['gross', 'Gross'],
  ['net', 'Net'],
  ['gst', 'Gst'],
  ['receipts', 'Receipts'],
  ['qty', 'Qty'],
  ['avg', 'Avg'],
]

function parseGroupedTotals(raw: unknown): SwiftPosGroupedSalesTotals | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  const hasRecognisedNumber = GROUPED_TOTAL_FIELDS.some((keys) => {
    const v = pick(o, ...keys)
    if (typeof v === 'number') return Number.isFinite(v)
    if (typeof v === 'string' && v.trim() !== '') return Number.isFinite(Number(v.trim()))
    return false
  })
  if (!hasRecognisedNumber) return null
  const avg = ratio(pick(o, 'avg', 'Avg'))
  return {
    gross: num(pick(o, 'gross', 'Gross')),
    net: num(pick(o, 'net', 'Net')),
    gst: num(pick(o, 'gst', 'Gst')),
    receipts: num(pick(o, 'receipts', 'Receipts')),
    qty: num(pick(o, 'qty', 'Qty')),
    avg,
  }
}

function parseGroupedAdjustments(raw: unknown): SwiftPosGroupedSalesAdjustments | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  // A bare `{}` / all-null block is not an adjustments object. An explicit
  // `{ gross: 0, net: 0, gst: 0 }` IS present (headers reconciled exactly).
  const hasRecognised = (['gross', 'net', 'gst'] as const).some((field) => {
    const key = field[0].toUpperCase() + field.slice(1)
    return pick(o, field, key) !== undefined
  })
  if (!hasRecognised) return null
  return {
    gross: num(pick(o, 'gross', 'Gross')),
    net: num(pick(o, 'net', 'Net')),
    gst: num(pick(o, 'gst', 'Gst')),
  }
}

/**
 * Sum per-call adjustments. Null unless every entry supplied an object, so a
 * mixed old/new build (or a line-filtered call) never invents a partial
 * residual.
 */
export function sumGroupedSalesAdjustments(
  list: readonly (SwiftPosGroupedSalesAdjustments | null | undefined)[],
): SwiftPosGroupedSalesAdjustments | null {
  if (list.length === 0 || list.some((entry) => !entry)) return null
  let gross = 0
  let net = 0
  let gst = 0
  for (const entry of list) {
    if (!entry) return null
    gross += entry.gross
    net += entry.net
    gst += entry.gst
  }
  return { gross: round2(gross), net: round2(net), gst: round2(gst) }
}

/**
 * Parse a grouped sales response for the requested `groupBy`. Tolerant of
 * camelCase/PascalCase, a bare rows array, missing/null numbers and malformed
 * rows. Rows without a `key` are dropped. `groupByMismatch` flags contract
 * drift (the vendor silently falls back to `day` for an unknown groupBy), so
 * day rows are never rendered as locations or hours. The additive
 * `adjustments` block is optional: absent/null stays null.
 */
export function parseGroupedSales(
  raw: unknown,
  requestedGroupBy: string,
): SwiftPosGroupedSalesReport {
  const o =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {}
  const rawRows = Array.isArray(raw) ? raw : pick(o, 'rows', 'Rows')
  const rowList = Array.isArray(rawRows) ? rawRows : []
  const rows: SwiftPosGroupedSalesRow[] = []
  for (const entry of rowList) {
    const row = parseGroupedRow(entry)
    if (row) rows.push(row)
  }
  const groupBy = str(pick(o, 'groupBy', 'GroupBy')).toLowerCase()
  const requested = requestedGroupBy.trim().toLowerCase()
  const attribution = str(pick(o, 'attribution', 'Attribution')).toLowerCase()
  return {
    groupBy,
    rows,
    totals: parseGroupedTotals(pick(o, 'totals', 'Totals')),
    adjustments: parseGroupedAdjustments(pick(o, 'adjustments', 'Adjustments')),
    attribution: attribution || null,
    truncated: parseTruncated(
      pick(o, 'truncated', 'Truncated'),
      rowList.length,
      Array.isArray(rawRows),
    ),
    groupByMismatch: groupBy !== requested,
  }
}

/** Sum rows; used only when the vendor omitted `totals` or for a filtered subset. */
export function sumGroupedSalesRows(rows: readonly SwiftPosGroupedSalesRow[]): SwiftPosGroupedSalesTotals {
  let gross = 0
  let net = 0
  let gst = 0
  let receipts = 0
  let qty = 0
  for (const row of rows) {
    gross += row.gross
    net += row.net
    gst += row.gst
    receipts += row.receipts
    qty += row.qty
  }
  gross = round2(gross)
  net = round2(net)
  gst = round2(gst)
  receipts = round2(receipts)
  qty = round2(qty)
  return {
    gross,
    net,
    gst,
    receipts,
    qty,
    avg: receipts > 0 ? round2(gross / receipts) : null,
  }
}

export interface SwiftPosGroupedSalesSummary {
  totals: SwiftPosGroupedSalesTotals
  totalsSource: 'VENDOR' | 'ROWS'
  /** True when the total is known to be incomplete (rows capped, no vendor totals). */
  partial: boolean
  complete: boolean
}

/**
 * Resolve the report totals. A vendor `totals` object always wins — including
 * when the row page is truncated — so a capped page is never summed into a
 * "complete" total. Without vendor totals the rows are summed, and a capped
 * page is explicitly partial/incomplete.
 */
export function summariseGroupedSales(
  report: Pick<SwiftPosGroupedSalesReport, 'rows' | 'totals' | 'truncated'>,
): SwiftPosGroupedSalesSummary {
  if (report.totals) {
    return {
      totals: report.totals,
      totalsSource: 'VENDOR',
      partial: false,
      complete: !report.truncated,
    }
  }
  const totals = sumGroupedSalesRows(report.rows)
  const partial = report.truncated
  return {
    totals,
    totalsSource: 'ROWS',
    partial,
    complete: !partial && !report.truncated,
  }
}
