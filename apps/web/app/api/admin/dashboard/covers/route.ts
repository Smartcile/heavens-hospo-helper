import { NextRequest, NextResponse } from 'next/server'
import { getServerSession, type Session } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { canAccessAtVenue, guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { clampSwiftPosRefreshMinutes } from '@/lib/dashboard-refresh'
import {
  allVenuesComplete,
  allVenuesPartial,
  allVenuesTruncated,
  smallestRefreshMinutes,
} from '@/lib/dashboard-all-venues'
import {
  isAllVenuesScope,
  loadAccessibleVenues,
  perVenueErrorMessage,
  runPerVenue,
  type DashboardAccessibleVenueRow,
} from '@/lib/dashboard-all-venues.server'
import {
  resolveSwiftPosTradingDayStart,
  swiftPosTradingDayCaption,
  tradingDayKey,
  tradingDayKeyToDate,
} from '@/lib/swiftpos-trading-day'
import { buildCacheKey } from '@/lib/server-ttl-cache'
import {
  SWIFTPOS_COVERS_CACHE_TTL_MS,
  swiftPosCoversCache,
} from '@/lib/swiftpos-route-cache.server'
import { resolveSwiftPosIdentity } from '@/lib/swiftpos-identity.server'
import {
  SWIFTPOS_CONSUMER_SELECT,
  resolveSwiftPosVenue,
  type SwiftPosConsumerVenueRow,
} from '@/lib/swiftpos-source.server'
import {
  runSwiftPosCoversReport,
  type SwiftPosCoversVenue,
} from '@/lib/swiftpos-covers.server'
import type { CoversQuery, CoversRow } from '@/lib/swiftpos-covers'
import {
  bookedPaxBookingWhere,
  bookedPaxEventWhere,
  buildCoversOverview,
  sumBookedPax,
  sumCoversVenueTotals,
  type CoversVsBookingsView,
} from '@/lib/covers-vs-bookings'
import {
  mergeCoversCalls,
  parseLocationFilterParams,
  type CoversCallResult,
  type LocationCallFailure,
} from '@/lib/swiftpos-location-filter'
import { SWIFTPOS_REPORT_CONCURRENCY, mapWithConcurrency } from '@/lib/swiftpos-multi'

const NO_STORE = { 'Cache-Control': 'no-store' }

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

type CoversVenueBody = {
  state: 'OK' | 'NO_ACCESS' | 'NOT_CONFIGURED' | 'AUTH_FAILED' | 'ERROR'
  venueId: string
  venueName: string
  sharedFrom: string | null
  error?: string
  date?: string
  timezone?: string
  tradingDay?: unknown
  refreshMinutes?: number
  appliedLocations?: number[]
  complete?: boolean
  partial?: boolean
  truncated?: boolean
  [key: string]: unknown
}

type CoversEnvelope = { status: number; body: CoversVenueBody }

/**
 * Local booked pax for the trading-day date: live Booking party sizes
 * (excluding CANCELLED/NO_SHOW and EVENT-pushed bookings that duplicate the
 * BEO's guest count) plus confirmed/in-progress/completed Event guest counts.
 * Best-effort — a DB failure returns null so the POS half still renders as
 * PARTIAL instead of taking the widget down.
 */
async function loadBookedPax(venueId: string, day: Date): Promise<number | null> {
  try {
    const [bookings, events] = await Promise.all([
      prisma.booking.aggregate({
        where: bookedPaxBookingWhere(venueId, day),
        _sum: { partySize: true },
      }),
      prisma.event.aggregate({
        where: bookedPaxEventWhere(venueId, day),
        _sum: { guestCount: true },
      }),
    ])
    return sumBookedPax(bookings._sum.partySize, events._sum.guestCount)
  } catch {
    return null
  }
}

interface LoadVenueCoversArgs {
  session: Session
  venue: DashboardAccessibleVenueRow
  appliedLocations: number[]
  force: boolean
  now: Date
  /** Single-venue path already checked ops.inventory.view before the venue read. */
  skipGrantCheck: boolean
}

/**
 * Load the single-venue covers overview into a plain body + HTTP status
 * envelope so the single-venue route and the ALL VENUES fan-out share the same
 * guards, caches and local booked-pax read. No NextResponse here.
 */
async function loadVenueCovers(args: LoadVenueCoversArgs): Promise<CoversEnvelope> {
  const { session, venue, appliedLocations, force, now } = args

  if (!args.skipGrantCheck) {
    if (!(await canAccessAtVenue(session, venue.id, 'ops.inventory.view'))) {
      return {
        status: 403,
        body: {
          state: 'NO_ACCESS',
          venueId: venue.id,
          venueName: venue.name,
          sharedFrom: null,
          error: 'NO ACCESS',
        },
      }
    }
  }

  const timezone = venue.timezone?.trim() || 'Pacific/Auckland'
  const resolved = await resolveSwiftPosVenue(venue.id, {
    venue: venue as unknown as SwiftPosConsumerVenueRow,
  })
  const tradingDayStart = resolved.ok
    ? resolved.context.config.tradingDayStart
    : resolveSwiftPosTradingDayStart(venue.swiftPosTradingDayStart)
  const date = tradingDayKey(now, timezone, tradingDayStart)
  const sharedFrom =
    resolved.ok && resolved.context.shared ? resolved.context.sourceVenueName : null
  const base = {
    venueId: venue.id,
    venueName: venue.name,
    sharedFrom,
    date,
    timezone,
    tradingDay: {
      date,
      start: tradingDayStart,
      label: swiftPosTradingDayCaption(date, tradingDayStart),
    },
    refreshMinutes: resolved.ok
      ? resolved.context.config.salesRefreshMinutes
      : clampSwiftPosRefreshMinutes(venue.swiftPosSalesRefreshMinutes),
    appliedLocations,
  }

  if (!resolved.ok) {
    return { status: resolved.status, body: { state: 'ERROR', ...base, error: resolved.error } }
  }
  const linked = resolved.context.connection
  if (!linked || !resolved.context.baseUrl) {
    return {
      status: 200,
      body: {
        state: 'NOT_CONFIGURED',
        ...base,
        error: 'SWIFT POS NOT CONNECTED — SET THE SWIFTDOSNET URL IN SETTINGS → SWIFT POS',
      },
    }
  }

  // Identity is verified before the cache (mirrors sales/covers/dockets): a
  // cached report must never skip a MISMATCH / AUTH_REQUIRED block. The helper
  // keeps its internal check too.
  const identity = await resolveSwiftPosIdentity(linked)
  if (!identity.canProceed) {
    return {
      status: 200,
      body: {
        state: 'AUTH_FAILED',
        ...base,
        error: identity.message,
        identity,
      },
    }
  }

  const query: CoversQuery = {
    from: date,
    to: date,
    groupBy: 'day',
    location: null,
    terminal: null,
    clerk: null,
    table: null,
    compareFrom: null,
    compareTo: null,
  }

  // One cached vendor covers call for a single location (null = all). Same
  // cache scope/query shape as GET /api/admin/swiftpos/covers so a dashboard
  // read and a Settings COVERS read of the same venue/day share one vendor call.
  const loadCoversForLocation = async (location: number | null) => {
    const scopedQuery: CoversQuery = { ...query, location }
    const cacheKey = buildCacheKey({
      scope: 'swiftpos:covers',
      venueId: venue.id,
      query: {
        from: scopedQuery.from,
        to: scopedQuery.to,
        groupBy: scopedQuery.groupBy,
        location: scopedQuery.location,
        terminal: scopedQuery.terminal,
        clerk: scopedQuery.clerk,
        table: scopedQuery.table,
        compareFrom: scopedQuery.compareFrom,
        compareTo: scopedQuery.compareTo,
      },
      fingerprint: resolved.context.fingerprint,
    })
    return swiftPosCoversCache.getOrLoad(
      cacheKey,
      SWIFTPOS_COVERS_CACHE_TTL_MS,
      async () => {
        const report = await runSwiftPosCoversReport({
          venueId: venue.id,
          query: scopedQuery,
          venue: { ...venue, timezone } as unknown as SwiftPosCoversVenue,
        })
        return { report, fetchedAt: Date.now() }
      },
      { force, cacheIf: (entry) => entry.report.ok },
    )
  }

  const coversFailure = (status: number, body: Record<string, unknown>): LocationCallFailure => ({
    ok: false,
    kind: body.authFailed === true || status === 409 ? 'AUTH_FAILED' : 'UNAVAILABLE',
    status,
    body,
  })

  interface CoversSelectionSuccess {
    ok: true
    totals: CoversRow
    truncated: boolean
    partial: boolean
    fetchedAt: number
    cached: boolean
  }

  const loadCoversSelection = async (): Promise<CoversSelectionSuccess | LocationCallFailure> => {
    if (appliedLocations.length === 0) {
      const loaded = await loadCoversForLocation(null)
      const { report, fetchedAt } = loaded.value
      if (!report.ok) return coversFailure(report.status, report.body)
      return {
        ok: true,
        totals: report.report.totals,
        truncated: report.report.truncated,
        partial: false,
        fetchedAt,
        cached: loaded.cached,
      }
    }
    // One vendor call per selected location (cached per location), capped at
    // 4 concurrent calls and merged with partial / truncated propagation — one
    // failed call is never complete.
    const perLocation = await mapWithConcurrency(
      appliedLocations,
      SWIFTPOS_REPORT_CONCURRENCY,
      async (location) => {
        const loaded = await loadCoversForLocation(location)
        return { loaded, report: loaded.value.report, fetchedAt: loaded.value.fetchedAt }
      },
    )
    const calls: CoversCallResult[] = perLocation.map((entry) =>
      entry.report.ok
        ? {
            ok: true,
            totals: entry.report.report.totals,
            truncated: entry.report.report.truncated,
          }
        : coversFailure(entry.report.status, entry.report.body),
    )
    const merged = mergeCoversCalls(calls)
    if (!merged.ok) return merged
    return {
      ok: true,
      totals: merged.totals,
      truncated: merged.truncated,
      partial: merged.partial,
      fetchedAt: Math.min(...perLocation.map((entry) => entry.fetchedAt)),
      cached: perLocation.every((entry) => entry.loaded.cached),
    }
  }

  const [loaded, bookedPax] = await Promise.all([
    loadCoversSelection(),
    loadBookedPax(venue.id, tradingDayKeyToDate(date)),
  ])

  if (!loaded.ok) {
    const error = String(loaded.body.error ?? 'COVERS REPORT UNAVAILABLE')
    if (loaded.kind === 'AUTH_FAILED') {
      return {
        status: 200,
        body: {
          state: 'AUTH_FAILED',
          ...base,
          error,
          ...(loaded.body.authFailed === true ? { authFailed: true } : {}),
          ...(loaded.body.vendorCode ? { vendorCode: loaded.body.vendorCode } : {}),
          ...(loaded.body.identity ? { identity: loaded.body.identity } : {}),
        },
      }
    }
    // Vendor 400/404/5xx/network — unavailable, never an empty 0-covers report.
    return { status: 502, body: { state: 'ERROR', ...base, error } }
  }

  const fetchedAtIso = new Date(loaded.fetchedAt).toISOString()
  const overview = buildCoversOverview({
    pos: loaded.totals,
    bookedPax,
    partial: loaded.partial,
    truncated: loaded.truncated,
    fetchedAt: fetchedAtIso,
  })
  return {
    status: 200,
    body: {
      state: 'OK',
      ...base,
      cached: loaded.cached,
      ...overview,
    },
  }
}

function buildAllVenuesCoversResponse(
  rows: CoversVenueBody[],
  appliedLocations: number[],
  now: Date,
): Record<string, unknown> {
  const metrics = rows.map((row) => ({
    state: row.state,
    complete: row.state === 'OK' ? row.complete === true : undefined,
    partial: row.partial === true,
    truncated: row.truncated === true,
  }))
  const contributing = rows.filter((row) => row.state === 'OK' && !row.sharedFrom)
  const totals = sumCoversVenueTotals(contributing as unknown as CoversVsBookingsView[])
  return {
    state: 'ALL_VENUES',
    generatedAt: now.toISOString(),
    refreshMinutes: smallestRefreshMinutes(
      rows.map((row) => ({
        refreshMinutes: typeof row.refreshMinutes === 'number' ? row.refreshMinutes : null,
      })),
    ),
    appliedLocations,
    venues: rows,
    totals,
    partial: allVenuesPartial(metrics),
    complete: allVenuesComplete(metrics),
    truncated: allVenuesTruncated(metrics),
  }
}

// Dashboard COVERS vs BOOKINGS feed (#371): today's SwiftPOS guest covers
// (receipt-header fact) against local booked pax, for the venue's current
// trading day (venue-local, `Venue.swiftPosTradingDayStart`, default 06:00 —
// local bookings/events match the same trading-day date). Read-only: reuses the
// shared #310 covers parser/helper and the SAME ~60 s covers route cache key
// (venue + query + non-secret connection fingerprint, success-only,
// single-flight, `?refresh=1` bypass, original `fetchedAt`). Guards run in
// order: session → `ops.inventory.view` → strict `requireScopedVenueId`.
// Under ADMIN ALL VENUES (#494) the route returns an additive 200
// `state: ALL_VENUES` payload with one row per accessible venue (single-venue
// logic/caches reused per venue, grant checked per venue, SHARED receiver rows
// excluded from the combined total) instead of SELECT_VENUE. Single-venue
// expected vendor states are 200 `{ state }`: `OK`, `NOT_CONFIGURED`,
// `SELECT_VENUE`, `AUTH_FAILED`, `ERROR`; vendor failures are 502
// `{ state: 'ERROR' }` — never a fake empty report. The token and base URL
// never leave the server. See SOP-SWIFTPOS.md and MENUS.md §8.
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return json({ error: 'Unauthorized' }, 401)
  const denied = await guardAccess(session, req, 'ops.inventory.view')
  if (denied) return denied

  if (isAllVenuesScope(session, req)) {
    const parsedLocations = parseLocationFilterParams(req.nextUrl.searchParams)
    if (!parsedLocations.ok) return json({ state: 'ERROR', error: parsedLocations.error }, 422)
    const now = new Date()
    const force = req.nextUrl.searchParams.get('refresh') === '1'
    const venues = await loadAccessibleVenues(session)
    const rows = await runPerVenue(
      venues,
      async (venue): Promise<CoversVenueBody> =>
        (
          await loadVenueCovers({
            session,
            venue,
            appliedLocations: parsedLocations.locations,
            force,
            now,
            skipGrantCheck: false,
          })
        ).body,
      (venue, error): CoversVenueBody => ({
        state: 'ERROR',
        venueId: venue.id,
        venueName: venue.name,
        sharedFrom: null,
        error: perVenueErrorMessage(error, 'COULD NOT LOAD COVERS VS BOOKINGS'),
      }),
    )
    return json(buildAllVenuesCoversResponse(rows, parsedLocations.locations, now))
  }

  const scoped = requireScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) {
    if (scoped.error === 'VENUE_REQUIRED') {
      return json({
        state: 'SELECT_VENUE',
        needsVenue: true,
        code: 'VENUE_REQUIRED',
        error: 'SELECT A VENUE IN THE LEFT PANEL',
      })
    }
    return json({ error: 'Forbidden' }, 403)
  }
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  // The returned venue is authoritative for the grant: a restricted
  // multi-venue manager only sees covers at a venue where ops.inventory.view
  // is actually granted. 403 before any venue/vendor read.
  if (!(await canAccessAtVenue(session, venueId, 'ops.inventory.view'))) {
    return json({ error: 'Forbidden' }, 403)
  }

  // Shared dashboard location filter (#443): repeated `location=` params,
  // strict (invalid/over-cap = 422, never silently dropped).
  const parsedLocations = parseLocationFilterParams(req.nextUrl.searchParams)
  if (!parsedLocations.ok) return json({ state: 'ERROR', error: parsedLocations.error }, 422)

  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: {
      ...SWIFTPOS_CONSUMER_SELECT,
      swiftPosLastCheck: true,
    },
  })
  if (!venue) return json({ error: 'Venue not found' }, 404)

  const loaded = await loadVenueCovers({
    session,
    venue: venue as unknown as DashboardAccessibleVenueRow,
    appliedLocations: parsedLocations.locations,
    force: req.nextUrl.searchParams.get('refresh') === '1',
    now: new Date(),
    skipGrantCheck: true,
  })
  return json(loaded.body, loaded.status)
}
