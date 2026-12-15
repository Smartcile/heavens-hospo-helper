// Server half of the dashboard SwiftPOS sales summaries (#315 + #370).
//
// The route owns session/auth/venue/identity guards and the ~60 s route cache;
// this helper wraps only the read-only grouped vendor calls, maps their error
// contract, resolves totals honestly and reads today's budgeted REVENUE for
// the pace widget. Prisma/network — never import from a client component.

import { prisma } from '@hospo-ops/db'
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
import { tradingDayKeyToDate } from '@/lib/swiftpos-trading-day'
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

async function runSwiftPosGroupedSales(options: {
  connection: SwiftPosConnection
  date: string
  groupBy: 'location' | 'hour'
}): Promise<SwiftPosLocationSalesResult> {
  const startedAt = Date.now()
  let parsed: SwiftPosGroupedSalesReport
  try {
    parsed = await fetchGroupedSales(options.connection, {
      groupBy: options.groupBy,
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
        error: `SWIFTDOSNET RETURNED GROUPBY ${got} INSTEAD OF ${options.groupBy.toUpperCase()} — CHECK THE VENDOR CONTRACT`,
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
  return runSwiftPosGroupedSales({ ...options, groupBy: 'location' })
}

/**
 * Read today's hour-grouped sales for the same venue/connection (#370 pace
 * widget). Same guards/error mapping as the location read; hourly rows are
 * uncapped per the vendor contract, and a response whose `groupBy` is not
 * `hour` is refused rather than charted as hours. No vendor writes.
 */
export async function runSwiftPosHourSales(options: {
  connection: SwiftPosConnection
  date: string
}): Promise<SwiftPosLocationSalesResult> {
  return runSwiftPosGroupedSales({ ...options, groupBy: 'hour' })
}

export interface SwiftPosBudgetRevenue {
  date: string
  amount: number
}

/**
 * Today's budgeted REVENUE for one venue/date (#370). Always scoped to the
 * venue's live BudgetPeriod (`period: { venueId, deletedAt: null }`) and live
 * REVENUE categories — never the multi-venue unscoped query. Returns null when
 * the venue has no BudgetDay for the date; a closed/zero day returns amount 0.
 */
export async function loadSwiftPosBudgetRevenue(
  venueId: string,
  dateKey: string,
): Promise<SwiftPosBudgetRevenue | null> {
  const day = await prisma.budgetDay.findFirst({
    where: {
      date: tradingDayKeyToDate(dateKey),
      period: { venueId, deletedAt: null },
    },
    include: {
      allocations: {
        where: { category: { deletedAt: null } },
        include: { category: { select: { name: true } } },
      },
    },
  })
  if (!day) return null
  let amount = 0
  for (const allocation of day.allocations) {
    if (allocation.category.name.toUpperCase() === 'REVENUE') amount += allocation.amount
  }
  return { date: dateKey, amount: Math.round(amount * 100) / 100 }
}
