import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { canAccessAtVenue, guardAccess } from '@/lib/permissions'
import { getAccessibleVenueIds, requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { resolveClockPosition } from '@/lib/clock-position.server'
import { liveSharedVenueIdsForStaff } from '@/lib/staff-venues.server'
import { liveSharedSwiftPosFamilyVenueIds } from '@/lib/clock-transfer.server'
import { staffShareLinkedVenueIds } from '@/lib/clock-transfer'
import { resolveStaffRate } from '@/lib/staff-rate'

interface StaffPositionRow {
  positionId: string
  hourlyRate: number | null
}

function previewForPosition(args: {
  positionId: string | null
  positionName: string | null
  positionRate: number | null
  staffPositions: readonly StaffPositionRow[]
  staffRate: number | null
}) {
  const override = args.positionId
    ? args.staffPositions.find((row) => row.positionId === args.positionId)?.hourlyRate ?? null
    : null
  return {
    positionId: args.positionId ?? null,
    positionName: args.positionName ?? null,
    rate: resolveStaffRate({
      staffPositionRate: override,
      positionRate: args.positionRate,
      staffRate: args.staffRate,
    }),
  }
}

// GET ?venueId=&clockId= — live linked destination venues a clock session can
// transfer to, plus the destination roster role/rate preview for the modal
// (#542). Guarded by team.clocks.view; venue-scoped like the Clocks list.
// With no clockId the staff-dependent staff-sharing link cannot be evaluated,
// so only same-live-SwiftPOS-family venues are returned (no role preview).
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.clocks.view')
  if (denied) return denied

  const url = req.nextUrl
  const scoped = requireScopedVenueId(session, req, url.searchParams.get('venueId'))
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  const venueId = scoped.venueId
  const clockId = (url.searchParams.get('clockId') ?? '').trim()

  const clock = clockId
    ? await prisma.timeClock.findUnique({
        where: { id: clockId },
        include: {
          staff: {
            select: {
              id: true,
              venueId: true,
              deletedAt: true,
              workProfile: true,
              isActive: true,
              hourlyRate: true,
              positions: { select: { positionId: true, hourlyRate: true } },
            },
          },
          position: { select: { id: true, name: true, hourlyRate: true } },
        },
      })
    : null
  if (clockId && (!clock || clock.deletedAt || clock.venueId !== venueId)) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }
  const staff = clock?.staff ?? null

  const [familyIds, sharedVenueIds] = await Promise.all([
    liveSharedSwiftPosFamilyVenueIds(venueId),
    clock && staff ? liveSharedVenueIdsForStaff(staff.id) : Promise.resolve([] as string[]),
  ])
  const familySet = new Set(Array.isArray(familyIds) ? familyIds : [])
  const staffShareSet = new Set(
    clock && staff
      ? staffShareLinkedVenueIds({
          homeVenueId: staff.venueId,
          sharedVenueIds: Array.isArray(sharedVenueIds) ? sharedVenueIds : [],
          sourceVenueId: venueId,
        })
      : [],
  )

  const candidateIds = getAccessibleVenueIds(session).filter((id) => id !== venueId)
  const venues =
    candidateIds.length > 0
      ? await prisma.venue.findMany({
          where: { id: { in: candidateIds }, deletedAt: null, isActive: true },
          select: { id: true, name: true },
        })
      : []
  const linkedVenues = (Array.isArray(venues) ? venues : []).filter(
    (venue) => familySet.has(venue.id) || staffShareSet.has(venue.id),
  )

  // A restricted manager needs the transfer grant at the destination too.
  const grantChecks = await Promise.all(
    linkedVenues.map(async (venue) => ({
      venue,
      allowed: await canAccessAtVenue(session, venue.id, 'team.clocks.transfer'),
    })),
  )
  const allowedVenues = grantChecks.filter((entry) => entry.allowed).map((entry) => entry.venue)

  let current: ReturnType<typeof previewForPosition> | null = null
  const targets: Array<{
    id: string
    name: string
    positionId: string | null
    positionName: string | null
    rate: number | null
  }> = []

  if (clock && staff) {
    const staffPositions: StaffPositionRow[] = Array.isArray(staff.positions)
      ? staff.positions
      : []
    current = previewForPosition({
      positionId: clock.positionId ?? null,
      positionName: clock.position?.name ?? null,
      positionRate: clock.position?.hourlyRate ?? null,
      staffPositions,
      staffRate: staff.hourlyRate ?? null,
    })

    const resolved = await Promise.all(
      allowedVenues.map(async (venue) => ({
        venue,
        positionId: await resolveClockPosition(staff.id, venue.id, clock.clockIn),
      })),
    )
    const positionIds = [
      ...new Set(
        resolved
          .map((entry) => entry.positionId)
          .filter((id): id is string => typeof id === 'string' && id !== ''),
      ),
    ]
    const positions =
      positionIds.length > 0
        ? await prisma.position.findMany({
            where: { id: { in: positionIds } },
            select: { id: true, name: true, hourlyRate: true },
          })
        : []
    const positionById = new Map(
      (Array.isArray(positions) ? positions : []).map((position) => [position.id, position]),
    )
    for (const entry of resolved) {
      const position = entry.positionId ? positionById.get(entry.positionId) ?? null : null
      targets.push({
        id: entry.venue.id,
        name: entry.venue.name,
        ...previewForPosition({
          positionId: entry.positionId,
          positionName: position?.name ?? null,
          positionRate: position?.hourlyRate ?? null,
          staffPositions,
          staffRate: staff.hourlyRate ?? null,
        }),
      })
    }
  } else {
    for (const venue of allowedVenues) {
      targets.push({
        id: venue.id,
        name: venue.name,
        positionId: null,
        positionName: null,
        rate: null,
      })
    }
  }

  targets.sort((a, b) => a.name.localeCompare(b.name))
  return NextResponse.json(
    { current, targets },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
