// Venue scope for floor-plan layouts (#318).
//
// A layout (`FloorPlanSetup`) belongs to a `FloorPlan`, and the plan belongs to
// its venue. A layout may instead name a room (`areaId`) that is explicitly
// shared into the acting venue (#321/#322) — a receiving venue may use that
// layout for its own bookings/events, exactly as it may use the room, but
// nothing else. Anything else is a foreign layout and must be refused before a
// write: seating a booking/BEO on another venue's tables is a cross-venue leak.
//
// One resolver so the booking, event, floor-plan and picker routes cannot drift
// — the setup picker previously carried its own copy of the same OR.

import { prisma } from '@hospo-ops/db'
import { areaScopeWhereForVenue } from '@/lib/venue-sharing.server'

/**
 * Prisma where-fragment for layouts a venue may use: layouts on its own live
 * plans, plus layouts that name a room owned by or shared into it (the ROOMS
 * sharing scope is enforced by `areaScopeWhereForVenue`).
 */
export async function floorPlanSetupWhereForVenue(venueId: string) {
  return {
    deletedAt: null,
    OR: [
      { floorPlan: { venueId, deletedAt: null } },
      { area: { deletedAt: null, ...(await areaScopeWhereForVenue(venueId)) } },
    ],
  }
}

export interface VenueSetup {
  id: string
  name: string
  areaId: string | null
  floorPlanId: string
  floorPlan: { slug: string; name: string }
}

/** The layout when the venue may use it; null when unknown, deleted or foreign. */
export async function findSetupForVenue(
  setupId: string,
  venueId: string,
): Promise<VenueSetup | null> {
  if (!setupId) return null
  const found = await prisma.floorPlanSetup.findFirst({
    where: { id: setupId, ...(await floorPlanSetupWhereForVenue(venueId)) },
    select: {
      id: true,
      name: true,
      areaId: true,
      floorPlanId: true,
      floorPlan: { select: { slug: true, name: true } },
    },
  })
  return found ?? null
}

/**
 * True when every id is a live placement of a layout the venue may use — and of
 * `setupId` too when one is given. A booking must never attach another venue's
 * table.
 */
export async function setupItemsUsableByVenue(
  itemIds: readonly string[],
  venueId: string,
  setupId?: string | null,
): Promise<boolean> {
  const ids = [
    ...new Set(
      itemIds.filter((id): id is string => typeof id === 'string' && id.trim() !== ''),
    ),
  ]
  if (ids.length === 0) return true
  const count = await prisma.setupItem.count({
    where: {
      id: { in: ids },
      deletedAt: null,
      ...(setupId ? { setupId } : {}),
      setup: await floorPlanSetupWhereForVenue(venueId),
    },
  })
  return count === ids.length
}
