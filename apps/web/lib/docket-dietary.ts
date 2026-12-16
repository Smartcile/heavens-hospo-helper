// Pure dietary/allergen mapping for live SwiftPOS dockets (#396).
//
// A docket line only carries the vendor `inventoryCode`. The local venue's
// MenuItem rows are matched on `swiftPosId` (trimmed, case-insensitive, live
// only) and their manual `dietaryInfo` + recipe-derived allergens are returned
// as a code -> allergens map. Duplicate codes union their allergens (never
// pick one silently); an unknown/unlinked code stays neutral (absent from the
// map). Client-safe (no Prisma).

import { ALLERGENS, parseAllergens } from './allergens'
import { inheritedAllergensFromRecipe } from './menu-item-allergens'

export type DocketDietaryMap = Record<string, string[]>

export function normaliseDocketCode(code: string | null | undefined): string {
  return typeof code === 'string' ? code.trim().toUpperCase() : ''
}

export interface DocketDietaryMenuItemRow {
  swiftPosId?: string | null
  dietaryInfo?: string | null
  recipe?: {
    lineItems?: {
      inventoryItem?: { id: string; name: string; allergyInfo: string | null } | null
      childRecipe?: { id: string; name: string } | null
    }[] | null
  } | null
}

/**
 * Build `{ [NORMALISED_CODE]: Allergen[] }` from local MenuItem rows. Codes
 * are trimmed + uppercased; multiple rows sharing a code union their direct
 * and recipe-derived allergens in canonical ALLERGENS order. Rows with no
 * allergens at all are omitted so the UI stays neutral.
 */
export function buildDocketDietaryMap(
  rows: readonly DocketDietaryMenuItemRow[],
): DocketDietaryMap {
  const byCode = new Map<string, Set<string>>()
  for (const row of rows) {
    const code = normaliseDocketCode(row.swiftPosId)
    if (!code) continue
    const allergens = byCode.get(code) ?? new Set<string>()
    for (const allergen of parseAllergens(row.dietaryInfo)) allergens.add(allergen)
    for (const source of inheritedAllergensFromRecipe(row.recipe)) allergens.add(source.allergen)
    if (allergens.size > 0) byCode.set(code, allergens)
  }

  const out: DocketDietaryMap = {}
  for (const [code, set] of byCode) {
    out[code] = ALLERGENS.filter((allergen) => set.has(allergen))
  }
  return out
}

/**
 * Map allergen arrays for one docket line's inventory code; null when the
 * code is unknown/unlinked (the UI renders no badges).
 */
export function docketLineAllergens(
  map: DocketDietaryMap | null | undefined,
  inventoryCode: string | null | undefined,
): string[] | null {
  const code = normaliseDocketCode(inventoryCode)
  if (!code || !map) return null
  const allergens = map[code]
  return allergens && allergens.length > 0 ? allergens : null
}
