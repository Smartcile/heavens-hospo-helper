import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { syncVenueCalendar } from '@/lib/external-sync'

// POST /api/admin/calendar/sync  { venueId? }
// Pulls external iCal feeds and reconciles them into CalendarEvent.
//
// A sync is a venue-scoped write, so it requires one concrete venue (#324):
// MANAGER -> their validated active venue, ADMIN -> the requested venue or the
// active-venue scope. ALL VENUES returns VENUE_REQUIRED instead of silently
// syncing every venue.
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'calendar.calendar.edit')
  if (denied) return denied

  const body = await req.json().catch(() => ({}))
  const scoped = requireScopedVenueId(
    session,
    req,
    typeof body?.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'calendar.calendar.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const result = await syncVenueCalendar(scoped.venueId)
  return NextResponse.json(result)
}
