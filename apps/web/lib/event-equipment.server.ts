// Server half of the BEO equipment / packing list (#463). One batched query for
// the equipment links, filtered to the venue's own live products + live
// inventory items (a shared product's equipment points at the SOURCE venue's
// stock and is deliberately skipped). Never imported from a client component.

import { prisma } from '@hospo-ops/db'
import {
  deriveEventEquipment,
  normaliseEquipmentQtyBasis,
  type EquipmentLink,
  type EventEquipmentRow,
} from '@/lib/event-equipment'
import type {
  EventBlockLike,
  LineChoice,
  MenuPrice,
  PackagePrice,
} from '@/lib/event-pricing'

/**
 * Every live equipment link for these menu items, keyed by menu item id.
 * `menuItem.venueId` + `inventoryItem.venueId` constrain the query to the acting
 * venue so shared-incoming products return nothing. One query regardless of
 * item count; returns `{}` without querying when there are no ids.
 */
export async function loadEquipmentByMenuItem(
  venueId: string,
  menuItemIds: readonly string[] | null | undefined,
): Promise<Record<string, EquipmentLink[]>> {
  const ids = [
    ...new Set(
      (menuItemIds ?? []).filter(
        (id): id is string => typeof id === 'string' && id.trim().length > 0,
      ),
    ),
  ]
  if (!venueId || ids.length === 0) return {}

  const rows = await prisma.menuItemInventoryItem.findMany({
    where: {
      menuItemId: { in: ids },
      deletedAt: null,
      menuItem: { venueId, deletedAt: null },
      inventoryItem: { venueId, deletedAt: null },
    },
    select: {
      menuItemId: true,
      inventoryItemId: true,
      qty: true,
      note: true,
      qtyBasis: true,
      inventoryItem: { select: { name: true, unit: true } },
    },
    orderBy: { createdAt: 'asc' },
  })

  const byMenuItem: Record<string, EquipmentLink[]> = {}
  for (const row of rows) {
    const list = byMenuItem[row.menuItemId] ?? []
    list.push({
      inventoryItemId: row.inventoryItemId,
      name: row.inventoryItem.name,
      unit: row.inventoryItem.unit,
      qty: row.qty,
      note: row.note,
      qtyBasis: normaliseEquipmentQtyBasis(row.qtyBasis),
    })
    byMenuItem[row.menuItemId] = list
  }
  return byMenuItem
}

/** Load the links for this event's menu items and derive its packing rows. */
export async function loadEventEquipment(input: {
  venueId: string
  blocks: EventBlockLike[] | null | undefined
  menuItems: MenuPrice[]
  guestCount?: number | null
  package?: PackagePrice | null
  packageChoices?: LineChoice[] | null
}): Promise<EventEquipmentRow[]> {
  const equipmentByMenuItem = await loadEquipmentByMenuItem(
    input.venueId,
    input.menuItems.map((item) => item.id),
  )
  return deriveEventEquipment({
    blocks: input.blocks,
    menuItems: input.menuItems,
    equipmentByMenuItem,
    guestCount: input.guestCount,
    package: input.package,
    packageChoices: input.packageChoices,
  })
}
