// Stock ledger — the pure, Prisma-free brain of #116 Phase 0.
//
// The ledger records what actually left (or entered) the building as an atomic,
// reversible posting:
//
//   StockPosting   one event — an order day-close, a POS period, a stocktake,
//                  a receipt, waste, a manual adjustment, or a REVERSAL
//   StockMovement  one SIGNED line per stock item, in the item's canonical unit
//   StockBalance   a per-item cache of the movements sum
//
// P0 ships NO writers: this file owns the rules every later phase shares — the
// canonical unit (grams via the density / unit-weight bridge where possible,
// else base units, the same rule as `explodeRecipe`/`canonicalQty`), the
// movement sign per source, idempotency-key composition, quantity formatting
// and the preview shape the read-only endpoint returns.
//
// Nothing here imports Prisma: the preview renders in the browser, and importing
// the server half would drag `pg` into the client bundle.

import { massDisplayUnit, volumeDisplayUnit } from './unit-convert'

/** The event a posting records. Mirrors the Prisma `StockPostingSource` enum. */
export type StockPostingSource =
  | 'ORDER'
  | 'SWIFTPOS_SALES'
  | 'STOCKTAKE'
  | 'RECEIPT'
  | 'WASTE'
  | 'MANUAL'
  | 'REVERSAL'

export const STOCK_POSTING_SOURCES: readonly StockPostingSource[] = [
  'ORDER',
  'SWIFTPOS_SALES',
  'STOCKTAKE',
  'RECEIPT',
  'WASTE',
  'MANUAL',
  'REVERSAL',
]

export function isStockPostingSource(value: unknown): value is StockPostingSource {
  return typeof value === 'string' && (STOCK_POSTING_SOURCES as readonly string[]).includes(value)
}

/** A movement sign: -1 deducts, +1 credits. */
export type StockDirection = -1 | 1

/**
 * The sign a source always carries; 0 means the qty is already signed (a
 * stocktake delta, a manual adjustment or a reversal line).
 */
const SOURCE_DIRECTION: Record<StockPostingSource, StockDirection | 0> = {
  ORDER: -1,
  SWIFTPOS_SALES: -1,
  WASTE: -1,
  RECEIPT: 1,
  STOCKTAKE: 0,
  MANUAL: 0,
  REVERSAL: 0,
}

export function sourceDirection(source: StockPostingSource): StockDirection | 0 {
  return SOURCE_DIRECTION[source]
}

/**
 * The signed quantity to store on a movement. Deduction/credit sources ignore
 * the sign the caller passes (an order line of "2" still deducts); an explicit
 * source keeps its own sign unless a direction is given.
 */
export function signedMovementQty(
  source: StockPostingSource,
  qty: number,
  direction?: StockDirection,
): number {
  const n = Number(qty)
  if (!Number.isFinite(n)) return 0
  const fixed = sourceDirection(source)
  if (fixed !== 0) return roundQty(Math.abs(n) * fixed)
  if (direction) return roundQty(Math.abs(n) * direction)
  return roundQty(n)
}

/** Three decimals — enough for grams, avoids float noise in sums/display. */
export function roundQty(n: number): number {
  if (!Number.isFinite(n)) return 0
  return Math.round(n * 1000) / 1000
}

// ── Canonical unit ──────────────────────────────────────────────────────

export interface StockItemLike {
  /** The item's free-text unit (default "EA"). Only a last-resort fallback. */
  unit?: string | null
  densityGramsPerMl?: number | null
  weightPerUnitGrams?: number | null
  /** The item's counting UOM dimension, when known (VOLUME / MASS / COUNT). */
  countingKind?: string | null
  furnitureType?: string | null
}

/** True when the item can convert volume/count lines into grams. */
export function hasDensityBridge(item: StockItemLike | null | undefined): boolean {
  return !!(item && (item.densityGramsPerMl != null || item.weightPerUnitGrams != null))
}

/**
 * The unit a movement for this item is stored in.
 *
 * `explodeRecipe` (and `canonicalQty`) record GRAMS when the item has a
 * density / unit-weight bridge, else the UOM base unit (`qty × conversionRatio`
 * — mL / g / ea). The label therefore is:
 *   bridge                    → G
 *   VOLUME counting UOM       → ML
 *   MASS counting UOM         → G
 *   COUNT counting UOM        → the item's unit string (EA / CASE / …)
 *   unknown counting UOM      → the item's unit string, else BASE (the
 *                               SwiftPOS drawdown convention)
 */
export function canonicalUnit(item: StockItemLike | null | undefined): string {
  if (hasDensityBridge(item)) return 'G'
  const kind = (item?.countingKind || '').toUpperCase()
  if (kind === 'VOLUME') return 'ML'
  if (kind === 'MASS') return 'G'
  if (kind === 'COUNT') return (item?.unit || 'EA').toUpperCase().trim() || 'EA'
  const unit = (item?.unit || '').toUpperCase().trim()
  return unit || 'BASE'
}

