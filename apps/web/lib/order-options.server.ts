// Server half of the order-option model: loads a product's LIVE option groups
// (venue-scoped) so the order routes can re-validate a submitted selection and
// price it from the real upcharges. The pure rules live in `order-options.ts`.
//
// #320: a product shared into this venue is priced at the receiving venue's
// `priceOverride`, and a revoked/disabled share is treated as "not in this
// venue" (the order route 422s instead of charging a stale price).

import { prisma } from '@hospo-ops/db'
import { normaliseOptionGroups, type MenuOptionGroup } from './menu-options'
import { effectiveMenuPrice, venueSharesScope, type SharingVenueLike } from './venue-sharing'

export interface LoadedOptionGroups {
  groupsByItem: Map<string, MenuOptionGroup[]>
  /** The product's EFFECTIVE list price, used when a line supplies no base price. */
  priceByItem: Map<string, number>
  /** Requested product ids that are missing, deleted, revoked or belong to another venue. */
  missingItemIds: string[]
}

/**
 * Load every live option group for the requested products in a fixed number of
 * queries (one for the products, one for the groups + choices).
 */
export async function loadOptionGroupsForItems(
  menuItemIds: readonly string[],
  venueId: string,
): Promise<LoadedOptionGroups> {
  const ids = [...new Set(menuItemIds.filter(Boolean))]
  if (ids.length === 0) {
    return { groupsByItem: new Map(), priceByItem: new Map(), missingItemIds: [] }
  }

  const items = await prisma.menuItem.findMany({
    where: {
      id: { in: ids },
      deletedAt: null,
      // Own products, or products shared into this venue via MenuItemVenue.
      OR: [
        { venueId },
        { venueShares: { some: { venueId, isActive: true, deletedAt: null } } },
      ],
    },
    select: {
      id: true,
      venueId: true,
      price: true,
      isActive: true,
      venue: {
        select: {
          id: true,
          name: true,
          isActive: true,
          deletedAt: true,
          sharingEnabled: true,
          sharingScopes: true,
        },
      },
      venueShares: {
        where: { venueId, isActive: true, deletedAt: null },
        select: { priceOverride: true },
      },
    },
  })

  const valid = new Set<string>()
  const priceByItem = new Map<string, number>()
  for (const item of items) {
    if (item.venueId === venueId) {
      valid.add(item.id)
      priceByItem.set(item.id, effectiveMenuPrice(item.price, null))
      continue
    }
    const share = item.venueShares[0]
    if (!share) continue
    // A disabled source product is not orderable here even if the share row is
    // still live (#319 fail closed).
    if (!item.isActive) continue
    if (!venueSharesScope(item.venue as SharingVenueLike, 'PRODUCTS')) continue
    valid.add(item.id)
    priceByItem.set(item.id, effectiveMenuPrice(item.price, share.priceOverride))
  }
  const missingItemIds = ids.filter((id) => !valid.has(id))

  const rows = valid.size
    ? await prisma.menuItemOptionGroup.findMany({
        where: { menuItemId: { in: [...valid] }, deletedAt: null },
        orderBy: { sortOrder: 'asc' },
        include: {
          choices: { where: { deletedAt: null }, orderBy: { sortOrder: 'asc' } },
        },
      })
    : []

  const groupsByItem = new Map<string, MenuOptionGroup[]>()
  for (const row of rows) {
    const [group] = normaliseOptionGroups([row])
    if (!group) continue
    const list = groupsByItem.get(row.menuItemId) ?? []
    list.push(group)
    groupsByItem.set(row.menuItemId, list)
  }

  return { groupsByItem, priceByItem, missingItemIds }
}
