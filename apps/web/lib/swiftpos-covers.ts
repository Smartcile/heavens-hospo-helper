// SwiftPOS guest-covers analytics via SwiftDOSnet (#310).
//
// Covers are a receipt-header fact: GET {base}/api/analytics/covers sums the
// cover counts once per receipt header and returns rows grouped by day / month /
// dow / hour / location / terminal / clerk, plus totals and an optional
// comparison window. Counter and takeaway receipts carry no covers, and a
// receipt with no cover data contributes 0 — never invent a head-count.
//
// Date-only `from` / `to` follow the same local wall-clock convention as the
// sales report (`to` covers the whole end day); blank dates default to the
// venue-local today in the route. Day / month / dow buckets use the vendor's
// 05:00 trading window.
//
// This file is pure (no DB, no network) and client-safe: the route, the
// Settings panel and any later dashboard reader share the parser + validator.

import { isSalesDateKey } from './swiftpos'

export const SWIFTPOS_COVERS_GROUPS = [
  'day',
  'month',
  'dow',
  'hour',
  'location',
  'terminal',
  'clerk',
] as const

export type SwiftPosCoversGroupBy = (typeof SWIFTPOS_COVERS_GROUPS)[number]

export const SWIFTPOS_COVERS_DEFAULT_GROUP_BY: SwiftPosCoversGroupBy = 'day'

export const SWIFTPOS_COVERS_GROUP_LABELS: Record<SwiftPosCoversGroupBy, string> = {
  day: 'DAY',
  month: 'MONTH',
  dow: 'DAY OF WEEK',
  hour: 'HOUR',
  location: 'LOCATION',
  terminal: 'TERMINAL',
  clerk: 'CLERK',
}

export const SWIFTPOS_COVERS_GROUP_BY_ERROR = `GROUPBY MUST BE ONE OF ${SWIFTPOS_COVERS_GROUPS.map((g) => g.toUpperCase()).join(', ')}`

export const SWIFTPOS_COVERS_LOCATION_MAX = 32767
export const SWIFTPOS_COVERS_INT_MAX = 2147483647

export interface CoversRow {
  key: string
  label: string
  adultCovers: number
  childCovers: number
  covers: number
  receipts: number
  /** Null (never 0/NaN) when receipts is 0. */
  coversPerReceipt: number | null
  gross: number
  /** Null (never 0/NaN) when covers is 0. */
  avgSpendPerCover: number | null
}

export interface CoversComparison {
  from: string
  to: string
  rows: CoversRow[]
  totals: CoversRow
}

export interface CoversReport {
  groupBy: string
  rows: CoversRow[]
  totals: CoversRow
  comparison: CoversComparison | null
  truncated: boolean
}

/** A zero row — used for the empty totals fallback and by callers/tests. */
export function zeroCoversRow(key: string, label: string): CoversRow {
  return {
    key,
    label,
    adultCovers: 0,
    childCovers: 0,
    covers: 0,
    receipts: 0,
    coversPerReceipt: null,
    gross: 0,
    avgSpendPerCover: null,
  }
}

function num(v: unknown): number {
  const n = typeof v === 'number' ? v : parseFloat(String(v))
  return Number.isFinite(n) ? n : 0
}

/** Ratios stay null when absent/null — never coerced to 0 or NaN. */
function ratio(v: unknown): number | null {
  if (v === null || v === undefined) return null
  if (typeof v === 'string' && v.trim() === '') return null
  const n = typeof v === 'number' ? v : Number(String(v))
  return Number.isFinite(n) ? n : null
}

function str(v: unknown): string {
  if (typeof v === 'string') return v.trim()
  if (typeof v === 'number') return String(v)
  return ''
}

/** Read a field that may arrive camelCase or PascalCase (ASP.NET JSON). */
function pick(o: Record<string, unknown>, ...keys: string[]): unknown {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null) return o[k]
  return undefined
}

function parseTruncated(value: unknown): boolean {
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase()
    if (text === 'true') return true
    if (text === 'false') return false
  }
  return false
}

function parseCoversRow(raw: unknown): CoversRow | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  return {
    key: str(pick(o, 'key', 'Key')),
    label: str(pick(o, 'label', 'Label')),
    adultCovers: num(pick(o, 'adultCovers', 'AdultCovers')),
    childCovers: num(pick(o, 'childCovers', 'ChildCovers')),
    covers: num(pick(o, 'covers', 'Covers')),
    receipts: num(pick(o, 'receipts', 'Receipts')),
    coversPerReceipt: ratio(pick(o, 'coversPerReceipt', 'CoversPerReceipt')),
    gross: num(pick(o, 'gross', 'Gross')),
    avgSpendPerCover: ratio(pick(o, 'avgSpendPerCover', 'AvgSpendPerCover')),
  }
}

