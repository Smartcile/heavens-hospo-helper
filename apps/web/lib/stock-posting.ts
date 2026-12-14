// Stock posting — the pure, Prisma-free posting planner (#116 Phase 0).
//
// Turns "what a source implies" (a set of planned lines, each a positive
// canonical quantity per stock item) into the preview the read-only endpoint
// returns: one aggregated line per item, the opening balance, the signed
// movement that WOULD be posted, the resulting balance, and the warnings.
//
// The rules here are the ones the triage plan pins down:
//   - furniture / equipment is NEVER deducted (a serve or option can point at
//     any inventory row, including a table),
//   - a receiving venue selling another venue's shared product must not deduct
//     the owner's stock — those lines are skipped and reported,
//   - a recipe-less product only falls back to a serve when it is UNAMBIGUOUS
//     (exactly one stock serve); otherwise the line is UNRESOLVED, never guessed,
//   - negative stock is allowed and warned (the block/allow policy is P1).
//
// Nothing here imports Prisma. The DB half is `stock-posting.server.ts`.

import {
  aggregateQuantities,
  canonicalUnit,
  openingBalanceQty,
  roundQty,
  signedMovementQty,
  stockPreviewTotals,
  type OpeningItemLike,
  type StockDirection,
  type StockItemLike,
  type StockPostingSource,
  type StockPreview,
  type StockPreviewContext,
  type StockPreviewLine,
  type StockWarning,
} from './stock-ledger'

// ── Warning builders ────────────────────────────────────────────────────

export function furnitureWarning(itemName: string, ref?: string | null): StockWarning {
  return {
    kind: 'FURNITURE',
    message: `${itemName} IS FURNITURE / EQUIPMENT — NEVER DEDUCTED FROM A SALE`,
    ref: ref ?? null,
  }
}

export function sharedProductWarning(args: {
  productName: string
  ownerVenueId: string
  ref?: string | null
}): StockWarning {
  return {
    kind: 'SHARED_PRODUCT',
    message: `${args.productName} IS A SHARED PRODUCT — SELLING IT WOULD DEDUCT THE OWNER VENUE'S STOCK (SKIPPED)`,
    ref: args.ref ?? null,
  }
}

export function unresolvedRecipeWarning(args: {
  productName: string
  reason: string
  ref?: string | null
}): StockWarning {
  return {
    kind: 'UNRESOLVED_RECIPE',
    message: `${args.productName} — ${args.reason}`,
    ref: args.ref ?? null,
  }
}

export function missingItemWarning(id: string, ref?: string | null): StockWarning {
  return {
    kind: 'MISSING_ITEM',
    message: `STOCK ITEM ${id} NO LONGER EXISTS`,
    ref: ref ?? null,
    inventoryItemId: id,
  }
}

export function negativeStockWarning(line: Pick<StockPreviewLine, 'name' | 'unit' | 'balanceAfter' | 'inventoryItemId'>): StockWarning {
  return {
    kind: 'NEGATIVE_STOCK',
    message: `${line.name} WOULD GO TO ${roundQty(line.balanceAfter)} ${line.unit} (NEGATIVE — ALLOWED, P1 ADDS THE POLICY)`,
    inventoryItemId: line.inventoryItemId,
  }
}

export function countTruncationWarning(itemName: string, inventoryItemId?: string | null): StockWarning {
  return {
    kind: 'COUNT_UNIT_TRUNCATION',
    message: `${itemName} IS COUNTED IN GRAMS — THE STOCKTAKE COUNT IS A WHOLE NUMBER, SO PART UNITS ARE LOST`,
    inventoryItemId: inventoryItemId ?? null,
  }
}

export function missingOpeningBalanceWarning(itemName: string, inventoryItemId?: string | null): StockWarning {
  return {
    kind: 'MISSING_OPENING_BALANCE',
    message: `${itemName} HAS NO LEDGER BALANCE AND THE PHYSICAL COUNT CANNOT BE CONVERTED — THE OPENING BALANCE IS UNKNOWN`,
    inventoryItemId: inventoryItemId ?? null,
  }
}

// ── Source rules ────────────────────────────────────────────────────────

/** True for a furniture / equipment row (never a stock deduction target). */
export function isFurnitureItem(item: Pick<StockItemLike, 'furnitureType'> | null | undefined): boolean {
  return !!item?.furnitureType
}

/** Is the product being sold by the venue that owns its stock? */
export function productStockScope(args: {
  productVenueId?: string | null
  sellingVenueId: string
}): 'LOCAL' | 'SHARED' {
  const owner = (args.productVenueId || '').trim()
  if (!owner || owner === args.sellingVenueId) return 'LOCAL'
  return 'SHARED'
}

export interface ServeLike {
  recipeId?: string | null
  inventoryItemId?: string | null
  qty?: number | null
}

/**
 * How a sold product is expanded:
 *   RECIPE        the product's own recipe (exploded live at post time),
 *   SINGLE_SERVE  a recipe-less product with exactly ONE stock serve,
 *   UNRESOLVED    nothing to deduct — reported, never guessed.
 */
export type ProductBasis =
  | { kind: 'RECIPE'; recipeId: string }
  | { kind: 'SINGLE_SERVE'; serve: ServeLike }
  | { kind: 'UNRESOLVED'; reason: string }

