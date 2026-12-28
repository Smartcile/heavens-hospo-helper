import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { sessionCanAccessVenue } from '@/lib/venue-scope'

interface Params { params: { id: string } }

export async function PATCH(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'calendar.calendar.edit')
  if (denied) return denied

  const body = await req.json()
  const { floorPlanSlug, floorPlanName } = body

  const event = await prisma.calendarEvent.findFirst({
    where: { id: params.id, deletedAt: null },
    select: { id: true, venueId: true },
  })
  if (!event) return NextResponse.json({ error: 'Event not found' }, { status: 404 })

  if (!sessionCanAccessVenue(session, event.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, event.venueId, 'calendar.calendar.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const updated = await prisma.calendarEvent.update({
    where: { id: params.id },
    data: {
      floorPlanSlug: floorPlanSlug ?? null,
      floorPlanName: floorPlanName ?? null,
    },
  })

  return NextResponse.json(updated)
}
