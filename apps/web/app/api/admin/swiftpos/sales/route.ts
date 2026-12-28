import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { salesDateRangeError } from '@/lib/swiftpos'
import { parseLocationValues, parseTerminalValues } from '@/lib/swiftpos-multi'
import { buildSalesReportPayload, runSwiftPosSalesReport } from '@/lib/swiftpos-sales.server'
import {
  swiftPosTradingDayCaption,
  tradingDayKey,
} from '@/lib/swiftpos-trading-day'
import { buildCacheKey } from '@/lib/server-ttl-cache'
import { SWIFTPOS_SALES_CACHE_TTL_MS, swiftPosSalesCache } from '@/lib/swiftpos-route-cache.server'
import {
  SWIFTPOS_CONSUMER_SELECT,
  resolveSwiftPosVenue,
  type SwiftPosConsumerVenueRow,
} from '@/lib/swiftpos-source.server'
import { resolveSwiftPosIdentity } from '@/lib/swiftpos-identity.server'

// What the POS sold for a date range, matched to products — the input to stock
// consumption. Reads SwiftDOSnet's /api/analytics/sales (groupBy=product) and
// joins each sale's Inventory_Code to a MenuItem via MenuItem.swiftPosId.
//
// PR 3 of #221: `location` (SwiftPOS Location_Number) and `terminal` are
// repeatable, so a combined report is one call per combination (cap 16,
// concurrency 4) merged by inventory code. A failed combination is reported per
// group and never folded into a "complete" total; a truncated page or a wide
// range marks the report incomplete. See MENUS.md §8 and SOP-SWIFTPOS.md.
//
// #123: blank `from`/`to` default to the venue's CURRENT trading day (venue
// local, from `Venue.swiftPosTradingDayStart`) rather than the calendar date.
// Explicit dates behave exactly as before. The vendor takes date-only from/to,
// so the trading-day start picks the day key but cannot re-bucket 00:00–06:00
// lines — see SOP-SWIFTPOS.md §6.
//
// The plan/fan-out/merge lives in `lib/swiftpos-sales.server.ts` (Phase 0 of
// #269) so meeting metrics can read the same report without copying it; the
// payload shaping is `buildSalesReportPayload` (shared with the scheduled pull).
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.view')
  if (denied) return denied

  // Same scoping rule as the staff / menu-links / dockets routes: a MANAGER is
  // bound to the active venue cookie, an ADMIN must name an accessible venue.
  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: {
      ...SWIFTPOS_CONSUMER_SELECT,
      swiftPosLastCheck: true,
    },
  })
  if (!venue) return NextResponse.json({ error: 'Venue not found' }, { status: 404 })
  const resolved = await resolveSwiftPosVenue(venueId, {
    venue: venue as unknown as SwiftPosConsumerVenueRow,
  })
  if (!resolved.ok) {
    return NextResponse.json({ error: resolved.error }, { status: resolved.status })
  }
  if (!resolved.context.connection || !resolved.context.baseUrl) {
    return NextResponse.json(
      { error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE' },
      { status: 400 },
    )
  }

  const tradingDayStart = resolved.context.config.tradingDayStart
  const currentTradingDay = tradingDayKey(new Date(), venue.timezone, tradingDayStart)
  const fromParam = req.nextUrl.searchParams.get('from')
  const toParam = req.nextUrl.searchParams.get('to')
  const from = fromParam || currentTradingDay
  const to = toParam || currentTradingDay
  const defaulted = !fromParam || !toParam

  const dateError = salesDateRangeError(from, to)
  if (dateError) return NextResponse.json({ error: dateError }, { status: 400 })

  // `location` / `terminal` are repeatable (and commas are accepted); the values
  // are POS numbers, never names, so a typo must 400 rather than silently
  // dropping a location from the total.
  const locations = parseLocationValues(req.nextUrl.searchParams.getAll('location'))
  if (locations.invalid.length > 0) {
    return NextResponse.json(
      { error: `LOCATION MUST BE A POSITIVE NUMBER — ${locations.invalid.join(', ')}` },
      { status: 400 },
    )
  }
  const terminals = parseTerminalValues(req.nextUrl.searchParams.getAll('terminal'))
  if (terminals.invalid.length > 0) {
    return NextResponse.json(
      { error: `TERMINAL MUST BE A POSITIVE NUMBER — ${terminals.invalid.join(', ')}` },
      { status: 400 },
    )
  }

  // Identity is checked BEFORE the cache (mirrors dockets): a cached report
  // must never skip a MISMATCH / AUTH_REQUIRED 409. The identity cache makes
  // this cheap, and runSwiftPosSalesReport keeps its internal check.
  const identity = await resolveSwiftPosIdentity(resolved.context.connection)
  if (!identity.canProceed) {
    return NextResponse.json({ error: identity.message, identity }, { status: 409 })
  }

  const useDrawdown = req.nextUrl.searchParams.get('drawdown') === '1'
  const force = req.nextUrl.searchParams.get('refresh') === '1'

  // Short shared cache around the vendor read only — after every auth, grant,
  // venue, identity and validation guard. Local product matching below is
  // cheap and always recomputed; the response keeps the original vendor fetch
  // time. `drawdown` only affects local post-processing, so it is not keyed.
  const cacheKey = buildCacheKey({
    scope: 'swiftpos:sales',
    venueId,
    query: {
      from,
      to,
      location: locations.ids,
      terminal: terminals.ids,
    },
    fingerprint: resolved.context.fingerprint,
  })
  const loaded = await swiftPosSalesCache.getOrLoad(
    cacheKey,
    SWIFTPOS_SALES_CACHE_TTL_MS,
    async () => {
      const report = await runSwiftPosSalesReport({
        venueId,
        from,
        to,
        locations: locations.ids,
        terminals: terminals.ids,
        venue,
      })
      return { report, fetchedAt: Date.now() }
    },
    { force, cacheIf: (entry) => entry.report.ok },
  )
  const { report, fetchedAt } = loaded.value
  if (!report.ok) {
    return NextResponse.json(report.body, { status: report.status })
  }

  const payload = await buildSalesReportPayload({
    venueId,
    from,
    to,
    report,
    locations: locations.ids,
    terminals: terminals.ids,
    drawdown: useDrawdown,
    fetchedAt,
  })

  return NextResponse.json({
    ...payload,
    tradingDay: {
      date: currentTradingDay,
      start: tradingDayStart,
      label: swiftPosTradingDayCaption(currentTradingDay, tradingDayStart),
      defaulted,
    },
  })
}
