import { PrismaClient, Prisma } from '@prisma/client'
import { toGrams } from '@/lib/unit-convert'
import { canonicalQty, uomKind, type ItemLike, type UomLike } from '@/lib/unit-convert'
import { canonicalUnit, openingBalanceQty, type OpeningItemLike } from '@/lib/stock-ledger'

/**
 * explodeRecipe — recursive BOM explosion.
 *
 * Returns a Map<inventoryItemId, qty> where the qty is canonicalised PER ITEM:
 *  - an item with density data (densityGramsPerMl or weightPerUnitGrams)
 *    reports GRAMS — every line for it routes through toGrams, so a recipe
 *    using both 1 CUP and 500 G of the same item sums correctly instead of
 *    adding mL to g;
 *  - an item with no density keeps the legacy base-unit sum
 *    (qty × uom.conversionRatio — mL for volume bases, g for mass bases).
 *
 * A line that cannot convert (e.g. a COUNT line on an item that only has a
 * density) falls back to the base-unit figure rather than being dropped.
 */
export async function explodeRecipe(
  recipeId: string,
  quantityMultiplier: number,
  prisma: PrismaClient,
  visitedRecipeIds: Set<string> = new Set(),
): Promise<Map<string, number>> {
  if (visitedRecipeIds.has(recipeId)) {
    throw new Error(`Circular recipe reference: ${recipeId}`)
  }
  visitedRecipeIds.add(recipeId)

  const recipe = await prisma.recipe.findUniqueOrThrow({
    where: { id: recipeId },
    include: {
      yieldUnit: true,
      lineItems: {
        include: {
          uom: true,
          inventoryItem: true,
          childRecipe: { include: { yieldUnit: true } },
          ingredientReference: true,
        },
        orderBy: { sortOrder: 'asc' },
      },
    },
  })

  const result = new Map<string, number>()

  for (const li of recipe.lineItems) {
    // Pantry-bible lines (IngredientReference) are knowledge, not stock —
    // they carry density/unit-weight but no inventory row, so they never
    // participate in stock explosion.
    if (li.ingredientReferenceId) continue

    const lineBaseQty = li.qty * quantityMultiplier * li.uom.conversionRatio

    if (li.inventoryItemId) {
      if (lineBaseQty > 0) {
        const item = li.inventoryItem
        const hasBridge = !!item && (item.densityGramsPerMl != null || item.weightPerUnitGrams != null)
        const grams = hasBridge ? toGrams(li.qty * quantityMultiplier, li.uom, item) : null
        const addend = grams != null ? grams : lineBaseQty
        const current = result.get(li.inventoryItemId) ?? 0
        result.set(li.inventoryItemId, current + addend)
      }
    } else if (li.childRecipeId && li.childRecipe) {
      const subYieldBase = li.childRecipe.yieldQty * li.childRecipe.yieldUnit.conversionRatio
      const subMultiplier = lineBaseQty / subYieldBase

      const subResult = await explodeRecipe(
        li.childRecipeId,
        subMultiplier,
        prisma,
        new Set(visitedRecipeIds),
      )
      for (const [itemId, qty] of subResult) {
        const current = result.get(itemId) ?? 0
        result.set(itemId, current + qty)
      }
    }
  }

  return result
}

export type ExplodedIngredient = {
  inventoryItemId: string
  requiredBaseQty: number
}

// ── Made-stock drawdown (#666 Phase 2a) ─────────────────────────────────
//
// `explodeRecipeForDrawdown` is the DRAWDOWN twin of `explodeRecipe`. COGS keeps
// using `explodeRecipe` (standard cost always sums the underlying ingredients);
// a sale/order drawdown instead STOPS at any stocked recipe (`stockItemId`) and
// draws its backing InventoryItem in yield units. It never silently explodes a
// stocked recipe, and warns on a short or unknown on-hand balance. Nothing here
// writes stock — the ledger posting is a separate feature (#116).

export type RecipeDrawdownWarningKind =
  | 'STOCKED_RECIPE_SHORT'
  | 'STOCKED_RECIPE_UNKNOWN_ON_HAND'
  | 'STOCKED_RECIPE_UNIT_MISMATCH'
  | 'STOCKED_RECIPE_MISSING_ITEM'

export interface RecipeDrawdownWarning {
  kind: RecipeDrawdownWarningKind
  recipeId: string
  recipeName: string
  inventoryItemId?: string | null
  inventoryItemName?: string | null
  message: string
}

export interface RecipeDrawdownExplosion {
  /** Canonical quantities per drawn inventory item (same units as explodeRecipe). */
  quantities: Map<string, number>
  /** Made-stock warnings (short / unknown on-hand / unconvertible line). */
  warnings: RecipeDrawdownWarning[]
}

type StockItemPayload = {
  id: string
  name: string
  unit: string
  totalQty: number
  densityGramsPerMl: number | null
  weightPerUnitGrams: number | null
  deletedAt: Date | null
  countingUnit: { kind: string; conversionRatio: number } | null
  stockBalance: { qty: number; unit: string | null; deletedAt: Date | null } | null
}

