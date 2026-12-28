import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { PUSH_FAILURE_MESSAGES, pushEventToBookings } from '@/lib/event-booking'
import { roomBlockedBody } from '@/lib/room-occupancy.server'
import { getAccessibleVenueIds } from '@/lib/venue-scope'

type Params = { params: { id: string } }

/** POST /api/admin/events/[id]/push — create/update the booking, seating and pre-order. */
export async function POST(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'events.events.edit')
  if (denied) return denied

  const event = await prisma.event.findFirst({
    where: {
      id: params.id,
      deletedAt: null,
      venueId: { in: getAccessibleVenueIds(session) },
    },
    select: { venueId: true },
  })
  if (!event) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (event.venueId && !(await staffHasPermission(session.user.id, event.venueId, 'events.events.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const result = await pushEventToBookings(params.id, event.venueId)
  if (!result.ok) {
    if ('areaName' in result) {
      return NextResponse.json(roomBlockedBody(result.areaName, result.blockers, false), {
        status: 409,
      })
    }
    return NextResponse.json(
      { error: PUSH_FAILURE_MESSAGES[result.reason] ?? 'Could not push this event', reason: result.reason },
      { status: result.reason === 'NOT_FOUND' ? 404 : 400 },
    )
  }
  return NextResponse.json(result)
}
