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
 * sharing scope is enforced by `areaScopeWhereForVenue`). A layout on a
 * soft-deleted plan is dead for every venue. No venue means no layouts.
 */
export async function floorPlanSetupWhereForVenue(venueId: string) {
  const venue = typeof venueId === 'string' ? venueId.trim() : ''
  if (!venue) return { deletedAt: null, floorPlan: { deletedAt: null }, OR: [] }
  return {
    deletedAt: null,
    floorPlan: { deletedAt: null },
    OR: [
      { floorPlan: { venueId: venue } },
      { area: { deletedAt: null, ...(await areaScopeWhereForVenue(venue)) } },
    ],
  }
}

export type SetupScopeWhere = Awaited<ReturnType<typeof floorPlanSetupWhereForVenue>>

export interface VenueSetup {
  id: string
  name: string
  areaId: string | null
  floorPlanId: string
  floorPlan: { slug: string; name: string }
}

/**
 * The layout when the venue may use it; null when unknown, deleted or foreign.
 * `scope` lets a hot path compute the area scope once and reuse it.
 */
export async function findSetupForVenue(
  setupId: string,
  venueId: string,
  scope?: SetupScopeWhere,
): Promise<VenueSetup | null> {
  if (!setupId) return null
  const found = await prisma.floorPlanSetup.findFirst({
    where: { id: setupId, ...(scope ?? (await floorPlanSetupWhereForVenue(venueId))) },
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
 * table. `scope` reuses a precomputed area scope on the same request.
 */
export async function setupItemsUsableByVenue(
  itemIds: readonly string[],
  venueId: string,
  setupId?: string | null,
  scope?: SetupScopeWhere,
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
      setup: scope ?? (await floorPlanSetupWhereForVenue(venueId)),
    },
  })
  return count === ids.length
}

export type FloorPlanLookup =
  | { plan: { id: string; venueId: string } }
  | { status: 403 | 404; error: string }

/**
 * Load a live plan and require its venue to be accessible to the session.
 * 404 for a missing/deleted plan, 403 when it exists but belongs elsewhere.
 */
export async function findAccessiblePlan(
  planId: string,
  accessibleVenueIds: readonly string[],
): Promise<FloorPlanLookup> {
  if (!planId) return { status: 404, error: 'Floor plan not found' }
  const plan = await prisma.floorPlan.findFirst({
    where: { id: planId, deletedAt: null },
    select: { id: true, venueId: true },
  })
  if (!plan) return { status: 404, error: 'Floor plan not found' }
  if (!accessibleVenueIds.includes(plan.venueId)) {
    return { status: 403, error: 'Forbidden' }
  }
  return { plan }
}

export type PlanSetupLookup =
  | { setup: { id: string; floorPlanId: string; venueId: string } }
  | { status: 403 | 404; error: string }

/**
 * Load a live layout of the given plan and require the plan's venue to be
 * accessible to the session (geometry is owner/admin-only — a room shared into
 * another venue exposes only its summary, #321).
 */
export async function findAccessiblePlanSetup(
  planId: string,
  setupId: string,
  accessibleVenueIds: readonly string[],
): Promise<PlanSetupLookup> {
  if (!planId || !setupId) return { status: 404, error: 'Setup not found' }
  const setup = await prisma.floorPlanSetup.findFirst({
    where: { id: setupId, floorPlanId: planId, deletedAt: null },
    select: {
      id: true,
      floorPlanId: true,
      floorPlan: { select: { venueId: true, deletedAt: true } },
    },
  })
  // A layout on a soft-deleted plan is gone for every venue.
  if (!setup || setup.floorPlan.deletedAt) return { status: 404, error: 'Setup not found' }
  if (!accessibleVenueIds.includes(setup.floorPlan.venueId)) {
    return { status: 403, error: 'Forbidden' }
  }
  return { setup: { id: setup.id, floorPlanId: setup.floorPlanId, venueId: setup.floorPlan.venueId } }
}