/** "850 G" / "1.25 KG" / "350 ML" / "2 EA" — with a leading minus when negative. */
export function formatStockQty(qty: number, unit: string): string {
  const value = roundQty(qty)
  const sign = value < 0 ? '-' : ''
  const abs = Math.abs(value)
  const label = (unit || '').toUpperCase()
  if (label === 'G') {
    const m = massDisplayUnit(abs)
    return `${sign}${m.qty} ${m.label}`
  }
  if (label === 'ML') {
    const v = volumeDisplayUnit(abs)
    return `${sign}${v.qty} ${v.label}`
  }
  return `${sign}${abs} ${label || 'BASE'}`
}

// ── Opening balance ─────────────────────────────────────────────────────

export interface OpeningItemLike extends StockItemLike {
  /** The physical count owned (Int, in the item's counting unit). */
  totalQty?: number | null
  /** The counting UOM's ratio to its base unit (default 1). */
  countingRatio?: number | null
}

/**
 * The opening ledger balance implied by `InventoryItem.totalQty`, converted into
 * the item's canonical unit so it is never mixed with a gram movement.
 *
 * `totalQty` is a COUNT in the item's counting unit, so:
 *   no bridge              → totalQty × ratio (base units — the canonical unit)
 *   MASS counting UOM      → totalQty × ratio (already grams)
 *   VOLUME + density       → totalQty × ratio × density (mL → g)
 *   COUNT + unit weight    → totalQty × ratio × weightPerUnit (ea → g)
 *
 * When a bridge exists but no conversion path does (a density-only item with no
 * counting UOM), `known` is false: the opening balance is UNKNOWN and the
 * preview says so rather than inventing one. The ledger is authoritative once a
 * `StockBalance` row exists.
 */
export function openingBalanceQty(item: OpeningItemLike | null | undefined): {
  qty: number
  unit: string
  known: boolean
} {
  const unit = canonicalUnit(item)
  if (!item) return { qty: 0, unit, known: false }

  const total = Number(item.totalQty) || 0
  const ratio = Number(item.countingRatio) > 0 ? Number(item.countingRatio) : 1
  const base = total * ratio

  if (!hasDensityBridge(item)) return { qty: roundQty(base), unit, known: true }

  const kind = (item.countingKind || '').toUpperCase()
  if (kind === 'MASS') return { qty: roundQty(base), unit: 'G', known: true }
  if (kind === 'VOLUME') {
    const density = Number(item.densityGramsPerMl)
    if (!density) return { qty: 0, unit: 'G', known: false }
    return { qty: roundQty(base * density), unit: 'G', known: true }
  }
  if (kind === 'COUNT') {
    const perUnit = Number(item.weightPerUnitGrams)
    if (!perUnit) return { qty: 0, unit: 'G', known: false }
    return { qty: roundQty(base * perUnit), unit: 'G', known: true }
  }
  // No counting UOM: a count can only be bridged by a unit weight.
  const perUnit = Number(item.weightPerUnitGrams)
  if (perUnit) return { qty: roundQty(total * perUnit), unit: 'G', known: true }
  return { qty: 0, unit: 'G', known: false }
}

// ── Aggregation ─────────────────────────────────────────────────────────

export interface QtyLine {
  inventoryItemId: string
  qty: number
}

/**
 * Sum lines per inventory item (an order can sell the same product twice, and
 * two products can draw the same ingredient). Zero / non-finite totals and
 * blank item ids are dropped — a movement of 0 is not a movement.
 */
export function aggregateQuantities(lines: readonly QtyLine[]): Map<string, number> {
  const out = new Map<string, number>()
  for (const line of lines) {
    const id = (line.inventoryItemId || '').trim()
    const qty = Number(line.qty)
    if (!id || !Number.isFinite(qty) || qty === 0) continue
    const next = roundQty((out.get(id) ?? 0) + qty)
    if (next === 0) out.delete(id)
    else out.set(id, next)
  }
  return out
}

// ── Idempotency keys ────────────────────────────────────────────────────

/** Collapse whitespace so a key is stable across formatting differences. */
function keyPart(value: string | null | undefined, fallback = 'ALL'): string {
  const text = String(value ?? '').trim().replace(/\s+/g, '_')
  return text || fallback
}

/**
 * `stock:<venueId>:<SOURCE>:<ref>` — the unique `StockPosting.idempotencyKey`.
 * Deterministic from the source record, never from a movement/line id (order
 * lines are deleted and recreated by a BEO push and by order edits).
 */
