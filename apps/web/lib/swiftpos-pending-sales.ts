// Dashboard PENDING SALES block (#558). Pure and Prisma-free (client-safe).
//
// Open-table sales come from SwiftDOSnet's live
// `GET /api/table-tracking/kitchen-dockets` feed (all currently open sales; no
// date window, so carry-over tables opened earlier stay visible with their
// `opened` wall-clock stamp). The value is the open-sale header `saleTotal`
// (GST-inclusive, after posted discounts) — informational only, never added to
// the finalised sales/budget figures. Pending sales are POS-location scoped
// only (never master-group attributed).
//
// `Venue.swiftPosExcludedTableNumbers` is a consumer-scoped, venue-wide list of
// SwiftPOS table numbers (matched by `tableNumber`). Excluded tables stay in
// the breakdown with an `excluded` flag + subtotal and are left out of the
// headline `total` / `tableCount`.

import type { DocketFreshness, KitchenDocket } from './swiftpos-dockets'

export const PENDING_SALES_CAPTION =
  'OPEN TABLES — UNFINALISED · NOT INCLUDED IN SALES ABOVE · MAY STILL RECEIVE DISCOUNTS'
export const PENDING_SALES_LOCATION_CAPTION =
  'POS-LOCATION ONLY — NOT MASTER-GROUP ATTRIBUTED'
export const PENDING_SALES_MISSING_TOTAL_ERROR =
  'OPEN-SALE TOTALS (SALE TOTAL) WERE MISSING FROM THE SWIFTDOSNET RESPONSE'
export const PENDING_SALES_UNAVAILABLE_ERROR = 'TABLE TRACKING UNAVAILABLE'

/** Conservative freshness marker used when no health snapshot is available. */
export const PENDING_SALES_FALLBACK_FRESHNESS: DocketFreshness = {
  level: 'UNKNOWN',
  vendorState: null,
  checkedAt: null,
  lastSuccessAt: null,
  message: 'FRESHNESS UNKNOWN — THE VENDOR DID NOT REPORT TABLETRACKING',
}

export interface PendingSalesTable {
  transactionId: number
  tableKey: string
  tableNumber: number
  tableName: string
  /** Display label, e.g. `TABLE 12 · SMITH` or `COUNTER / TAKEAWAY`. */
  label: string
  locationNumber: number | null
  locationName: string | null
  /** Earliest wall-clock `yyyy-MM-dd HH:mm:ss` opened stamp for the table. */
  opened: string
  covers: number
  clerk: string
  /** Open-sale header total (GST-inclusive, after posted discounts). */
  saleTotal: number
  excluded: boolean
  /** Split tickets at the same table/location grouped into one row. */
  ticketCount: number
}

export interface PendingSalesSummary {
  available: boolean
  error?: string
  total: number
  tableCount: number
  excludedTotal: number
  excludedTableCount: number
  excludedTableNumbers: string[]
  /** Open tables skipped because a location scope is active and they carry no location. */
  noLocationCount: number
  tables: PendingSalesTable[]
  /** ISO instant of the vendor read that produced this snapshot; null on failure. */
  fetchedAt: string | null
  freshness: DocketFreshness
}

export type ExcludedTableNumbersParse =
  | { ok: true; tableNumbers: string[] }
  | { ok: false; error: string }

function isNumericTableToken(entry: unknown): string | null {
  if (typeof entry !== 'string' && typeof entry !== 'number') return null
  const text = String(entry).trim()
  if (!/^\d+$/.test(text)) return null
  const value = Number(text)
  if (!Number.isSafeInteger(value) || value < 1) return null
  return String(value)
}

/**
 * Tolerant normaliser for stored/serialised excluded table numbers: whole
 * positive SwiftPOS table numbers as strings, deduped and numerically sorted.
 */
export function normaliseSwiftPosExcludedTableNumbers(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const values = new Set<number>()
  for (const entry of raw) {
    const token = isNumericTableToken(entry)
    if (!token) continue
    values.add(Number(token))
  }
  return [...values].sort((a, b) => a - b).map(String)
}

/**
 * Strict validation for `Venue.swiftPosExcludedTableNumbers` on
 * `PUT /api/admin/venues/[id]`: a list of whole positive table numbers
 * (strings or numbers). Anything else is a 422, never silently dropped.
 */
