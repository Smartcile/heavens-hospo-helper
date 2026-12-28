import { NextRequest, NextResponse } from 'next/server'
import { getServerSession, type Session } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { canAccessAtVenue, guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { clampSwiftPosRefreshMinutes } from '@/lib/dashboard-refresh'
import { endOfMonthKey } from '@/lib/date-nav'
import {
  allVenuesComplete,
  allVenuesPartial,
  allVenuesTruncated,
  smallestRefreshMinutes,
  sumGroupedTotals,
} from '@/lib/dashboard-all-venues'
import {
  isAllVenuesScope,
  loadAccessibleVenues,
  perVenueErrorMessage,
  runPerVenue,
  type DashboardAccessibleVenueRow,
} from '@/lib/dashboard-all-venues.server'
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
  resolveSwiftPosLocationScope,
  restrictGroupedSalesToLocations,
  type LocationCallFailure,
  type MergedGroupedSales,
} from '@/lib/swiftpos-location-filter'
import {
  venueConfiguredLocationIds,
  venueMasterGroupLocationMap,
  venueSwiftPosExcludedTableNumbers,
  venueSwiftPosLocations,
  venueSwiftPosLookupLocations,
} from '@/lib/swiftpos-location-filter.server'
import { pendingSalesUnavailable } from '@/lib/swiftpos-pending-sales'
import { loadPendingSales } from '@/lib/swiftpos-pending-sales.server'
import {
  buildMasterGroupAttributionStatus,
  serialiseMasterGroupAttribution,
} from '@/lib/swiftpos-master-groups'
import { SWIFTPOS_REPORT_CONCURRENCY, mapWithConcurrency } from '@/lib/swiftpos-multi'
import type {
  SwiftPosGroupedSalesRow,
  SwiftPosGroupedSalesTotals,
} from '@/lib/swiftpos-grouped'

const NO_STORE = { 'Cache-Control': 'no-store' }

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

type SummaryVenueBody = {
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
  totals?: unknown
  fetchedAt?: string
  [key: string]: unknown
}

type SummaryEnvelope = { status: number; body: SummaryVenueBody }

interface LoadVenueSummaryArgs {
  session: Session
  venue: DashboardAccessibleVenueRow
  appliedLocations: number[]
  paceRequested: boolean
  force: boolean
  now: Date
  /** Single-venue path already checked ops.inventory.view before the venue read. */
  skipGrantCheck: boolean
}

type SummaryBase = {
  venueId: string
  venueName: string
  sharedFrom: string | null
  date: string
  timezone: string
  tradingDay: { date: string; start: string; label: string }
  refreshMinutes: number
  appliedLocations: number[]
}