function parseCoversRows(raw: unknown): CoversRow[] {
  if (!Array.isArray(raw)) return []
  const rows: CoversRow[] = []
  for (const entry of raw) {
    const row = parseCoversRow(entry)
    if (row) rows.push(row)
  }
  return rows
}

function parseCoversTotals(raw: unknown): CoversRow {
  const parsed = parseCoversRow(raw)
  if (!parsed) return zeroCoversRow('TOTAL', 'Total')
  return {
    ...parsed,
    key: parsed.key || 'TOTAL',
    label: parsed.label || 'Total',
  }
}

function parseCoversComparison(raw: unknown): CoversComparison | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  const from = pick(o, 'from', 'From')
  const to = pick(o, 'to', 'To')
  const rows = pick(o, 'rows', 'Rows')
  const totals = pick(o, 'totals', 'Totals')
  // An empty object (or one with none of the comparison fields) is no
  // comparison — never fabricate a zero window.
  if (from === undefined && to === undefined && rows === undefined && totals === undefined) {
    return null
  }
  return {
    from: str(from),
    to: str(to),
    rows: parseCoversRows(rows),
    totals: parseCoversTotals(totals),
  }
}

/**
 * Parse the body of GET /api/analytics/covers. Tolerant of camel/Pascal case,
 * preserves null ratios, parses an absent/null comparison as null, and falls
 * back to zero totals when rows/totals are missing.
 */
export function parseCoversReport(raw: unknown): CoversReport {
  const o = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>
  return {
    groupBy: str(pick(o, 'groupBy', 'GroupBy')) || SWIFTPOS_COVERS_DEFAULT_GROUP_BY,
    rows: parseCoversRows(pick(o, 'rows', 'Rows')),
    totals: parseCoversTotals(pick(o, 'totals', 'Totals')),
    comparison: parseCoversComparison(pick(o, 'comparison', 'Comparison')),
    truncated: parseTruncated(pick(o, 'truncated', 'Truncated')),
  }
}

/** One current row paired with its comparison row (matched by key), if any. */
export interface CoversRowDelta {
  row: CoversRow
  previous: CoversRow | null
  coversDelta: number | null
  grossDelta: number | null
  receiptsDelta: number | null
  coversPct: number | null
}

/**
 * Merge current rows with comparison rows by `key`. A key absent from the
 * previous window has no previous values/deltas (never treated as zero);
 * a previous window with 0 covers has no percentage.
 */
export function mergeCoversComparison(
  rows: readonly CoversRow[],
  previousRows: readonly CoversRow[] | null | undefined,
): CoversRowDelta[] {
  const byKey = new Map<string, CoversRow>()
  for (const row of previousRows ?? []) byKey.set(row.key, row)
  return rows.map((row) => {
    const previous = byKey.get(row.key) ?? null
    if (!previous) {
      return {
        row,
        previous: null,
        coversDelta: null,
        grossDelta: null,
        receiptsDelta: null,
        coversPct: null,
      }
    }
    const coversDelta = row.covers - previous.covers
    return {
      row,
      previous,
      coversDelta,
      grossDelta: row.gross - previous.gross,
      receiptsDelta: row.receipts - previous.receipts,
      coversPct: previous.covers > 0 ? (coversDelta / previous.covers) * 100 : null,
    }
  })
}

/** Product-level filters the vendor rejects 400 for — covers are receipt-header only. */
export const SWIFTPOS_COVERS_UNSUPPORTED_FILTERS = ['media', 'category', 'product'] as const

/**
 * The vendor rejects `media` / `category` / `product` on the covers endpoint
 * with a 400. HHH refuses them explicitly too instead of silently dropping
 * them from a report that can never be broken down that way.
 */
export function coversUnsupportedFilterError(params: URLSearchParams): string | null {
  for (const key of SWIFTPOS_COVERS_UNSUPPORTED_FILTERS) {
    if (params.has(key)) {
      return `${key.toUpperCase()} FILTER IS NOT SUPPORTED FOR COVERS — COVERS ARE A RECEIPT-HEADER FACT`
    }
  }
  return null
}

/** The normalized covers query. Null `from`/`to` means unbounded (all-time). */
export interface CoversQuery {
  from: string | null
  to: string | null
  groupBy: SwiftPosCoversGroupBy
  location: number | null
  terminal: number | null
  clerk: number | null
  /** 0 = counter / straight sale. */
  table: number | null
  compareFrom: string | null
  compareTo: string | null
}