export function parseVenueExcludedTableNumbersInput(raw: unknown): ExcludedTableNumbersParse {
  if (!Array.isArray(raw)) {
    return { ok: false, error: 'EXCLUDED TABLE NUMBERS MUST BE A LIST OF TABLE NUMBERS' }
  }
  const invalid: string[] = []
  for (const entry of raw) {
    if (!isNumericTableToken(entry)) {
      const text =
        typeof entry === 'string' || typeof entry === 'number'
          ? String(entry).trim()
          : String(entry)
      invalid.push(text || String(entry))
    }
  }
  if (invalid.length > 0) {
    return {
      ok: false,
      error: `INVALID EXCLUDED TABLE NUMBER: ${invalid.join(', ')} — USE A POSITIVE WHOLE TABLE NUMBER`,
    }
  }
  return { ok: true, tableNumbers: normaliseSwiftPosExcludedTableNumbers(raw) }
}

export interface PendingSalesLocationScopeInput {
  /** EXPLICIT = query `location=` filter; CONFIGURED = venue config; ALL = no scope. */
  source?: string | null
  locations?: readonly number[] | null
}

export interface AggregatePendingSalesOptions {
  excludedTableNumbers?: readonly string[] | null
  /** #552 effective location scope; pending sales are POS-location scoped only. */
  locationScope?: PendingSalesLocationScopeInput | null
}

export type PendingSalesAggregateResult =
  | {
      available: true
      total: number
      tableCount: number
      excludedTotal: number
      excludedTableCount: number
      excludedTableNumbers: string[]
      noLocationCount: number
      tables: PendingSalesTable[]
    }
  | {
      available: false
      error: string
      excludedTableNumbers: string[]
    }

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.round(value * 100) / 100
}

function positiveInt(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return 0
  const truncated = Math.trunc(n)
  return truncated > 0 ? truncated : 0
}

function tableNameOf(docket: KitchenDocket): string {
  return (docket.booking || docket.tableName || '').trim()
}

function tableLabel(tableNumber: number, name: string): string {
  const trimmed = name.trim()
  if (tableNumber > 0) {
    const base = `TABLE ${tableNumber}`
    if (!trimmed) return base
    return trimmed.toUpperCase() === base.toUpperCase() ? base : `${base} · ${trimmed}`
  }
  return trimmed || 'COUNTER / TAKEAWAY'
}

function groupKeyOf(docket: KitchenDocket, tableNumber: number, locationNumber: number | null): string {
  const loc = locationNumber === null ? 'none' : String(locationNumber)
  if (tableNumber > 0) return `${loc}:T:${tableNumber}`
  const booking = (docket.booking ?? '').trim()
  const tableName = (docket.tableName ?? '').trim()
  if (booking) return `${loc}:B:${booking.toUpperCase()}`
  if (tableName) return `${loc}:N:${tableName.toUpperCase()}`
  const transactionKey =
    (docket.transactionKey ?? '').trim() || String(docket.transactionId ?? '')
  return `${loc}:X:${transactionKey}`
}

function earlierStamp(a: string, b: string): string {
  const left = a.trim()
  const right = b.trim()
  if (!left) return right
  if (!right) return left
  return right < left ? right : left
}

interface TableGroup {
  key: string
  transactionId: number
  tableNumber: number
  tableName: string
  locationNumber: number | null
  locationName: string | null
  opened: string
  covers: number
  clerk: string
  saleTotal: number
  ticketCount: number
}

/**
 * Aggregate open kitchen-docket headers into per-table pending sales rows.
 *
 * - Every currently open table returned by the feed is included, including
 *   carry-over tables opened before today's trading-day start (the `opened`
 *   wall clock is preserved).
 * - Split tickets at the same table + POS location merge into one row
 *   (`ticketCount`); each ticket's `saleTotal` is counted once.
 * - Missing `saleTotal` (older vendor build) fails the block soft — never
 *   treats the missing amount as `$0`.
 * - `locationScope` filters by POS `locationNumber`; tables without a location
 *   stay visible when no scope is active and are counted in `noLocationCount`
 *   (not silently dropped) when a scope is active.
 * - Excluded table numbers match `tableNumber` venue-wide across locations.
 */
