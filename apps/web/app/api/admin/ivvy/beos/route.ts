import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { canAccess, guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { ivvyBookingPanel, refreshIvvyBeos } from '@/lib/ivvy.server'

// BEO panel data for one booking that appears in this venue's iVvy calendar.
// Nothing is downloaded unless `refresh=1` (one API call for that booking).
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'events.events.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'events.events.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const bookingId = Number(req.nextUrl.searchParams.get('bookingId'))
  if (!Number.isInteger(bookingId) || bookingId <= 0) {
    return NextResponse.json({ error: 'A BOOKING ID IS REQUIRED' }, { status: 400 })
  }

  const canEdit = await canAccess(session, req, 'events.events.edit')

  let panel = await ivvyBookingPanel(scoped.venueId, bookingId)
  if (!panel) {
    return NextResponse.json(
      { error: 'THIS BOOKING IS NOT IN THIS VENUE’S CALENDAR — SYNC FIRST' },
      { status: 404 },
    )
  }

  // A booking visible only through a room shared into this venue is read-only:
  // the owner's cached BEOs are shown and may be imported into this venue's
  // planner, but never re-fetched from iVvy (#456).
  const canImport = canEdit
  const canRefresh = canEdit && !panel.sharedRoom

  let refreshErrors: string[] = []
  if (req.nextUrl.searchParams.get('refresh') === '1') {
    if (!canRefresh) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    // Only for a booking visible in this venue's calendar — avoids a billed
    // iVvy call for an arbitrary id.
    const refresh = await refreshIvvyBeos(scoped.venueId, bookingId)
    refreshErrors = refresh.errors
    panel = await ivvyBookingPanel(scoped.venueId, bookingId)
  }

  return NextResponse.json({ ...panel, canImport, canRefresh, refreshErrors })
}
