// Server-side loader for the live kitchen dockets (#312, extending the shared
// route cache from #374).
//
// - The dockets read is shared for ~4 s in `swiftPosDocketsCache` with
//   single-flight de-duplication, so several 5 s-polling browsers do not
//   multiply vendor calls. A thrown vendor error is never cached.
// - The best-effort `/api/health` probe that supplies the `tabletracking`
//   freshness marker is cached separately (~10 s) and never fails the dockets
//   read: a missing endpoint/timeout simply yields UNKNOWN.
// - `force` (route `?refresh=1`) bypasses both caches (single-flight still
//   coalesces a burst).
// - Per app process only (no Redis / new table); keys use the resolved venue +
//   window + non-secret connection fingerprint, never the raw token.
//
// Server-only: imported by route handlers, never client components.

import {
  SWIFTPOS_HEALTH_PATH,
  probeAvailable,
  type SwiftPosConnection,
} from '@/lib/swiftpos-connection'
import {
  docketFreshness,
  docketWindow,
  type DocketFreshness,
  type KitchenDocket,
} from '@/lib/swiftpos-dockets'
import {
  SWIFTPOS_DOCKETS_CACHE_TTL_MS,
  SWIFTPOS_DOCKETS_HEALTH_CACHE_TTL_MS,
  swiftPosDocketsCache,
  swiftPosDocketsHealthCache,
} from '@/lib/swiftpos-route-cache.server'
import { buildCacheKey } from '@/lib/server-ttl-cache'
import { fetchKitchenDockets, fetchSwiftPosProbe } from '@/lib/swiftpos.server'

export interface LoadKitchenDocketsInput {
  connection: SwiftPosConnection
  venueId: string
  /** Non-secret connection fingerprint (base URL + auth mode + token hash). */
  fingerprint: string
  minutes: number
  timezone: string
  /** Manual refresh — bypass both caches (still single-flight). */
  force?: boolean
  /** Injectable clock in ms (default `Date.now`). */
  now?: () => number
}

export interface KitchenDocketsResult {
  dockets: KitchenDocket[]
  from: string | null
  to: string
  /** The original vendor fetch time (ms since epoch) — preserved across hits. */
  fetchedAt: number
  freshness: DocketFreshness
  cached: boolean
}

/** Load dockets + freshness, sharing the ~4 s vendor cache across managers. */
export async function loadKitchenDockets(
  input: LoadKitchenDocketsInput,
): Promise<KitchenDocketsResult> {
  const clock = input.now ?? Date.now
  const key = buildCacheKey({
    scope: 'swiftpos:dockets',
    venueId: input.venueId,
    query: { minutes: input.minutes },
    fingerprint: input.fingerprint,
  })
  const healthKey = buildCacheKey({
    scope: 'swiftpos:dockets:health',
    venueId: input.venueId,
    fingerprint: input.fingerprint,
  })

  const loaded = await swiftPosDocketsCache.getOrLoad(
    key,
    SWIFTPOS_DOCKETS_CACHE_TTL_MS,
    async () => {
      const window = docketWindow(clock(), input.timezone, input.minutes)
      const dockets = await fetchKitchenDockets(input.connection, window.from, window.to)
      const fetchedAt = clock()

      // Best-effort freshness probe: probe failures/timeouts resolve to an
      // unavailable value (fetchSwiftPosProbe never throws), and the dockets
      // read still succeeds with an UNKNOWN marker.
      let healthBody: unknown = null
      try {
        const probe = await swiftPosDocketsHealthCache.getOrLoad(
          healthKey,
          SWIFTPOS_DOCKETS_HEALTH_CACHE_TTL_MS,
          () => fetchSwiftPosProbe(input.connection, SWIFTPOS_HEALTH_PATH),
          { force: input.force === true, cacheIf: probeAvailable },
        )
        if (probeAvailable(probe.value)) healthBody = probe.value.body
      } catch {
        healthBody = null
      }

      return {
        dockets,
        from: window.from,
        to: window.to,
        fetchedAt,
        freshness: docketFreshness(healthBody, new Date(fetchedAt)),
      }
    },
    { force: input.force === true },
  )

  return { ...loaded.value, cached: loaded.cached }
}

/** Test helper — the module shares caches with the route-cache module. */
export function resetSwiftPosDocketCache(): void {
  swiftPosDocketsCache.clear()
  swiftPosDocketsHealthCache.clear()
}