export function aggregatePendingSales(
  dockets: readonly KitchenDocket[],
  options: AggregatePendingSalesOptions = {},
): PendingSalesAggregateResult {
  const excludedTableNumbers = normaliseSwiftPosExcludedTableNumbers(
    options.excludedTableNumbers ?? [],
  )
  const excludedSet = new Set(excludedTableNumbers)
  const rawLocations = options.locationScope?.locations ?? []
  const scopedLocations = Array.isArray(rawLocations)
    ? [
        ...new Set(
          rawLocations
            .filter(
              (value): value is number =>
                typeof value === 'number' && Number.isFinite(value) && Math.trunc(value) > 0,
            )
            .map((value) => Math.trunc(value)),
        ),
      ]
    : []
  const source = (options.locationScope?.source ?? '').toUpperCase()
  const scopeActive = source !== 'ALL' && scopedLocations.length > 0
  const scopedSet = new Set(scopedLocations)

  for (const docket of dockets) {
    const saleTotal = docket.saleTotal
    if (typeof saleTotal !== 'number' || !Number.isFinite(saleTotal)) {
      return {
        available: false,
        error: PENDING_SALES_MISSING_TOTAL_ERROR,
        excludedTableNumbers,
      }
    }
  }

  const groups = new Map<string, TableGroup>()
  for (const docket of dockets) {
    const tableNumber = positiveInt(docket.tableNumber)
    const locationNumber =
      typeof docket.locationNumber === 'number' &&
      Number.isFinite(docket.locationNumber) &&
      docket.locationNumber > 0
        ? Math.trunc(docket.locationNumber)
        : null
    const locationName = (docket.locationName ?? '').trim() || null
    const key = groupKeyOf(docket, tableNumber, locationNumber)
    const transactionId =
      typeof docket.transactionId === 'number' && Number.isFinite(docket.transactionId)
        ? docket.transactionId
        : 0
    const opened = (docket.opened ?? '').trim()
    const saleTotal = docket.saleTotal as number
    const existing = groups.get(key)
    if (existing) {
      existing.opened = earlierStamp(existing.opened, opened)
      existing.covers = Math.max(existing.covers, Number.isFinite(docket.covers) ? docket.covers : 0)
      existing.clerk = existing.clerk || (docket.clerk ?? '').trim()
      existing.tableName = existing.tableName || tableNameOf(docket)
      existing.locationName = existing.locationName || locationName
      existing.saleTotal += saleTotal
      existing.ticketCount += 1
      continue
    }
    groups.set(key, {
      key,
      transactionId,
      tableNumber,
      tableName: tableNameOf(docket),
      locationNumber,
      locationName,
      opened,
      covers: Number.isFinite(docket.covers) ? docket.covers : 0,
      clerk: (docket.clerk ?? '').trim(),
      saleTotal,
      ticketCount: 1,
    })
  }

  let total = 0
  let tableCount = 0
  let excludedTotal = 0
  let excludedTableCount = 0
  let noLocationCount = 0
  const tables: PendingSalesTable[] = []

  for (const group of groups.values()) {
    if (scopeActive) {
      if (group.locationNumber === null) {
        noLocationCount += 1
        continue
      }
      if (!scopedSet.has(group.locationNumber)) continue
    }
    const excluded = group.tableNumber > 0 && excludedSet.has(String(group.tableNumber))
    const saleTotal = round2(group.saleTotal)
    if (excluded) {
      excludedTotal += saleTotal
      excludedTableCount += 1
    } else {
      total += saleTotal
      tableCount += 1
    }
    tables.push({
      transactionId: group.transactionId,
      tableKey: group.key,
      tableNumber: group.tableNumber,
      tableName: group.tableName,
      label: tableLabel(group.tableNumber, group.tableName),
      locationNumber: group.locationNumber,
      locationName: group.locationName,
      opened: group.opened,
      covers: group.covers,
      clerk: group.clerk,
      saleTotal,
      excluded,
      ticketCount: group.ticketCount,
    })
  }

  tables.sort((a, b) => {
    const aOpened = a.opened.trim()
    const bOpened = b.opened.trim()
    if (aOpened !== bOpened) {
      if (!aOpened) return 1
      if (!bOpened) return -1
      return aOpened < bOpened ? -1 : 1
    }
    const aLoc = a.locationNumber ?? Number.POSITIVE_INFINITY
    const bLoc = b.locationNumber ?? Number.POSITIVE_INFINITY
    if (aLoc !== bLoc) return aLoc - bLoc
    if (a.tableNumber !== b.tableNumber) return a.tableNumber - b.tableNumber
    return a.label.localeCompare(b.label)
  })

  return {
    available: true,
    total: round2(total),
    tableCount,
    excludedTotal: round2(excludedTotal),
    excludedTableCount,
    excludedTableNumbers,
    noLocationCount,
    tables,
  }
}

