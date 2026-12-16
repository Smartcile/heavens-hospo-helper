// Server-side loader for the live kitchen dockets (#312, dual-feed #396).
//
// - Open-table dockets come from `GET /api/table-tracking/kitchen-dockets`;
//   straight / table-0 sales come from `GET /api/table-tracking/paid-dockets`
//   (read-only GETs, never `/clear` or `/restore`). The paid source fails soft:
//   a 404/500 still returns the open dockets plus a clear unavailable marker.
// - The vendor reads are shared for ~4 s in `swiftPosDocketsCache` with
//   single-flight de-duplication, so several 5 s-polling browsers do not
//   multiply vendor calls. A thrown open-dockets error is never cached.
// - HHH-local KVS line states (`SwiftPosDocketLineState`) and the local dietary
//   map are merged AFTER the vendor cache on every call, so a status bump is
//   visible on the next poll. Completed straight tickets (all dish lines
//   SERVED) are hidden here.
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
  docketLineKey,
  docketStateKey,
  docketTransactionKey,
  docketWindow,
  paidDocketWindow,
  shouldHideStraightDocket,
  type DocketFreshness,
  type DocketSource,
  type KitchenDocket,
} from '@/lib/swiftpos-dockets'
import { filterDocketsByLocations } from '@/lib/swiftpos-location-filter'
import {
  SWIFTPOS_DOCKETS_CACHE_TTL_MS,
  SWIFTPOS_DOCKETS_HEALTH_CACHE_TTL_MS,
  swiftPosDocketsCache,
  swiftPosDocketsHealthCache,
} from '@/lib/swiftpos-route-cache.server'
import { buildCacheKey } from '@/lib/server-ttl-cache'
import {
  fetchKitchenDockets,
  fetchPaidDockets,
  fetchSwiftPosProbe,
  isSwiftPosAuthFailure,
} from '@/lib/swiftpos.server'
import type { DocketDietaryMap } from '@/lib/docket-dietary'
import { loadDocketDietaryMap } from '@/lib/docket-dietary.server'
import {
  loadDocketLineStates,
  type DocketLineStateView,
} from '@/lib/docket-kvs.server'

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
  /**
   * Selected dashboard SwiftPOS locations (#443) — filters paid/straight
   * receipts AFTER the shared vendor cache by `Receipt.LocationNumber`. Open
   * table dockets have no location yet and are returned unfiltered.
   */
  locations?: number[]
}

export interface StraightDocketsInfo {
  available: boolean
  error: string | null
  truncated: boolean
  clearedBefore: string | null
  from: string | null
  to: string | null
}

export interface KitchenDocketsResult {
  /** Open-table dockets (backward-compatible `dockets` key). */
  dockets: KitchenDocket[]
  /** Straight / table-0 receipts (additive), completed tickets hidden. */
  straightDockets: KitchenDocket[]
  straight: StraightDocketsInfo
  /** Normalised inventory code -> local menu allergens (additive). */
  dietary: DocketDietaryMap
  from: string | null
  to: string
  /** The original vendor fetch time (ms since epoch) — preserved across hits. */
  fetchedAt: number
  freshness: DocketFreshness
  cached: boolean
}

interface CachedKitchenDockets {
  openDockets: KitchenDocket[]
  straightDockets: KitchenDocket[]
  straightAvailable: boolean
  straightError: string | null
  straightTruncated: boolean
  clearedBefore: string | null
  from: string | null
  to: string
  paidFrom: string
  paidTo: string
  fetchedAt: number
  freshness: DocketFreshness
}

function straightFailureMessage(error: unknown): string {
  if (isSwiftPosAuthFailure(error)) return 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN'
  return error instanceof Error ? error.message : String(error)
}

