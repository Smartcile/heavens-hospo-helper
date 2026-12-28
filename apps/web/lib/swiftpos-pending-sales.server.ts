// Server-side loader for the dashboard PENDING SALES block (#558, day-scoped
// #628).
//
// Reads SwiftDOSnet's live `GET /api/table-tracking/kitchen-dockets` with no
// date window ("all open" sales — carry-over tables opened earlier included).
// The raw open-docket list is cached ~60 s in `swiftPosSalesCache` keyed by the
// resolved venue + non-secret connection fingerprint (`?refresh=1` bypasses);
// the trading-day window (venue timezone + trading-day start + request clock),
// the effective location scope (#552) and the venue's excluded table numbers
// are applied AFTER the vendor cache so a 06:00 reset or saving settings is
// immediate with no cache-key churn.
//
// Only the block fails soft: a 404/500/timeout returns `available: false` with
// a readable error and never throws into the finalised sales route. Successful
// vendor reads are cached; failures are not.
// The best-effort `/api/health` probe reuses the dockets health cache (~10 s,
// same key as `swiftpos-dockets.server.ts`) and `docketFreshness` so a mirrored
// snapshot is flagged instead of presented as live.
//
// Pending sales are POS-location scoped only: no `attribute` / master-group
// attribution is sent (the kitchen-dockets contract takes no attribute param).
//
// Server-only: never import from a client component.

import {
  SWIFTPOS_HEALTH_PATH,
  probeAvailable,
  type SwiftPosConnection,
} from '@/lib/swiftpos-connection'
import {
  docketFreshness,
  type DocketFreshness,
  type KitchenDocket,
} from '@/lib/swiftpos-dockets'
import {
  aggregatePendingSales,
  normaliseSwiftPosExcludedTableNumbers,
  pendingSalesUnavailable,
  resolvePendingSalesTradingDay,
  type PendingSalesSummary,
} from '@/lib/swiftpos-pending-sales'
import {
  SWIFTPOS_DOCKETS_HEALTH_CACHE_TTL_MS,
  SWIFTPOS_SALES_CACHE_TTL_MS,
  swiftPosDocketsHealthCache,
  swiftPosSalesCache,
} from '@/lib/swiftpos-route-cache.server'
import { buildCacheKey } from '@/lib/server-ttl-cache'
import {
  fetchKitchenDockets,
  fetchSwiftPosProbe,
  isSwiftPosAuthFailure,
} from '@/lib/swiftpos.server'

export interface LoadPendingSalesInput {
  connection: SwiftPosConnection
  venueId: string
  /** Non-secret connection fingerprint (base URL + auth mode + token hash). */
  fingerprint: string
  /** Effective #552 location scope (POS-location scoped only). */
  locationScope?: { source?: string | null; locations?: readonly number[] | null } | null
  /** Consumer-scoped, venue-wide excluded SwiftPOS table numbers. */
  excludedTableNumbers?: readonly string[] | null
  /** Venue IANA timezone (default `Pacific/Auckland`) for the trading-day window. */
  timezone?: string | null
  /** Venue trading-day start `HH:mm` (default `06:00`, shared-source config). */
  tradingDayStart?: string | null
  /** Manual refresh (`?refresh=1`) — bypass the vendor + health caches. */
  force?: boolean
  /** Injectable clock in ms (default `Date.now`). */
  now?: () => number
}

type PendingSalesCacheValue =
  | {
      ok: true
      dockets: KitchenDocket[]
      fetchedAt: number
      freshness: DocketFreshness
    }
  | {
      ok: false
      error: string
      fetchedAt: null
      freshness: DocketFreshness
    }

function failureMessage(error: unknown): string {
  if (isSwiftPosAuthFailure(error)) return 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN'
  const message = error instanceof Error ? error.message : String(error)
  return message.trim() || 'TABLE TRACKING UNAVAILABLE'
}

/**
 * Load the dashboard PENDING SALES block. Never throws for a vendor/timeout
 * failure — the caller attaches `available: false` so the finalised widget
 * totals still render.
 */
export async function loadPendingSales(
  input: LoadPendingSalesInput,
): Promise<PendingSalesSummary> {
  const clock = input.now ?? Date.now
  const requestNow = new Date(clock())
  const excludedTableNumbers = normaliseSwiftPosExcludedTableNumbers(
    input.excludedTableNumbers ?? [],
  )
  const tradingDay = resolvePendingSalesTradingDay({
    now: requestNow,
    timezone: input.timezone,
    tradingDayStart: input.tradingDayStart,
  })
  const key = buildCacheKey({
    scope: 'swiftpos:pending-sales',
    venueId: input.venueId,
    fingerprint: input.fingerprint,
  })
  const healthKey = buildCacheKey({
    scope: 'swiftpos:dockets:health',
    venueId: input.venueId,
    fingerprint: input.fingerprint,
  })

  const loaded = await swiftPosSalesCache.getOrLoad<PendingSalesCacheValue>(
    key,
    SWIFTPOS_SALES_CACHE_TTL_MS,
    async () => {
      const healthPromise = (async (): Promise<unknown> => {
        try {
          const probe = await swiftPosDocketsHealthCache.getOrLoad(
            healthKey,
            SWIFTPOS_DOCKETS_HEALTH_CACHE_TTL_MS,
            () => fetchSwiftPosProbe(input.connection, SWIFTPOS_HEALTH_PATH),
            { force: input.force === true, cacheIf: probeAvailable },
          )
          return probeAvailable(probe.value) ? probe.value.body : null
        } catch {
          return null
        }
      })()
      // All currently open sales: no `from`/`to` window.
      const openPromise = fetchKitchenDockets(input.connection, null, '')
      const [openResult, healthResult] = await Promise.allSettled([
        openPromise,
        healthPromise,
      ])
      const fetchedAt = clock()
      const healthBody = healthResult.status === 'fulfilled' ? healthResult.value : null
      const freshness = docketFreshness(healthBody, new Date(fetchedAt))
      if (openResult.status === 'rejected') {
        return {
          ok: false,
          error: failureMessage(openResult.reason),
          fetchedAt: null,
          freshness,
        }
      }
      return {
        ok: true,
        dockets: openResult.value,
        fetchedAt,
        freshness,
      }
    },
    { force: input.force === true, cacheIf: (value) => value.ok },
  )

  const value = loaded.value
  if (!value.ok) {
    return pendingSalesUnavailable({
      error: value.error,
      excludedTableNumbers,
      freshness: value.freshness,
      tradingDay,
    })
  }
  // The raw open-docket payload is cached, but the trading-day window is
  // applied post-cache with the request clock so the 06:00 reset (and a saved
  // trading-day start) takes effect immediately.
  const aggregate = aggregatePendingSales(value.dockets, {
    excludedTableNumbers,
    locationScope: input.locationScope ?? null,
    timezone: input.timezone,
    tradingDayStart: input.tradingDayStart,
    now: requestNow,
  })
  return {
    available: true,
    tradingDay: aggregate.tradingDay,
    total: aggregate.total,
    tableCount: aggregate.tableCount,
    excludedTotal: aggregate.excludedTotal,
    excludedTableCount: aggregate.excludedTableCount,
    excludedTableNumbers: aggregate.excludedTableNumbers,
    noLocationCount: aggregate.noLocationCount,
    tables: aggregate.tables,
    fetchedAt: new Date(value.fetchedAt).toISOString(),
    freshness: value.freshness,
  }
}