/** Soft-fail `pendingSales` block — never invents totals or open tables. */
export function pendingSalesUnavailable(args: {
  error?: string | null
  excludedTableNumbers?: readonly string[] | null
  freshness?: DocketFreshness | null
}): PendingSalesSummary {
  const error = (args.error ?? '').trim() || PENDING_SALES_UNAVAILABLE_ERROR
  return {
    available: false,
    error,
    total: 0,
    tableCount: 0,
    excludedTotal: 0,
    excludedTableCount: 0,
    excludedTableNumbers: normaliseSwiftPosExcludedTableNumbers(args.excludedTableNumbers ?? []),
    noLocationCount: 0,
    tables: [],
    fetchedAt: null,
    freshness: args.freshness ?? PENDING_SALES_FALLBACK_FRESHNESS,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function textValue(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function finiteOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'string' && value.trim() === '') return null
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : null
}

function nonNegativeInt(value: unknown): number {
  const n = finiteOrNull(value)
  return n === null ? 0 : Math.max(0, Math.trunc(n))
}

function normaliseFreshness(raw: unknown): DocketFreshness {
  if (!isRecord(raw)) return PENDING_SALES_FALLBACK_FRESHNESS
  const levelText = textValue(raw.level).toUpperCase()
  const level =
    levelText === 'LIVE' ||
    levelText === 'SNAPSHOT' ||
    levelText === 'STALE' ||
    levelText === 'UNKNOWN'
      ? levelText
      : null
  if (!level) return PENDING_SALES_FALLBACK_FRESHNESS
  return {
    level,
    vendorState: textValue(raw.vendorState) || null,
    checkedAt: textValue(raw.checkedAt) || null,
    lastSuccessAt: textValue(raw.lastSuccessAt) || null,
    message: textValue(raw.message) || PENDING_SALES_FALLBACK_FRESHNESS.message,
  }
}

function normalisePendingTable(raw: unknown): PendingSalesTable | null {
  if (!isRecord(raw)) return null
  const transactionId = finiteOrNull(raw.transactionId) ?? 0
  const tableNumber = nonNegativeInt(raw.tableNumber)
  const locationNumberRaw = finiteOrNull(raw.locationNumber)
  const locationNumber =
    locationNumberRaw !== null && locationNumberRaw > 0 ? Math.trunc(locationNumberRaw) : null
  const locationName = textValue(raw.locationName) || null
  const tableName = textValue(raw.tableName)
  const label = textValue(raw.label) || tableLabel(tableNumber, tableName)
  const saleTotal = round2(finiteOrNull(raw.saleTotal) ?? 0)
  const ticketCount = Math.max(1, nonNegativeInt(raw.ticketCount) || 1)
  const tableKey =
    textValue(raw.tableKey) ||
    `${locationNumber === null ? 'none' : locationNumber}:T:${tableNumber || transactionId}`
  return {
    transactionId,
    tableKey,
    tableNumber,
    tableName,
    label,
    locationNumber,
    locationName,
    opened: textValue(raw.opened),
    covers: finiteOrNull(raw.covers) ?? 0,
    clerk: textValue(raw.clerk),
    saleTotal,
    excluded: raw.excluded === true,
    ticketCount,
  }
}

/**
 * Tolerant client-side normaliser for the additive `pendingSales` block.
 * Returns null for an absent/malformed block so legacy payloads render
 * unchanged.
 */
export function normalisePendingSales(raw: unknown): PendingSalesSummary | null {
  if (!isRecord(raw)) return null
  if (!('available' in raw) && !('tables' in raw) && !('total' in raw)) return null
  const available = raw.available === true
  const error = textValue(raw.error)
  const tables = Array.isArray(raw.tables)
    ? raw.tables.flatMap((entry) => {
        const table = normalisePendingTable(entry)
        return table ? [table] : []
      })
    : []
  const excludedTableNumbers = normaliseSwiftPosExcludedTableNumbers(
    raw.excludedTableNumbers ?? [],
  )
  return {
    available,
    ...(error ? { error } : {}),
    total: round2(finiteOrNull(raw.total) ?? 0),
    tableCount: nonNegativeInt(raw.tableCount),
    excludedTotal: round2(finiteOrNull(raw.excludedTotal) ?? 0),
    excludedTableCount: nonNegativeInt(raw.excludedTableCount),
    excludedTableNumbers,
    noLocationCount: nonNegativeInt(raw.noLocationCount),
    tables,
    fetchedAt: textValue(raw.fetchedAt) || null,
    freshness: normaliseFreshness(raw.freshness),
  }
}
