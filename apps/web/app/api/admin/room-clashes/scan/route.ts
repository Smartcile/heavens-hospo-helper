import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { staffHasPermission } from '@/lib/permissions'
import { getAccessibleVenueIds, isVenueLocked } from '@/lib/venue-scope'
import { listRoomClashes, scanRoomClashes } from '@/lib/room-clashes.server'

/**
 * POST /api/admin/room-clashes/scan — DB-only re-detection for this venue.
 * Never calls iVvy and never touches a booking/event. Used to backfill clashes
 * imported before #306 shipped and to refresh the widget.
 */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const accessibleVenueIds = getAccessibleVenueIds(session)
  const requested = new URL(req.url).searchParams.get('venueId')
  const venueId =
    isVenueLocked(session) ? session.user.venueId : requested || session.user.venueId
  if (!accessibleVenueIds.includes(venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const allowed =
    (await staffHasPermission(session.user.id, venueId, 'bookings.bookings.view')) ||
    (await staffHasPermission(session.user.id, venueId, 'events.events.view'))
  if (!allowed) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  await scanRoomClashes(venueId, { reliableKinds: ['SESSION', 'BLOCKOUT'] })
  const widget = await listRoomClashes(venueId, { accessibleVenueIds })
  return NextResponse.json(widget)
}
