import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { getTodayDate } from '@/lib/utils'
import { formatDateKey } from '@/lib/scheduling'
import { resolveSwiftPosIdentity } from '@/lib/swiftpos-identity.server'
import {
  SWIFTPOS_CONSUMER_SELECT,
  resolveSwiftPosVenue,
  type SwiftPosConsumerVenueRow,
} from '@/lib/swiftpos-source.server'
import {
  SwiftPosHttpError,
  isSwiftPosAuthFailure,
  swiftPosFailureResponse,
} from '@/lib/swiftpos.server'
import {
  loadSwiftPosTimeClock,
  SwiftPosTimeClockImportError,
} from '@/lib/swiftpos-timeclock.server'
import {
  swiftPosTimeClockFailureMessage,
  validateTimeClockRange,
  type SwiftPosTimeClockFailureResponse,
  type SwiftPosTimeClockResponse,
} from '@/lib/swiftpos-timeclock'

const NO_STORE = { 'Cache-Control': 'no-store' }

// SwiftPOS staff clocks (#397) for the Clocks tab.
//   - `live`      Touch / Table Tracking open clocks — read-only, matched to
//                 staff by `Staff.swiftPosId`.
//   - `committed` main-DB clocks in the inclusive range — matched clerks are
//                 imported idempotently into HOSPO `TimeClock` (source
//                 SWIFTPOS, approval PENDING) keyed on the vendor identity.
//   - `finished`  additive closed Touch clocks awaiting commit (#445) —
//                 read-only, never imported; older vendor builds omit the
//                 field (`finishedSupported: false`).
// Unmatched clerks are returned, never dropped. Uses the existing SwiftPOS
// connection / identity / auth stack and a short fingerprint-keyed vendor cache
// (the local import runs after the cache on every request). Nothing is written
// to SwiftPOS; the local TimeClock approval/payroll flow is unchanged.
//
// Vendor failures answer HTTP 200 with a `SwiftPosTimeClockFailureResponse`
// envelope (#427) so an edge proxy cannot replace the JSON body with its own
// error page; the client reads `state`, `authFailed` and `vendorCode`.
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  }
  const denied = await guardAccess(session, req, 'team.clocks.view')
  if (denied) {
    denied.headers.set('Cache-Control', 'no-store')
    return denied
  }

  const scoped = requireScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) {
    if (scoped.error === 'VENUE_REQUIRED') {
      return NextResponse.json(
        { error: 'VENUE IS REQUIRED', code: 'VENUE_REQUIRED' },
        { status: 400, headers: NO_STORE },
      )
    }
    return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: NO_STORE })
  }
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.clocks.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: SWIFTPOS_CONSUMER_SELECT,
  })
  if (!venue) {
    return NextResponse.json({ error: 'Venue not found' }, { status: 404, headers: NO_STORE })
  }

  const today = formatDateKey(getTodayDate(venue.timezone))
  const range = validateTimeClockRange(
    req.nextUrl.searchParams.get('from'),
    req.nextUrl.searchParams.get('to'),
    today,
  )
  if (!range.ok) {
    return NextResponse.json(
      { error: range.error, code: 'INVALID_RANGE' },
      { status: 400, headers: NO_STORE },
    )
  }

  const resolved = await resolveSwiftPosVenue(venueId, {
    venue: venue as unknown as SwiftPosConsumerVenueRow,
  })
  if (!resolved.ok) {
    return NextResponse.json(
      { error: resolved.error },
      { status: resolved.status, headers: NO_STORE },
    )
  }
  if (!resolved.context.connection) {
    return NextResponse.json(
      {
        error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE',
        code: 'NOT_CONNECTED',
      },
      { status: 400, headers: NO_STORE },
    )
  }

  const identity = await resolveSwiftPosIdentity(resolved.context.connection)
  if (!identity.canProceed) {
    return NextResponse.json(
      { error: identity.message, identity },
      { status: 409, headers: NO_STORE },
    )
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
        { status: 500, headers: NO_STORE },
      )
    }
    // An older SwiftDOSnet build without `GET /api/timeclock` (404) — a clear
    // soft-fail message instead of a generic reachability error.
    if (e instanceof SwiftPosHttpError && e.status === 404) {
      const body: SwiftPosTimeClockFailureResponse = {
        state: 'NOT_AVAILABLE',
        error: swiftPosTimeClockFailureMessage('NOT_AVAILABLE', identity.build),
      }
      return NextResponse.json(body, { status: 200, headers: NO_STORE })
    }
    if (isSwiftPosAuthFailure(e)) {
      const authCode = e instanceof SwiftPosHttpError ? e.authCode : null
      const body: SwiftPosTimeClockFailureResponse = {
        state: 'AUTH_FAILED',
        error: swiftPosTimeClockFailureMessage(authCode, identity.build),
        authFailed: true,
        ...(authCode ? { vendorCode: authCode } : {}),
      }
      return NextResponse.json(body, { status: 200, headers: NO_STORE })
    }
    const failure = swiftPosFailureResponse(e)
    const error =
      typeof failure.body.error === 'string' && failure.body.error.trim()
        ? failure.body.error.trim()
        : 'COULD NOT REACH SWIFTDOSNET'
    const body: SwiftPosTimeClockFailureResponse = { state: 'UNAVAILABLE', error }
    return NextResponse.json(body, { status: 200, headers: NO_STORE })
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
    finished: loaded.finished,
    finishedTruncated: loaded.finishedTruncated,
    finishedSupported: loaded.finishedSupported,
    unmatchedClerks: loaded.unmatchedClerks,
    locationScope: loaded.locationScope,
    outOfLocation: loaded.outOfLocation,
    unmappedLocation: loaded.unmappedLocation,
    import: loaded.importSummary,
  }
  return NextResponse.json(payload, { headers: { 'Cache-Control': 'no-store' } })
}
