// Server half of the docket dietary/allergen map (#396): one batched query for
// the local venue's live MenuItem rows, with the matching + union rules kept in
// the pure `lib/docket-dietary.ts`.
//
// Server-only: imports Prisma, never import from a client component.

import { prisma } from '@hospo-ops/db'
import {
  buildDocketDietaryMap,
  normaliseDocketCode,
  type DocketDietaryMap,
} from '@/lib/docket-dietary'

/**
 * Load the allergen map for the requested docket inventory codes. Only local
 * venue `MenuItem` rows are considered (not shared-in products or the vendor
 * product master); soft-deleted rows are excluded; matching is trim +
 * case-insensitive in memory so whitespace in `swiftPosId` still matches.
 */
export async function loadDocketDietaryMap(
  venueId: string,
  inventoryCodes: readonly (string | null | undefined)[],
): Promise<DocketDietaryMap> {
  const wanted = new Set(
    inventoryCodes.map((code) => normaliseDocketCode(code)).filter(Boolean),
  )
  if (wanted.size === 0) return {}

  const rows = await prisma.menuItem.findMany({
    where: {
      venueId,
      deletedAt: null,
      swiftPosId: { not: null },
    },
    select: {
      swiftPosId: true,
      dietaryInfo: true,
      recipe: {
        select: {
          lineItems: {
            select: {
              inventoryItem: { select: { id: true, name: true, allergyInfo: true } },
              childRecipe: { select: { id: true, name: true } },
            },
          },
        },
      },
    },
  })

  const built = buildDocketDietaryMap(rows)
  const filtered: DocketDietaryMap = {}
  for (const code of wanted) {
    const allergens = built[code]
    if (allergens && allergens.length > 0) filtered[code] = allergens
  }
  return filtered
}