type StockedRecipePayload = {
  id: string
  name: string
  yieldQty: number
  yieldUnit: UomLike
  stockItemId: string | null
  stockItem: StockItemPayload | null
}

const DRAWDOWN_STOCK_ITEM_INCLUDE = {
  countingUnit: { select: { kind: true, conversionRatio: true } },
  stockBalance: { select: { qty: true, unit: true, deletedAt: true } },
} as const

const DRAWDOWN_RECIPE_INCLUDE = {
  yieldUnit: true,
  stockItem: { include: DRAWDOWN_STOCK_ITEM_INCLUDE },
  lineItems: {
    include: {
      uom: true,
      inventoryItem: true,
      childRecipe: {
        include: {
          yieldUnit: true,
          stockItem: { include: DRAWDOWN_STOCK_ITEM_INCLUDE },
        },
      },
      ingredientReference: true,
    },
    orderBy: { sortOrder: 'asc' as const },
  },
} satisfies Prisma.RecipeInclude

interface DrawdownStockTally {
  recipeId: string
  recipeName: string
  inventoryItemId: string
  inventoryItemName: string
  unit: string
  requiredQty: number
  onHandQty: number | null
  unknownReason: string | null
}

interface DrawdownContext {
  quantities: Map<string, number>
  warnings: RecipeDrawdownWarning[]
  stocked: Map<string, DrawdownStockTally>
}

const fmtQty = (n: number) => String(Math.round(n * 1000) / 1000)

function resolveDrawdownOnHand(item: StockItemPayload): {
  onHandQty: number | null
  unknownReason: string | null
} {
  if (item.deletedAt) return { onHandQty: null, unknownReason: 'BACKING ITEM IS DELETED' }
  // Ledger balance wins when it exists; until #116 P1 posts movements the
  // opening baseline is the physical `totalQty` count converted canonically.
  const ledger = item.stockBalance && !item.stockBalance.deletedAt ? item.stockBalance : null
  if (ledger) return { onHandQty: Number(ledger.qty) || 0, unknownReason: null }
  const opening = openingBalanceQty({
    unit: item.unit,
    densityGramsPerMl: item.densityGramsPerMl,
    weightPerUnitGrams: item.weightPerUnitGrams,
    countingKind: item.countingUnit?.kind ?? null,
    countingRatio: item.countingUnit?.conversionRatio ?? 1,
    totalQty: item.totalQty,
  } as OpeningItemLike)
  if (!opening.known) return { onHandQty: null, unknownReason: 'NO CONVERTIBLE COUNT' }
  return { onHandQty: opening.qty, unknownReason: null }
}

function drawStockedRecipe(
  recipe: Pick<StockedRecipePayload, 'id' | 'name' | 'stockItemId' | 'stockItem'>,
  yieldUnits: number,
  yieldUnit: UomLike,
  ctx: DrawdownContext,
): void {
  if (!(yieldUnits > 0)) return
  const item = recipe.stockItem
  if (!recipe.stockItemId || !item) {
    ctx.warnings.push({
      kind: 'STOCKED_RECIPE_MISSING_ITEM',
      recipeId: recipe.id,
      recipeName: recipe.name,
      inventoryItemId: recipe.stockItemId,
      message: `${recipe.name} IS STOCKED BUT ITS BACKING STOCK ITEM NO LONGER EXISTS — NOT DRAWN (NEVER EXPLODED)`,
    })
    return
  }

  const itemLike: ItemLike = {
    densityGramsPerMl: item.densityGramsPerMl,
    weightPerUnitGrams: item.weightPerUnitGrams,
  }
  const qty = canonicalQty(yieldUnits, yieldUnit, itemLike)
  if (!(qty > 0)) return

  ctx.quantities.set(item.id, (ctx.quantities.get(item.id) ?? 0) + qty)
  let tally = ctx.stocked.get(item.id)
  if (!tally) {
    const { onHandQty, unknownReason } = resolveDrawdownOnHand(item)
    tally = {
      recipeId: recipe.id,
      recipeName: recipe.name,
      inventoryItemId: item.id,
      inventoryItemName: item.name || recipe.name,
      unit:
        canonicalUnit({
          unit: item.unit,
          densityGramsPerMl: item.densityGramsPerMl,
          weightPerUnitGrams: item.weightPerUnitGrams,
          countingKind: item.countingUnit?.kind ?? null,
        }) || yieldUnit.name,
      requiredQty: 0,
      onHandQty,
      unknownReason,
    }
    ctx.stocked.set(item.id, tally)
  }
  tally.requiredQty += qty
}

