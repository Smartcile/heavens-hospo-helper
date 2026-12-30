// Stock posting — the Prisma-backed, READ-ONLY half of #116 Phase 0.
//
// It builds the preview a manager reviews before anything is posted: the
// per-item quantities an order day / a SwiftPOS range / a completed stocktake
// implies, the current ledger balance (falling back to `InventoryItem.totalQty`
// as the opening baseline), the warnings and the proposed idempotency key.
//
// The deduction content is computed LIVE at preview time from the product's
// recipe (`explodeRecipeForDrawdown`, which stops at stocked made products and
// draws their backing stock item) plus the customer's selected option
// drawdowns. The
// frozen `WooOrderItem.explodedIngredients` blob is deliberately NEVER read: it
// is only written by the dormant Woo sync, so a manual order or a BEO pre-order
// would otherwise under-deduct.
//
// Nothing in this file writes. P1 adds the posting transaction
// (`lib/stock-ledger.server.ts`), the reversal and the ON HAND column.

import { prisma } from '@hospo-ops/db'
import { explodeRecipeForDrawdown } from './inventory-engine'
import { canonicalQty, type ItemLike, type UomLike } from './unit-convert'
import { mergeDrawdown, type DrawdownChoice, type DrawdownWarning } from './order-drawdown'
import { loadChoiceDrawdowns } from './order-drawdown.server'
import { normaliseOrderOptions } from './order-options'
import { computeSwiftPosConsumption } from './swiftpos-consumption.server'
import { runSwiftPosSalesReport } from './swiftpos-sales.server'
import {
  openingBalanceQty,
  orderDayPostingKey,
  roundQty,
  stocktakePostingKey,
  swiftPosSalesPostingKey,
  type OpeningItemLike,
  type StockPreview,
  type StockWarning,
} from './stock-ledger'
import {
  balanceSnapshotFor,
  buildStockPreview,
  countTruncationWarning,
  missingItemWarning,
  missingOpeningBalanceWarning,
  productStockScope,
  resolveProductBasis,
  sharedProductWarning,
  stocktakeDelta,
  unresolvedRecipeWarning,
  type BalanceSnapshot,
  type PlannedLine,
} from './stock-posting'

/** A preview result the route can map straight onto an HTTP response. */
export type StockPreviewResult =
  | { ok: true; preview: StockPreview }
  | { ok: false; status: number; body: { error: string } }

// ── Shared loading ──────────────────────────────────────────────────────

const ITEM_SELECT = {
  id: true,
  name: true,
  unit: true,
  totalQty: true,
  densityGramsPerMl: true,
  weightPerUnitGrams: true,
  furnitureType: true,
  deletedAt: true,
  countingUnit: { select: { kind: true, conversionRatio: true } },
} as const

type ItemRow = {
  id: string
  name: string
  unit: string
  totalQty: number
  densityGramsPerMl: number | null
  weightPerUnitGrams: number | null
  furnitureType: string | null
  deletedAt: Date | null
  countingUnit: { kind: string; conversionRatio: number } | null
}

function toStockItem(row: ItemRow): OpeningItemLike {
  return {
    unit: row.unit,
    densityGramsPerMl: row.densityGramsPerMl,
    weightPerUnitGrams: row.weightPerUnitGrams,
    furnitureType: row.furnitureType,
    countingKind: row.countingUnit?.kind ?? null,
    totalQty: row.totalQty,
    countingRatio: row.countingUnit?.conversionRatio ?? 1,
  }
}

async function loadItems(itemIds: readonly string[]): Promise<Map<string, ItemRow>> {
  const ids = [...new Set(itemIds.filter(Boolean))]
  if (ids.length === 0) return new Map()
  const rows = await prisma.inventoryItem.findMany({
    where: { id: { in: ids } },
    select: ITEM_SELECT,
  })
  return new Map(rows.map((row) => [row.id, row]))
}

