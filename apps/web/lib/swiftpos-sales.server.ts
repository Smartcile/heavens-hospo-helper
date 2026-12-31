// The shared multi-location SwiftPOS sales reader (Phase 0 of #269).
//
// `GET /api/admin/swiftpos/sales` and the (future) meeting metrics both need the
// same plan → fan-out → merge pipeline. The route keeps the HTTP concerns
// (session, query parsing, matching, consumption); this module owns the part
// that talks to SwiftDOSnet and reports partial/truncated honestly.
//
// Prisma/network — never import from a client component.

import { prisma } from '@hospo-ops/db'
import { fetchProductSales, isSwiftPosAuthFailure, swiftPosFailureResponse } from '@/lib/swiftpos.server'
import { resolveSwiftPosIdentity } from '@/lib/swiftpos-identity.server'
import {
  SWIFTPOS_CONSUMER_SELECT,
  resolveSwiftPosVenue,
  type SwiftPosConsumerVenueRow,
} from '@/lib/swiftpos-source.server'
import { matchSalesToItems, salesRangeWarning } from '@/lib/swiftpos'
import { rollupSalesByLedgerCategory } from '@/lib/swiftpos-category-rollup'
import { rollupSalesComposition } from '@/lib/swiftpos-composition'
import { computeSwiftPosConsumption } from '@/lib/swiftpos-consumption.server'
import { summariseServes } from '@/lib/menu-serves'
import {
  SWIFTPOS_REPEATABLE_LOCATION,
  SWIFTPOS_REPORT_CONCURRENCY,
  buildSalesReportPlan,
  mapWithConcurrency,
  mergeSalesReport,
  type SwiftPosGroupOutcome,
  type SwiftPosMergedReport,
} from '@/lib/swiftpos-multi'
import {
  EMPTY_LOOKUP_OPTIONS,
  parseLookupOptions,
  type SwiftPosLookupOptions,
} from '@/lib/swiftpos-connection'

/** The labels cached by the connection check — no extra POS call per report. */
export function cachedLookupOptions(cached: unknown): SwiftPosLookupOptions {
  if (!cached || typeof cached !== 'object' || Array.isArray(cached)) return EMPTY_LOOKUP_OPTIONS
  return parseLookupOptions((cached as Record<string, unknown>).options)
}

export interface SwiftPosSalesVenue {
  id: string
  name?: string | null
  swiftPosBaseUrl: string | null
  timezone: string
  swiftPosLastCheck: unknown
  swiftPosAuthMode?: string | null
  swiftPosAuthToken?: string | null
  sharingEnabled?: boolean | null
  sharingScopes?: unknown
  sharedSwiftPosVenueId?: string | null
  sharedSwiftPosVenue?: unknown
  swiftPosTokenUpdatedAt?: Date | string | null
  swiftPosTradingDayStart?: string | null
  swiftPosSalesPullTime?: string | null
  swiftPosSalesRefreshMinutes?: number | null
  swiftPosDocketRefreshSeconds?: number | null
}

export interface SwiftPosSalesReportSuccess {
  ok: true
  venue: SwiftPosSalesVenue & { swiftPosBaseUrl: string }
  results: SwiftPosGroupOutcome[]
  combined: SwiftPosMergedReport
  durationMs: number
}

export interface SwiftPosSalesReportFailure {
  ok: false
  status: number
  body: Record<string, unknown>
}

export type SwiftPosSalesReportResult =
  | SwiftPosSalesReportSuccess
  | SwiftPosSalesReportFailure

/**
 * Read one product-sales report for a venue and date range. The caller has
 * already validated the dates and parsed `location` / `terminal` ids.
 *
 * The plan, 16-combination cap and concurrency of 4 live in
 * `lib/swiftpos-multi.ts`, so the route and any other reader cannot drift.
 * A failed combination is reported per group and never folded into a
 * "complete" total; an all-failed report is an error, not an empty sale.
 */