export function buildPostingKey(
  source: StockPostingSource,
  venueId: string,
  sourceRef?: string | null,
): string {
  return `stock:${keyPart(venueId, 'NO_VENUE')}:${source}:${keyPart(sourceRef)}`
}

/** One posting per order (automatic posting at FINALISED, P3). */
export function orderPostingKey(venueId: string, orderId: string): string {
  return buildPostingKey('ORDER', venueId, orderId)
}

/** One posting per closed venue day (manual day close, P1). */
export function orderDayPostingKey(venueId: string, date: string): string {
  return buildPostingKey('ORDER', venueId, `DAY:${date}`)
}

/** One posting per POS date range — an overlapping re-sync reuses the same key. */
export function swiftPosSalesPostingKey(venueId: string, from: string, to: string): string {
  return buildPostingKey('SWIFTPOS_SALES', venueId, `${from}..${to}`)
}

export function stocktakePostingKey(venueId: string, recordId: string): string {
  return buildPostingKey('STOCKTAKE', venueId, recordId)
}

export function receiptPostingKey(venueId: string, receiptId: string): string {
  return buildPostingKey('RECEIPT', venueId, receiptId)
}

export function wastePostingKey(venueId: string, wasteId: string): string {
  return buildPostingKey('WASTE', venueId, wasteId)
}

export function manualPostingKey(venueId: string, reference: string): string {
  return buildPostingKey('MANUAL', venueId, reference)
}

/** A posting can only ever be reversed once — the key is the posting id. */
export function reversalPostingKey(venueId: string, postingId: string): string {
  return buildPostingKey('REVERSAL', venueId, postingId)
}

// ── Preview shape ───────────────────────────────────────────────────────

export type StockWarningKind =
  /** Furniture / equipment rows are never deducted from a sale. */
  | 'FURNITURE'
  /** A receiving venue selling a shared product would deduct the owner's stock. */
  | 'SHARED_PRODUCT'
  /** No recipe and no unambiguous single serve — nothing to deduct, never guessed. */
  | 'UNRESOLVED_RECIPE'
  /** The movement would take this item below zero (allowed + warned; policy is P1). */
  | 'NEGATIVE_STOCK'
  /** The line's product or item no longer exists. */
  | 'MISSING_ITEM'
  /** No ledger balance yet and `totalQty` cannot be converted into the canonical unit. */
  | 'MISSING_OPENING_BALANCE'
  /** The SwiftPOS report is partial / truncated, so the total may be short. */
  | 'INCOMPLETE_SALES'
  /** Stocktake counts are Int; a gram-bridged item truncates. */
  | 'COUNT_UNIT_TRUNCATION'

export interface StockWarning {
  kind: StockWarningKind
  message: string
  /** Order reference / product name / record the warning is about. */
  ref?: string | null
  inventoryItemId?: string | null
}

/** Which number the preview used as the opening balance. */
export type StockBalanceSource = 'LEDGER' | 'OPENING_TOTAL_QTY'

export interface StockPreviewLine {
  inventoryItemId: string
  name: string
  /** Canonical unit label (G / ML / EA / BASE). */
  unit: string
  /** Positive quantity the source implies, in `unit`. */
  requiredQty: number
  /** The signed movement that WOULD be posted (a deduction is negative). */
  movementQty: number
  /** Opening balance used for the preview. */
  onHandQty: number
  balanceSource: StockBalanceSource
  /** onHandQty + movementQty (may be negative — warned, never clamped). */
  balanceAfter: number
}

export interface StockPreviewContext {
  date?: string | null
  from?: string | null
  to?: string | null
  recordId?: string | null
  /** Orders that contributed stock to an ORDER preview. */
  orders?: number
  /** Orders examined for the day (contributing + no-stock). */
  ordersScanned?: number
}

export interface StockPreviewTotals {
  lines: number
  /** Distinct inventory items (= one line per item). */
  items: number
  /** Items whose balance would go negative. */
  negative: number
}

export interface StockPreview {
  source: StockPostingSource
  venueId: string
  /** The key P1 posts with — a duplicate post is a 409, never a double count. */
  postingKey: string
  /** Always true in P0: the preview endpoint never writes anything. */
  readOnly: true
  context: StockPreviewContext
  totals: StockPreviewTotals
  lines: StockPreviewLine[]
  warnings: StockWarning[]
}

/**
 * Header counts for a preview. Quantities are deliberately NOT summed across
 * items — grams, millilitres and each are not additive.
 */
export function stockPreviewTotals(lines: readonly StockPreviewLine[]): StockPreviewTotals {
  let negative = 0
  for (const line of lines) {
    if (line.balanceAfter < 0) negative += 1
  }
  return {
    lines: lines.length,
    items: new Set(lines.map((line) => line.inventoryItemId)).size,
    negative,
  }
}
