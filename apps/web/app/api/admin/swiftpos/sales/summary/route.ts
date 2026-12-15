import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { canAccessAtVenue, guardAccess } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { clampSwiftPosRefreshMinutes } from '@/lib/dashboard-refresh'
import {
  resolveSwiftPosTradingDayStart,
  swiftPosTradingDayCaption,
  tradingDayKey,
} from '@/lib/swiftpos-trading-day'
import { buildCacheKey } from '@/lib/server-ttl-cache'
import { SWIFTPOS_SALES_CACHE_TTL_MS, swiftPosSalesCache } from '@/lib/swiftpos-route-cache.server'
import { swiftPosConnectionFingerprint, swiftPosConnectionFromVenue } from '@/lib/swiftpos-auth.server'
import { resolveSwiftPosIdentity } from '@/lib/swiftpos-identity.server'
import { cachedLookupOptions } from '@/lib/swiftpos-sales.server'
import { runSwiftPosLocationSales } from '@/lib/swiftpos-sales-summary.server'

const NO_STORE = { 'Cache-Control': 'no-store' }

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

// Today's SwiftPOS sales by location for the dashboard widget (#315).
// Read-only: SwiftDOSnet GET /api/analytics/sales?groupBy=location&from=today&to=today
// through the shared ~60 s route cache. Guards run in order: session →
// ops.inventory.view → strict venue scope (ALL VENUES is SELECT_VENUE, never
// the home venue) → grant at the resolved venue → venue locale trading day →
// identity guard BEFORE the cache. Expected vendor states return 200 `{ state }`
// (`OK`, `NOT_CONFIGURED`, `SELECT_VENUE`, `AUTH_FAILED`, `ERROR`); non-2xx only
// for auth/scope failures and an unavailable vendor (502). The token/base URL
// never leave the server. See SOP-SWIFTPOS.md and MENUS.md §8.
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return json({ error: 'Unauthorized' }, 401)
  const denied = await guardAccess(session, req, 'ops.inventory.view')
  if (denied) return denied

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
  const venueId = scoped.venueId

  // The returned venue is authoritative for the grant: a restricted
  // multi-venue manager only sees sales at a venue where ops.inventory.view is
  // actually granted. 403 before any venue/vendor read.
  if (!(await canAccessAtVenue(session, venueId, 'ops.inventory.view'))) {
    return json({ error: 'Forbidden' }, 403)
  }

  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: {
      id: true,
      name: true,
      timezone: true,
      swiftPosBaseUrl: true,
      swiftPosAuthMode: true,
      swiftPosAuthToken: true,
      swiftPosLastCheck: true,
      swiftPosTradingDayStart: true,
      swiftPosSalesRefreshMinutes: true,
    },
  })
  if (!venue) return json({ error: 'Venue not found' }, 404)

  const timezone = venue.timezone?.trim() || 'Pacific/Auckland'
  const tradingDayStart = resolveSwiftPosTradingDayStart(venue.swiftPosTradingDayStart)
  const date = tradingDayKey(new Date(), timezone, tradingDayStart)
  const tradingDay = {
    date,
    start: tradingDayStart,
    label: swiftPosTradingDayCaption(date, tradingDayStart),
  }
  const refreshMinutes = clampSwiftPosRefreshMinutes(venue.swiftPosSalesRefreshMinutes)
  const base = {
    venueId: venue.id,
    venueName: venue.name,
    date,
    timezone,
    tradingDay,
    refreshMinutes,
  }

  if (!venue.swiftPosBaseUrl) {
    return json({
      state: 'NOT_CONFIGURED',
      ...base,
      error: 'SWIFT POS NOT CONNECTED — SET THE SWIFTDOSNET URL IN SETTINGS → SWIFT POS',
    })
  }

  const linked = swiftPosConnectionFromVenue(venue)
  if (!linked) {
    return json({
      state: 'NOT_CONFIGURED',
      ...base,
      error: 'SWIFT POS NOT CONNECTED — SET THE SWIFTDOSNET URL IN SETTINGS → SWIFT POS',
    })
  }

  // Identity is verified before the cache (mirrors sales / covers / dockets):
  // a cached report must never skip a MISMATCH / AUTH_REQUIRED block.
  const identity = await resolveSwiftPosIdentity(linked.connection)
  if (!identity.canProceed) {
    return json({
      state: 'AUTH_FAILED',
      ...base,
      error: identity.message,
      identity,
    })
  }

  const force = req.nextUrl.searchParams.get('refresh') === '1'
  const cacheKey = buildCacheKey({
    scope: 'swiftpos:sales-summary',
    venueId,
    query: { date, groupBy: 'location' },
    fingerprint: swiftPosConnectionFingerprint(venue),
  })
  const loaded = await swiftPosSalesCache.getOrLoad(
    cacheKey,
    SWIFTPOS_SALES_CACHE_TTL_MS,
    async () => {
      const result = await runSwiftPosLocationSales({
        connection: linked.connection,
        date,
      })
      return { result, fetchedAt: Date.now() }
    },
    { force, cacheIf: (entry) => entry.result.ok },
  )
  const { result, fetchedAt } = loaded.value

  if (!result.ok) {
    if (result.kind === 'AUTH_FAILED') {
      return json({
        state: 'AUTH_FAILED',
        ...base,
        error: String(result.body.error ?? 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN'),
        authFailed: true,
        ...(result.body.vendorCode ? { vendorCode: result.body.vendorCode } : {}),
      })
    }
    if (result.kind === 'CONTRACT') {
      return json({
        state: 'ERROR',
        ...base,
        error: String(result.body.error ?? 'SWIFT POS SALES UNAVAILABLE'),
      })
    }
    return json(
      {
        state: 'ERROR',
        ...base,
        error: String(result.body.error ?? 'COULD NOT REACH SWIFTDOSNET'),
      },
      result.status >= 400 ? result.status : 502,
    )
  }

  return json({
    state: 'OK',
    ...base,
    fetchedAt: new Date(fetchedAt).toISOString(),
    cached: loaded.cached,
    rows: result.rows,
    totals: result.totals,
    locationOptions: cachedLookupOptions(venue.swiftPosLastCheck).locations.map((option) => ({
      id: option.id,
      name: option.name,
    })),
    truncated: result.truncated,
    partial: result.partial,
    complete: result.complete,
  })
}
