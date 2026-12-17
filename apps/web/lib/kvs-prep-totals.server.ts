// Server half of the KVS cook-totals composition map (#467 PR4): one batched
// read of the local venue's live MenuItems and their option groups/choices,
// shaped by the pure `lib/kvs-prep-totals.ts` builder. Loaded post-cache so
// option edits land on the next poll; never cached with the vendor read.
//
// Server-only: imports Prisma, never import from a client component.

import { prisma } from '@hospo-ops/db'
import {
  buildKvsCompositionMap,
  type KvsCompositionMap,
  type KvsCompositionProductRow,
} from '@/lib/kvs-prep-totals'

/**
 * Load the composition map for a venue: parent `swiftPosId` -> PARENT,
 * choice `swiftPosCode` / child product `swiftPosId` -> COMPONENT. Only live
 * local venue products, option groups, choices and child products count;
 * deterministic order makes a shared key resolve consistently.
 */
export async function loadKvsCompositionMap(venueId: string): Promise<KvsCompositionMap> {
  const rows = await prisma.menuItem.findMany({
    where: { venueId, deletedAt: null },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      name: true,
      swiftPosId: true,
      optionGroups: {
        where: { deletedAt: null },
        orderBy: { sortOrder: 'asc' },
        select: {
          id: true,
          name: true,
          quantityBasis: true,
          choices: {
            where: { deletedAt: null },
            orderBy: { sortOrder: 'asc' },
            select: {
              id: true,
              name: true,
              swiftPosCode: true,
              componentQty: true,
              menuItemId: true,
              recipeId: true,
              inventoryItemId: true,
              menuItem: {
                select: { id: true, name: true, swiftPosId: true, deletedAt: true },
              },
            },
          },
        },
      },
    },
  })
  return buildKvsCompositionMap(rows as unknown as KvsCompositionProductRow[])
}