export function resolveProductBasis(args: {
  recipeId?: string | null
  serves?: readonly ServeLike[]
}): ProductBasis {
  if (args.recipeId) return { kind: 'RECIPE', recipeId: args.recipeId }
  const usable = (args.serves ?? []).filter((s) => !!s.recipeId || !!s.inventoryItemId)
  if (usable.length === 1) return { kind: 'SINGLE_SERVE', serve: usable[0] }
  if (usable.length === 0) {
    return { kind: 'UNRESOLVED', reason: 'NO RECIPE AND NO STOCK SERVE — NOTHING TO DEDUCT' }
  }
  return {
    kind: 'UNRESOLVED',
    reason: `${usable.length} SERVES AND NO RECIPE — A RECIPE-LESS PRODUCT WITH SEVERAL SERVES IS NEVER GUESSED`,
  }
}

/** The signed change a stocktake implies: counted − on hand. */
export function stocktakeDelta(countedQty: number, onHandQty: number): number {
  const delta = roundQty((Number(countedQty) || 0) - (Number(onHandQty) || 0))
  return Math.abs(delta) < 0.0005 ? 0 : delta
}

// ── Preview builder ─────────────────────────────────────────────────────

export interface PlannedLine {
  inventoryItemId: string
  name: string
  /** Positive canonical quantity the source implies, in the item's unit. */
  qty: number
  /** Density / unit / furniture snapshot used for the canonical unit + rules. */
  item?: StockItemLike | null
  /** Order reference / product name, echoed on the warning rows. */
  ref?: string | null
  /** Per-line sign for explicit sources (a stocktake delta, a reversal credit). */
  direction?: StockDirection
}

export interface BalanceSnapshot {
  qty: number
  unit?: string | null
  source: 'LEDGER' | 'OPENING_TOTAL_QTY'
  /**
   * False when there is no ledger row and `totalQty` cannot be converted into
   * the canonical unit (e.g. a density-only item with no counting UOM). The
   * preview then says the opening balance is unknown instead of guessing.
   */
  known?: boolean
}

/**
 * The opening balance for an item: the ledger cache when it exists, else the
 * `totalQty` opening baseline converted into the canonical unit. Pure so the
 * "balance fallback" rule is unit-testable without Prisma.
 */
export function balanceSnapshotFor(
  item: OpeningItemLike | null | undefined,
  ledgerRow?: { qty: number; unit?: string | null } | null,
): BalanceSnapshot {
  if (ledgerRow) {
    return {
      qty: roundQty(Number(ledgerRow.qty) || 0),
      unit: ledgerRow.unit ?? canonicalUnit(item),
      source: 'LEDGER',
      known: true,
    }
  }
  const opening = openingBalanceQty(item)
  return { qty: opening.qty, unit: opening.unit, source: 'OPENING_TOTAL_QTY', known: opening.known }
}

export interface BuildStockPreviewArgs {
  source: StockPostingSource
  venueId: string
  postingKey: string
  lines: readonly PlannedLine[]
  /** Opening balance per item. Missing = 0 on the OPENING_TOTAL_QTY basis. */
  balances?: ReadonlyMap<string, BalanceSnapshot>
  /** Warnings the source already knows about (shared products, unresolved lines). */
  warnings?: readonly StockWarning[]
  /** Default sign for explicit sources (Stocktake / Manual / Reversal). */
  direction?: StockDirection
  context?: StockPreviewContext
}

/**
 * Build the read-only preview. Lines aggregate per item, furniture is skipped
 * with a warning, and every line carries the balance the movement would leave.
 */
export function buildStockPreview(args: BuildStockPreviewArgs): StockPreview {
  const warnings: StockWarning[] = [...(args.warnings ?? [])]

  // Aggregate first: two products drawing the same ingredient are one movement.
  const totals = aggregateQuantities(
    args.lines
      .filter((line) => line.inventoryItemId && Number(line.qty) > 0)
      .map((line) => ({ inventoryItemId: line.inventoryItemId, qty: line.qty })),
  )

  // Keep the first snapshot per item for the canonical unit + rules.
  const itemsById = new Map<string, PlannedLine>()
  for (const line of args.lines) {
    if (!itemsById.has(line.inventoryItemId)) itemsById.set(line.inventoryItemId, line)
  }

  const lines: StockPreviewLine[] = []
  for (const [inventoryItemId, requiredQty] of totals) {
    const planned = itemsById.get(inventoryItemId)
    const item = planned?.item ?? null
    const name = planned?.name || 'UNKNOWN ITEM'

    if (isFurnitureItem(item)) {
      warnings.push(furnitureWarning(name, planned?.ref ?? null))
      continue
    }

    const unit = canonicalUnit(item)
    const movementQty = roundQty(
      signedMovementQty(args.source, requiredQty, planned?.direction ?? args.direction),
    )
    if (movementQty === 0) continue

    const balance = args.balances?.get(inventoryItemId)
    const onHandQty = roundQty(balance?.qty ?? 0)
    const balanceAfter = roundQty(onHandQty + movementQty)

    if (balance && balance.known === false) {
      warnings.push(missingOpeningBalanceWarning(name, inventoryItemId))
    }

    lines.push({
      inventoryItemId,
      name,
      unit,
      requiredQty,
      movementQty,
      onHandQty,
      balanceSource: balance?.source ?? 'OPENING_TOTAL_QTY',
      balanceAfter,
    })
  }

  lines.sort((a, b) => a.name.localeCompare(b.name))

  for (const line of lines) {
    if (line.balanceAfter < 0) warnings.push(negativeStockWarning(line))
  }

  return {
    source: args.source,
    venueId: args.venueId,
    postingKey: args.postingKey,
    readOnly: true,
    context: args.context ?? {},
    totals: stockPreviewTotals(lines),
    lines,
    warnings,
  }
}

/**
 * The sum an ordinary deduction takes off an item — the number a "would leave"
 * column shows. Kept here so the UI never re-derives a sign.
 */
export function deductedQty(line: Pick<StockPreviewLine, 'movementQty'>): number {
  return Math.abs(Math.min(0, line.movementQty))
}