export async function runSwiftPosSalesReport(options: {
  venueId: string
  from: string
  to: string
  locations?: readonly number[]
  terminals?: readonly number[]
  /** A venue row the caller already loaded (saves a second query). */
  venue?: SwiftPosSalesVenue | null
}): Promise<SwiftPosSalesReportResult> {
  const venue = options.venue ?? await prisma.venue.findUnique({
    where: { id: options.venueId },
    select: {
      ...SWIFTPOS_CONSUMER_SELECT,
      swiftPosLastCheck: true,
    },
  })
  if (!venue) return { ok: false, status: 404, body: { error: 'Venue not found' } }

  // Resolve the effective source (#423): own connection or a live shared one.
  // A broken share fails closed — never silently falls back to a local URL.
  const resolved = await resolveSwiftPosVenue(options.venueId, {
    venue: venue as unknown as SwiftPosConsumerVenueRow,
  })
  if (!resolved.ok) {
    return { ok: false, status: resolved.status, body: { error: resolved.error } }
  }
  if (!resolved.context.connection || !resolved.context.baseUrl) {
    return {
      ok: false,
      status: 400,
      body: { error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE' },
    }
  }

  const plan = buildSalesReportPlan(options.locations ?? [], options.terminals ?? [], {
    repeatableLocation: SWIFTPOS_REPEATABLE_LOCATION,
  })
  if (!plan.ok) return { ok: false, status: 422, body: { error: plan.error } }

  // Prove the target is SwiftDOSnet before calling it. MISSING (older build)
  // and UNREACHABLE proceed; a wrong service, a version mismatch or a vendor
  // AUTH REQUIRED mode (with no HHH token) fails closed instead of firing
  // doomed requests. The connection carries the token for every call.
  const connection = resolved.context.connection
  const identity = await resolveSwiftPosIdentity(connection)
  if (!identity.canProceed) {
    return { ok: false, status: 409, body: { error: identity.message, identity } }
  }

  const baseUrl = resolved.context.baseUrl
  const startedAt = Date.now()
  let results: SwiftPosGroupOutcome[]
  try {
    results = await mapWithConcurrency(
      plan.targets,
      SWIFTPOS_REPORT_CONCURRENCY,
      async (target): Promise<SwiftPosGroupOutcome> => {
        try {
          const fetched = await fetchProductSales(connection, options.from, options.to, {
            location: target.location,
            terminal: target.terminal,
            locations: target.locations,
          })
          return { target, sales: fetched.sales, truncated: fetched.truncated, error: null }
        } catch (e) {
          // Auth is global, not per location: abort the whole report.
          if (isSwiftPosAuthFailure(e)) throw e
          return { target, sales: null, error: (e as Error).message }
        }
      },
    )
  } catch (e) {
    if (isSwiftPosAuthFailure(e)) {
      const failure = swiftPosFailureResponse(e)
      return { ok: false, status: failure.status, body: failure.body }
    }
    return {
      ok: false,
      status: 502,
      body: { error: `COULD NOT REACH SWIFTDOSNET: ${(e as Error).message}` },
    }
  }
  const durationMs = Date.now() - startedAt

  // Every combination failed — there is no honest total to return.
  if (!results.some((result) => result.sales !== null)) {
    return {
      ok: false,
      status: 502,
      body: {
        error: `COULD NOT REACH SWIFTDOSNET: ${results[0]?.error ?? 'UNKNOWN ERROR'}`,
        failures: results.map((result) => ({
          locationId: result.target.location,
          terminalId: result.target.terminal,
          error: result.error,
        })),
        calls: results.length,
        durationMs,
      },
    }
  }

  const combined = mergeSalesReport(results, cachedLookupOptions(venue.swiftPosLastCheck))
  return {
    ok: true,
    venue: { ...venue, swiftPosBaseUrl: baseUrl },
    results,
    combined,
    durationMs,
  }
}

/**
 * Shape a successful vendor report into the admin JSON payload (local product
 * matching, per-call group rows, warnings and optional best-effort drawdown).
 * Shared by the manual sales route and the scheduled pull (#123) so both
 * produce the exact same report structure and never drift.
 */
export async function buildSalesReportPayload(options: {
  venueId: string
  from: string
  to: string
  report: SwiftPosSalesReportSuccess
  locations?: readonly number[]
  terminals?: readonly number[]
  drawdown?: boolean
  /** Vendor read time in epoch ms; defaults to now. */
  fetchedAt?: number
}) {
  const { venueId, from, to, report } = options
  const { combined, durationMs } = report

  const items = await prisma.menuItem.findMany({
    where: { venueId, deletedAt: null },
    select: {
      id: true,
      name: true,
      swiftPosId: true,
      ledgerCategory: true,
      serves: {
        where: { deletedAt: null },
        orderBy: { sortOrder: 'asc' },
        select: {
          id: true,
          method: true,
          label: true,
          swiftPosId: true,
          qty: true,
          uom: { select: { name: true } },
          recipe: { select: { name: true } },
          inventoryItem: { select: { name: true } },
        },
      },
      // Composition targets for the set-menu rollup (#461) — same item read,
      // no extra vendor call.
      optionGroups: {
        where: { deletedAt: null },
        orderBy: { sortOrder: 'asc' },
        select: {
          id: true,
          name: true,
          minSelect: true,
          maxSelect: true,
          quantityBasis: true,
          choices: {
            where: { deletedAt: null },
            orderBy: { sortOrder: 'asc' },
            select: {
              id: true,
              name: true,
              menuItemId: true,
              swiftPosCode: true,
              componentQty: true,
            },
          },
        },
      },
    },
  })

  const match = matchSalesToItems(combined.sales, items)
  const servesById = new Map(items.map((i) => [i.id, summariseServes(i.serves)]))
  // A serve-code match (#666 Phase 5) reports only the serve it draws.
  const serveSummaryById = new Map<string, string | null>()
  for (const item of items) {
    for (const serve of item.serves ?? []) {
      if (serve.id) serveSummaryById.set(serve.id, summariseServes([serve]))
    }
  }
  // Ledger-category rollup from the same matched sale set (#465) — no extra
  // vendor call, computed on request. Unmatched/ambiguous rows stay visible so
  // the buckets reconcile to the overall total.
  const categoryByItemId = new Map(items.map((i) => [i.id, i.ledgerCategory ?? null]))
  const categoryRollups = rollupSalesByLedgerCategory(
    match.matched,
    match.unmatched,
    match.ambiguous,
    categoryByItemId,
    { partial: combined.partial, truncated: combined.truncated },
  )
  // Set-menu / modifier composition from the same matched sales set (#461) —
  // parent revenue stays untouched; component rows are nested, never summed in.
  const compositionRollups = rollupSalesComposition(
    match.matched,
    items.map((item) => ({
      id: item.id,
      name: item.name,
      swiftPosId: item.swiftPosId,
      optionGroups: item.optionGroups ?? [],
    })),
    {
      partial: combined.partial,
      truncated: combined.truncated,
      ambiguousCodes: match.ambiguous.map((entry) => entry.sale.inventoryCode),
    },
  )

  // Per-call rows stay separate for the UI; only the merged set feeds the match
  // and the drawdown, so a sold-everywhere product is never double-counted.
  const groups = combined.groups.map((group) => {
    const groupMatch = matchSalesToItems(group.sales, items)
    return {
      label: group.label,
      locationId: group.locationId,
      locationName: group.locationName,
      terminalId: group.terminalId,
      terminalName: group.terminalName,
      ok: group.ok,
      error: group.error,
      truncated: group.truncated,
      totalQty: group.totalQty,
      matchedQty: groupMatch.matchedQty,
      matchedCount: groupMatch.matched.length,
      unmatchedCount: groupMatch.unmatched.length,
      rows: group.rowCount,
    }
  })

  const warnings = [salesRangeWarning(from, to)].filter((w): w is string => Boolean(w))

  // ?drawdown=1 (and the scheduled morning pull) expands every matched sale
  // through its serves into the stock it would consume. Best-effort: a
  // consumption failure must not lose the sales report itself.
  let consumption: Awaited<ReturnType<typeof computeSwiftPosConsumption>> | null = null
  if (options.drawdown) {
    try {
      consumption = await computeSwiftPosConsumption(venueId, combined.sales)
    } catch {
      consumption = null
    }
  }

  const locations = [...(options.locations ?? [])]
  const terminals = [...(options.terminals ?? [])]
  return {
    from,
    to,
    fetchedAt: new Date(options.fetchedAt ?? Date.now()).toISOString(),
    products: items.length,
    mapped: items.filter((i) => i.swiftPosId).length,
    totalQty: match.totalQty,
    matchedQty: match.matchedQty,
    matched: match.matched.map((m) => ({
      ...m,
      serveSummary: m.serveId
        ? serveSummaryById.get(m.serveId) ?? null
        : m.itemId
          ? servesById.get(m.itemId) ?? null
          : null,
    })),
    unmatched: match.unmatched,
    // A SwiftPOS code carried by several local products is surfaced, never
    // resolved by silently picking one (the MENU LINKS rule).
    duplicates: match.duplicates,
    ambiguous: match.ambiguous,
    // Sales grouped by the local products' ledger category (#465).
    categoryRollups,
    // Set-menu / composition rollups (#461) — computed on request, no schema.
    compositionRollups,
    // Multi-location detail (PR 3). `complete` is false whenever a combination
    // failed or a call was truncated, so the total is never presented as whole.
    filter: { locations, terminals },
    calls: combined.calls,
    durationMs,
    partial: combined.partial,
    truncated: combined.truncated,
    complete: combined.complete,
    groups,
    failures: groups.filter((group) => !group.ok),
    warnings,
    ...(consumption ? { consumption } : {}),
  }
}