/** The ledger cache rows for these items (soft-deleted rows are ignored). */
async function loadLedgerBalances(
  itemIds: readonly string[],
): Promise<Map<string, { qty: number; unit: string | null }>> {
  const ids = [...new Set(itemIds.filter(Boolean))]
  if (ids.length === 0) return new Map()
  const rows = await prisma.stockBalance.findMany({
    where: { inventoryItemId: { in: ids }, deletedAt: null },
    select: { inventoryItemId: true, qty: true, unit: true },
  })
  return new Map(rows.map((row) => [row.inventoryItemId, { qty: row.qty, unit: row.unit }]))
}

/** The opening balance per item: ledger first, else totalQty (converted). */
function buildBalances(
  items: ReadonlyMap<string, ItemRow>,
  ledger: ReadonlyMap<string, { qty: number; unit: string | null }>,
): Map<string, BalanceSnapshot> {
  const out = new Map<string, BalanceSnapshot>()
  for (const [id, row] of items) {
    out.set(id, balanceSnapshotFor(toStockItem(row), ledger.get(id) ?? null))
  }
  return out
}

/** Turn a canonical-qty tally into planned lines, reporting purged items. */
function planFromTally(
  tally: ReadonlyMap<string, number>,
  items: ReadonlyMap<string, ItemRow>,
  refById: ReadonlyMap<string, string> = new Map(),
): { lines: PlannedLine[]; warnings: StockWarning[] } {
  const lines: PlannedLine[] = []
  const warnings: StockWarning[] = []

  for (const [inventoryItemId, qty] of tally) {
    if (!Number.isFinite(qty) || qty === 0) continue
    const row = items.get(inventoryItemId)
    if (!row || row.deletedAt) {
      warnings.push(missingItemWarning(inventoryItemId, refById.get(inventoryItemId) ?? null))
      continue
    }
    lines.push({
      inventoryItemId,
      name: row.name,
      qty: Math.abs(roundQty(qty)),
      item: toStockItem(row),
      ref: refById.get(inventoryItemId) ?? null,
    })
  }

  return { lines, warnings }
}

function addToTally(tally: Map<string, number>, extra: ReadonlyMap<string, number>): void {
  for (const [id, qty] of extra) {
    if (!Number.isFinite(qty) || qty === 0) continue
    tally.set(id, roundQty((tally.get(id) ?? 0) + qty))
  }
}

async function safeExplode(
  recipeId: string,
  multiplier: number,
  productName: string,
  warnings: StockWarning[],
  ref?: string | null,
): Promise<Map<string, number>> {
  try {
    // Made-stock aware (#666 Phase 2a): a stocked child recipe is drawn as its
    // backing stock item (never silently exploded) and its short/unknown
    // on-hand warnings are surfaced on the preview.
    const result = await explodeRecipeForDrawdown(recipeId, multiplier, prisma)
    for (const warning of result.warnings) {
      warnings.push(
        unresolvedRecipeWarning({
          productName,
          reason: warning.message,
          ref,
        }),
      )
    }
    return result.quantities
  } catch (e) {
    warnings.push(
      unresolvedRecipeWarning({
        productName,
        reason: `RECIPE COULD NOT BE EXPLODED — ${(e as Error).message}`,
        ref,
      }),
    )
    return new Map()
  }
}

// ── ORDER preview (a closed venue day) ──────────────────────────────────

export interface OrderPreviewArgs {
  venueId: string
  /** Venue-local service date, `YYYY-MM-DD`. */
  date: string
}

/**
 * Preview the posting a closed venue day implies. Orders in scope are the ones
 * whose stock has left the building: `opStatus FINALISED` or `status COMPLETED`,
 * and never cancelled on EITHER lifecycle (the Woo status and our operational
 * status are independent).
 */
