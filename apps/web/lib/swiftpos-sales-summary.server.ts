// Server half of the dashboard SwiftPOS sales-by-location summary (#315).
//
// The route owns session/auth/venue/identity guards and the ~60 s route cache;
// this helper wraps only the read-only grouped vendor call, maps its error
// contract and resolves totals honestly. Prisma/network — never import from a
// client component.

import {
  fetchGroupedSales,
  isSwiftPosAuthFailure,
  swiftPosFailureResponse,
} from '@/lib/swiftpos.server'
import {
  summariseGroupedSales,
  type SwiftPosGroupedSalesReport,
  type SwiftPosGroupedSalesRow,
  type SwiftPosGroupedSalesTotals,
} from '@/lib/swiftpos-grouped'
import type { SwiftPosConnection } from '@/lib/swiftpos-connection'

export interface SwiftPosLocationSalesSuccess {
  ok: true
  rows: SwiftPosGroupedSalesRow[]
  totals: SwiftPosGroupedSalesTotals
  totalsSource: 'VENDOR' | 'ROWS'
  truncated: boolean
  partial: boolean
  complete: boolean
  durationMs: number
}

export type SwiftPosLocationSalesFailureKind = 'AUTH_FAILED' | 'UNAVAILABLE' | 'CONTRACT'

export interface SwiftPosLocationSalesFailure {
  ok: false
  kind: SwiftPosLocationSalesFailureKind
  status: number
  body: Record<string, unknown>
}

export type SwiftPosLocationSalesResult =
  | SwiftPosLocationSalesSuccess
  | SwiftPosLocationSalesFailure

/**
 * Read today's location-grouped sales for one venue through an already
 * identity-checked connection. The vendor `totals` always win (a truncated
 * row page is never summed into a complete total); contract drift (a response
 * `groupBy` that is not `location`) is refused rather than rendered as
 * locations. No vendor writes.
 */
export async function runSwiftPosLocationSales(options: {
  connection: SwiftPosConnection
  date: string
}): Promise<SwiftPosLocationSalesResult> {
  const startedAt = Date.now()
  let parsed: SwiftPosGroupedSalesReport
  try {
    parsed = await fetchGroupedSales(options.connection, {
      groupBy: 'location',
      from: options.date,
      to: options.date,
    })
  } catch (error) {
    if (isSwiftPosAuthFailure(error)) {
      const failure = swiftPosFailureResponse(error)
      return { ok: false, kind: 'AUTH_FAILED', status: failure.status, body: failure.body }
    }
    const failure = swiftPosFailureResponse(error)
    return { ok: false, kind: 'UNAVAILABLE', status: failure.status, body: failure.body }
  }
  const durationMs = Date.now() - startedAt

  if (parsed.groupByMismatch) {
    const got = parsed.groupBy ? parsed.groupBy.toUpperCase() : 'MISSING'
    return {
      ok: false,
      kind: 'CONTRACT',
      status: 200,
      body: {
        error: `SWIFTDOSNET RETURNED GROUPBY ${got} INSTEAD OF LOCATION — CHECK THE VENDOR CONTRACT`,
      },
    }
  }

  const summary = summariseGroupedSales(parsed)
  return {
    ok: true,
    rows: parsed.rows,
    totals: summary.totals,
    totalsSource: summary.totalsSource,
    truncated: parsed.truncated,
    partial: summary.partial,
    complete: summary.complete,
    durationMs,
  }
}
