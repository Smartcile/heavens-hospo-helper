// Server half of the admin LIVE parking board (#215). Two queries only:
// one for the FTP 4-hour types and one for the claims that can matter, then
// one in-memory pass in `parking-live.ts`. No per-type lookups.

import { prisma } from '@hospo-ops/db'
import { DEFAULT_FOUR_HOUR_MINUTES } from './ftp-settings'
import {
  buildParkingLiveBoard,
  liveClaimQuerySince,
  type ParkingLiveBoard,
} from './parking-live'

export interface LoadParkingLiveBoardArgs {
  venueId: string
  now?: Date
}

const DEFAULT_TIMEZONE = 'Pacific/Auckland'

export async function loadParkingLiveBoard(
  args: LoadParkingLiveBoardArgs,
): Promise<ParkingLiveBoard> {
  const now = args.now ?? new Date()

  const typeRows = await prisma.ftpParkingType.findMany({
    where: { venueId: args.venueId, deletedAt: null },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    select: {
      id: true,
      name: true,
      credentialMode: true,
      isActive: true,
      showOnKiosk: true,
      durationMinutes: true,
      slotLimit: true,
      logPlates: true,
      sortOrder: true,
      availableFrom: true,
      availableUntil: true,
      venue: { select: { timezone: true } },
    },
  })

  // The venue timezone rides on the type relation, so a venue with types stays
  // at two queries. A venue with no types has no live board to draw, but still
  // needs its real timezone for the footer — one small read on that path only.
  if (typeRows.length === 0) {
    const venue = await prisma.venue.findUnique({
      where: { id: args.venueId },
      select: { timezone: true },
    })
    return buildParkingLiveBoard({
      timezone: venue?.timezone || DEFAULT_TIMEZONE,
      types: [],
      claims: [],
      now,
    })
  }

  const timezone = typeRows[0]?.venue?.timezone || DEFAULT_TIMEZONE

  const maxDuration = Math.max(
    ...typeRows.map((type) =>
      type.durationMinutes > 0 ? type.durationMinutes : DEFAULT_FOUR_HOUR_MINUTES,
    ),
  )
  const since = liveClaimQuerySince(now, timezone, maxDuration)

  const claimRows = await prisma.ftpClaim.findMany({
    where: {
      venueId: args.venueId,
      typeId: { in: typeRows.map((type) => type.id) },
      deletedAt: null,
      createdAt: { gte: since },
    },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      typeId: true,
      credentialKind: true,
      licensePlate: true,
      status: true,
      createdAt: true,
      validUntil: true,
      message: true,
    },
  })

  return buildParkingLiveBoard({
    timezone,
    types: typeRows,
    claims: claimRows,
    now,
  })
}