export async function previewOrderPosting({ venueId, date }: OrderPreviewArgs): Promise<StockPreviewResult> {
  const orders = await prisma.wooOrder.findMany({
    where: {
      venueId,
      deletedAt: null,
      serviceDate: new Date(`${date}T00:00:00.000Z`),
      status: { not: 'CANCELLED' },
      opStatus: { not: 'CANCELLED' },
      OR: [{ opStatus: 'FINALISED' }, { status: 'COMPLETED' }],
    },
    select: {
      id: true,
      orderNumber: true,
      wooOrderId: true,
      items: {
        select: {
          qty: true,
          // The option snapshot — the live choice drawdown is resolved below.
          options: true,
          menuItem: {
            select: {
              id: true,
              name: true,
              venueId: true,
              recipeId: true,
              deletedAt: true,
              serves: {
                where: { deletedAt: null },
                select: {
                  recipeId: true,
                  inventoryItemId: true,
                  qty: true,
                  uom: { select: { id: true, name: true, baseUnit: true, conversionRatio: true, kind: true } },
                  inventoryItem: { select: { densityGramsPerMl: true, weightPerUnitGrams: true } },
                },
              },
            },
          },
        },
      },
    },
    orderBy: [{ serviceTime: 'asc' }, { createdAt: 'asc' }],
  })

  const warnings: StockWarning[] = []
  const tally = new Map<string, number>()
  const contributingOrders = new Set<string>()

  // One query for every selected choice's drawdown, whatever the order count.
  const choiceIds = orders.flatMap((order) =>
    order.items.flatMap((line) => normaliseOrderOptions(line.options).map((o) => o.choiceId)),
  )
  const drawdownByChoice = await loadChoiceDrawdowns(choiceIds)

  for (const order of orders) {
    const ref = order.wooOrderId
      ? `#${order.wooOrderId}`
      : order.orderNumber ?? order.id.slice(0, 8).toUpperCase()

    for (const line of order.items) {
      const product = line.menuItem
      if (!product || product.deletedAt) {
        warnings.push({ kind: 'MISSING_ITEM', message: `${ref} — PRODUCT NO LONGER EXISTS`, ref })
        continue
      }

      if (productStockScope({ productVenueId: product.venueId, sellingVenueId: venueId }) === 'SHARED') {
        warnings.push(
          sharedProductWarning({ productName: product.name, ownerVenueId: product.venueId, ref }),
        )
        continue
      }

      const qty = Number(line.qty) || 0
      if (qty <= 0) continue

      const basis = resolveProductBasis({ recipeId: product.recipeId, serves: product.serves })
      let base: Map<string, number>
      if (basis.kind === 'RECIPE') {
        base = await safeExplode(basis.recipeId, qty, product.name, warnings, ref)
      } else if (basis.kind === 'SINGLE_SERVE') {
        base = await serveDrawdown(basis.serve, qty, product.name, warnings, ref)
      } else {
        warnings.push(unresolvedRecipeWarning({ productName: product.name, reason: basis.reason, ref }))
        continue
      }

      const choices = normaliseOrderOptions(line.options)
        .map((option) => drawdownByChoice.get(option.choiceId))
        .filter((choice): choice is DrawdownChoice => !!choice)
      for (const choice of choices) {
        if (choice.warning) {
          warnings.push(
            unresolvedRecipeWarning({
              productName: product.name,
              reason: `OPTION — ${choice.warning}`,
              ref,
            }),
          )
        }
      }

      // REMOVE choices subtract from this line's build (clamped at 0) and
      // report when the parent build did not contain the component.
      const mergeWarnings: DrawdownWarning[] = []
      const merged = mergeDrawdown(base, choices, qty, mergeWarnings)
      for (const warning of mergeWarnings) {
        warnings.push(
          unresolvedRecipeWarning({
            productName: product.name,
            reason: `OPTION — ${warning.message}`,
            ref,
          }),
        )
      }
      if (![...merged.values()].some((value) => Number.isFinite(value) && value !== 0)) continue
      addToTally(tally, merged)
      contributingOrders.add(order.id)
    }
  }

  const items = await loadItems([...tally.keys()])
  const ledger = await loadLedgerBalances([...items.keys()])
  const planned = planFromTally(tally, items)

  const preview = buildStockPreview({
    source: 'ORDER',
    venueId,
    postingKey: orderDayPostingKey(venueId, date),
    lines: planned.lines,
    balances: buildBalances(items, ledger),
    warnings: [...warnings, ...planned.warnings],
    context: { date, orders: contributingOrders.size, ordersScanned: orders.length },
  })

  return { ok: true, preview }
}

