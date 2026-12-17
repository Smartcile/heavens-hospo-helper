import { NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { workerMayManageEvents } from '@/lib/worker-event-access'
import { isGiftCardCategorized } from '@/lib/gift-cards-woo'
import { loadCustomDefRows } from '@/lib/beo-block-defs.server'
import { menuInclude, shapeMenuLine, filterVisibleMenuItems } from '@/lib/menu-lines.server'
import { menuServiceRefs } from '@/lib/service-menus'
import { menuServicesAdminInclude } from '@/lib/service-menus.server'
import {
  liveProductSharesForVenue,
  loadPricedMenuItemsForVenue,
} from '@/lib/venue-sharing.server'
import { loadEquipmentByMenuItem } from '@/lib/event-equipment.server'

/**
 * GET /api/worker/events/refs — the picker data the worker BEO builder needs
 * (menus, menu items, services, floor plan layouts). The admin equivalents are
 * gated behind ops/floorplans grants, which a floor manager may not hold, so
 * the worker gets its own venue-scoped, event-gated copy.
 */
export async function GET() {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.events.manage')
  if (guardDenied) return guardDenied
  if (!(await workerMayManageEvents(session))) {
    return NextResponse.json({ error: 'ACCESS DENIED' }, { status: 403 })
  }

  const venueId = session!.venueId

  const [rawMenus, itemRows, services, setups, venue, blockDefs] = await Promise.all([
    prisma.menu.findMany({
      where: { venueId, deletedAt: null },
      include: { ...menuInclude, services: menuServicesAdminInclude },
      orderBy: { name: 'asc' },
    }),
    loadPricedMenuItemsForVenue(venueId),
    prisma.service.findMany({
      where: { venueId, deletedAt: null },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
    prisma.floorPlanSetup.findMany({
      where: { deletedAt: null, floorPlan: { venueId, deletedAt: null } },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
    prisma.venue.findUnique({ where: { id: venueId }, select: { giftCardWooCategoryId: true, timezone: true } }),
    loadCustomDefRows(venueId),
  ])

  // Equipment links for the BEO packing list (#463) — one batched query for
  // the venue's own products; shared-in products get no links.
  const equipmentByItem = await loadEquipmentByMenuItem(
    venueId,
    itemRows.map((i) => i.id),
  )

  // Gift card products are managed on the Gift Cards page only — keep them out
  // of the event menu picker, the same rule the recipes/menus lists follow.
  // Products arrive at their EFFECTIVE price (own + live shared, #320).
  const menuItems = itemRows
    .filter((i) => !isGiftCardCategorized(i.wooCategoryId, venue?.giftCardWooCategoryId))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((i) => ({
      id: i.id,
      name: i.name,
      price: i.price,
      pricingMode: i.pricingMode,
      servesMin: i.servesMin,
      servesMax: i.servesMax,
      minQty: i.minQty,
      leadTimeDays: i.leadTimeDays,
      equipment: equipmentByItem[i.id] ?? [],
    }))

  // Full menus (groups + shaped lines) so the worker editor can default the
  // pricing unit, author set-menu picks and show the right minimums (#192).
  // Revoked/disabled shared products are dropped; live overrides are applied.
  const menuProductIds = rawMenus.flatMap((m) =>
    m.items.map((i) => i.menuItemId).filter((id): id is string => !!id),
  )
  const { live, overrides } = await liveProductSharesForVenue(venueId, menuProductIds)
  const menus = rawMenus.map((m) => ({
    ...m,
    services: menuServiceRefs(m.services ?? []),
    items: filterVisibleMenuItems(m.items, venueId, live).map((i) =>
      shapeMenuLine(i, i.menuItemId ? overrides.get(i.menuItemId) ?? null : null),
    ),
  }))

  return NextResponse.json({
    menus,
    menuItems,
    services,
    setups,
    blockDefs,
    venueTimezone: venue?.timezone ?? null,
  })
}
