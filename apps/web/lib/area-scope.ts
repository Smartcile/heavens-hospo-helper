// Room (Area) sharing scope — pure, Prisma-free so the predicate can be unit
// tested and imported anywhere.
//
// `Area.venueId` is still the room's owner. `AreaVenue` rows add the venues a
// room is shared with (plus one owner row for uniform reads). A read that should
// show shared rooms uses `areaScopeWhereForVenue(venueId)` (server half), which
// resolves the sources whose ROOMS scope is on and passes them here. A write
// must stay owner-only, so check `isAreaOwner()` before touching the row.
//
// The fragment fails closed: the owner branch requires the owner venue to be
// live, and the shared branch requires the source venue's MASTER sharing gate,
// a live link, and an explicit target. A muting receiver (`isActive: false`) or
// a soft-deleted link hides the room from that receiver only (#321/#322).

export interface AreaScopeWhere {
  OR: AreaScopeBranch[]
}

export type AreaScopeBranch =
  | {
      venueId: { in: string[] }
      venue: { deletedAt: null; isActive: true }
    }
  | {
      venueId: { in: string[] }
      venue: { deletedAt: null; isActive: true; sharingEnabled: true }
      venueLinks: {
        some: {
          venueId: { in: string[] }
          deletedAt: null
          isActive: true
        }
      }
    }

function uniqueIds(values: Array<string | null | undefined>): string[] {
  return Array.from(
    new Set(values.filter((v): v is string => typeof v === 'string' && v.trim() !== '')),
  )
}

/**
 * Prisma where-fragment matching every room visible to a venue: rooms it owns
 * and rooms shared from the given sources (already resolved through the ROOMS
 * scope). An empty scope matches nothing.
 */
export function areaWhereForSharing(args: {
  ownVenueIds: Array<string | null | undefined>
  sharedFromVenueIds?: Array<string | null | undefined>
}): AreaScopeWhere {
  const own = uniqueIds(args.ownVenueIds)
  const shared = uniqueIds(args.sharedFromVenueIds ?? [])
  const branches: AreaScopeBranch[] = []
  if (own.length > 0) {
    branches.push({
      venueId: { in: own },
      venue: { deletedAt: null, isActive: true },
    })
  }
  if (shared.length > 0 && own.length > 0) {
    branches.push({
      venueId: { in: shared },
      venue: { deletedAt: null, isActive: true, sharingEnabled: true },
      venueLinks: {
        some: { venueId: { in: own }, deletedAt: null, isActive: true },
      },
    })
  }
  return { OR: branches }
}

/**
 * Back-compat helper: the union of rooms owned by, or shared into, any of the
 * given venues. Master sharing must be on for the shared branch; per-scope
 * gating is applied by callers that can resolve it (see `areaScopeWhereForVenue`).
 * An empty venue list matches nothing (Prisma treats `OR: []` as false), so a
 * caller with no scoped venue can never widen the read.
 */
export function areaWhereForVenues(
  venueIds: Array<string | null | undefined>,
): AreaScopeWhere {
  return areaWhereForSharing({ ownVenueIds: venueIds, sharedFromVenueIds: venueIds })
}

/** A room may only be edited/deleted by the venue that owns it. */
export function isAreaOwner(
  ownerVenueId: string,
  actingVenueId: string | null | undefined,
): boolean {
  return !!actingVenueId && ownerVenueId === actingVenueId
}
