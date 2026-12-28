// Server-side loader for the live kitchen dockets (#312, dual-feed #396).
//
// - Open-table dockets come from `GET /api/table-tracking/kitchen-dockets`;
//   straight / table-0 sales come from `GET /api/table-tracking/paid-dockets`
//   (read-only GETs, never `/clear` or `/restore`). The paid source fails soft:
//   a 404/500 still returns the open dockets plus a clear unavailable marker.
// - The vendor reads are shared for ~4 s in `swiftPosDocketsCache` with
//   single-flight de-duplication, so several 5 s-polling browsers do not
//   multiply vendor calls. A thrown open-dockets error is never cached. Open
//   dockets, paid paging (bounded page cap + overall deadline) and the health
//   probe run concurrently.
// - HHH-local KVS line states (`SwiftPosDocketLineState`), whole-ticket holds
//   (`SwiftPosDocketHold`, #464), the local dietary map and the composition
//   map (#467 PR4) are merged AFTER the vendor cache on every call, so a status
//   or hold bump is visible on the next poll. Completed straight tickets stay in
//   `straightDockets`; the client
//   hides them from ALL/OPEN and shows them under DONE so SERVED can be tapped
//   again to undo (a held straight ticket stays visible).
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
  PAID_DOCKETS_DEADLINE_MS,
  docketFreshness,
  docketLineKey,
  docketStateKey,
  docketTicketKey,
  docketTransactionKey,
  docketWindow,
  paidDocketWindow,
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
  swiftPosProductCatalogueCache,
} from '@/lib/swiftpos-route-cache.server'
import { buildCacheKey } from '@/lib/server-ttl-cache'
import {
  loadDocketPrintGroupResolution,
  type DocketPrintGroupResolution,
} from '@/lib/swiftpos-print-groups.server'
import {
  resolveDocketTicketPrintGroupIds,
  type DocketPrintGroupOption,
} from '@/lib/docket-print-groups'
import {
  fetchKitchenDockets,
  fetchPaidDockets,
  fetchSwiftPosProbe,
  isSwiftPosAuthFailure,
} from '@/lib/swiftpos.server'
import type { DocketDietaryMap } from '@/lib/docket-dietary'
import { loadDocketDietaryMap } from '@/lib/docket-dietary.server'
import type { KvsCompositionMap } from '@/lib/kvs-prep-totals'
import { loadKvsCompositionMap } from '@/lib/kvs-prep-totals.server'
import {
  loadDocketLineStates,
  loadDocketTicketHolds,
  type DocketLineStateView,
  type DocketTicketHoldView,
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
   * table dockets keep the existing unfiltered LIVE DOCKETS behaviour (#558's
   * pending-sales block applies the location scope separately).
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
  /**
   * Straight / table-0 receipts (additive). Completed tickets stay here so the
   * client can show them under DONE with an undo affordance.
   */
  straightDockets: KitchenDocket[]
  straight: StraightDocketsInfo
  /** Normalised inventory code -> local menu allergens (additive). */
  dietary: DocketDietaryMap
  /** Normalised code / PLU text -> local composition role (#467 PR4, additive). */
  composition: KvsCompositionMap
  /** HOSPO print groups for the scoped screens (#630, additive). */
  printGroups: DocketPrintGroupOption[]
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
  ticketHolds: Map<string, DocketTicketHoldView>,
): KitchenDocket {
  const transactionKey = docketTransactionKey(docket)
  const rawLines = Array.isArray(docket.lines) ? docket.lines : []
  const ticketHold = ticketHolds.get(docketTicketKey(source, transactionKey)) ?? null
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
      held: state?.held ?? false,
      heldAt: state?.heldAt ?? null,
      heldById: state?.heldById ?? null,
      heldByName: state?.heldByName ?? null,
    }
  })
  return {
    ...docket,
    source,
    transactionKey,
    held: Boolean(ticketHold),
    heldAt: ticketHold?.heldAt ?? null,
    heldById: ticketHold?.heldById ?? null,
    heldByName: ticketHold?.heldByName ?? null,
    lines,
  }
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

      // Open dockets, paid paging and the health probe run concurrently (#415).
      // Open failure still rejects (never cached); paid fails soft; health
      // failure yields UNKNOWN. Paid paging is bounded by an overall deadline.
      const openPromise = fetchKitchenDockets(input.connection, window.from, window.to)
      const paidPromise = fetchPaidDockets(input.connection, paid.from, paid.to, {
        signal: AbortSignal.timeout(PAID_DOCKETS_DEADLINE_MS),
      })
      // Best-effort freshness probe: probe failures/timeouts resolve to an
      // unavailable value (fetchSwiftPosProbe never throws), and the dockets
      // read still succeeds with an UNKNOWN marker.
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
      const [openResult, paidResult, healthResult] = await Promise.allSettled([
        openPromise,
        paidPromise,
        healthPromise,
      ])
      if (openResult.status === 'rejected') throw openResult.reason
      const openDockets = openResult.value

      // Paid / table-0 sales are additive: an older SwiftDOSnet build (404) or
      // a broken paid handler (500) must never blank the open-table board.
      let straightDockets: KitchenDocket[] = []
      let straightAvailable = true
      let straightError: string | null = null
      let straightTruncated = false
      let clearedBefore: string | null = null
      if (paidResult.status === 'fulfilled') {
        straightDockets = paidResult.value.rows
        clearedBefore = paidResult.value.clearedBefore
        straightTruncated = paidResult.value.truncated
      } else {
        straightAvailable = false
        straightError = straightFailureMessage(paidResult.reason)
      }

      const fetchedAt = clock()
      const healthBody = healthResult.status === 'fulfilled' ? healthResult.value : null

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
  // Receipt.LocationNumber; open-table dockets stay unfiltered on the dockets
  // board (the pending-sales block scopes them separately, #558).
  const scopedStraightBase = filterDocketsByLocations(
    value.straightDockets,
    appliedLocations,
  )

  // Post-cache local joins: always fresh, never cached with the vendor read.
  // Both are best-effort — a local DB hiccup must not blank the live pass.
  // Accepted trade-off (#415 item 8, won't-fix): a transient DB error here
  // degrades to PENDING / no badges, so a served straight ticket can briefly
  // reappear until the next successful read; revisit only if it causes noise.
  const stateQuery = {
    openTableTransactionIds: value.openDockets.map((docket) =>
      docketTransactionKey(docket),
    ),
    straightTransactionIds: scopedStraightBase.map((docket) =>
      docketTransactionKey(docket),
    ),
  }
  // Post-cache HOSPO print-group resolution (#630): best-effort, so a DB or
  // product-catalogue failure leaves every line UNMAPPED instead of blanking
  // the live pass. Runs beside the line-state/hold joins.
  const printGroupPromise = loadDocketPrintGroupResolution({
    venueId: input.venueId,
    connection: input.connection,
    fingerprint: input.fingerprint,
    force: input.force === true,
  }).catch(
    (): DocketPrintGroupResolution => ({
      printGroups: [],
      context: { groups: [], categories: [], products: [] },
    }),
  )
  const [statesResult, holdsResult] = await Promise.allSettled([
    loadDocketLineStates(input.venueId, stateQuery),
    loadDocketTicketHolds(input.venueId, stateQuery),
  ])
  const printGroupResolution = await printGroupPromise
  const states =
    statesResult.status === 'fulfilled' ? statesResult.value : new Map<string, DocketLineStateView>()
  const ticketHolds =
    holdsResult.status === 'fulfilled' ? holdsResult.value : new Map<string, DocketTicketHoldView>()

  const applyPrintGroups = (docket: KitchenDocket): KitchenDocket => {
    const lines = docket.lines ?? []
    const ids = resolveDocketTicketPrintGroupIds(lines, printGroupResolution.context)
    return {
      ...docket,
      lines: lines.map((line, index) => ({
        ...line,
        printGroupId: ids[index] ?? null,
      })),
    }
  }

  const dockets = value.openDockets
    .map((docket) => decorateDocket(docket, 'OPEN_TABLE', states, ticketHolds))
    .map(applyPrintGroups)
  const straightDockets = scopedStraightBase
    .map((docket) => decorateDocket(docket, 'STRAIGHT', states, ticketHolds))
    .map(applyPrintGroups)

  // Dietary + composition are both post-cache, best-effort local joins — a
  // local DB hiccup must not blank the live pass.
  const [dietary, composition] = await Promise.all([
    (async (): Promise<DocketDietaryMap> => {
      try {
        const codes = [...dockets, ...straightDockets].flatMap((docket) =>
          (docket.lines ?? []).map((line) => line.inventoryCode),
        )
        return await loadDocketDietaryMap(input.venueId, codes)
      } catch {
        return {}
      }
    })(),
    (async (): Promise<KvsCompositionMap> => {
      try {
        return await loadKvsCompositionMap(input.venueId)
      } catch {
        return {}
      }
    })(),
  ])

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
    composition,
    printGroups: printGroupResolution.printGroups,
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
  swiftPosProductCatalogueCache.clear()
}
