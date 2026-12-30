// Order drawdown — the pure, Prisma-free merge of a product recipe explosion
// with the customer's selected product-option drawdowns.
//
// This COMPUTES the stock an order implies; it never writes a count. Posting a
// deduction is a separate feature (#116) that will consume this result.
//
// A choice's drawdown (`MenuItemOptionChoice.inventoryItemId` + `qty` + `uomId`)
// mirrors a serve: selecting an ADD choice draws that stock item, while a
// REMOVE choice subtracts the component from the parent's base build (clamped
// at 0, reported as a warning when the build did not contain it). Unmapped
// choices (no inventory item, no qty) are a no-op. Quantities are
// canonicalised exactly like `explodeRecipe` — grams when the item has a
// density / unit-weight bridge, else base units — so the two add up.

import { normaliseOptionAction, type OptionAction } from './menu-options'
import { canonicalQty, type ItemLike, type UomLike } from './unit-convert'

export interface DrawdownChoice {
  inventoryItemId?: string | null
  /** Quantity of the stock item drawn by ONE sold unit of the product. */
  qty?: number | null
  uom?: UomLike | null
  /** Density / unit-weight bridge used for gram-aware canonicalisation. */
  item?: ItemLike | null
  /** Optional component-target identifiers (loaded by the server half). */
  menuItemId?: string | null
  recipeId?: string | null
  /** Component multiplier for a MENU_ITEM / RECIPE target (default 1). */
  componentQty?: number | null
  /** ADD (default / omitted) adds the component; REMOVE subtracts it. */
  action?: OptionAction | null
  /** Choice name used in REMOVE drawdown warnings. */
  name?: string | null
  /**
   * Resolved drawdown for ONE unit of a MENU_ITEM / RECIPE target (the server
   * loader explodes the target recipe / child product's serves). Scales by
   * `componentQty` and the sold multiplier.
   */
  resolved?: ReadonlyMap<string, number> | null
  /** Why a MENU_ITEM / RECIPE target could not be resolved (reported in previews). */
  warning?: string | null
}

export type DrawdownWarningKind = 'REMOVE_NOT_IN_BUILD' | 'REMOVE_CLAMPED'

export interface DrawdownWarning {
  kind: DrawdownWarningKind
  inventoryItemId: string
  choiceName: string | null
  message: string
}

const BASE_UOM: UomLike = { id: '', name: '', baseUnit: '', conversionRatio: 1 }

function positiveScale(raw: unknown): number {
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? n : 1
}

function fmtQty(n: number): string {
  return String(Math.round(n * 1000) / 1000)
}

/** The canonical base quantity a single choice contributes (0 when unmapped). */
export function choiceDrawdownQty(choice: DrawdownChoice, multiplier = 1): number {
  if (!choice.inventoryItemId) return 0
  const qty = Number(choice.qty)
  if (!Number.isFinite(qty) || qty <= 0) return 0
  const base = canonicalQty(qty * multiplier, choice.uom ?? BASE_UOM, choice.item ?? null)
  return Number.isFinite(base) && base > 0 ? base : 0
}

/**
 * The signed drawdown map a single choice contributes for one sold parent
 * unit (positive for ADD, negative for REMOVE):
 *  - INVENTORY_ITEM / legacy: `qty` × `uom` (gram-aware),
 *  - MENU_ITEM / RECIPE: the pre-resolved component map × `componentQty`.
 */
export function choiceDrawdownMap(
  choice: DrawdownChoice,
  multiplier = 1,
): Map<string, number> {
  const out = new Map<string, number>()
  const sign = normaliseOptionAction(choice.action) === 'REMOVE' ? -1 : 1

  if (choice.resolved && choice.resolved.size > 0) {
    const scale = positiveScale(choice.componentQty) * multiplier * sign
    for (const [id, qty] of choice.resolved) {
      const n = Number(qty)
      if (!Number.isFinite(n) || n === 0) continue
      out.set(id, (out.get(id) ?? 0) + n * scale)
    }
    return out
  }

  const qty = choiceDrawdownQty(choice, multiplier)
  if (qty > 0 && choice.inventoryItemId) out.set(choice.inventoryItemId, qty * sign)
  return out
}

/**
 * Merge a base drawdown (a recipe explosion, or an empty map) with every
 * selected choice's drawdown. Returns a new map — the input is not mutated.
 *
 * ADD choices add their drawdown first, then REMOVE choices subtract from the
 * result, clamped at 0 — so the outcome does not depend on selection order. A
 * warning is appended to `warnings` when the build did not contain the removed
 * component or the removal exceeds it.
 */
export function mergeDrawdown(
  base: ReadonlyMap<string, number>,
  choices: readonly DrawdownChoice[],
  multiplier = 1,
  warnings?: DrawdownWarning[],
): Map<string, number> {
  const out = new Map(base)

  // ADD pass first so REMOVE can never clamp before an ADD lands.
  for (const choice of choices) {
    if (normaliseOptionAction(choice.action) === 'REMOVE') continue
    const drawn = choiceDrawdownMap(choice, multiplier)
    for (const [id, qty] of drawn) out.set(id, (out.get(id) ?? 0) + qty)
  }

  // REMOVE pass: subtract from the parent build (plus ADDs), clamped at 0.
  for (const choice of choices) {
    if (normaliseOptionAction(choice.action) !== 'REMOVE') continue
    const drawn = choiceDrawdownMap(choice, multiplier)
    const choiceName = choice.name?.trim() ? choice.name.trim().toUpperCase() : null
    for (const [id, qty] of drawn) {
      if (!(qty < 0)) continue
      const available = out.get(id) ?? 0
      const need = -qty
      if (available <= 0) {
        out.set(id, 0)
        warnings?.push({
          kind: 'REMOVE_NOT_IN_BUILD',
          inventoryItemId: id,
          choiceName,
          message: `${choiceName ?? 'REMOVE OPTION'} — THE PARENT BUILD DOES NOT CONTAIN THIS COMPONENT — CLAMPED AT 0`,
        })
      } else if (need >= available) {
        out.set(id, 0)
        if (need > available + 1e-9) {
          warnings?.push({
            kind: 'REMOVE_CLAMPED',
            inventoryItemId: id,
            choiceName,
            message: `${choiceName ?? 'REMOVE OPTION'} — REMOVES ${fmtQty(need)} BUT THE PARENT BUILD ONLY HAS ${fmtQty(available)} — CLAMPED AT 0`,
          })
        }
      } else {
        out.set(id, available - need)
      }
    }
  }

  return out
}
