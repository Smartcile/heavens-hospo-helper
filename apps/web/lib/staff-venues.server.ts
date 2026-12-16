import { prisma, type Prisma } from '@hospo-ops/db'
import { getAccessibleVenueIds } from '@/lib/venue-scope'
import { venueSharesScope } from '@/lib/venue-sharing'
import { recordVenueShareEvent } from '@/lib/venue-sharing.server'
import { isAdminOnlyWorkProfile } from '@/lib/staff-profile'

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

function uniqueIds(values: Array<string | null | undefined>): string[] {
  return Array.from(new Set(values.filter((id): id is string => !!id)))
}

/**
 * Home venues whose master gate + STAFF scope are ON — the only venues allowed
 * to lend staff to another venue (#322). Shared staff reads use this so a
 * venue that turns sharing (or the STAFF scope) off fails closed immediately,
 * not just on the next save.
 */
export async function staffShareSourceVenueIds(): Promise<string[]> {
  const venues = await prisma.venue.findMany({
    where: { deletedAt: null, isActive: true, sharingEnabled: true },
    select: {
      id: true,
      isActive: true,
      deletedAt: true,
      sharingEnabled: true,
      sharingScopes: true,
    },
  })
  return venues.filter((venue) => venueSharesScope(venue, 'STAFF')).map((venue) => venue.id)
}

/**
 * Prisma where-fragment for "this staff member is in scope at these venues":
 * their home venue, or a live StaffVenue link whose HOME venue still shares
 * STAFF. Pass `staffShareSourceVenueIds()` in.
 */
export function staffVenueAccessWhere(
  venueIds: Array<string | null | undefined>,
  sourceVenueIds: Array<string | null | undefined>,
): Prisma.StaffWhereInput {
  const targets = uniqueIds(venueIds)
  // Footgun: an empty target list is NOT "no filter" — it returns an id-filter
  // that matches nothing (fail closed). A caller with no target venue must
  // branch before calling this, never treat the result as "every staff member".
  if (targets.length === 0) return { id: { in: [] } }
  const sources = uniqueIds(sourceVenueIds)
  return {
    OR: [
      { venueId: { in: targets } },
      ...(sources.length > 0
        ? [
            {
              staffVenues: {
                some: {
                  venueId: { in: targets },
                  deletedAt: null,
                  staff: { venueId: { in: sources } },
                },
              },
            },
          ]
        : []),
      // #421: an ADMIN_ONLY link is direct admin access — it bypasses the home
      // venue's STAFF sharing gate, so it must be in scope regardless of
      // `sources` (still a live link to a requested target venue).
      {
        staffVenues: {
          some: {
            venueId: { in: targets },
            deletedAt: null,
            staff: { workProfile: 'ADMIN_ONLY' },
          },
        },
      },
    ],
  }
}

/**
 * The extra venues this staff member may currently act at. Requires their HOME
 * venue's master gate + STAFF scope, a live link and a live target venue.
 * Batched (two queries), never one per row.
 */
export async function liveSharedVenueIdsForStaff(staffId: string): Promise<string[]> {
  const staff = await prisma.staff.findFirst({
    where: { id: staffId, deletedAt: null },
    select: {
      venueId: true,
      workProfile: true,
      venue: {
        select: {
          id: true,
          isActive: true,
          deletedAt: true,
          sharingEnabled: true,
          sharingScopes: true,
        },
      },
    },
  })
  if (!staff) return []
  // ADMIN_ONLY links are direct admin access and bypass the STAFF sharing gate
  // (#421); OPERATIONAL staff still need their home venue to share STAFF.
  if (!isAdminOnlyWorkProfile(staff.workProfile) && !venueSharesScope(staff.venue, 'STAFF')) return []

  const links = await prisma.staffVenue.findMany({
    where: {
      staffId,
      deletedAt: null,
      venueId: { not: staff.venueId },
      venue: { deletedAt: null, isActive: true },
    },
    select: { venueId: true },
  })
  return uniqueIds(links.map((link) => link.venueId))
}

/** True when a StaffVenue link is live AND its home venue still shares STAFF. */
export async function staffVenueIsLive(staffId: string, venueId: string): Promise<boolean> {
  const ids = await liveSharedVenueIdsForStaff(staffId)
  return ids.includes(venueId)
}

/**
 * Validate the extra venue assignments (`StaffVenue` rows) a staff save wants
 * to grant (#317/#322). Each venue must:
 *
 *  - exist, be active and not soft-deleted,
 *  - be one the acting session can access,
 *  - only be granted when the staff member's HOME venue has sharing enabled
 *    AND the STAFF scope switched on — the Settings → SHARING copy reads
 *    "what this venue shares", so the source venue opts in.
 *
 * A stale row for a venue the actor can no longer access is refused rather than
 * silently dropped, so a manager can never widen anyone's access.
 */
