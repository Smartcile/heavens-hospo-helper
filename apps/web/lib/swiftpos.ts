// SwiftPOS sales via SwiftDOSnet — the POS feed that drives stock consumption.
//
// SwiftDOSnet mirrors SwiftPOS into Postgres and exposes it at
// GET {base}/api/analytics/sales?groupBy=product&from=&to=. Each row is one
// product: `Key` = the POS `Inventory_Code` (EJItemsTable.InventoryCode), plus
// qty / gross / net. HOSPO OPS maps that code to a MenuItem (MenuItem.swiftPosId)
// and expands the product's serves into stock. See MENUS.md §8.
//
// This file is pure (no DB, no network) so parsing + matching can be unit-tested;
// lib/swiftpos.server.ts does the actual fetch.

export interface SwiftPosSale {
  /** SwiftPOS `Inventory_Code` — the POS product identifier. */
  inventoryCode: string
  /** Product description (ProductTable.Description). */
  label: string
  qty: number
  gross: number
  net: number
  /**
   * Additive SwiftDOSnet #109 line-level context. Present only when the feed
   * returns it; the aggregated product feed normally omits these fields.
   */
  instruction?: boolean
  parentInventoryCode?: string
  parentLineCounter?: number
}

function num(v: unknown): number {
  const n = typeof v === 'number' ? v : parseFloat(String(v))
  return Number.isFinite(n) ? n : 0
}

function optionalBool(v: unknown): boolean | undefined {
  if (v === undefined || v === null || v === '') return undefined
  if (typeof v === 'boolean') return v
  if (typeof v === 'number') return v !== 0
  const s = String(v).trim().toLowerCase()
  if (s === 'true' || s === '1') return true
  if (s === 'false' || s === '0') return false
  return undefined
}

function optionalPositiveInt(v: unknown): number | undefined {
  if (v === undefined || v === null || v === '') return undefined
  const n = typeof v === 'number' ? v : parseFloat(String(v))
  if (!Number.isFinite(n)) return undefined
  const t = Math.trunc(n)
  return t > 0 ? t : undefined
}

/** Read a field that may arrive camelCase or PascalCase (ASP.NET JSON). */
function pick(o: Record<string, unknown>, ...keys: string[]): unknown {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null) return o[k]
  return undefined
}

/**
 * Parse the body of GET /api/analytics/sales (a `SalesReport`). Tolerant of
 * case, of the `{ rows, totals }` shape, and of a bare rows array. Rows with no
 * product code are dropped.
 */
export function parseSalesReport(raw: unknown): SwiftPosSale[] {
  if (Array.isArray(raw)) return raw.flatMap((r) => one(r))
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const rows = pick(o, 'rows', 'Rows')
  return Array.isArray(rows) ? rows.flatMap((r) => one(r)) : []
}

/**
 * SwiftDOSnet caps `/api/analytics/sales` at 1,000 rows per call. `truncated`
 * is an additive field on newer builds; while it is absent, a full page of
 * 1,000 rows is the only signal that the answer may be cut short.
 */
export const SWIFTPOS_SALES_ROW_CAP = 1000

export interface SalesReportEnvelope {
  rows: SwiftPosSale[]
  truncated: boolean
}

/**
 * The sales response plus its truncation state. A declared `truncated` wins;
 * otherwise hitting the vendor's 1,000-row cap is treated as truncated, because
 * a total built from a capped page must never be presented as complete. The raw
 * row count is used (not the parsed rows), so an unkeyed row still counts.
 */
export function parseSalesReportEnvelope(raw: unknown): SalesReportEnvelope {
  const rows = parseSalesReport(raw)
  const o = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>
  const rawRows = Array.isArray(raw) ? raw : pick(o, 'rows', 'Rows')
  const declared = pick(o, 'truncated', 'Truncated')
  // A declared flag is authoritative either way — `truncated: false` on exactly
  // 1,000 rows means the vendor says the page is whole.
  if (declared === true || declared === false) return { rows, truncated: declared }
  if (String(declared).toLowerCase() === 'true') return { rows, truncated: true }
  if (String(declared).toLowerCase() === 'false') return { rows, truncated: false }
  const capReached = Array.isArray(rawRows) && rawRows.length >= SWIFTPOS_SALES_ROW_CAP
  return { rows, truncated: capReached }
}

