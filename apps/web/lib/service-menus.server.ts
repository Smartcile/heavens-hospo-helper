// Server half of the menu ↔ service links (#471): shared Prisma include
// shapes + the transactional link replace. Pure rules live in
// `service-menus.ts` (client-safe, Prisma-free).

import { prisma } from '@hospo-ops/db'
import type { Prisma } from '@hospo-ops/db'

/** Admin service read: attached live menus (`menus: [{ id, name }]` after mapping). */
export const serviceMenusAdminInclude = {
  where: { deletedAt: null },
  select: {
    sortOrder: true,
    deletedAt: true,
    menu: { select: { id: true, name: true, sortOrder: true, deletedAt: true } },
  },
}

/** Public service read: live attached menus serialised for /api/public/*. */
export const serviceMenusPublicInclude = {
  where: { deletedAt: null },
  select: {
    sortOrder: true,
    deletedAt: true,
    menu: {
      select: {
        id: true,
        name: true,
        description: true,
        minPax: true,
        maxPax: true,
        pricingMode: true,
        pricePerPerson: true,
        sortOrder: true,
        isActive: true,
        deletedAt: true,
        venueId: true,
      },
    },
  },
}

/** Admin menu read: live active services a menu is attached to. */
export const menuServicesAdminInclude = {
  where: { deletedAt: null, service: { deletedAt: null, isActive: true } },
  select: {
    sortOrder: true,
    service: { select: { id: true, name: true, deletedAt: true, isActive: true } },
  },
}

/** Every requested id must be a live menu in the service's own venue. */
export async function loadLiveVenueMenuIds(
  venueId: string,
  menuIds: readonly string[],
): Promise<Set<string>> {
  if (menuIds.length === 0) return new Set()
  const rows = await prisma.menu.findMany({
    where: { id: { in: [...menuIds] }, venueId, deletedAt: null },
    select: { id: true },
  })
  return new Set(rows.map((row) => row.id))
}

/**
 * Replace a service's attached menus with `menuIds` (ordered). Existing links
 * are revived in place (`deletedAt: null`, because the unique pair spans
 * deleted rows); links no longer selected are soft-deleted.
 */
export async function replaceServiceMenuLinks(
  tx: Prisma.TransactionClient,
  serviceId: string,
  menuIds: readonly string[],
): Promise<void> {
  const existing = await tx.serviceMenu.findMany({
    where: { serviceId },
    select: { id: true, menuId: true },
  })
  const byMenu = new Map(existing.map((row) => [row.menuId, row]))
  const keep = new Set(menuIds)

  for (let i = 0; i < menuIds.length; i++) {
    const menuId = menuIds[i]
    const found = byMenu.get(menuId)
    if (found) {
      await tx.serviceMenu.update({
        where: { id: found.id },
        data: { deletedAt: null, sortOrder: i },
      })
    } else {
      await tx.serviceMenu.create({
        data: { serviceId, menuId, sortOrder: i },
      })
    }
  }

  const remove = existing.filter((row) => !keep.has(row.menuId)).map((row) => row.id)
  if (remove.length > 0) {
    await tx.serviceMenu.updateMany({
      where: { id: { in: remove }, deletedAt: null },
      data: { deletedAt: new Date() },
    })
  }
}