async function collectDrawdown(
  recipeId: string,
  quantityMultiplier: number,
  prisma: PrismaClient,
  visitedRecipeIds: Set<string>,
  ctx: DrawdownContext,
): Promise<void> {
  if (visitedRecipeIds.has(recipeId)) {
    throw new Error(`Circular recipe reference: ${recipeId}`)
  }
  visitedRecipeIds.add(recipeId)

  const recipe = await prisma.recipe.findUniqueOrThrow({
    where: { id: recipeId },
    include: DRAWDOWN_RECIPE_INCLUDE,
  })

  // A stocked recipe is where drawdown stops: draw its backing item in yield
  // units and never explode its ingredients.
  if (recipe.stockItemId) {
    const yieldUnits = quantityMultiplier * recipe.yieldQty
    drawStockedRecipe(recipe, yieldUnits, recipe.yieldUnit, ctx)
    return
  }

  for (const li of recipe.lineItems) {
    if (li.ingredientReferenceId) continue
    const lineBaseQty = li.qty * quantityMultiplier * li.uom.conversionRatio
    if (!(lineBaseQty > 0)) continue

    if (li.inventoryItemId) {
      const item = li.inventoryItem
      const hasBridge = !!item && (item.densityGramsPerMl != null || item.weightPerUnitGrams != null)
      const grams = hasBridge ? toGrams(li.qty * quantityMultiplier, li.uom, item) : null
      const addend = grams != null ? grams : lineBaseQty
      const current = ctx.quantities.get(li.inventoryItemId) ?? 0
      ctx.quantities.set(li.inventoryItemId, current + addend)
    } else if (li.childRecipeId && li.childRecipe) {
      const child = li.childRecipe
      if (child.stockItemId) {
        const lineKind = uomKind(li.uom)
        const yieldKind = uomKind(child.yieldUnit)
        if (lineKind !== yieldKind) {
          ctx.warnings.push({
            kind: 'STOCKED_RECIPE_UNIT_MISMATCH',
            recipeId: child.id,
            recipeName: child.name,
            inventoryItemId: child.stockItemId,
            inventoryItemName: child.stockItem?.name ?? null,
            message: `${child.name} — LINE UNIT ${li.uom.name} (${lineKind}) CANNOT CONVERT TO THE YIELD UNIT ${child.yieldUnit.name} (${yieldKind}) — NOT DRAWN`,
          })
          continue
        }
        const yieldUnits = lineBaseQty / (child.yieldUnit.conversionRatio || 1)
        drawStockedRecipe(child, yieldUnits, child.yieldUnit, ctx)
      } else {
        const subYieldBase = child.yieldQty * child.yieldUnit.conversionRatio
        const subMultiplier = lineBaseQty / subYieldBase
        await collectDrawdown(li.childRecipeId, subMultiplier, prisma, new Set(visitedRecipeIds), ctx)
      }
    }
  }
}

/**
 * Recursive BOM drawdown for an order/sale (#666 Phase 2a). Identical to
 * `explodeRecipe` for every unstocked recipe, except a recipe with
 * `stockItemId` stops the explosion: its backing `InventoryItem` is drawn in
 * yield units (canonical quantities) and any short / unknown on-hand balance is
 * reported as a warning — a stocked recipe is NEVER silently exploded.
 */
export async function explodeRecipeForDrawdown(
  recipeId: string,
  quantityMultiplier: number,
  prisma: PrismaClient,
  visitedRecipeIds: Set<string> = new Set(),
): Promise<RecipeDrawdownExplosion> {
  const ctx: DrawdownContext = { quantities: new Map(), warnings: [], stocked: new Map() }
  await collectDrawdown(recipeId, quantityMultiplier, prisma, visitedRecipeIds, ctx)

  for (const tally of ctx.stocked.values()) {
    if (!(tally.requiredQty > 0)) continue
    if (tally.onHandQty == null) {
      ctx.warnings.push({
        kind: 'STOCKED_RECIPE_UNKNOWN_ON_HAND',
        recipeId: tally.recipeId,
        recipeName: tally.recipeName,
        inventoryItemId: tally.inventoryItemId,
        inventoryItemName: tally.inventoryItemName,
        message: `${tally.recipeName} — BACKING STOCK ${tally.inventoryItemName} ON HAND IS UNKNOWN (${tally.unknownReason ?? 'NO COUNT'}) — NEVER EXPLODED`,
      })
    } else if (tally.requiredQty > tally.onHandQty + 1e-9) {
      ctx.warnings.push({
        kind: 'STOCKED_RECIPE_SHORT',
        recipeId: tally.recipeId,
        recipeName: tally.recipeName,
        inventoryItemId: tally.inventoryItemId,
        inventoryItemName: tally.inventoryItemName,
        message: `${tally.recipeName} — NEEDS ${fmtQty(tally.requiredQty)} ${tally.unit} OF ${tally.inventoryItemName}, ONLY ${fmtQty(tally.onHandQty)} ${tally.unit} ON HAND (MADE STOCK SHORT — NEVER EXPLODED)`,
      })
    }
  }

  return { quantities: ctx.quantities, warnings: ctx.warnings }
}