function failureEnvelope(base: SummaryBase, result: SwiftPosLocationSalesFailure): SummaryEnvelope {
  if (result.kind === 'AUTH_FAILED') {
    return {
      status: 200,
      body: {
        state: 'AUTH_FAILED',
        ...base,
        error: String(result.body.error ?? 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN'),
        authFailed: true,
        ...(result.body.vendorCode ? { vendorCode: result.body.vendorCode } : {}),
      },
    }
  }
  if (result.kind === 'CONTRACT') {
    return {
      status: 200,
      body: {
        state: 'ERROR',
        ...base,
        error: String(result.body.error ?? 'SWIFT POS SALES UNAVAILABLE'),
      },
    }
  }
  return {
    status: result.status >= 400 ? result.status : 502,
    body: {
      state: 'ERROR',
      ...base,
      error: String(result.body.error ?? 'COULD NOT REACH SWIFTDOSNET'),
    },
  }
}

/**
 * Load the single-venue summary (plain or ?pace=1) into a plain body + HTTP
 * status envelope so the single-venue route and the ALL VENUES fan-out share
 * exactly the same logic, caches and guards. No NextResponse here — ALL VENUES
 * maps one venue's body to a row and always answers HTTP 200.
 */
async function loadVenueSalesSummary(args: LoadVenueSummaryArgs): Promise<SummaryEnvelope> {
  const { session, venue, appliedLocations, paceRequested, force, now } = args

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
  const sharedFrom =
    resolved.ok && resolved.context.shared ? resolved.context.sourceVenueName : null
  const base: SummaryBase = {
    venueId: venue.id,
    venueName: venue.name,
    sharedFrom,
    date,
    timezone,
    tradingDay,
    refreshMinutes,
    appliedLocations,
  }

  if (!resolved.ok) {
    return {
      status: resolved.status,
      body: { state: 'ERROR', ...base, error: resolved.error },
    }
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

  // Identity is verified before the cache (mirrors sales / covers / dockets):
  // a cached report must never skip a MISMATCH / AUTH_REQUIRED block.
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

  const fingerprint = resolved.context.fingerprint
  // Configured venue locations only (#443/#552): empty config = all lookup locations.
  const configuredLocationIds = venueConfiguredLocationIds(venue)
  const lookupLocations = venueSwiftPosLookupLocations(venue)
  // Effective scope (#552): explicit query locations win; otherwise configured
  // locations auto-scope non-location reads when they exclude a cached lookup.
  const locationScope = resolveSwiftPosLocationScope({
    appliedLocations,
    configuredIds: configuredLocationIds,
    lookupLocations,
  })
  const locationScopeInfo = {
    source: locationScope.source,
    locations: locationScope.source === 'ALL' ? [] : locationScope.locations,
  }
  const locationOptions = venueSwiftPosLocations(venue).map((option) => ({
    id: option.id,
    name: option.name,
  }))
  // Consumer-scoped master-group attribution (#482/#552): numeric ids only are
  // serialised to SwiftDOSnet's `attribute` scalar; name-only keys are ignored.
  const masterGroupMap = venueMasterGroupLocationMap(venue)
  const attribution = serialiseMasterGroupAttribution(masterGroupMap)
  const attributeParam = attribution.param
  // Dashboard PENDING SALES block (#558, day-scoped #628): today's items
  // added on still-open tabs from the live kitchen-dockets feed, POS-location
  // scoped only (no master-group attribution) and fail-soft — never flips the
  // finalised widget states. The trading-day window (venue timezone + resolved
  // shared-source trading-day start + request clock), location scope and the
  // venue's excluded table numbers are applied after its vendor cache so the
  // 06:00 reset and saved settings take effect on the next request.
  const excludedTableNumbers = venueSwiftPosExcludedTableNumbers(venue)
  const pendingSalesLoad = loadPendingSales({
    connection: linked,
    venueId: venue.id,
    fingerprint,
    locationScope: locationScopeInfo,
    excludedTableNumbers,
    timezone,
    tradingDayStart,
    now: () => now.getTime(),
    force,
  }).catch((error: unknown) =>
    pendingSalesUnavailable({
      error: error instanceof Error ? error.message : String(error),
      excludedTableNumbers,
      tradingDay: { date, start: tradingDayStart },
    }),
  )

  const runCachedGrouped = async (call: {
    query: Record<string, string | number | null>
    run: () => Promise<SwiftPosLocationSalesResult>
  }): Promise<{ result: SwiftPosLocationSalesResult; fetchedAt: number; cached: boolean }> => {
    const key = buildCacheKey({
      scope: 'swiftpos:sales-summary',
      venueId: venue.id,
      // The attribution map is part of the key: saving a mapping must not serve
      // stale totals.
      query: { ...call.query, ...(attributeParam ? { attribute: attributeParam } : {}) },
      fingerprint,
    })
    const loaded = await swiftPosSalesCache.getOrLoad(
      key,
      SWIFTPOS_SALES_CACHE_TTL_MS,
      async () => ({ result: await call.run(), fetchedAt: Date.now() }),
      { force, cacheIf: (entry) => entry.result.ok },
    )
    return {
      result: loaded.value.result,
      fetchedAt: loaded.value.fetchedAt,
      cached: loaded.cached,
    }
  }

  const loadGrouped = async (call: {
    query: Record<string, string | number | null>
    locations: readonly number[]
    run: (location: number | null) => Promise<SwiftPosLocationSalesResult>
  }): Promise<{
    result: SwiftPosLocationSalesResult | MergedGroupedSales | LocationCallFailure
    fetchedAt: number
    cached: boolean
  }> => {
    if (call.locations.length === 0) {
      return runCachedGrouped({ query: call.query, run: () => call.run(null) })
    }
    // One vendor call per location (cached per location so another selection
    // reuses the per-location vendor read), capped at 4 concurrent calls and
    // merged with partial / truncated propagation — one failed call is never a
    // complete total.
    const perLocation = await mapWithConcurrency(
      call.locations,
      SWIFTPOS_REPORT_CONCURRENCY,
      async (location) => ({
        ...(await runCachedGrouped({
          query: { ...call.query, location },
          run: () => call.run(location),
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
    // Location-grouped reads keep the single unfiltered call plus the existing
    // configured-locations post-filter; an explicit `location=` selection
    // still fans out per location.
    locations: appliedLocations,
    run: (location) =>
      runSwiftPosLocationSales({
        connection: linked,
        date,
        location,
        attribute: attributeParam,
      }),
  })

  if (!paceRequested) {
    const loaded = await locationLoad
    const { result, fetchedAt } = loaded
    if (!result.ok) return failureEnvelope(base, result)
    const scoped = restrictGroupedSalesToLocations(result, configuredLocationIds)
    const masterGroupAttribution = buildMasterGroupAttributionStatus({
      map: masterGroupMap,
      vendorConfirmed: result.attributionApplied === true,
    })
    const pendingSales = await pendingSalesLoad
    return {
      status: 200,
      body: {
        state: 'OK',
        ...base,
        fetchedAt: new Date(fetchedAt).toISOString(),
        cached: loaded.cached,
        rows: scoped.rows,
        totals: scoped.totals,
        locationOptions,
        locationScope: locationScopeInfo,
        masterGroupAttribution,
        pendingSales,
        truncated: scoped.truncated,
        partial: scoped.partial,
        complete: scoped.complete,
      },
    }
  }

  const hourLoad = loadGrouped({
    query: { date, groupBy: 'hour' },
    // Non-location reads are scoped to the effective locations (#552): explicit
    // query filters win; otherwise the configured venue locations auto-apply.
    locations: locationScope.locations,
    run: (location) =>
      runSwiftPosHourSales({
        connection: linked,
        date,
        location,
        attribute: attributeParam,
      }),
  })
  // Service opening hours (#495): read-only and fail-soft — a DB hiccup falls
  // back to the legacy 24-hour trading-day pace instead of breaking the widget.
  // Uses the viewing (consumer) venue's own services; the day key/boundary
  // stays `Venue.swiftPosTradingDayStart` for pulls/runs/covers/etc.
  const serviceWindowsLoad: Promise<VenueServiceWindows> = loadVenueServiceWindows(
    venue.id,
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
      budgetAccess = await canAccessAtVenue(session, venue.id, 'performance.budget.view')
      if (!budgetAccess) return { budgetAccess: false, budget: null, monthBudget: null }
      const [budget, monthBudget] = await Promise.all([
        loadSwiftPosBudgetRevenue(venue.id, date),
        loadSwiftPosBudgetMonthToDate(venue.id, monthFrom, date),
      ])
      return { budgetAccess: true, budget, monthBudget }
    } catch {
      return { budgetAccess, budget: null, monthBudget: null }
    }
  })()

  const [locLoaded, hrLoaded, budgetInfo, serviceWindows, pendingSales] = await Promise.all([
    locationLoad,
    hourLoad,
    budgetLoad,
    serviceWindowsLoad,
    pendingSalesLoad,
  ])
  const locResult = locLoaded.result
  const hrResult = hrLoaded.result
  const attributionChecks: boolean[] = []
  if (locResult.ok) attributionChecks.push(locResult.attributionApplied === true)
  if (hrResult.ok) attributionChecks.push(hrResult.attributionApplied === true)

  if (!locResult.ok && !hrResult.ok) {
    const primary =
      locResult.kind === 'AUTH_FAILED'
        ? locResult
        : hrResult.kind === 'AUTH_FAILED'
          ? hrResult
          : locResult
    return failureEnvelope(base, primary)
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
    return failureEnvelope(base, locResult)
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
      locations: locationScope.locations,
      run: (location) =>
        runSwiftPosDaySales({
          connection: linked,
          from: monthFrom,
          to: date,
          location,
          attribute: attributeParam,
        }),
    })
    todayCached = todayCached && monthLoad.cached
    const monthResult = monthLoad.result
    if (monthResult.ok) {
      attributionChecks.push(monthResult.attributionApplied === true)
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
        // Whole-month figures (#624): the month end, the live BudgetPeriod
        // totalBudget target and the whole month's REVENUE allocation sum.
        monthEnd: budgetInfo.monthBudget ? budgetInfo.monthBudget.monthEnd : endOfMonthKey(monthFrom),
        budgetAmount: budgetInfo.monthBudget ? budgetInfo.monthBudget.amount : null,
        monthTarget: budgetInfo.monthBudget ? budgetInfo.monthBudget.monthTarget : null,
        monthAllocated: budgetInfo.monthBudget ? budgetInfo.monthBudget.monthAllocated : null,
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
  const masterGroupAttribution = buildMasterGroupAttributionStatus({
    map: masterGroupMap,
    vendorConfirmed: attributionChecks.length > 0 && attributionChecks.every(Boolean),
  })

  return {
    status: 200,
    body: {
      state: 'OK',
      ...base,
      tradingDay: paceTradingDay,
      fetchedAt: new Date(fetchedAt).toISOString(),
      cached: todayCached,
      rows,
      totals,
      locationOptions,
      locationScope: locationScopeInfo,
      masterGroupAttribution,
      pendingSales,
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
    },
  }
}

function buildAllVenuesSummaryResponse(
  rows: SummaryVenueBody[],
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
  const totals = sumGroupedTotals(
    contributing.map((row) => row.totals as SwiftPosGroupedSalesTotals),
  )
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

// Today's SwiftPOS sales by location for the dashboard widget (#315), plus an
// opt-in pace block (#370/#442) when called with `?pace=1`: hourly sales
// (`groupBy=hour`, separately cached through the same #374 route cache),
// today's + month-to-date budgeted REVENUE (local DB, gated by
// performance.budget.view at the resolved venue), and — only when budget
// access + a month budget exist — one read-only month-to-date sales read
// (`groupBy=day` over the venue trading-day month range, separately cached,
// fail-soft). Read-only: SwiftDOSNet GET /api/analytics/sales only.
// Guards run in order: session → ops.inventory.view → strict venue scope.
// Under ADMIN ALL VENUES (#494) the route returns an additive 200
// `state: ALL_VENUES` payload with one row per accessible venue (single-venue
// logic/caches reused per venue, grant checked per venue, SHARED receiver rows
// excluded from the combined total) instead of SELECT_VENUE. Single-venue
// expected vendor states return 200 `{ state }` (`OK`, `NOT_CONFIGURED`,
// `SELECT_VENUE`, `AUTH_FAILED`, `ERROR`); non-2xx only for auth/scope failures
// and an unavailable vendor (502). The token/base URL never leave the server.
// See SOP-SWIFTPOS.md and MENUS.md §8.
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return json({ error: 'Unauthorized' }, 401)
  const denied = await guardAccess(session, req, 'ops.inventory.view')
  if (denied) return denied

  if (isAllVenuesScope(session, req)) {
    const parsedLocations = parseLocationFilterParams(req.nextUrl.searchParams)
    if (!parsedLocations.ok) return json({ error: parsedLocations.error }, 422)
    const now = new Date()
    const paceRequested = req.nextUrl.searchParams.get('pace') === '1'
    const force = req.nextUrl.searchParams.get('refresh') === '1'
    const venues = await loadAccessibleVenues(session)
    const rows = await runPerVenue(
      venues,
      async (venue): Promise<SummaryVenueBody> =>
        (
          await loadVenueSalesSummary({
            session,
            venue,
            appliedLocations: parsedLocations.locations,
            paceRequested,
            force,
            now,
            skipGrantCheck: false,
          })
        ).body,
      (venue, error): SummaryVenueBody => ({
        state: 'ERROR',
        venueId: venue.id,
        venueName: venue.name,
        sharedFrom: null,
        error: perVenueErrorMessage(error, 'COULD NOT LOAD SWIFT POS SALES'),
      }),
    )
    return json(buildAllVenuesSummaryResponse(rows, parsedLocations.locations, now))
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
  // multi-venue manager only sees sales at a venue where ops.inventory.view is
  // actually granted. 403 before any venue/vendor read.
  if (!(await canAccessAtVenue(session, venueId, 'ops.inventory.view'))) {
    return json({ error: 'Forbidden' }, 403)
  }

  // Shared dashboard location filter (#443): repeated `location=` params,
  // strict (invalid/over-cap = 422, never silently dropped).
  const parsedLocations = parseLocationFilterParams(req.nextUrl.searchParams)
  if (!parsedLocations.ok) return json({ error: parsedLocations.error }, 422)

  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: {
      ...SWIFTPOS_CONSUMER_SELECT,
      swiftPosLastCheck: true,
      swiftPosLocationIds: true,
      swiftPosMasterGroupLocationMap: true,
      swiftPosExcludedTableNumbers: true,
    },
  })
  if (!venue) return json({ error: 'Venue not found' }, 404)

  const loaded = await loadVenueSalesSummary({
    session,
    venue: venue as unknown as DashboardAccessibleVenueRow,
    appliedLocations: parsedLocations.locations,
    paceRequested: req.nextUrl.searchParams.get('pace') === '1',
    force: req.nextUrl.searchParams.get('refresh') === '1',
    now: new Date(),
    skipGrantCheck: true,
  })
  return json(loaded.body, loaded.status)
}