function decorateDocket(
  docket: KitchenDocket,
  source: DocketSource,
  states: Map<string, DocketLineStateView>,
): KitchenDocket {
  const transactionKey = docketTransactionKey(docket)
  const rawLines = Array.isArray(docket.lines) ? docket.lines : []
  const lines = rawLines.map((line, index) => {
    const lineKey = docketLineKey(line, index)
    const state = states.get(docketStateKey(source, transactionKey, lineKey))
    return {
      ...line,
      lineKey,
      status: state?.status ?? 'PENDING',
      statusAt: state?.statusAt ?? null,
      statusById: state?.statusById ?? null,
      statusByName: state?.statusByName ?? null,
    }
  })
  return { ...docket, source, transactionKey, lines }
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
      const nowMs = clock()
      const window = docketWindow(nowMs, input.timezone, input.minutes)
      const paid = paidDocketWindow(nowMs, input.timezone, input.minutes)
      const openDockets = await fetchKitchenDockets(
        input.connection,
        window.from,
        window.to,
      )

      // Paid / table-0 sales are additive: an older SwiftDOSnet build (404) or
      // a broken paid handler (500) must never blank the open-table board.
      let straightDockets: KitchenDocket[] = []
      let straightAvailable = true
      let straightError: string | null = null
      let straightTruncated = false
      let clearedBefore: string | null = null
      try {
        const paidResult = await fetchPaidDockets(input.connection, paid.from, paid.to)
        straightDockets = paidResult.rows
        clearedBefore = paidResult.clearedBefore
        straightTruncated = paidResult.truncated
      } catch (e) {
        straightAvailable = false
        straightError = straightFailureMessage(e)
      }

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
        openDockets,
        straightDockets,
        straightAvailable,
        straightError,
        straightTruncated,
        clearedBefore,
        from: window.from,
        to: window.to,
        paidFrom: paid.from,
        paidTo: paid.to,
        fetchedAt,
        freshness: docketFreshness(healthBody, new Date(fetchedAt)),
      }
    },
    { force: input.force === true },
  )

  const value = loaded.value
  const appliedLocations = input.locations ?? []
  // Post-cache location filter (#443): paid/straight receipts carry
  // Receipt.LocationNumber; open-table dockets have no location today.
  const scopedStraightBase = filterDocketsByLocations(
    value.straightDockets,
    appliedLocations,
  )

  // Post-cache local joins: always fresh, never cached with the vendor read.
  // Both are best-effort — a local DB hiccup must not blank the live pass.
  let states = new Map<string, DocketLineStateView>()
  try {
    states = await loadDocketLineStates(input.venueId, {
      openTableTransactionIds: value.openDockets.map((docket) =>
        docketTransactionKey(docket),
      ),
      straightTransactionIds: scopedStraightBase.map((docket) =>
        docketTransactionKey(docket),
      ),
    })
  } catch {
    states = new Map()
  }

  const dockets = value.openDockets.map((docket) =>
    decorateDocket(docket, 'OPEN_TABLE', states),
  )
  const straightDockets = scopedStraightBase
    .map((docket) => decorateDocket(docket, 'STRAIGHT', states))
    .filter((docket) => !shouldHideStraightDocket(docket))

  let dietary: DocketDietaryMap = {}
  try {
    const codes = [...dockets, ...straightDockets].flatMap((docket) =>
      (docket.lines ?? []).map((line) => line.inventoryCode),
    )
    dietary = await loadDocketDietaryMap(input.venueId, codes)
  } catch {
    dietary = {}
  }

  return {
    dockets,
    straightDockets,
    straight: {
      available: value.straightAvailable,
      error: value.straightError,
      truncated: value.straightTruncated,
      clearedBefore: value.clearedBefore,
      from: value.paidFrom,
      to: value.paidTo,
    },
    dietary,
    from: value.from,
    to: value.to,
    fetchedAt: value.fetchedAt,
    freshness: value.freshness,
    cached: loaded.cached,
  }
}

/** Test helper — the module shares caches with the route-cache module. */
export function resetSwiftPosDocketCache(): void {
  swiftPosDocketsCache.clear()
  swiftPosDocketsHealthCache.clear()
}
