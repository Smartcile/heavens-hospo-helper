import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { canAccessAtVenue, guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { buildCacheKey } from '@/lib/server-ttl-cache'
import { SWIFTPOS_SALES_CACHE_TTL_MS, swiftPosSalesCache } from '@/lib/swiftpos-route-cache.server'
import { resolveSwiftPosIdentity } from '@/lib/swiftpos-identity.server'
import {
  SWIFTPOS_CONSUMER_SELECT,
  resolveSwiftPosVenue,
  type SwiftPosConsumerVenueRow,
} from '@/lib/swiftpos-source.server'
import {
  resolveSwiftPosTradingDayStart,
  swiftPosTradingDayCaption,
  tradingDayKey,
} from '@/lib/swiftpos-trading-day'
import {
  clipSalesReportDayRows,
  parseSalesReportQuery,
  salesReportWarnings,
} from '@/lib/swiftpos-sales-report'
import {
  loadSwiftPosBudgetRange,
  runSwiftPosGroupedSales,
} from '@/lib/swiftpos-sales-summary.server'
import type { SalesReportBudgetBlock } from '@/lib/swiftpos-sales-report-budget'
import {
  mergeGroupedSalesCalls,
  parseLocationFilterParams,
  resolveSwiftPosLocationScope,
  restrictGroupedSalesToLocations,
} from '@/lib/swiftpos-location-filter'
import {
  venueConfiguredLocationIds,
  venueMasterGroupLocationMap,
  venueSwiftPosLocations,
  venueSwiftPosLookupLocations,
} from '@/lib/swiftpos-location-filter.server'
import {
  buildMasterGroupAttributionStatus,
  serialiseMasterGroupAttribution,
} from '@/lib/swiftpos-master-groups'
import { SWIFTPOS_REPORT_CONCURRENCY, mapWithConcurrency } from '@/lib/swiftpos-multi'
import type {
  SwiftPosGroupedSalesAdjustments,
  SwiftPosGroupedSalesRow,
  SwiftPosGroupedSalesTotals,
  SwiftPosPromotionPricing,
  SwiftPosSalesDiscount,
} from '@/lib/swiftpos-grouped'
import type {
  SwiftPosLocationSalesFailure,
  SwiftPosLocationSalesSuccess,
} from '@/lib/swiftpos-sales-summary.server'

const NO_STORE = { 'Cache-Control': 'no-store' }

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

interface ReportBase {
  venueId: string
  venueName: string
  sharedFrom: string | null
  from: string
  to: string
  groupBy: string
  timezone: string
  today: string
  tradingDay: { date: string; start: string; label: string; defaulted: boolean }
  appliedLocations: number[]
  locationOptions: { id: string; name: string }[]
}

type ReportFailure = Pick<SwiftPosLocationSalesFailure, 'kind' | 'status' | 'body'>

function failureEnvelope(
  base: ReportBase,
  result: ReportFailure,
): { status: number; body: Record<string, unknown> } {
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
        error: String(
          result.body.error ?? 'SWIFTDOSNET RETURNED AN UNEXPECTED GROUPBY — CHECK THE VENDOR CONTRACT',
        ),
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

// Date-range sales reports Area (#541): read-only grouped analytics over the
// configured date range, location filter and groupBy whitelist, reusing the
// grouped-sales parser/summary and the existing per-location fan-out.
//
// Guards run in order: session → ops.inventory.view → strict venue scope
// (MANAGER locked to the active venue; ADMIN explicit/active accessible venue;
// ALL VENUES without a venue answers 200 SELECT_VENUE) → grant at the resolved
// venue → strict query/location validation → venue/source → identity check
// BEFORE the shared ~60 s route cache (per venue + query + non-secret
// connection fingerprint, success-only, single-flight, `?refresh=1` bypass,
// original fetchedAt + cached).
//
// Vendor `totals` win; `adjustments` (SwiftDOSnet #84 additive nullable header
// residual) is surfaced when present and stays null for older builds. Expected
// states are 200 `{ state }`: OK, NOT_CONFIGURED, SELECT_VENUE, AUTH_FAILED
// (identity blocked or vendor 401/403), ERROR (contract/groupBy drift); a
// vendor 5xx/network failure is 502 `{ state: 'ERROR' }`. No writes.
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
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  if (!(await canAccessAtVenue(session, venueId, 'ops.inventory.view'))) {
    return json({ error: 'Forbidden' }, 403)
  }

  // Strict location filter (#443): repeated `location=` params, invalid /
  // out-of-range / over-cap = 422 before any venue or vendor read.
  const parsedLocations = parseLocationFilterParams(req.nextUrl.searchParams)
  if (!parsedLocations.ok) return json({ error: parsedLocations.error }, 422)
  const appliedLocations = parsedLocations.locations

  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: {
      ...SWIFTPOS_CONSUMER_SELECT,
      swiftPosLastCheck: true,
      swiftPosLocationIds: true,
      swiftPosMasterGroupLocationMap: true,
    },
  })
  if (!venue) return json({ error: 'Venue not found' }, 404)

  const timezone = venue.timezone?.trim() || 'Pacific/Auckland'
  const fallbackStart = resolveSwiftPosTradingDayStart(venue.swiftPosTradingDayStart)
  const resolved = await resolveSwiftPosVenue(venueId, {
    venue: venue as unknown as SwiftPosConsumerVenueRow,
  })
  if (!resolved.ok) {
    const today = tradingDayKey(new Date(), timezone, fallbackStart)
    return json(
      {
        state: 'ERROR',
        venueId,
        venueName: venue.name,
        timezone,
        today,
        error: resolved.error,
      },
      resolved.status,
    )
  }

  const tradingDayStart = resolved.context.config.tradingDayStart
  const today = tradingDayKey(new Date(), timezone, tradingDayStart)
  const sharedFrom = resolved.context.shared ? resolved.context.sourceVenueName : null
  const defaultedTradingDay = swiftPosTradingDayCaption(today, tradingDayStart)

  const parsedQuery = parseSalesReportQuery(req.nextUrl.searchParams, { today })
  if (!parsedQuery.ok) return json({ error: parsedQuery.error }, 400)
  const query = parsedQuery.query

  const locationOptions = venueSwiftPosLocations(venue).map((option) => ({
    id: option.id,
    name: option.name,
  }))
  const configuredLocationIds = venueConfiguredLocationIds(venue)
  const lookupLocations = venueSwiftPosLookupLocations(venue)
  // Effective scope (#552): explicit `location=` filters win; otherwise the
  // configured venue locations auto-scope non-location reads when they exclude
  // at least one cached lookup location (unknown lookups count as excluding).
  const locationScope = resolveSwiftPosLocationScope({
    appliedLocations,
    configuredIds: configuredLocationIds,
    lookupLocations,
  })
  const locationScopeInfo = {
    source: locationScope.source,
    locations: locationScope.source === 'ALL' ? [] : locationScope.locations,
  }
  // Consumer-scoped master-group attribution (#482/#552).
  const masterGroupMap = venueMasterGroupLocationMap(venue)
  const attribution = serialiseMasterGroupAttribution(masterGroupMap)
  const attributeParam = attribution.param
  const base: ReportBase = {
    venueId,
    venueName: venue.name,
    sharedFrom,
    from: query.from,
    to: query.to,
    groupBy: query.groupBy,
    timezone,
    today,
    tradingDay: {
      date: today,
      start: tradingDayStart,
      label: defaultedTradingDay,
      defaulted: query.defaulted,
    },
    appliedLocations,
    locationOptions,
  }

  const linked = resolved.context.connection
  if (!linked || !resolved.context.baseUrl) {
    return json({
      state: 'NOT_CONFIGURED',
      ...base,
      error: 'SWIFT POS NOT CONNECTED — SET THE SWIFTDOSNET URL IN SETTINGS → SWIFT POS',
    })
  }

  // Identity is verified before the cache (mirrors sales/summary/covers): a
  // cached report must never skip a MISMATCH / AUTH_REQUIRED block.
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
  const fingerprint = resolved.context.fingerprint

  const runCached = async (call: {
    groupBy: string
    location?: number | null
  }): Promise<{ result: Awaited<ReturnType<typeof runSwiftPosGroupedSales>>; fetchedAt: number; cached: boolean }> => {
    const key = buildCacheKey({
      scope: 'swiftpos:sales-report',
      venueId,
      query: {
        from: query.from,
        to: query.to,
        groupBy: call.groupBy,
        ...(call.location != null ? { location: call.location } : {}),
        // Saving a master-group mapping must not serve stale attributed totals.
        ...(attributeParam ? { attribute: attributeParam } : {}),
      },
      fingerprint,
    })
    const loaded = await swiftPosSalesCache.getOrLoad(
      key,
      SWIFTPOS_SALES_CACHE_TTL_MS,
      async () => ({
        result: await runSwiftPosGroupedSales({
          connection: linked,
          from: query.from,
          to: query.to,
          groupBy: call.groupBy,
          ...(call.location != null ? { location: call.location } : {}),
          ...(attributeParam ? { attribute: attributeParam } : {}),
          // #671: additive discounts + promotionPricing blocks (contract §5.2).
          discounts: true,
        }),
        fetchedAt: Date.now(),
      }),
      { force, cacheIf: (entry) => entry.result.ok },
    )
    return {
      result: loaded.value.result,
      fetchedAt: loaded.value.fetchedAt,
      cached: loaded.cached,
    }
  }

  type ReportData = Pick<
    SwiftPosLocationSalesSuccess,
    'rows' | 'totals' | 'totalsSource' | 'truncated' | 'partial' | 'complete'
  > & {
    adjustments: SwiftPosGroupedSalesAdjustments | null
    discounts: SwiftPosSalesDiscount[] | null
    promotionPricing: SwiftPosPromotionPricing | null
  }

  let data: ReportData
  let fetchedAt: number
  let cached: boolean
  let vendorConfirmed = false
  // Explicit selection fans out for any groupBy. With no explicit selection,
  // non-location breakdowns auto-scope to the configured venue locations
  // (#552); location-grouped reads keep the single unfiltered call + subset
  // restriction below.
  const fetchLocations =
    appliedLocations.length > 0
      ? appliedLocations
      : query.groupBy === 'location'
        ? []
        : locationScope.locations

  if (fetchLocations.length === 0) {
    const loaded = await runCached({ groupBy: query.groupBy })
    if (!loaded.result.ok) {
      const failure = failureEnvelope(base, loaded.result)
      return json(failure.body, failure.status)
    }
    vendorConfirmed = loaded.result.attributionApplied === true
    data = {
      rows: loaded.result.rows,
      totals: loaded.result.totals,
      totalsSource: loaded.result.totalsSource,
      adjustments: loaded.result.adjustments ?? null,
      discounts: loaded.result.discounts ?? null,
      promotionPricing: loaded.result.promotionPricing ?? null,
      truncated: loaded.result.truncated,
      partial: loaded.result.partial,
      complete: loaded.result.complete,
    }
    fetchedAt = loaded.fetchedAt
    cached = loaded.cached
  } else {
    // One vendor call per effective location, capped at 4 concurrent calls and
    // cached per location so another selection reuses the per-location read.
    // Merge rows/totals/adjustments with partial/truncated propagation — one
    // failed call is never a complete total; auth is global.
    const perLocation = await mapWithConcurrency(
      fetchLocations,
      SWIFTPOS_REPORT_CONCURRENCY,
      async (location) => ({
        ...(await runCached({ groupBy: query.groupBy, location })),
        location,
      }),
    )
    const merged = mergeGroupedSalesCalls(perLocation.map((entry) => entry.result))
    if (!merged.ok) {
      const failure = failureEnvelope(base, merged)
      return json(failure.body, failure.status)
    }
    vendorConfirmed = merged.attributionApplied === true
    data = {
      rows: merged.rows,
      totals: merged.totals,
      totalsSource: merged.totalsSource,
      // Attributed-location mode omits header adjustments (SwiftDOSnet #92).
      adjustments: merged.attributionApplied ? null : merged.adjustments,
      discounts: merged.discounts,
      promotionPricing: merged.promotionPricing,
      truncated: merged.truncated,
      partial: merged.partial,
      complete: merged.complete,
    }
    fetchedAt = Math.min(...perLocation.map((entry) => entry.fetchedAt))
    cached = perLocation.every((entry) => entry.cached)
  }

  // Configured venue locations scope location rows/totals (existing #443
  // rule) when they exclude at least one cached lookup location (or the
  // lookups are unknown). A restricted subset recomputes totals from kept
  // rows, so header adjustments cannot be attributed to the subset and are
  // omitted.
  const hasUnscopedConfiguredLocations = locationScope.hasUnscopedConfiguredLocations
  const restrictLocations = query.groupBy === 'location' && hasUnscopedConfiguredLocations
  let rows: SwiftPosGroupedSalesRow[] = data.rows
  let totals: SwiftPosGroupedSalesTotals = data.totals
  let totalsSource: 'VENDOR' | 'ROWS' = data.totalsSource
  let adjustments: SwiftPosGroupedSalesAdjustments | null = data.adjustments
  let discounts: SwiftPosSalesDiscount[] | null = data.discounts
  let promotionPricing: SwiftPosPromotionPricing | null = data.promotionPricing
  let truncated = data.truncated
  let partial = data.partial
  let complete = data.complete
  let locationSubsetRestricted = false
  if (restrictLocations) {
    const restricted = restrictGroupedSalesToLocations(
      { rows, totals, truncated, partial, complete },
      configuredLocationIds,
    )
    rows = restricted.rows
    totals = restricted.totals
    totalsSource = 'ROWS'
    adjustments = null
    // Envelope-level discount / promotion-pricing blocks cannot be attributed
    // to a restricted location subset either (#671).
    discounts = null
    promotionPricing = null
    truncated = restricted.truncated
    partial = restricted.partial
    complete = restricted.complete
    locationSubsetRestricted = true
  }

  // Day buckets use line sold time while the vendor range filter uses receipt
  // time, so the vendor can return sparse day rows outside from..to (#578).
  // Clip them server-side (day only) and keep vendor totals untouched — they
  // remain the receipt-range truth. The excluded rows are reported additively.
  const clipped = clipSalesReportDayRows(rows, {
    from: query.from,
    to: query.to,
    groupBy: query.groupBy,
  })
  rows = clipped.rows
  const outsideRange = clipped.outsideRange

  // Actual-vs-budget (#625): local DB only, read AFTER the vendor cache so
  // budget edits show immediately and never enter the ~60 s vendor cache.
  // Gated separately at the resolved venue; no permission or a permission/DB
  // failure degrades to NO_ACCESS with no amounts and never breaks sales.
  let budget: SalesReportBudgetBlock | null = null
  if (query.groupBy === 'day') {
    const noAccess: SalesReportBudgetBlock = { access: false, state: 'NO_ACCESS' }
    try {
      if (await canAccessAtVenue(session, venueId, 'performance.budget.view')) {
        budget = await loadSwiftPosBudgetRange(venueId, query.from, query.to)
      } else {
        budget = noAccess
      }
    } catch {
      budget = noAccess
    }
  }

  const warnings = salesReportWarnings({
    from: query.from,
    to: query.to,
    groupBy: query.groupBy,
    appliedLocations,
    configuredLocationCount: configuredLocationIds.length,
    hasUnscopedConfiguredLocations,
    locationSubsetRestricted,
    configuredScopeApplied: locationScope.source === 'CONFIGURED',
    outsideRangeCount: outsideRange.count,
  })
  const masterGroupAttribution = buildMasterGroupAttributionStatus({
    map: masterGroupMap,
    vendorConfirmed,
  })

  return json({
    state: 'OK',
    ...base,
    locationScope: locationScopeInfo,
    masterGroupAttribution,
    filter: { locations: appliedLocations },
    outsideRange,
    ...(budget ? { budget } : {}),
    rows,
    totals,
    totalsSource,
    adjustments,
    // #671: additive applied-discount breakdown + promotion-pricing estimate
    // (null when an older build omits them or a restricted location subset
    // could not attribute them). Existing totals are unchanged.
    discounts,
    promotionPricing,
    truncated,
    partial,
    complete,
    warnings,
    fetchedAt: new Date(fetchedAt).toISOString(),
    cached,
  })
}
