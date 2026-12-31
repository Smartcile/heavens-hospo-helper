// Server half of the order drawdown (#118, extended #461/#467, #666 Phase 3).
// Resolves each selected choice's stock drawdown from the live
// `MenuItemOptionChoice` rows:
//   - INVENTORY_ITEM: the direct `inventoryItemId` + `qty` + `uom` target,
//   - RECIPE: the modifier recipe exploded × componentQty,
//   - MENU_ITEM: the child product's own recipe / single serve (component).
// `action` (ADD default, null = ADD | REMOVE) is read live by choice id and
// carried into the drawdown sign, so no order snapshot schema change is
// needed. A component that has no serves/recipe is a reported warning, never
// guessed. Read-only — nothing here mutates stock (posting a deduction
// belongs to #116).

import { prisma } from '@hospo-ops/db'
import { explodeRecipeForDrawdown, type RecipeDrawdownExplosion } from './inventory-engine'
import { normaliseOptionAction } from './menu-options'
import { canonicalQty, type ItemLike, type UomLike } from './unit-convert'
import type { DrawdownChoice } from './order-drawdown'

type ServeRow = {
  recipeId: string | null
  inventoryItemId: string | null
  qty: number | null
  uom: { id: string; name: string; baseUnit: string; conversionRatio: number; kind: unknown } | null
  inventoryItem: { densityGramsPerMl: number | null; weightPerUnitGrams: number | null } | null
}

const UOM_SELECT = { id: true, name: true, baseUnit: true, conversionRatio: true, kind: true } as const

/** Explode a recipe for one unit (made-stock aware), caching per id; null on failure. */
function recipeLoader() {
  const cache = new Map<string, Promise<RecipeDrawdownExplosion | null>>()
  return (recipeId: string): Promise<RecipeDrawdownExplosion | null> => {
    let hit = cache.get(recipeId)
    if (!hit) {
      hit = explodeRecipeForDrawdown(recipeId, 1, prisma).catch(() => null)
      cache.set(recipeId, hit)
    }
    return hit
  }
}

function drawdownWarningText(result: RecipeDrawdownExplosion): string | undefined {
  if (result.warnings.length === 0) return undefined
  return result.warnings.map((w) => w.message).join('; ')
}

function addServe(
  tally: Map<string, number>,
  serve: ServeRow,
  multiplier = 1,
): boolean {
  const draws = multiplier * (Number(serve.qty) || 1)
  if (serve.inventoryItemId) {
    const base = canonicalQty(
      draws,
      (serve.uom ?? { id: '', name: '', baseUnit: '', conversionRatio: 1, kind: 'COUNT' }) as unknown as UomLike,
      (serve.inventoryItem ?? null) as ItemLike | null,
    )
    if (Number.isFinite(base) && base > 0) {
      tally.set(serve.inventoryItemId, (tally.get(serve.inventoryItemId) ?? 0) + base)
      return true
    }
    return false
  }
  return false
}

/** Load the drawdown mapping for the given choice ids. */
export async function loadChoiceDrawdowns(
  choiceIds: readonly string[],
): Promise<Map<string, DrawdownChoice>> {
  const ids = [...new Set(choiceIds.filter(Boolean))]
  if (ids.length === 0) return new Map()

  const rows = await prisma.menuItemOptionChoice.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      name: true,
      action: true,
      inventoryItemId: true,
      qty: true,
      uom: { select: UOM_SELECT },
      inventoryItem: { select: { densityGramsPerMl: true, weightPerUnitGrams: true } },
      recipeId: true,
      menuItemId: true,
      componentQty: true,
      menuItem: {
        select: {
          id: true,
          name: true,
          recipeId: true,
          deletedAt: true,
          serves: {
            where: { deletedAt: null },
            select: {
              recipeId: true,
              inventoryItemId: true,
              qty: true,
              uom: { select: UOM_SELECT },
              inventoryItem: { select: { densityGramsPerMl: true, weightPerUnitGrams: true } },
            },
          },
        },
      },
    },
  })

  const explode = recipeLoader()
  const map = new Map<string, DrawdownChoice>()
  for (const row of rows) {
    const base: DrawdownChoice = {
      inventoryItemId: row.inventoryItemId,
      qty: row.qty,
      uom: row.uom as DrawdownChoice['uom'],
      item: row.inventoryItem,
    }
    if (row.componentQty != null) base.componentQty = row.componentQty
    if (typeof row.name === 'string' && row.name.trim()) base.name = row.name
    if (normaliseOptionAction(row.action) === 'REMOVE') base.action = 'REMOVE'

    if (row.menuItemId) {
      const child = row.menuItem
      if (!child || child.deletedAt) {
        base.warning = 'THE LINKED COMPONENT PRODUCT NO LONGER EXISTS — NOTHING TO DRAW'
      } else if (child.recipeId) {
        const result = await explode(child.recipeId)
        if (!result) {
          base.warning = `${child.name} — RECIPE COULD NOT BE EXPLODED`
        } else {
          base.resolved = result.quantities
          const warning = drawdownWarningText(result)
          if (warning) base.warning = warning
        }
      } else {
        const usable = child.serves.filter((s) => !!s.recipeId || !!s.inventoryItemId)
        if (usable.length === 0) {
          base.warning = `${child.name} — NO RECIPE AND NO STOCK SERVE — NOTHING TO DRAW`
        } else if (usable.length > 1) {
          base.warning = `${child.name} — ${usable.length} SERVES AND NO RECIPE — A RECIPE-LESS PRODUCT WITH SEVERAL SERVES IS NEVER GUESSED`
        } else {
          const serve = usable[0]
          if (serve.recipeId) {
            const result = await explode(serve.recipeId)
            if (!result) base.warning = `${child.name} — RECIPE COULD NOT BE EXPLODED`
            else {
              base.resolved = result.quantities
              const warning = drawdownWarningText(result)
              if (warning) base.warning = warning
            }
          } else {
            const tally = new Map<string, number>()
            if (addServe(tally, serve)) base.resolved = tally
            else base.warning = `${child.name} — A SERVE HAS NO USABLE TARGET`
          }
        }
      }
    } else if (row.recipeId) {
      const result = await explode(row.recipeId)
      if (!result) base.warning = 'THE LINKED MODIFIER RECIPE COULD NOT BE EXPLODED'
      else {
        base.resolved = result.quantities
        const warning = drawdownWarningText(result)
        if (warning) base.warning = warning
      }
    }

    map.set(row.id, base)
  }
  return map
}