/** A parsed query with concrete bounds (blank dates default to today). */
export interface ResolvedCoversQuery extends CoversQuery {
  from: string
  to: string
}

export type CoversQueryParseResult =
  | { ok: true; query: ResolvedCoversQuery }
  | { ok: false; error: string }

export function isCoversGroupBy(value: string): value is SwiftPosCoversGroupBy {
  return (SWIFTPOS_COVERS_GROUPS as readonly string[]).includes(value)
}

function inRange(value: number | null, min: number, max: number): boolean {
  return value === null || (Number.isInteger(value) && value >= min && value <= max)
}

/**
 * Plain-English validation error for a normalized covers query, else null.
 * Matches the vendor rules: date-only bounds ordered, groupBy on the whitelist,
 * single scalar numeric filters with their bounds, and an explicit comparison
 * that is a complete, ordered pair with a bounded current range and no overlap.
 */
export function coversQueryError(query: CoversQuery): string | null {
  if (!isCoversGroupBy(query.groupBy)) return SWIFTPOS_COVERS_GROUP_BY_ERROR
  if (query.from !== null && !isSalesDateKey(query.from)) return 'FROM MUST BE A YYYY-MM-DD DATE'
  if (query.to !== null && !isSalesDateKey(query.to)) return 'TO MUST BE A YYYY-MM-DD DATE'
  if (query.from !== null && query.to !== null && query.from > query.to) {
    return 'FROM MUST NOT BE AFTER TO'
  }

  if (!inRange(query.location, 1, SWIFTPOS_COVERS_LOCATION_MAX)) {
    return `LOCATION MUST BE A WHOLE NUMBER FROM 1 TO ${SWIFTPOS_COVERS_LOCATION_MAX}`
  }
  if (!inRange(query.terminal, 1, SWIFTPOS_COVERS_INT_MAX)) {
    return `TERMINAL MUST BE A WHOLE NUMBER FROM 1 TO ${SWIFTPOS_COVERS_INT_MAX}`
  }
  if (!inRange(query.clerk, 1, SWIFTPOS_COVERS_INT_MAX)) {
    return `CLERK MUST BE A WHOLE NUMBER FROM 1 TO ${SWIFTPOS_COVERS_INT_MAX}`
  }
  if (!inRange(query.table, 0, SWIFTPOS_COVERS_INT_MAX)) {
    return `TABLE MUST BE A WHOLE NUMBER FROM 0 TO ${SWIFTPOS_COVERS_INT_MAX}`
  }

  const hasCompareFrom = query.compareFrom !== null
  const hasCompareTo = query.compareTo !== null
  if (hasCompareFrom !== hasCompareTo) {
    return 'PROVIDE BOTH COMPARE FROM AND COMPARE TO, OR NEITHER'
  }
  if (hasCompareFrom && hasCompareTo) {
    const compareFrom = query.compareFrom as string
    const compareTo = query.compareTo as string
    if (!isSalesDateKey(compareFrom)) return 'COMPARE FROM MUST BE A YYYY-MM-DD DATE'
    if (!isSalesDateKey(compareTo)) return 'COMPARE TO MUST BE A YYYY-MM-DD DATE'
    if (compareFrom >= compareTo) return 'COMPARE FROM MUST BE BEFORE COMPARE TO'
    if (query.from === null || query.to === null) {
      return 'AN EXPLICIT COMPARE WINDOW NEEDS A BOUNDED CURRENT RANGE'
    }
    if (compareFrom <= query.to && compareTo >= query.from) {
      return 'COMPARE WINDOW MUST NOT OVERLAP THE CURRENT RANGE'
    }
  }
  return null
}

function readSingle(
  params: URLSearchParams,
  key: string,
  label: string,
  options: { rejectComma?: boolean } = {},
): { ok: true; value: string } | { ok: false; error: string } {
  const values = params.getAll(key)
  if (values.length > 1) {
    return { ok: false, error: `${label} MUST BE A SINGLE VALUE — REPEATED VALUES ARE NOT ALLOWED` }
  }
  const value = (values.length === 1 ? values[0] : '').trim()
  if (options.rejectComma && value.includes(',')) {
    return { ok: false, error: `${label} MUST BE A SINGLE VALUE — COMMA-SEPARATED VALUES ARE NOT ALLOWED` }
  }
  return { ok: true, value }
}