function one(raw: unknown): SwiftPosSale[] {
  if (!raw || typeof raw !== 'object') return []
  const r = raw as Record<string, unknown>
  const inventoryCode = String(pick(r, 'key', 'Key') ?? '').trim()
  if (!inventoryCode) return []
  const instruction = optionalBool(pick(r, 'instruction', 'Instruction'))
  const parentInventoryRaw = pick(r, 'parentInventoryCode', 'ParentInventoryCode')
  const parentInventoryCode =
    parentInventoryRaw === undefined ? undefined : String(parentInventoryRaw).trim() || undefined
  const parentLineCounter = optionalPositiveInt(pick(r, 'parentLineCounter', 'ParentLineCounter'))
  return [
    {
      inventoryCode,
      label: String(pick(r, 'label', 'Label') ?? '').trim(),
      qty: num(pick(r, 'qty', 'Qty')),
      gross: num(pick(r, 'gross', 'Gross')),
      net: num(pick(r, 'net', 'Net')),
      ...(instruction !== undefined ? { instruction } : {}),
      ...(parentInventoryCode ? { parentInventoryCode } : {}),
      ...(parentLineCounter !== undefined ? { parentLineCounter } : {}),
    },
  ]
}

export interface MatchableItem {
  id: string
  name: string
  swiftPosId: string | null
}

export interface MatchedSale extends SwiftPosSale {
  itemId: string | null
  itemName: string | null
}

export interface SaleMatchItemRef {
  id: string
  name: string
}

/** One SwiftPOS code carried by more than one local product. */
export interface DuplicateSwiftPosCode {
  code: string
  items: SaleMatchItemRef[]
}

/** A sale whose code maps to several products — never resolved by picking one. */
export interface AmbiguousSale {
  sale: SwiftPosSale
  candidates: SaleMatchItemRef[]
}

export interface SalesMatch {
  sales: SwiftPosSale[]
  /** Sales whose code matched exactly one product, in POS order. */
  matched: MatchedSale[]
  /** Sales with no matching product — the mapping gap to fix. */
  unmatched: SwiftPosSale[]
  /** Sales whose code is duplicated locally — reported, never silently mapped. */
  ambiguous: AmbiguousSale[]
  /** Every local code carried by more than one product (the MENU LINKS rule). */
  duplicates: DuplicateSwiftPosCode[]
  totalQty: number
  matchedQty: number
}

/**
 * Local products sharing a SwiftPOS code (case-insensitive). `swiftPosId` has
 * no unique index, so this is the ambiguity a sale must never resolve silently.
 */
export function findDuplicateSwiftPosCodes(items: MatchableItem[]): DuplicateSwiftPosCode[] {
  const byCode = new Map<string, DuplicateSwiftPosCode>()
  for (const it of items) {
    const code = it.swiftPosId?.trim()
    if (!code) continue
    const key = code.toUpperCase()
    const entry = byCode.get(key) ?? { code, items: [] }
    entry.items.push({ id: it.id, name: it.name })
    byCode.set(key, entry)
  }
  return [...byCode.values()]
    .filter((entry) => entry.items.length > 1)
    .sort((a, b) => a.code.localeCompare(b.code))
}

/**
 * Match POS sales to products by `swiftPosId`. Exact, case-insensitive code
 * match. A code carried by several products is **ambiguous**: the sale is
 * reported (not matched) so it cannot silently pick one product; a product
 * with no code maps only itself until one is set.
 */
export function matchSalesToItems(sales: SwiftPosSale[], items: MatchableItem[]): SalesMatch {
  const byCode = new Map<string, MatchableItem[]>()
  for (const it of items) {
    if (!it.swiftPosId) continue
    const key = it.swiftPosId.trim().toUpperCase()
    const list = byCode.get(key) ?? []
    list.push(it)
    byCode.set(key, list)
  }

  const matched: MatchedSale[] = []
  const unmatched: SwiftPosSale[] = []
  const ambiguous: AmbiguousSale[] = []
  let matchedQty = 0

  for (const s of sales) {
    const candidates = byCode.get(s.inventoryCode.trim().toUpperCase()) ?? []
    if (candidates.length === 1) {
      const item = candidates[0]
      matched.push({ ...s, itemId: item.id, itemName: item.name })
      matchedQty += s.qty
    } else if (candidates.length > 1) {
      ambiguous.push({
        sale: s,
        candidates: candidates.map((c) => ({ id: c.id, name: c.name })),
      })
    } else {
      unmatched.push(s)
    }
  }

  return {
    sales,
    matched,
    unmatched,
    ambiguous,
    duplicates: findDuplicateSwiftPosCodes(items),
    totalQty: sales.reduce((sum, s) => sum + s.qty, 0),
    matchedQty,
  }
}

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/