export async function validateStaffVenueAssignments(args: {
  session: SessionLike
  requestedVenueIds: unknown
  homeVenueId: string
  /** #421: ADMIN_ONLY links bypass the home-venue STAFF sharing gate. */
  workProfile?: unknown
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
    select: { id: true, name: true },
  })
  if (venues.length !== ids.length) {
    return { ok: false, status: 422, error: 'ONE OR MORE VENUES ARE UNKNOWN OR INACTIVE' }
  }

  const sharedIds = ids.filter((id) => id !== args.homeVenueId)
  if (sharedIds.length > 0 && !isAdminOnlyWorkProfile(args.workProfile)) {
    const home = await prisma.venue.findFirst({
      where: { id: args.homeVenueId, deletedAt: null },
      select: { id: true, name: true, isActive: true, sharingEnabled: true, sharingScopes: true },
    })
    if (!home) return { ok: false, status: 422, error: 'HOME VENUE IS UNKNOWN' }
    if (!home.sharingEnabled) {
      return {
        ok: false,
        status: 422,
        error: `VENUE SHARING IS DISABLED FOR ${home.name} — ENABLE IT IN SETTINGS → SHARING`,
      }
    }
    if (!venueSharesScope(home, 'STAFF')) {
      return {
        ok: false,
        status: 422,
        error: `STAFF SHARING IS OFF FOR ${home.name} — ENABLE IT IN SETTINGS → SHARING`,
      }
    }
  }

  return { ok: true, venueIds: ids }
}

export interface StaffVenueSyncResult {
  revoked: number
  granted: number
  revokedVenueIds: string[]
  grantedVenueIds: string[]
}

/**
 * Apply a staff member's extra venue assignments. Removed rows are SOFT
 * deleted (#322: a revoke never hard-deletes) and a returning venue revives the
 * same row, so the audit trail survives.
 */
export async function syncStaffVenueAssignments(
  staffId: string,
  venueIds: readonly string[],
): Promise<StaffVenueSyncResult> {
  const wanted = [...new Set(venueIds.filter(Boolean))]
  let revoked = 0
  const revokedVenueIds: string[] = []
  const grantedVenueIds: string[] = []

  const existing = await prisma.staffVenue.findMany({
    where: { staffId },
    select: { id: true, venueId: true, deletedAt: true },
  })
  const wantedSet = new Set(wanted)

  const toRevoke = existing.filter((row) => !row.deletedAt && !wantedSet.has(row.venueId))
  if (toRevoke.length > 0) {
    const result = await prisma.staffVenue.updateMany({
      where: { id: { in: toRevoke.map((row) => row.id) } },
      data: { deletedAt: new Date() },
    })
    revoked = result.count
    revokedVenueIds.push(...toRevoke.map((row) => row.venueId))
  }

  const liveVenues = new Set(existing.filter((row) => !row.deletedAt).map((row) => row.venueId))
  for (const venueId of wanted) {
    await prisma.staffVenue.upsert({
      where: { staffId_venueId: { staffId, venueId } },
      update: { deletedAt: null },
      create: { staffId, venueId },
    })
    if (!liveVenues.has(venueId)) grantedVenueIds.push(venueId)
  }

  return {
    revoked,
    granted: wanted.length,
    revokedVenueIds,
    grantedVenueIds,
  }
}

/**
 * Audit a staff share grant/revoke after the assignment write (#322).
 * #421: ADMIN_ONLY links are direct admin access, not operational STAFF
 * shares — they are deliberately not written to the VenueShareEvent audit.
 */
export async function auditStaffVenueChanges(args: {
  session: Parameters<typeof recordVenueShareEvent>[0]['session']
  homeVenueId: string
  changes: StaffVenueSyncResult
  workProfile?: unknown
}): Promise<void> {
  if (isAdminOnlyWorkProfile(args.workProfile)) return
  for (const venueId of args.changes.grantedVenueIds ?? []) {
    if (venueId === args.homeVenueId) continue
    await recordVenueShareEvent({
      sourceVenueId: args.homeVenueId,
      targetVenueId: venueId,
      scope: 'STAFF',
      action: 'GRANT',
      itemCount: 1,
      session: args.session,
    })
  }
  for (const venueId of args.changes.revokedVenueIds ?? []) {
    if (venueId === args.homeVenueId) continue
    await recordVenueShareEvent({
      sourceVenueId: args.homeVenueId,
      targetVenueId: venueId,
      scope: 'STAFF',
      action: 'REVOKE',
      itemCount: 1,
      session: args.session,
    })
  }
}
