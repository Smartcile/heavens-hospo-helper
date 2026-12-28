import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess } from '@/lib/permissions'
import { BEO_STATUS_VALUES, convertEnquiry } from '@/lib/enquiries.server'
import { logEventEvent } from '@/lib/events.server'
import { findSetupForVenue } from '@/lib/floorplan-scope.server'
import { isEventOccupying } from '@/lib/room-occupancy'
import { guardRoomOccupancy, type OccupancyStamps } from '@/lib/room-occupancy.server'
import { getAccessibleVenueIds } from '@/lib/venue-scope'
import { staffHasPermission } from '@/lib/permissions'

type Params = { params: { id: string } }

/**
 * POST /api/admin/events/[id]/convert — turn an ENQUIRY into a BEO.
 * Body: { status?: 'DRAFT' | 'TENTATIVE' | 'CONFIRMED' } (default TENTATIVE).
 */
export async function POST(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'events.events.edit')
  if (denied) return denied

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const requested = String(body.status ?? 'TENTATIVE').toUpperCase()
  const status = (BEO_STATUS_VALUES as readonly string[]).includes(requested)
    ? (requested as (typeof BEO_STATUS_VALUES)[number])
    : 'TENTATIVE'

  const accessibleVenueIds = getAccessibleVenueIds(session)
  const enquiry = await prisma.event.findFirst({
    where: {
      id: params.id,
      status: 'ENQUIRY',
      deletedAt: null,
      venueId: { in: accessibleVenueIds },
    },
    select: {
      id: true,
      venueId: true,
      areaId: true,
      setupId: true,
      eventDate: true,
      startTime: true,
      endTime: true,
    },
  })
  if (!enquiry) return NextResponse.json({ error: 'Not an enquiry in this venue' }, { status: 404 })

  // ENQUIRY → CONFIRMED changes the status into an occupying one (#305).
  let occupancyStamps: OccupancyStamps | null = null
  let occupancyAreaName: string | null = null
  if (isEventOccupying(status)) {
    // #318: the enquiry's chosen layout only contributes its room when this
    // venue may use it — a foreign layout must not leak or occupy a room.
    let setupAreaId: string | null = null
    if (!enquiry.areaId && enquiry.setupId) {
      setupAreaId = (await findSetupForVenue(enquiry.setupId, enquiry.venueId))?.areaId ?? null
    }
    const areaId = enquiry.areaId ?? setupAreaId ?? null
    if (areaId) {
      const guard = await guardRoomOccupancy({
        areaId,
        actingVenueId: enquiry.venueId,
        dateKey: enquiry.eventDate.toISOString().slice(0, 10),
        startTime: enquiry.startTime,
        endTime: enquiry.endTime,
        exclude: { eventIds: [enquiry.id] },
        canOverride: await staffHasPermission(session.user.id, enquiry.venueId, 'bookings.bookings.override'),
        actorId: session.user.id,
        actorName: session.user.name ?? null,
        reason: body.occupancyOverrideReason,
      })
      if (!guard.ok) return NextResponse.json(guard.body, { status: guard.status })
      occupancyStamps = guard.stamps
      occupancyAreaName = guard.areaName
    }
  }

  const event = await convertEnquiry(params.id, enquiry.venueId, status, occupancyStamps ?? undefined)
  if (!event) {
    return NextResponse.json({ error: 'Not an enquiry in this venue' }, { status: 404 })
  }
  if (occupancyStamps) {
    await logEventEvent(
      params.id,
      'OCCUPANCY_OVERRIDE',
      `ROOM OVERRIDE — ${occupancyAreaName ?? 'ROOM'} · ${occupancyStamps.occupancyOverrideReason}`,
    )
  }
  return NextResponse.json(event)
}
