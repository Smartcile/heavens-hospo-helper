import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import {
  loadSwiftPosSalesRuns,
  runVenueSalesPull,
} from '@/lib/swiftpos-sales-pull.server'
import {
  lastCompletedTradingDayKey,
  resolveSwiftPosTradingDayStart,
} from '@/lib/swiftpos-trading-day'
import {
  SWIFTPOS_CONSUMER_SELECT,
  resolveSwiftPosVenue,
  type SwiftPosConsumerVenueRow,
} from '@/lib/swiftpos-source.server'

// SwiftPOS scheduled sales pull log + manual RETRY (#123).
//   GET  ?venueId=  recent runs + last-completed-trading-day state + stored report
//   POST            manual RETRY of the failed/missing last completed trading day
// Guard: ops.inventory.view; MANAGER venue-locked, same scoping as the sales route.
// Nothing is written to SwiftDOSnet and no stock is posted.

const VENUE_SELECT = {
  ...SWIFTPOS_CONSUMER_SELECT,
  swiftPosLastCheck: true,
} as const

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const venueId = scoped.venueId

  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: VENUE_SELECT,
  })
  if (!venue) return NextResponse.json({ error: 'Venue not found' }, { status: 404 })
  const resolved = await resolveSwiftPosVenue(venueId, {
    venue: venue as unknown as SwiftPosConsumerVenueRow,
  })
  if (!resolved.ok) {
    return NextResponse.json({ error: resolved.error }, { status: resolved.status })
  }

  const history = await loadSwiftPosSalesRuns(venueId, { venue })
  if (!history) return NextResponse.json({ error: 'Venue not found' }, { status: 404 })
  return NextResponse.json(history)
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.view')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as { venueId?: string } | null
  const scoped = resolveScopedVenueId(session, req, body?.venueId)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const venueId = scoped.venueId

  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: VENUE_SELECT,
  })
  if (!venue) return NextResponse.json({ error: 'Venue not found' }, { status: 404 })
  if (!venue.swiftPosBaseUrl?.trim() && !venue.sharedSwiftPosVenueId) {
    return NextResponse.json(
      { error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE' },
      { status: 400 },
    )
  }

  // A broken shared source falls through to runVenueSalesPull so the failure is
  // recorded on the run row (visible in LAST PULL) instead of silently skipped.
  const resolved = await resolveSwiftPosVenue(venueId, {
    venue: venue as unknown as SwiftPosConsumerVenueRow,
  })
  const now = new Date()
  const timezone = venue.timezone || 'Pacific/Auckland'
  const tradingDay = lastCompletedTradingDayKey(
    now,
    timezone,
    resolved.ok
      ? resolved.context.config.tradingDayStart
      : resolveSwiftPosTradingDayStart(venue.swiftPosTradingDayStart),
  )
  const result = await runVenueSalesPull({
    venueId,
    tradingDay,
    trigger: 'MANUAL',
    actorId: session.user.id,
    now,
    venue,
  })
  const history = await loadSwiftPosSalesRuns(venueId, { now, venue })
  const state = history ?? {}

  if (result.status === 'SKIPPED') {
    return NextResponse.json(
      {
        error: result.reason,
        venueId,
        tradingDay,
        ...state,
      },
      { status: 409 },
    )
  }
  if (result.status === 'FAILED') {
    return NextResponse.json(
      {
        error: result.error,
        run: result.run,
        venueId,
        tradingDay,
        ...state,
      },
      { status: result.httpStatus },
    )
  }
  return NextResponse.json({
    ok: true,
    venueId,
    tradingDay,
    run: result.run,
    ...state,
  })
}