/** One serve's drawdown for `qty` sold units (a recipe-less single-serve product). */
async function serveDrawdown(
  serve: { recipeId?: string | null; inventoryItemId?: string | null; qty?: number | null; uom?: UomLike | null; inventoryItem?: ItemLike | null },
  qty: number,
  productName: string,
  warnings: StockWarning[],
  ref?: string | null,
): Promise<Map<string, number>> {
  const draws = qty * (Number(serve.qty) || 1)
  if (serve.inventoryItemId) {
    if (!serve.uom) {
      warnings.push(
        unresolvedRecipeWarning({ productName, reason: 'A STOCK SERVE HAS NO UNIT — NOTHING TO CONVERT', ref }),
      )
      return new Map()
    }
    return new Map([
      [serve.inventoryItemId, canonicalQty(draws, serve.uom, serve.inventoryItem ?? null)],
    ])
  }
  if (serve.recipeId) return safeExplode(serve.recipeId, draws, productName, warnings, ref)
  warnings.push(unresolvedRecipeWarning({ productName, reason: 'A SERVE HAS NO TARGET', ref }))
  return new Map()
}

// ── SWIFTPOS_SALES preview (a reported date range) ──────────────────────

export interface SwiftPosPreviewArgs {
  venueId: string
  from: string
  to: string
}

/**
 * Preview the posting a SwiftPOS sales range implies. The consumption engine
 * already explodes MADE serves live and draws pour/bottle serves through
 * `canonicalQty`, so this reuses it and only adds the ledger shape.
 */
export async function previewSwiftPosSalesPosting({
  venueId,
  from,
  to,
}: SwiftPosPreviewArgs): Promise<StockPreviewResult> {
  const report = await runSwiftPosSalesReport({ venueId, from, to })
  if (!report.ok) {
    return {
      ok: false,
      status: report.status,
      body: { error: String(report.body.error ?? 'SWIFTPOS SALES FAILED') },
    }
  }

  const consumption = await computeSwiftPosConsumption(venueId, report.combined.sales)
  const warnings: StockWarning[] = []

  // A partial / truncated report must never read as "this is all that sold" —
  // the posting would silently miss sales.
  const failedCalls = report.combined.groups.filter((group) => !group.ok)
  if (report.combined.partial) {
    const detail = failedCalls
      .map((group) => group.label || 'A LOCATION/TERMINAL')
      .slice(0, 3)
      .join(', ')
    warnings.push({
      kind: 'INCOMPLETE_SALES',
      message: `SWIFTPOS REPORT IS PARTIAL — ${failedCalls.length} CALL(S) FAILED${
        detail ? ` (${detail})` : ''
      }; THE DEDUCTION WOULD MISS THESE SALES`,
    })
  }
  if (report.combined.truncated) {
    warnings.push({
      kind: 'INCOMPLETE_SALES',
      message: 'SWIFTPOS HIT ITS ROW CAP — THE SALES TOTAL MAY BE CUT SHORT',
    })
  }

  for (const sale of consumption.unmatched) {
    warnings.push({
      kind: 'UNRESOLVED_RECIPE',
      message: `${sale.inventoryCode} — NO PRODUCT IS LINKED TO THIS SWIFTPOS CODE`,
      ref: sale.label,
    })
  }
  for (const error of consumption.errors) {
    warnings.push({ kind: 'UNRESOLVED_RECIPE', message: error })
  }

  const tally = new Map<string, number>()
  for (const row of consumption.drawdown) addToTally(tally, new Map([[row.inventoryItemId, row.qty]]))

  const items = await loadItems([...tally.keys()])
  const ledger = await loadLedgerBalances([...items.keys()])
  const planned = planFromTally(tally, items)

  const preview = buildStockPreview({
    source: 'SWIFTPOS_SALES',
    venueId,
    postingKey: swiftPosSalesPostingKey(venueId, from, to),
    lines: planned.lines,
    balances: buildBalances(items, ledger),
    warnings: [...warnings, ...planned.warnings],
    context: { from, to },
  })

  return { ok: true, preview }
}

