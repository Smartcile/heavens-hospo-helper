// Server-side venue sharing lookups for clock transfers and roster warnings
// (#542). Prisma-backed — never import from a client component.

import { prisma } from '@hospo-ops/db'
import { venueSharesScope, type SharingVenueLike } from '@/lib/venue-sharing'

const VENUE_FAMILY_SELECT = {
  id: true,
  name: true,
  isActive: true,
  deletedAt: true,
  sharingEnabled: true,
  sharingScopes: true,
  sharedSwiftPosVenueId: true,
} as const

interface VenueFamilyRow {
  id: string
  name?: string | null
  isActive?: boolean | null
  deletedAt?: Date | string | null
  sharingEnabled?: boolean | null
  sharingScopes?: unknown
  sharedSwiftPosVenueId?: string | null
}

function sharesSwiftPos(row: VenueFamilyRow | null | undefined): boolean {
  return Boolean(row && venueSharesScope(row as SharingVenueLike, 'SWIFTPOS'))
}

/**
 * The live shared SwiftPOS family ids that contain `venueId` (owner + live
 * receivers, single hop, both ends still sharing the SWIFT POS scope). Returns
 * [] when the venue is not part of a live shared family — an unshared venue is
 * not a family with anything else.
 */
export async function liveSharedSwiftPosFamilyVenueIds(venueId: string): Promise<string[]> {
  const current = (await prisma.venue.findUnique({
    where: { id: venueId },
    select: VENUE_FAMILY_SELECT,
  })) as VenueFamilyRow | null
  if (!current || current.deletedAt) return []
  if (current.sharedSwiftPosVenueId === current.id) return []

  const rootId =
    current.sharedSwiftPosVenueId && current.sharedSwiftPosVenueId !== current.id
      ? current.sharedSwiftPosVenueId
      : current.id
  if (current.id !== rootId) {
    if (current.isActive === false || !sharesSwiftPos(current)) return []
  }

  const rows = (await prisma.venue.findMany({
    where: {
      deletedAt: null,
      OR: [
        { id: rootId },
        { sharedSwiftPosVenueId: rootId, isActive: true, sharingEnabled: true },
      ],
    },
    select: VENUE_FAMILY_SELECT,
  })) as VenueFamilyRow[] | null
  const list = Array.isArray(rows) ? rows : []
  const root = list.find((row) => row.id === rootId) ?? null
  if (!root || root.deletedAt || root.sharedSwiftPosVenueId || !sharesSwiftPos(root)) return []

  const members = list.filter(
    (row) =>
      (row.id === rootId || row.sharedSwiftPosVenueId === rootId) &&
      sharesSwiftPos(row),
  )
  const ids = [...new Set(members.map((row) => row.id))]
  if (current.id !== rootId) {
    if (current.sharedSwiftPosVenueId !== rootId || !ids.includes(current.id)) return []
  }
  return ids
}

/** True when both distinct venues sit in the same live shared SwiftPOS family. */
export async function sameLiveSharedSwiftPosFamily(
  sourceVenueId: string,
  destinationVenueId: string,
): Promise<boolean> {
  if (!sourceVenueId || !destinationVenueId || sourceVenueId === destinationVenueId) return false
  const ids = await liveSharedSwiftPosFamilyVenueIds(sourceVenueId)
  return ids.includes(destinationVenueId)
}
