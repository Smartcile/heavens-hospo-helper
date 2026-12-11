import { prisma } from '@hospo-ops/db'
import { getAccessibleVenueIds } from '@/lib/venue-scope'

type SessionLike = Parameters<typeof getAccessibleVenueIds>[0]

export type StaffVenueValidation =
  | { ok: true; venueIds: string[] }
  | { ok: false; status: number; error: string }

function requestedVenueIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [
    ...new Set(
      value
        .filter((id): id is string => typeof id === 'string')
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  ]
}

/**
 * Validate the extra venue assignments (`StaffVenue` rows) a staff save wants
 * to grant (#317). Each venue must:
 *
 *  - exist, be active and not soft-deleted,
 *  - be one the acting session can access,
 *  - only be granted when the staff member's HOME venue has sharing enabled —
 *    the Settings → Venue sharing switch reads "allow this venue's products and
 *    staff to be used by other venues", so the source venue opts in.
 *
 * A stale row for a venue the actor can no longer access is refused rather than
 * silently dropped, so a manager can never widen anyone's access.
 */
export async function validateStaffVenueAssignments(args: {
  session: SessionLike
  requestedVenueIds: unknown
  homeVenueId: string
}): Promise<StaffVenueValidation> {
  if (!args.session) return { ok: false, status: 401, error: 'Unauthorized' }

  const ids = requestedVenueIds(args.requestedVenueIds)
  if (ids.length === 0) return { ok: true, venueIds: [] }

  const accessible = getAccessibleVenueIds(args.session)
  if (ids.some((id) => !accessible.includes(id))) {
    return { ok: false, status: 403, error: 'VENUE NOT AVAILABLE TO THIS SESSION' }
  }

  const venues = await prisma.venue.findMany({
    where: { id: { in: ids }, deletedAt: null, isActive: true },
    select: { id: true, name: true, sharingEnabled: true },
  })
  if (venues.length !== ids.length) {
    return { ok: false, status: 422, error: 'ONE OR MORE VENUES ARE UNKNOWN OR INACTIVE' }
  }

  const sharedIds = ids.filter((id) => id !== args.homeVenueId)
  if (sharedIds.length > 0) {
    const home = await prisma.venue.findFirst({
      where: { id: args.homeVenueId, deletedAt: null },
      select: { id: true, name: true, sharingEnabled: true },
    })
    if (!home) return { ok: false, status: 422, error: 'HOME VENUE IS UNKNOWN' }
    if (!home.sharingEnabled) {
      return {
        ok: false,
        status: 422,
        error: `VENUE SHARING IS DISABLED FOR ${home.name} — ENABLE IT IN SETTINGS FIRST`,
      }
    }
  }

  return { ok: true, venueIds: ids }
}
