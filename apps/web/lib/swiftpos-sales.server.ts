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
import { swiftPosConnectionFromVenue } from '@/lib/swiftpos-auth.server'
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
  swiftPosBaseUrl: string | null
  timezone: string
  swiftPosLastCheck: unknown
  swiftPosAuthMode?: string | null
  swiftPosAuthToken?: string | null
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
      id: true,
      swiftPosBaseUrl: true,
      timezone: true,
      swiftPosLastCheck: true,
      swiftPosAuthMode: true,
      swiftPosAuthToken: true,
    },
  })
  if (!venue) return { ok: false, status: 404, body: { error: 'Venue not found' } }
  if (!venue.swiftPosBaseUrl) {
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
  const linked = swiftPosConnectionFromVenue(venue)
  if (!linked) {
    return {
      ok: false,
      status: 400,
      body: { error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE' },
    }
  }
  const connection = linked.connection
  const identity = await resolveSwiftPosIdentity(connection)
  if (!identity.canProceed) {
    return { ok: false, status: 409, body: { error: identity.message, identity } }
  }

  const baseUrl = linked.baseUrl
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
