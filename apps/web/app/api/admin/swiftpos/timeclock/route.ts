import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { getTodayDate } from '@/lib/utils'
import { formatDateKey } from '@/lib/scheduling'
import { resolveSwiftPosIdentity } from '@/lib/swiftpos-identity.server'
import {
  SWIFTPOS_CONSUMER_SELECT,
  resolveSwiftPosVenue,
  type SwiftPosConsumerVenueRow,
} from '@/lib/swiftpos-source.server'
import { SwiftPosHttpError, swiftPosFailureResponse } from '@/lib/swiftpos.server'
import {
  loadSwiftPosTimeClock,
  SwiftPosTimeClockImportError,
} from '@/lib/swiftpos-timeclock.server'
import {
  validateTimeClockRange,
  type SwiftPosTimeClockResponse,
} from '@/lib/swiftpos-timeclock'

// SwiftPOS staff clocks (#397) for the Clocks tab.
//   - `live`      Touch / Table Tracking open clocks — read-only, matched to
//                 staff by `Staff.swiftPosId`.
//   - `committed` main-DB clocks in the inclusive range — matched clerks are
//                 imported idempotently into HOSPO `TimeClock` (source
//                 SWIFTPOS, approval PENDING) keyed on the vendor identity.
// Unmatched clerks are returned, never dropped. Uses the existing SwiftPOS
// connection / identity / auth stack and a short fingerprint-keyed vendor cache
// (the local import runs after the cache on every request). Nothing is written
// to SwiftPOS; the local TimeClock approval/payroll flow is unchanged.
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.clocks.view')
  if (denied) return denied

  const scoped = requireScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) {
    return NextResponse.json(
      { error: scoped.error === 'VENUE_REQUIRED' ? 'VENUE IS REQUIRED' : 'Forbidden' },
      { status: scoped.error === 'VENUE_REQUIRED' ? 400 : 403 },
    )
  }
  const venueId = scoped.venueId

  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: SWIFTPOS_CONSUMER_SELECT,
  })
  if (!venue) return NextResponse.json({ error: 'Venue not found' }, { status: 404 })

  const today = formatDateKey(getTodayDate(venue.timezone))
  const range = validateTimeClockRange(
    req.nextUrl.searchParams.get('from'),
    req.nextUrl.searchParams.get('to'),
    today,
  )
  if (!range.ok) return NextResponse.json({ error: range.error }, { status: 400 })

  const resolved = await resolveSwiftPosVenue(venueId, {
    venue: venue as unknown as SwiftPosConsumerVenueRow,
  })
  if (!resolved.ok) {
    return NextResponse.json({ error: resolved.error }, { status: resolved.status })
  }
  if (!resolved.context.connection) {
    return NextResponse.json(
      { error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE' },
      { status: 400 },
    )
  }

  const identity = await resolveSwiftPosIdentity(resolved.context.connection)
  if (!identity.canProceed) {
    return NextResponse.json({ error: identity.message, identity }, { status: 409 })
  }

  let loaded
  try {
    loaded = await loadSwiftPosTimeClock({
      venueId,
      connection: resolved.context.connection,
      fingerprint: resolved.context.fingerprint,
      from: range.from,
      to: range.to,
      timezone: venue.timezone,
      force: req.nextUrl.searchParams.get('refresh') === '1',
    })
  } catch (e) {
    // Local DB / import failures are not a vendor reachability problem — return
    // a generic 500 without leaking internals.
    if (e instanceof SwiftPosTimeClockImportError) {
      return NextResponse.json(
        { error: 'COULD NOT IMPORT SWIFTPOS TIME CLOCKS — TRY AGAIN' },
        { status: 500, headers: { 'Cache-Control': 'no-store' } },
      )
    }
    // An older SwiftDOSnet build without `GET /api/timeclock` (404) — a clear
    // soft-fail message instead of a generic reachability error.
    if (e instanceof SwiftPosHttpError && e.status === 404) {
      return NextResponse.json(
        { error: 'SWIFTPOS TIME CLOCK IS NOT AVAILABLE ON THIS SWIFTDOSNET BUILD' },
        { status: 502, headers: { 'Cache-Control': 'no-store' } },
      )
    }
    const failure = swiftPosFailureResponse(e)
    return NextResponse.json(failure.body, { status: failure.status })
  }

  const payload: SwiftPosTimeClockResponse = {
    venueId,
    venueName: venue.name,
    from: range.from,
    to: range.to,
    timezone: venue.timezone,
    fetchedAt: new Date(loaded.fetchedAt).toISOString(),
    cached: loaded.cached,
    touch: loaded.touch,
    live: loaded.live,
    liveTruncated: loaded.liveTruncated,
    unmatchedClerks: loaded.unmatchedClerks,
    import: loaded.importSummary,
  }
  return NextResponse.json(payload, { headers: { 'Cache-Control': 'no-store' } })
}