/** True for a real calendar date in `YYYY-MM-DD` form (no month/day rollover). */
export function isSalesDateKey(value: string): boolean {
  if (!DATE_KEY.test(value)) return false
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

/** Plain-English 400 message for an invalid sales date range, else null. */
export function salesDateRangeError(from: string, to: string): string | null {
  if (!isSalesDateKey(from)) return 'FROM MUST BE A YYYY-MM-DD DATE'
  if (!isSalesDateKey(to)) return 'TO MUST BE A YYYY-MM-DD DATE'
  if (from > to) return 'FROM MUST NOT BE AFTER TO'
  return null
}

/**
 * Warn above this many inclusive days. Each vendor call is capped at 1,000
 * rows, so a wide range is where a "complete" total goes quietly short.
 */
export const SWIFTPOS_WIDE_RANGE_DAYS = 31

/** Inclusive day count for a valid range; 0 when the dates are invalid. */
export function salesRangeDays(from: string, to: string): number {
  if (!isSalesDateKey(from) || !isSalesDateKey(to) || from > to) return 0
  const start = Date.parse(`${from}T00:00:00.000Z`)
  const end = Date.parse(`${to}T00:00:00.000Z`)
  return Math.floor((end - start) / 86_400_000) + 1
}

/** Advisory wide-range warning (never a block), else null. */
export function salesRangeWarning(from: string, to: string): string | null {
  const days = salesRangeDays(from, to)
  if (days <= SWIFTPOS_WIDE_RANGE_DAYS) return null
  const cap = String(SWIFTPOS_SALES_ROW_CAP).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `WIDE RANGE — ${days} DAYS. THE POS RETURNS AT MOST ${cap} ROWS PER CALL, SO A TOTAL CAN BE INCOMPLETE — NARROW THE RANGE OR THE LOCATION.`
}

// ── Clerk sales (`groupBy=clerk`) — live staff widget (#369) ─────────────────

export interface SwiftPosClerkSale {
  /** SwiftPOS `Clerk_Number` (a string code). */
  clerkId: string
  label: string
  gross: number
  net: number
  receipts: number
}

export interface SwiftPosClerkSalesTotals {
  gross: number
  net: number
  receipts: number
}

export interface ClerkSalesReportEnvelope {
  rows: SwiftPosClerkSale[]
  /** Vendor full-set totals (uncapped even when `rows` is truncated). */
  totals: SwiftPosClerkSalesTotals | null
  truncated: boolean
}

function parseClerkTotals(raw: unknown): SwiftPosClerkSalesTotals | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const t = raw as Record<string, unknown>
  return {
    gross: num(pick(t, 'gross', 'Gross')),
    net: num(pick(t, 'net', 'Net')),
    receipts: num(pick(t, 'receipts', 'Receipts')),
  }
}

/**
 * Parse the body of GET /api/analytics/sales?groupBy=clerk. Tolerant of
 * camelCase/PascalCase, `{ rows, totals }` and a bare rows array. Rows with no
 * clerk code are dropped; `truncated` follows `parseSalesReportEnvelope`'s
 * declared-flag-wins / 1,000-row-cap rule so a capped page is never complete.
 */
export function parseClerkSalesReport(raw: unknown): ClerkSalesReportEnvelope {
  const o =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const rawRows = Array.isArray(raw) ? raw : pick(o, 'rows', 'Rows')
  const rows: SwiftPosClerkSale[] = []
  if (Array.isArray(rawRows)) {
    for (const entry of rawRows) {
      if (!entry || typeof entry !== 'object') continue
      const r = entry as Record<string, unknown>
      const clerkId = String(pick(r, 'key', 'Key') ?? '').trim()
      if (!clerkId) continue
      rows.push({
        clerkId,
        label: String(pick(r, 'label', 'Label') ?? '').trim(),
        gross: num(pick(r, 'gross', 'Gross')),
        net: num(pick(r, 'net', 'Net')),
        receipts: num(pick(r, 'receipts', 'Receipts')),
      })
    }
  }
  const totals = parseClerkTotals(pick(o, 'totals', 'Totals'))
  const declared = pick(o, 'truncated', 'Truncated')
  let truncated: boolean
  if (declared === true || declared === false) {
    truncated = declared
  } else if (String(declared).toLowerCase() === 'true') {
    truncated = true
  } else if (String(declared).toLowerCase() === 'false') {
    truncated = false
  } else {
    truncated = Array.isArray(rawRows) && rawRows.length >= SWIFTPOS_SALES_ROW_CAP
  }
  return { rows, totals, truncated }
}