// ── STOCKTAKE preview (a completed count) ───────────────────────────────

export interface StocktakePreviewArgs {
  venueId: string
  recordId: string
}

/**
 * Preview the posting a COMPLETED stocktake implies: the movement is the delta
 * between the counted quantity and the current balance, so the ledger lands on
 * the count. A count in progress is refused — half-counted lines would post a
 * huge false deduction.
 */
export async function previewStocktakePosting({
  venueId,
  recordId,
}: StocktakePreviewArgs): Promise<StockPreviewResult> {
  const record = await prisma.stocktakeRecord.findFirst({
    where: { id: recordId, venueId, deletedAt: null },
    select: {
      id: true,
      date: true,
      status: true,
      lineItems: {
        select: { itemId: true, countedQuantity: true, item: { select: ITEM_SELECT } },
      },
    },
  })
  if (!record) return { ok: false, status: 404, body: { error: 'STOCKTAKE NOT FOUND' } }
  if (record.status !== 'COMPLETED') {
    return { ok: false, status: 409, body: { error: 'FINISH THE COUNT BEFORE PREVIEWING THE POSTING' } }
  }

  const items = new Map<string, ItemRow>()
  for (const line of record.lineItems) {
    if (line.item) items.set(line.itemId, line.item)
  }
  const ledger = await loadLedgerBalances([...items.keys()])
  const balances = buildBalances(items, ledger)

  const warnings: StockWarning[] = []
  const lines: PlannedLine[] = []

  for (const line of record.lineItems) {
    const row = items.get(line.itemId)
    if (!row || row.deletedAt) {
      warnings.push(missingItemWarning(line.itemId))
      continue
    }
    const balance = balances.get(line.itemId)

    // The counted quantity is an Int in `InventoryItem.unit`, while the balance
    // is in the CANONICAL unit (grams for any density / unit-weight item,
    // EA × ratio for a COUNT UOM). Converting the count the same way as the
    // opening balance is the only way the delta is meaningful — comparing an EA
    // count to a gram balance would post a nonsense movement.
    if (!balance || balance.known === false) {
      warnings.push(missingOpeningBalanceWarning(row.name, line.itemId))
      continue
    }
    const counted = openingBalanceQty({ ...toStockItem(row), totalQty: line.countedQuantity })
    if (!counted.known) {
      warnings.push(missingOpeningBalanceWarning(row.name, line.itemId))
      continue
    }

    const delta = stocktakeDelta(counted.qty, balance.qty)
    if (delta === 0) continue

    if (row.densityGramsPerMl != null || row.weightPerUnitGrams != null) {
      warnings.push(countTruncationWarning(row.name, line.itemId))
    }

    lines.push({
      inventoryItemId: line.itemId,
      name: row.name,
      qty: Math.abs(delta),
      direction: delta < 0 ? -1 : 1,
      item: toStockItem(row),
    })
  }

  const preview = buildStockPreview({
    source: 'STOCKTAKE',
    venueId,
    postingKey: stocktakePostingKey(venueId, recordId),
    lines,
    balances,
    warnings,
    context: {
      recordId,
      date: record.date ? record.date.toISOString().slice(0, 10) : null,
    },
  })

  return { ok: true, preview }
}
