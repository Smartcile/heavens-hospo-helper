import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import {
  backfillVenueSalesPull,
  loadSwiftPosSalesRuns,
  runVenueSalesPull,
} from '@/lib/swiftpos-sales-pull.server'
import {
  SWIFTPOS_SALES_RUNS_MAX_LIMIT,
  lastCompletedTradingDayKey,
  resolveSwiftPosTradingDayStart,
  salesBackfillClosedDayError,
  salesBackfillRangeError,
} from '@/lib/swiftpos-trading-day'
import { salesDateRangeError } from '@/lib/swiftpos'
import {
  SWIFTPOS_CONSUMER_SELECT,
  resolveSwiftPosVenue,
  type SwiftPosConsumerVenueRow,
} from '@/lib/swiftpos-source.server'

// SwiftPOS scheduled sales pull log + manual RETRY / range backfill (#123, #578).
//   GET  ?venueId=&from=&to=&limit=  recent runs + last-completed-trading-day state + stored report
//   POST                             manual RETRY of the failed/missing last completed trading day,
//                                    or { from, to } manual range backfill (1-31 trading days)
// Guard: ops.inventory.view; MANAGER venue-locked, same scoping as the sales route.
// Nothing is written to SwiftDOSnet and no stock is posted.

const VENUE_SELECT = {
  ...SWIFTPOS_CONSUMER_SELECT,
  swiftPosLastCheck: true,
} as const

const LIMIT_ERROR = `LIMIT MUST BE A WHOLE NUMBER FROM 1 TO ${SWIFTPOS_SALES_RUNS_MAX_LIMIT}`

function readSingleQuery(
  params: URLSearchParams,
  key: string,
  label: string,
): { ok: true; value: string } | { ok: false; error: string } {
  const values = params.getAll(key)
  if (values.length > 1) {
    return {
      ok: false,
      error: `${label} MUST BE A SINGLE VALUE — REPEATED VALUES ARE NOT ALLOWED`,
    }
  }
  return { ok: true, value: (values.length === 1 ? values[0] : '').trim() }
}

type RunsListQuery =
  | { ok: true; from?: string; to?: string; limit?: number }
  | { ok: false; error: string }

function parseRunsListQuery(params: URLSearchParams): RunsListQuery {
  const fromRaw = readSingleQuery(params, 'from', 'FROM')
  if (!fromRaw.ok) return fromRaw
  const toRaw = readSingleQuery(params, 'to', 'TO')
  if (!toRaw.ok) return toRaw
  const limitRaw = readSingleQuery(params, 'limit', 'LIMIT')
  if (!limitRaw.ok) return limitRaw

  const from = fromRaw.value
  const to = toRaw.value
  if ((from && !to) || (!from && to)) {
    return { ok: false, error: 'FROM AND TO MUST BE PROVIDED TOGETHER' }
  }

  let limit: number | undefined
  if (limitRaw.value) {
    if (!/^\d+$/.test(limitRaw.value)) return { ok: false, error: LIMIT_ERROR }
    const n = Number(limitRaw.value)
    if (!Number.isInteger(n) || n < 1 || n > SWIFTPOS_SALES_RUNS_MAX_LIMIT) {
      return { ok: false, error: LIMIT_ERROR }
    }
    limit = n
  }

  if (from && to) {
    const error = salesDateRangeError(from, to)
    if (error) return { ok: false, error }
  }
  return {
    ok: true,
    ...(from && to ? { from, to } : {}),
    ...(limit !== undefined ? { limit } : {}),
  }
}

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const query = parseRunsListQuery(req.nextUrl.searchParams)
  if (!query.ok) return NextResponse.json({ error: query.error }, { status: 400 })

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

  const history = await loadSwiftPosSalesRuns(venueId, {
    venue,
    ...(query.from && query.to ? { from: query.from, to: query.to } : {}),
    ...(query.limit !== undefined ? { limit: query.limit } : {}),
  })
  if (!history) return NextResponse.json({ error: 'Venue not found' }, { status: 404 })
  return NextResponse.json(history)
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.view')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as
    | { venueId?: string; from?: unknown; to?: unknown }
    | null
  const scoped = resolveScopedVenueId(session, req, body?.venueId)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const fromRaw = body?.from
  const toRaw = body?.to
  const fromPresent =
    fromRaw !== undefined &&
    fromRaw !== null &&
    !(typeof fromRaw === 'string' && fromRaw.trim() === '')
  const toPresent =
    toRaw !== undefined &&
    toRaw !== null &&
    !(typeof toRaw === 'string' && toRaw.trim() === '')
  if (fromPresent !== toPresent) {
    return NextResponse.json(
      { error: 'FROM AND TO MUST BE PROVIDED TOGETHER' },
      { status: 400 },
    )
  }
  const backfillRange = fromPresent && toPresent
  const from = typeof fromRaw === 'string' ? fromRaw.trim() : ''
  const to = typeof toRaw === 'string' ? toRaw.trim() : ''
  if (backfillRange) {
    const rangeError = salesBackfillRangeError(from, to)
    if (rangeError) return NextResponse.json({ error: rangeError }, { status: 400 })
  }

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

  const now = new Date()
  // A broken shared source falls through to runVenueSalesPull so the failure is
  // recorded on the run row (visible in LAST PULL) instead of silently skipped.
  const resolved = await resolveSwiftPosVenue(venueId, {
    venue: venue as unknown as SwiftPosConsumerVenueRow,
  })
  const timezone = venue.timezone || 'Pacific/Auckland'
  const tradingDayStart = resolved.ok
    ? resolved.context.config.tradingDayStart
    : resolveSwiftPosTradingDayStart(venue.swiftPosTradingDayStart)
  const lastCompletedTradingDay = lastCompletedTradingDayKey(now, timezone, tradingDayStart)

  if (backfillRange) {
    // Backfill may only cover closed trading days: pulling today mid-day or a
    // future day would store it COMPLETE and block the next morning pull (#578).
    const closedError = salesBackfillClosedDayError(to, lastCompletedTradingDay)
    if (closedError) return NextResponse.json({ error: closedError }, { status: 400 })
    const backfill = await backfillVenueSalesPull({
      venueId,
      from,
      to,
      actorId: session.user.id,
      now,
      venue,
    })
    const history = await loadSwiftPosSalesRuns(venueId, {
      now,
      venue,
      from,
      to,
      limit: SWIFTPOS_SALES_RUNS_MAX_LIMIT,
    })
    return NextResponse.json({
      ok: true,
      venueId,
      from,
      to,
      days: backfill.days,
      summary: backfill.summary,
      ...(history ?? {}),
    })
  }

  const tradingDay = lastCompletedTradingDay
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
