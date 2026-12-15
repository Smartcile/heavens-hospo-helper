import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { getTodayDate } from '@/lib/utils'
import { formatDateKey } from '@/lib/scheduling'
import { swiftPosConnectionFingerprint, swiftPosConnectionFromVenue } from '@/lib/swiftpos-auth.server'
import { resolveSwiftPosIdentity } from '@/lib/swiftpos-identity.server'
import { swiftPosFailureResponse } from '@/lib/swiftpos.server'
import { loadSwiftPosTimeClock } from '@/lib/swiftpos-timeclock.server'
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
    select: {
      id: true,
      name: true,
      timezone: true,
      swiftPosBaseUrl: true,
      swiftPosAuthMode: true,
      swiftPosAuthToken: true,
    },
  })
  if (!venue) return NextResponse.json({ error: 'Venue not found' }, { status: 404 })

  const today = formatDateKey(getTodayDate(venue.timezone))
  const range = validateTimeClockRange(
    req.nextUrl.searchParams.get('from'),
    req.nextUrl.searchParams.get('to'),
    today,
  )
  if (!range.ok) return NextResponse.json({ error: range.error }, { status: 400 })

  const linked = swiftPosConnectionFromVenue(venue)
  if (!linked) {
    return NextResponse.json(
      { error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE' },
      { status: 400 },
    )
  }

  const identity = await resolveSwiftPosIdentity(linked.connection)
  if (!identity.canProceed) {
    return NextResponse.json({ error: identity.message, identity }, { status: 409 })
  }

  let loaded
  try {
    loaded = await loadSwiftPosTimeClock({
      venueId,
      connection: linked.connection,
      fingerprint: swiftPosConnectionFingerprint(venue),
      from: range.from,
      to: range.to,
      timezone: venue.timezone,
      force: req.nextUrl.searchParams.get('refresh') === '1',
    })
  } catch (e) {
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
    unmatchedClerks: loaded.unmatchedClerks,
    import: loaded.importSummary,
  }
  return NextResponse.json(payload, { headers: { 'Cache-Control': 'no-store' } })
}
