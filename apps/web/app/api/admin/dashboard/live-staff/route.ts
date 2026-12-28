import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { requireScopedVenueId } from '@/lib/venue-scope'
import {
  allVenuesComplete,
  allVenuesPartial,
  allVenuesTruncated,
  normaliseSharedFrom,
  smallestRefreshMinutes,
} from '@/lib/dashboard-all-venues'
import {
  isAllVenuesScope,
  loadAccessibleVenues,
  perVenueErrorMessage,
  runPerVenue,
} from '@/lib/dashboard-all-venues.server'
import {
  compactLiveStaffView,
  summariseLiveStaffCompactTotals,
  type LiveStaffCompactVenueRow,
  type LiveStaffVenueServerRow,
} from '@/lib/live-staff'
import { loadLiveStaffDashboard } from '@/lib/live-staff.server'
import { parseLocationFilterParams } from '@/lib/swiftpos-location-filter'

const NO_STORE = { 'Cache-Control': 'no-store' }

// Live staff-on-floor dashboard widget (#369/#627): the venue trading day's
// sessions (active + completed), the trading day's published roster, estimated
// wage cost, labour % against confirmed sales (plus a predicted labour %
// including today's unconfirmed pending sales, #629) and linked SwiftPOS clerk
// sales/SPLH for the trading day.
// Wages/POS/clock/roster/staff fields are stripped server-side at each venue.
// Under ADMIN ALL VENUES (#494) the route returns an additive 200
// `state: ALL_VENUES` payload with a compact row per accessible venue, per-venue
// grants respected and combined totals (computed over OK, non-shared venues),
// instead of `needsVenue`. Single-venue requests keep the needsVenue response
// for older servers. `?refresh=1` bypasses the ~60 s POS vendor cache. No-store;
// the SwiftPOS token/base URL never leaves the server.
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (session.user.role !== 'ADMIN' && session.user.role !== 'MANAGER') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  if (isAllVenuesScope(session, req)) {
    const parsedLocations = parseLocationFilterParams(req.nextUrl.searchParams)
    if (!parsedLocations.ok) {
      return NextResponse.json(
        { error: parsedLocations.error },
        { status: 422, headers: NO_STORE },
      )
    }
    const refresh = req.nextUrl.searchParams.get('refresh') === '1'
    const now = new Date()
    const venues = await loadAccessibleVenues(session)
    const rows = await runPerVenue(
      venues,
      async (venue): Promise<LiveStaffVenueServerRow> => {
        const view = await loadLiveStaffDashboard({
          session,
          venueId: venue.id,
          venue,
          now,
          refresh,
          locations: parsedLocations.locations,
        })
        if (!view) throw new Error('VENUE NOT FOUND')
        const anyAccess =
          view.access.clocks ||
          view.access.roster ||
          view.access.pos ||
          view.access.staff ||
          view.access.wages
        if (!anyAccess) {
          return {
            state: 'NO_ACCESS',
            venueId: venue.id,
            venueName: venue.name,
            sharedFrom: normaliseSharedFrom(view.sharedFrom),
            error: 'NO ACCESS',
          }
        }
        return { state: 'OK', ...compactLiveStaffView(view) }
      },
      (venue, error): LiveStaffVenueServerRow => ({
        state: 'ERROR',
        venueId: venue.id,
        venueName: venue.name,
        sharedFrom: null,
        error: perVenueErrorMessage(error, 'COULD NOT LOAD LIVE STAFF'),
      }),
    )
    const metrics = rows.map((row) =>
      row.state === 'OK'
        ? {
            state: row.state,
            complete: row.complete,
            partial: row.partial,
            truncated: row.truncated,
          }
        : { state: row.state },
    )
    const contributing = rows.filter(
      (row): row is LiveStaffCompactVenueRow => row.state === 'OK' && !row.sharedFrom,
    )
    return NextResponse.json(
      {
        state: 'ALL_VENUES',
        generatedAt: now.toISOString(),
        refreshMinutes: smallestRefreshMinutes([]),
        appliedLocations: parsedLocations.locations,
        venues: rows,
        totals: summariseLiveStaffCompactTotals(contributing),
        partial: allVenuesPartial(metrics),
        complete: allVenuesComplete(metrics),
        truncated: allVenuesTruncated(metrics),
      },
      { headers: NO_STORE },
    )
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
        { status: 200, headers: NO_STORE },
      )
    }
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const parsedLocations = parseLocationFilterParams(req.nextUrl.searchParams)
  if (!parsedLocations.ok) {
    return NextResponse.json(
      { error: parsedLocations.error },
      { status: 422, headers: NO_STORE },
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
      { status: 500, headers: NO_STORE },
    )
  }
  if (!view) {
    return NextResponse.json({ error: 'Venue not found' }, { status: 404 })
  }
  return NextResponse.json(view, { headers: NO_STORE })
}
