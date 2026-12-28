import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { staffHasPermission } from '@/lib/permissions'
import { getAccessibleVenueIds, sessionCanAccessVenue } from '@/lib/venue-scope'
import { acknowledgeRoomClash, type RoomClashAckAction } from '@/lib/room-clashes.server'

/** POST /api/admin/room-clashes/[id] — ACK / UNACK one clash. */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const clash = await prisma.roomClash.findFirst({
    where: { id: params.id, deletedAt: null },
    select: { venueId: true },
  })
  if (!clash) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!sessionCanAccessVenue(session, clash.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!getAccessibleVenueIds(session).includes(clash.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const allowed =
    (await staffHasPermission(session.user.id, clash.venueId, 'bookings.bookings.view')) ||
    (await staffHasPermission(session.user.id, clash.venueId, 'events.events.view'))
  if (!allowed) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = (await req.json().catch(() => ({}))) as { action?: unknown }
  const action = String(body.action ?? '').toUpperCase()
  if (action !== 'ACK' && action !== 'UNACK') {
    return NextResponse.json({ error: 'action must be ACK or UNACK' }, { status: 400 })
  }

  const result = await acknowledgeRoomClash(clash.venueId, params.id, action as RoomClashAckAction, {
    id: session.user.id,
    name: session.user.name ?? null,
  })
  if (!result.ok) {
    if (result.reason === 'NOT_FOUND') return NextResponse.json({ error: 'Not found' }, { status: 404 })
    return NextResponse.json({ error: 'CLASH ALREADY RESOLVED' }, { status: 409 })
  }
  return NextResponse.json(result)
}
