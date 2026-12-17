import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { canAccessAtVenue, guardAccess } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { clampSwiftPosRefreshMinutes } from '@/lib/dashboard-refresh'
import {
  monthStartKeyForTradingDay,
  resolveSwiftPosTradingDayStart,
  swiftPosClosedTradingDayCaption,
  swiftPosServiceTradingDayCaption,
  swiftPosTradingDayCaption,
  tradingDayKey,
  venueLocalClock,
} from '@/lib/swiftpos-trading-day'
import {
  describeServiceWindows,
  firstOpenTime,
  lastCloseTime,
  openElapsedFraction,
  openElapsedMinutes,
  openWindowMinutes,
} from '@/lib/service-windows'
import { loadVenueServiceWindows, type VenueServiceWindows } from '@/lib/service-windows.server'
import { tradingDayElapsedFraction } from '@/lib/sales-pace'
import { buildCacheKey } from '@/lib/server-ttl-cache'
import { SWIFTPOS_SALES_CACHE_TTL_MS, swiftPosSalesCache } from '@/lib/swiftpos-route-cache.server'
import { resolveSwiftPosIdentity } from '@/lib/swiftpos-identity.server'
import {
  SWIFTPOS_CONSUMER_SELECT,
  resolveSwiftPosVenue,
  type SwiftPosConsumerVenueRow,
} from '@/lib/swiftpos-source.server'
import {
  loadSwiftPosBudgetMonthToDate,
  loadSwiftPosBudgetRevenue,
  runSwiftPosDaySales,
  runSwiftPosHourSales,
  runSwiftPosLocationSales,
  type SwiftPosLocationSalesFailure,
  type SwiftPosLocationSalesResult,
} from '@/lib/swiftpos-sales-summary.server'
import {
  mergeGroupedSalesCalls,
  parseLocationFilterParams,
  restrictGroupedSalesToLocations,
  type LocationCallFailure,
  type MergedGroupedSales,
} from '@/lib/swiftpos-location-filter'
import {
  venueConfiguredLocationIds,
  venueSwiftPosLocations,
} from '@/lib/swiftpos-location-filter.server'
import { SWIFTPOS_REPORT_CONCURRENCY, mapWithConcurrency } from '@/lib/swiftpos-multi'
import type {
  SwiftPosGroupedSalesRow,
  SwiftPosGroupedSalesTotals,
} from '@/lib/swiftpos-grouped'

const NO_STORE = { 'Cache-Control': 'no-store' }

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

