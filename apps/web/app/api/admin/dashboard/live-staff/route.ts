import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { loadLiveStaffDashboard } from '@/lib/live-staff.server'
import { parseLocationFilterParams } from '@/lib/swiftpos-location-filter'

// Live staff-on-floor dashboard widget (#369): clocked-in people, today's
// published roster, estimated wage cost and linked SwiftPOS clerk sales/SPLH.
// Wages/POS/clock/roster/staff fields are stripped server-side at the resolved
// venue. ADMIN on ALL VENUES gets `needsVenue: true` (the widget shows SELECT A
// VENUE) instead of silently falling back to the home venue. `?refresh=1`
// bypasses the ~60 s POS vendor cache. No-store; the SwiftPOS token/base URL
// never leaves the server.
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (session.user.role !== 'ADMIN' && session.user.role !== 'MANAGER') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const scoped = requireScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) {
    if (scoped.error === 'VENUE_REQUIRED') {
      return NextResponse.json(
        {
          needsVenue: true,
          code: 'VENUE_REQUIRED',
          error: 'SELECT A VENUE IN THE LEFT PANEL',
        },
        { status: 200, headers: { 'Cache-Control': 'no-store' } },
      )
    }
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const parsedLocations = parseLocationFilterParams(req.nextUrl.searchParams)
  if (!parsedLocations.ok) {
    return NextResponse.json(
      { error: parsedLocations.error },
      { status: 422, headers: { 'Cache-Control': 'no-store' } },
    )
  }
  const refresh = req.nextUrl.searchParams.get('refresh') === '1'
  let view
  try {
    view = await loadLiveStaffDashboard({
      session,
      venueId: scoped.venueId,
      refresh,
      locations: parsedLocations.locations,
    })
  } catch {
    // A local DB failure must not leak internals; the widget shows a retry state.
    return NextResponse.json(
      { error: 'COULD NOT LOAD LIVE STAFF' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    )
  }
  if (!view) {
    return NextResponse.json({ error: 'Venue not found' }, { status: 404 })
  }
  return NextResponse.json(view, { headers: { 'Cache-Control': 'no-store' } })
}