function parseBoundedInt(
  raw: string,
  label: string,
  min: number,
  max: number,
): { ok: true; value: number | null } | { ok: false; error: string } {
  if (!raw) return { ok: true, value: null }
  const error = `${label} MUST BE A WHOLE NUMBER FROM ${min} TO ${max}`
  if (!/^\d+$/.test(raw)) return { ok: false, error }
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < min || value > max) return { ok: false, error }
  return { ok: true, value }
}

/**
 * Parse and validate the admin route's query params. Strict by design:
 * unsupported `media`/`category`/`product` filters, unknown `groupBy`, repeated
 * or comma-separated filters, invalid dates and a bad/unbounded/overlapping
 * comparison are 400s — never a silent first-value pick or silent drop. Blank
 * `from`/`to` default to the caller's venue-local `today`; `venueId` and
 * `refresh` are left for the route and never rejected here.
 */
export function parseCoversQuery(
  params: URLSearchParams,
  options: { today: string },
): CoversQueryParseResult {
  if (!isSalesDateKey(options.today)) {
    return { ok: false, error: 'TODAY MUST BE A YYYY-MM-DD DATE' }
  }

  const unsupported = coversUnsupportedFilterError(params)
  if (unsupported) return { ok: false, error: unsupported }

  const fromRaw = readSingle(params, 'from', 'FROM')
  if (!fromRaw.ok) return fromRaw
  const toRaw = readSingle(params, 'to', 'TO')
  if (!toRaw.ok) return toRaw
  const groupRaw = readSingle(params, 'groupBy', 'GROUPBY')
  if (!groupRaw.ok) return groupRaw

  const groupBy = (groupRaw.value.toLowerCase() || SWIFTPOS_COVERS_DEFAULT_GROUP_BY) as SwiftPosCoversGroupBy
  if (!isCoversGroupBy(groupBy)) return { ok: false, error: SWIFTPOS_COVERS_GROUP_BY_ERROR }

  const locationRaw = readSingle(params, 'location', 'LOCATION', { rejectComma: true })
  if (!locationRaw.ok) return locationRaw
  const location = parseBoundedInt(locationRaw.value, 'LOCATION', 1, SWIFTPOS_COVERS_LOCATION_MAX)
  if (!location.ok) return location

  const terminalRaw = readSingle(params, 'terminal', 'TERMINAL', { rejectComma: true })
  if (!terminalRaw.ok) return terminalRaw
  const terminal = parseBoundedInt(terminalRaw.value, 'TERMINAL', 1, SWIFTPOS_COVERS_INT_MAX)
  if (!terminal.ok) return terminal

  const clerkRaw = readSingle(params, 'clerk', 'CLERK', { rejectComma: true })
  if (!clerkRaw.ok) return clerkRaw
  const clerk = parseBoundedInt(clerkRaw.value, 'CLERK', 1, SWIFTPOS_COVERS_INT_MAX)
  if (!clerk.ok) return clerk

  const tableRaw = readSingle(params, 'table', 'TABLE', { rejectComma: true })
  if (!tableRaw.ok) return tableRaw
  const table = parseBoundedInt(tableRaw.value, 'TABLE', 0, SWIFTPOS_COVERS_INT_MAX)
  if (!table.ok) return table

  const compareFromRaw = readSingle(params, 'compareFrom', 'COMPARE FROM')
  if (!compareFromRaw.ok) return compareFromRaw
  const compareToRaw = readSingle(params, 'compareTo', 'COMPARE TO')
  if (!compareToRaw.ok) return compareToRaw

  const query: ResolvedCoversQuery = {
    from: fromRaw.value || options.today,
    to: toRaw.value || options.today,
    groupBy,
    location: location.value,
    terminal: terminal.value,
    clerk: clerk.value,
    table: table.value,
    compareFrom: compareFromRaw.value || null,
    compareTo: compareToRaw.value || null,
  }
  const error = coversQueryError(query)
  if (error) return { ok: false, error }
  return { ok: true, query }
}

/** The one query-string builder shared by the vendor fetch and the tests. */
export function buildCoversQueryParams(query: CoversQuery): URLSearchParams {
  const params = new URLSearchParams()
  params.set('groupBy', query.groupBy)
  if (query.from) params.set('from', query.from)
  if (query.to) params.set('to', query.to)
  if (query.location != null) params.set('location', String(query.location))
  if (query.terminal != null) params.set('terminal', String(query.terminal))
  if (query.clerk != null) params.set('clerk', String(query.clerk))
  if (query.table != null) params.set('table', String(query.table))
  if (query.compareFrom) params.set('compareFrom', query.compareFrom)
  if (query.compareTo) params.set('compareTo', query.compareTo)
  return params
}
