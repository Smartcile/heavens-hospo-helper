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
 * A live linked receiver mirrors `resolveSwiftPosVenue`'s consumer gate: live,
 * master sharing gate on and linked to the family root. Its own outbound
 * SWIFTPOS scope is NOT an acceptance gate — a receiver's switch only controls
 * sharing its own connection out.
 */
function isLiveSwiftPosReceiver(row: VenueFamilyRow, rootId: string): boolean {
  return (
    row.id !== rootId &&
    !row.deletedAt &&
    row.isActive !== false &&
    row.sharingEnabled === true &&
    row.sharedSwiftPosVenueId === rootId
  )
}

/**
 * The live shared SwiftPOS family ids that contain `venueId` (owner + live
 * receivers, single hop). The root must be live, master-sharing on and still
 * share the SWIFT POS scope; a linked receiver only needs its master gate on
 * and the `sharedSwiftPosVenueId` link — its own outbound SWIFTPOS scope is
 * not required to receive (matches `resolveSwiftPosVenue`). Returns [] when
 * the venue is not part of a live shared family — an unshared venue is not a
 * family with anything else.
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
    if (!isLiveSwiftPosReceiver(current, rootId)) return []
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
    (row) => (row.id === rootId && sharesSwiftPos(row)) || isLiveSwiftPosReceiver(row, rootId),
  )
  const ids = [...new Set(members.map((row) => row.id))]
  if (current.id !== rootId) {
    if (current.sharedSwiftPosVenueId !== rootId || !ids.includes(current.id)) return []
  }
  return ids
}