function failureResponse(base: Record<string, unknown>, result: SwiftPosLocationSalesFailure) {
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

// Today's SwiftPOS sales by location for the dashboard widget (#315), plus an
// opt-in pace block (#370/#442) when called with `?pace=1`: hourly sales
// (`groupBy=hour`, separately cached through the same #374 route cache),
// today's + month-to-date budgeted REVENUE (local DB, gated by
// performance.budget.view at the resolved venue), and — only when budget
// access + a month budget exist — one read-only month-to-date sales read
// (`groupBy=day` over the venue trading-day month range, separately cached,
// fail-soft). Read-only: SwiftDOSnet GET /api/analytics/sales only.
// Guards run in order: session → ops.inventory.view → strict venue scope
// (ALL VENUES is SELECT_VENUE, never the home venue) → grant at the resolved
// venue → venue locale trading day → identity guard BEFORE the cache.
// Expected vendor states return 200 `{ state }` (`OK`, `NOT_CONFIGURED`,
// `SELECT_VENUE`, `AUTH_FAILED`, `ERROR`); non-2xx only for auth/scope failures
// and an unavailable vendor (502). The token/base URL never leave the server.
// See SOP-SWIFTPOS.md and MENUS.md §8.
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

  // Shared dashboard location filter (#443): repeated `location=` params,
  // strict (invalid/over-cap = 422, never silently dropped).
  const parsedLocations = parseLocationFilterParams(req.nextUrl.searchParams)
  if (!parsedLocations.ok) return json({ error: parsedLocations.error }, 422)
  const appliedLocations = parsedLocations.locations

  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: {
      ...SWIFTPOS_CONSUMER_SELECT,
      swiftPosLastCheck: true,
      swiftPosLocationIds: true,
    },
  })
  if (!venue) return json({ error: 'Venue not found' }, 404)

  const timezone = venue.timezone?.trim() || 'Pacific/Auckland'
  const resolved = await resolveSwiftPosVenue(venueId, {
    venue: venue as unknown as SwiftPosConsumerVenueRow,
  })
  const now = new Date()
  const fallbackStart = resolveSwiftPosTradingDayStart(venue.swiftPosTradingDayStart)
  const tradingDayStart = resolved.ok ? resolved.context.config.tradingDayStart : fallbackStart
  const date = tradingDayKey(now, timezone, tradingDayStart)
  const tradingDay = {
    date,
    start: tradingDayStart,
    label: swiftPosTradingDayCaption(date, tradingDayStart),
  }
  const refreshMinutes = resolved.ok
    ? resolved.context.config.salesRefreshMinutes
    : clampSwiftPosRefreshMinutes(venue.swiftPosSalesRefreshMinutes)
  const base = {
    venueId: venue.id,
    venueName: venue.name,
    date,
    timezone,
    tradingDay,
    refreshMinutes,
    appliedLocations,
  }

  if (!resolved.ok) {
    return json({ state: 'ERROR', ...base, error: resolved.error }, resolved.status)
  }
  const linked = resolved.context.connection
  if (!linked || !resolved.context.baseUrl) {
    return json({
      state: 'NOT_CONFIGURED',
      ...base,
      error: 'SWIFT POS NOT CONNECTED — SET THE SWIFTDOSNET URL IN SETTINGS → SWIFT POS',
    })
  }

  // Identity is verified before the cache (mirrors sales / covers / dockets):
  // a cached report must never skip a MISMATCH / AUTH_REQUIRED block.
  const identity = await resolveSwiftPosIdentity(linked)
  if (!identity.canProceed) {
    return json({
      state: 'AUTH_FAILED',
      ...base,
      error: identity.message,
      identity,
    })
  }

  const force = req.nextUrl.searchParams.get('refresh') === '1'
  const paceRequested = req.nextUrl.searchParams.get('pace') === '1'
  const fingerprint = resolved.context.fingerprint
  // Configured venue locations only (#443): empty config = all lookup locations.
  const configuredLocationIds = venueConfiguredLocationIds(venue)
  const locationOptions = venueSwiftPosLocations(venue).map((option) => ({
    id: option.id,
    name: option.name,
  }))

  const runCachedGrouped = async (args: {
    query: Record<string, string | number | null>
    run: () => Promise<SwiftPosLocationSalesResult>
  }): Promise<{ result: SwiftPosLocationSalesResult; fetchedAt: number; cached: boolean }> => {
    const key = buildCacheKey({
      scope: 'swiftpos:sales-summary',
      venueId,
      query: args.query,
      fingerprint,
    })
    const loaded = await swiftPosSalesCache.getOrLoad(
      key,
      SWIFTPOS_SALES_CACHE_TTL_MS,
      async () => ({ result: await args.run(), fetchedAt: Date.now() }),
      { force, cacheIf: (entry) => entry.result.ok },
    )
    return {
      result: loaded.value.result,
      fetchedAt: loaded.value.fetchedAt,
      cached: loaded.cached,
    }
  }

  const loadGrouped = async (args: {
    query: Record<string, string | number | null>
    run: (location: number | null) => Promise<SwiftPosLocationSalesResult>
  }): Promise<{
    result: SwiftPosLocationSalesResult | MergedGroupedSales | LocationCallFailure
    fetchedAt: number
    cached: boolean
  }> => {
    if (appliedLocations.length === 0) {
      return runCachedGrouped({ query: args.query, run: () => args.run(null) })
    }
    // One vendor call per selected location (cached per location so another
    // selection reuses the per-location vendor read), capped at 4 concurrent
    // calls and merged with partial / truncated propagation — one failed call
    // is never a complete total.
    const perLocation = await mapWithConcurrency(
      appliedLocations,
      SWIFTPOS_REPORT_CONCURRENCY,
      async (location) => ({
        ...(await runCachedGrouped({
          query: { ...args.query, location },
          run: () => args.run(location),
        })),
        location,
      }),
    )
    const merged = mergeGroupedSalesCalls(perLocation.map((entry) => entry.result))
    return {
      result: merged,
      fetchedAt: Math.min(...perLocation.map((entry) => entry.fetchedAt)),
      cached: perLocation.every((entry) => entry.cached),
    }
  }

  const locationLoad = loadGrouped({
    query: { date, groupBy: 'location' },
    run: (location) => runSwiftPosLocationSales({ connection: linked, date, location }),
  })

  if (!paceRequested) {
    const loaded = await locationLoad
    const { result, fetchedAt } = loaded
    if (!result.ok) return failureResponse(base, result)
    const scoped = restrictGroupedSalesToLocations(result, configuredLocationIds)
    return json({
      state: 'OK',
      ...base,
      fetchedAt: new Date(fetchedAt).toISOString(),
      cached: loaded.cached,
      rows: scoped.rows,
      totals: scoped.totals,
      locationOptions,
      truncated: scoped.truncated,
      partial: scoped.partial,
      complete: scoped.complete,
    })
  }

  const hourLoad = loadGrouped({
    query: { date, groupBy: 'hour' },
    run: (location) => runSwiftPosHourSales({ connection: linked, date, location }),
  })
  // Service opening hours (#495): read-only and fail-soft — a DB hiccup falls
  // back to the legacy 24-hour trading-day pace instead of breaking the widget.
  // Uses the viewing (consumer) venue's own services; the day key/boundary
  // stays `Venue.swiftPosTradingDayStart` for pulls/runs/covers/etc.
  const serviceWindowsLoad: Promise<VenueServiceWindows> = loadVenueServiceWindows(
    venueId,
    date,
  ).catch((): VenueServiceWindows => ({ configured: false, windows: [] }))
  // Month-to-date follows the venue-local trading-day date key so pre-06:00 on
  // the 1st (still the prior trading day) stays in the prior month (#442).
  const monthFrom = monthStartKeyForTradingDay(date)
  // Budget data is local DB only and gated separately at the resolved venue.
  // A permission or budget read failure never breaks the sales widget — the
  // whole gate degrades to a null budget.
  const budgetLoad = (async () => {
    let budgetAccess = false
    try {
      budgetAccess = await canAccessAtVenue(session, venueId, 'performance.budget.view')
      if (!budgetAccess) return { budgetAccess: false, budget: null, monthBudget: null }
      const [budget, monthBudget] = await Promise.all([
        loadSwiftPosBudgetRevenue(venueId, date),
        loadSwiftPosBudgetMonthToDate(venueId, monthFrom, date),
      ])
      return { budgetAccess: true, budget, monthBudget }
    } catch {
      return { budgetAccess, budget: null, monthBudget: null }
    }
  })()

  const [locLoaded, hrLoaded, budgetInfo, serviceWindows] = await Promise.all([
    locationLoad,
    hourLoad,
    budgetLoad,
    serviceWindowsLoad,
  ])
  const locResult = locLoaded.result
  const hrResult = hrLoaded.result

  if (!locResult.ok && !hrResult.ok) {
    const primary =
      locResult.kind === 'AUTH_FAILED'
        ? locResult
        : hrResult.kind === 'AUTH_FAILED'
          ? hrResult
          : locResult
    return failureResponse(base, primary)
  }

  let rows: SwiftPosGroupedSalesRow[] = []
  let totals: SwiftPosGroupedSalesTotals = {
    gross: 0,
    net: 0,
    gst: 0,
    receipts: 0,
    qty: 0,
    avg: null,
  }
  let truncated = false
  let locationPartial = false
  let locationComplete = true
  if (locResult.ok) {
    const scoped = restrictGroupedSalesToLocations(locResult, configuredLocationIds)
    rows = scoped.rows
    totals = scoped.totals
    truncated = scoped.truncated
    locationPartial = scoped.partial
    locationComplete = scoped.complete
  } else if (hrResult.ok) {
    // One half unavailable → PARTIAL with the available half: hourly totals
    // are the vendor full-set totals for the same day.
    totals = hrResult.totals
    truncated = hrResult.truncated
    locationPartial = true
    locationComplete = false
  } else {
    return failureResponse(base, locResult)
  }

  const hourOk = hrResult.ok
  const hourRows = hrResult.ok ? hrResult.rows : []
  const hourTruncated = hrResult.ok ? hrResult.truncated : false
  truncated = truncated || hourTruncated
  const hourPartial = !hrResult.ok || hrResult.partial
  const partial = locationPartial || hourPartial
  const complete = locationComplete && hourOk && !partial && !truncated
  const fetchedAt = locResult.ok
    ? locLoaded.fetchedAt
    : hrResult.ok
      ? hrLoaded.fetchedAt
      : now.getTime()
  let todayCached = locResult.ok ? locLoaded.cached && hrLoaded.cached : hrLoaded.cached

  // Month-to-date actual gross sales (#442): one extra read-only `groupBy=day`
  // call, issued only for `pace=1` + budget access + a month budget. It fails
  // soft — a failure or `groupBy` drift only nulls the MTD actual and never
  // flips today's sales into PARTIAL/ERROR. Cached separately in the same #374
  // cache (venue + date + range + groupBy + connection fingerprint, ~60 s,
  // success-only, single-flight, `?refresh=1` bypasses all three reads).
  let monthSalesActual: number | null = null
  let monthSalesOk = false
  let monthSalesPartial = false
  if (budgetInfo.budgetAccess && budgetInfo.monthBudget) {
    const monthLoad = await loadGrouped({
      query: { date, from: monthFrom, to: date, groupBy: 'day' },
      run: (location) =>
        runSwiftPosDaySales({ connection: linked, from: monthFrom, to: date, location }),
    })
    todayCached = todayCached && monthLoad.cached
    const monthResult = monthLoad.result
    if (monthResult.ok) {
      monthSalesActual = Math.round(monthResult.totals.gross * 100) / 100
      monthSalesOk = true
      monthSalesPartial = monthResult.partial
    }
  }

  const monthToDate = !budgetInfo.budgetAccess
    ? null
    : {
        from: monthFrom,
        to: date,
        budgetAmount: budgetInfo.monthBudget ? budgetInfo.monthBudget.amount : null,
        actualGross: budgetInfo.monthBudget ? monthSalesActual : null,
        salesOk: budgetInfo.monthBudget ? monthSalesOk : false,
        ...(budgetInfo.monthBudget && monthSalesPartial ? { salesPartial: true } : {}),
      }

  const clock = venueLocalClock(now, timezone)
  const nowClock = `${String(clock.hour).padStart(2, '0')}:${String(clock.minute).padStart(2, '0')}`

  // Service opening hours (#495): pace from the union of the trading day's
  // active service windows (closures/overrides via `serviceWindowsForDate`).
  // The date key/boundary still follows `Venue.swiftPosTradingDayStart`; before
  // that boundary the key is yesterday, so measure now as past midnight of the
  // keyed date. No services configured (or the read failed) falls back to the
  // legacy 24-hour trading-day pace; a configured day with zero windows is CLOSED.
  const openHoursMode = !serviceWindows.configured
    ? 'FALLBACK'
    : serviceWindows.windows.length > 0
      ? 'SERVICES'
      : 'CLOSED'
  const serviceWindowsToday = openHoursMode === 'SERVICES' ? serviceWindows.windows : []
  const firstOpen = openHoursMode === 'SERVICES' ? firstOpenTime(serviceWindowsToday) : null
  const lastClose = openHoursMode === 'SERVICES' ? lastCloseTime(serviceWindowsToday) : null
  const serviceCaption =
    openHoursMode === 'SERVICES' ? describeServiceWindows(serviceWindowsToday) : ''
  const openMinutesTotal =
    openHoursMode === 'SERVICES' ? openWindowMinutes(serviceWindowsToday) : 0
  const nowMinutesForServices = clock.dateKey === date ? clock.minutes : clock.minutes + 1440
  const openMinutesElapsed =
    openHoursMode === 'SERVICES'
      ? Math.round(openElapsedMinutes(serviceWindowsToday, nowMinutesForServices))
      : 0
  const openHours = {
    mode: openHoursMode,
    configured: serviceWindows.configured,
    closed: openHoursMode === 'CLOSED',
    windows: serviceWindowsToday,
    totalMinutes: openMinutesTotal,
    elapsedOpenMinutes: openMinutesElapsed,
    firstOpen,
    lastClose,
    caption: serviceCaption,
  }
  const elapsedFraction =
    openHoursMode === 'SERVICES'
      ? openElapsedFraction(serviceWindowsToday, nowMinutesForServices)
      : openHoursMode === 'CLOSED'
        ? 0
        : tradingDayElapsedFraction(now, timezone, tradingDayStart)
  const paceTradingDayStart =
    openHoursMode === 'SERVICES' && firstOpen ? firstOpen : tradingDayStart
  const paceTradingDay =
    openHoursMode === 'SERVICES' && firstOpen
      ? {
          date,
          start: firstOpen,
          label: swiftPosServiceTradingDayCaption(date, firstOpen, serviceCaption, tradingDayStart),
        }
      : openHoursMode === 'CLOSED'
        ? { date, start: tradingDayStart, label: swiftPosClosedTradingDayCaption(date) }
        : base.tradingDay

  return json({
    state: 'OK',
    ...base,
    tradingDay: paceTradingDay,
    fetchedAt: new Date(fetchedAt).toISOString(),
    cached: todayCached,
    rows,
    totals,
    locationOptions,
    truncated,
    partial,
    complete,
    pace: {
      hourly: hourRows,
      hourTruncated,
      hourPartial,
      hourOk,
      locationPartial,
      currentHour: clock.hour,
      nowClock,
      elapsedFraction,
      tradingDayStart: paceTradingDayStart,
      openHours,
      budgetAccess: budgetInfo.budgetAccess,
      budget: budgetInfo.budget,
      monthToDate,
    },
  })
}
