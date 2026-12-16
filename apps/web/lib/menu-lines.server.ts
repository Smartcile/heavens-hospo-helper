// Server half of the menu-line model. Never imported by a client component —
// the pure types/helpers live in `menu-lines.ts`. Keeps the read shape of a
// menu (groups + lines) in one place so the list route and the detail route
// cannot drift.

import { Prisma } from '@hospo-ops/db'
import { cleanSizes, variationSizes, type ShapedMenuLine } from './menu-lines'
import { normaliseOptionGroups } from './menu-options'
import { effectiveMenuPrice } from './venue-sharing'

export type { ShapedMenuLine }

/** Product-level option groups + their live choices, ordered for display. */
export const optionGroupInclude = {
  where: { deletedAt: null },
  orderBy: { sortOrder: 'asc' as const },
  include: {
    choices: {
      where: { deletedAt: null },
      orderBy: { sortOrder: 'asc' as const },
    },
  },
}

/** Prisma include for a menu with its groups and both kinds of line. */
export const menuInclude = {
  groups: {
    where: { deletedAt: null },
    orderBy: { sortOrder: 'asc' },
    select: { id: true, name: true, sortOrder: true, minSelect: true, maxSelect: true },
  },
  items: {
    where: {
      OR: [{ menuItem: { deletedAt: null } }, { inventoryItem: { deletedAt: null } }],
    },
    include: {
      menuItem: {
        select: {
          id: true,
          name: true,
          price: true,
          venueId: true,
          dietaryInfo: true,
          isActive: true,
          imageUrl: true,
          variations: true,
          optionGroups: optionGroupInclude,
        },
      },
      inventoryItem: { select: { id: true, name: true, unit: true, isActive: true } },
    },
    orderBy: { sortOrder: 'asc' },
  },
  servingWindows: { orderBy: [{ dayOfWeek: 'asc' }, { fromTime: 'asc' }] },
} satisfies Prisma.MenuInclude

type RawLine = {
  id: string
  groupId: string | null
  menuItemId: string | null
  inventoryItemId: string | null
  minQty: number | null
  maxQty: number | null
  sortOrder: number
  sizeOptions: unknown
  menuItem?: {
    id: string
    name: string
    price: number
    venueId?: string | null
    dietaryInfo: string | null
    isActive: boolean
    imageUrl: string | null
    variations: unknown
    optionGroups?: unknown
  } | null
  inventoryItem?: { id: string; name: string; unit: string; isActive: boolean } | null
}

/** True when a menu line's product is visible to the target venue. */
export function menuLineVisibleToVenue(
  line: { menuItemId: string | null; menuItem?: { venueId?: string | null } | null },
  venueId: string,
  liveSharedIds: ReadonlySet<string>,
): boolean {
  if (!line.menuItemId) return true
  if (!line.menuItem) return false
  if ((line.menuItem.venueId ?? null) === venueId) return true
  return liveSharedIds.has(line.menuItemId)
}

/** Drop shared menu lines whose source revoked/disabled the product share. */
export function filterVisibleMenuItems<T extends RawLine>(
  items: T[],
  venueId: string,
  liveSharedIds: ReadonlySet<string>,
): T[] {
  return items.filter((line) => menuLineVisibleToVenue(line, venueId, liveSharedIds))
}

/** Turn a raw Prisma menu line into the shape the builder consumes. */
export function shapeMenuLine(l: RawLine, priceOverride?: number | null): ShapedMenuLine {
  const isProduct = !!l.menuItemId
  const src = isProduct ? l.menuItem : l.inventoryItem
  return {
    id: l.id,
    kind: isProduct ? 'PRODUCT' : 'STOCK',
    groupId: l.groupId,
    menuItemId: l.menuItemId,
    inventoryItemId: l.inventoryItemId,
    name: src?.name ?? 'REMOVED',
    // #320: a shared product is priced at the receiving venue's override.
    price: isProduct ? effectiveMenuPrice(l.menuItem?.price, priceOverride) : null,
    dietaryInfo: isProduct ? l.menuItem?.dietaryInfo ?? null : null,
    isActive: src?.isActive ?? false,
    imageUrl: isProduct ? l.menuItem?.imageUrl ?? null : null,
    unit: isProduct ? null : l.inventoryItem?.unit ?? null,
    minQty: l.minQty,
    maxQty: l.maxQty,
    sortOrder: l.sortOrder,
    sizes: isProduct ? variationSizes(l.menuItem?.variations) : cleanSizes(l.sizeOptions),
    options: isProduct ? normaliseOptionGroups(l.menuItem?.optionGroups) : [],
  }
}
