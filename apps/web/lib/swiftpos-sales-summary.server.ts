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
  isMasterGroupAttributionEcho,
  summariseGroupedSales,
  type SwiftPosGroupedSalesAdjustments,
  type SwiftPosGroupedSalesReport,
  type SwiftPosGroupedSalesRow,
  type SwiftPosGroupedSalesTotals,
  type SwiftPosPromotionPricing,
  type SwiftPosSalesDiscount,
} from '@/lib/swiftpos-grouped'
import { endOfMonthKey } from '@/lib/date-nav'
import { dateToTradingDayKey, tradingDayKeyToDate } from '@/lib/swiftpos-trading-day'
import {
  buildSalesReportBudgetBlock,
  type SalesReportBudgetBlock,
} from '@/lib/swiftpos-sales-report-budget'
import type { SwiftPosConnection } from '@/lib/swiftpos-connection'

export interface SwiftPosLocationSalesSuccess {
  ok: true
  rows: SwiftPosGroupedSalesRow[]
  totals: SwiftPosGroupedSalesTotals
  totalsSource: 'VENDOR' | 'ROWS'
  /** Additive header residual (#84); null when the vendor omitted it. */
  adjustments?: SwiftPosGroupedSalesAdjustments | null
  /** Additive applied-discount breakdown (#671); null when not requested/omitted. */
  discounts?: SwiftPosSalesDiscount[] | null
  /** Additive promotion-pricing estimate (#671); null when omitted. */
  promotionPricing?: SwiftPosPromotionPricing | null
  /** True when the vendor echoed `attribution: "mastergroup"` (#552). */
  attributionApplied: boolean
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

export async function runSwiftPosGroupedSales(options: {
  connection: SwiftPosConnection
  from: string
  to: string
  groupBy: string
  /** Optional single SwiftPOS `Location_Number` filter (#443). */
  location?: number | null
  /** Optional master-group attributed-location map (`id:loc,...`, #552). */
  attribute?: string | null
  /** Request the additive applied-discount breakdown (#671, `?discounts=true`). */
  discounts?: boolean
}): Promise<SwiftPosLocationSalesResult> {
  const startedAt = Date.now()
  let parsed: SwiftPosGroupedSalesReport
  const attribute = typeof options.attribute === 'string' ? options.attribute.trim() : ''
  try {
    parsed = await fetchGroupedSales(options.connection, {
      groupBy: options.groupBy,
      from: options.from,
      to: options.to,
      ...(options.location != null ? { location: options.location } : {}),
      ...(attribute ? { attribute } : {}),
      ...(options.discounts === true ? { discounts: true } : {}),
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
  const attributionApplied = isMasterGroupAttributionEcho(parsed.attribution)
  return {
    ok: true,
    rows: parsed.rows,
    totals: summary.totals,
    totalsSource: summary.totalsSource,
    // Attributed-location mode cannot split the header residual by master
    // group (SwiftDOSnet #92 returns `adjustments: null`); never surface one.
    adjustments: attributionApplied ? null : (parsed.adjustments ?? null),
    discounts: parsed.discounts ?? null,
    promotionPricing: parsed.promotionPricing ?? null,
    attributionApplied,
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
  /** Optional single SwiftPOS `Location_Number` filter (#443). */
  location?: number | null
  attribute?: string | null
}): Promise<SwiftPosLocationSalesResult> {
  return runSwiftPosGroupedSales({
    connection: options.connection,
    groupBy: 'location',
    from: options.date,
    to: options.date,
    location: options.location ?? null,
    attribute: options.attribute ?? null,
  })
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
  location?: number | null
  attribute?: string | null
}): Promise<SwiftPosLocationSalesResult> {
  return runSwiftPosGroupedSales({
    connection: options.connection,
    groupBy: 'hour',
    from: options.date,
    to: options.date,
    location: options.location ?? null,
    attribute: options.attribute ?? null,
  })
}

/**
 * Read day-grouped sales over a date range for the month-to-date budget block
 * (#442). Same guards/error mapping as the location/hour reads: vendor `totals`
 * win, and a response whose `groupBy` is not `day` is refused rather than
 * summed. Read-only — no vendor writes.
 */
export async function runSwiftPosDaySales(options: {
  connection: SwiftPosConnection
  from: string
  to: string
  location?: number | null
  attribute?: string | null
}): Promise<SwiftPosLocationSalesResult> {
  return runSwiftPosGroupedSales({
    connection: options.connection,
    groupBy: 'day',
    from: options.from,
    to: options.to,
    location: options.location ?? null,
    attribute: options.attribute ?? null,
  })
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

export interface SwiftPosBudgetMonthToDate {
  from: string
  to: string
  /** Last calendar day of the budget month (YYYY-MM-DD). */
  monthEnd: string
  /** Sum of live REVENUE allocations through `to`; closed days count as $0. */
  amount: number
  /** Sum of live REVENUE allocations across the whole budget month; closed days count as $0. */
  monthAllocated: number
  /** Live BudgetPeriod.totalBudget for the budget month; null when no live period exists. */
  monthTarget: number | null
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

/**
 * Month budgeted REVENUE for one venue (#442/#624): reads the whole budget
 * month (`fromKey` → last calendar day) once and returns the to-date sum
 * through `toKey` alongside the whole-month allocated total and the live
 * BudgetPeriod target. Same venue/live-category scoping as
 * `loadSwiftPosBudgetRevenue`; closed (`isWorkingDay: false`) days count as $0.
 * Returns null when the venue has no budget days in the month at all (distinct
 * from a real $0 / all-closed month). Missing days are simply not extrapolated.
 */
export async function loadSwiftPosBudgetMonthToDate(
  venueId: string,
  fromKey: string,
  toKey: string,
): Promise<SwiftPosBudgetMonthToDate | null> {
  const monthEnd = endOfMonthKey(fromKey)
  const year = Number(fromKey.slice(0, 4))
  const month = Number(fromKey.slice(5, 7))
  const [days, period] = await Promise.all([
    prisma.budgetDay.findMany({
      where: {
        date: {
          gte: tradingDayKeyToDate(fromKey),
          lte: tradingDayKeyToDate(monthEnd),
        },
        period: { venueId, deletedAt: null },
      },
      include: {
        allocations: {
          where: { category: { deletedAt: null } },
          include: { category: { select: { name: true } } },
        },
      },
    }),
    prisma.budgetPeriod.findFirst({
      where: { venueId, year, month, deletedAt: null },
      select: { totalBudget: true },
    }),
  ])
  if (days.length === 0) return null
  const asOf = tradingDayKeyToDate(toKey).getTime()
  let amount = 0
  let monthAllocated = 0
  for (const day of days) {
    if (!day.isWorkingDay) continue
    const inToDate = day.date.getTime() <= asOf
    for (const allocation of day.allocations) {
      if (allocation.category.name.toUpperCase() !== 'REVENUE') continue
      monthAllocated += allocation.amount
      if (inToDate) amount += allocation.amount
    }
  }
  return {
    from: fromKey,
    to: toKey,
    monthEnd,
    amount: round2(amount),
    monthAllocated: round2(monthAllocated),
    monthTarget: period ? round2(period.totalBudget) : null,
  }
}

/**
 * Daily budgeted REVENUE for one venue over `fromKey..toKey` (#625), read in
 * one venue-scoped query across every live BudgetPeriod the range touches
 * (multi-month ranges included). Live REVENUE categories only; closed days
 * count $0; missing days stay null and are never extrapolated. Same live
 * period/category scoping as the existing budget loaders — read-only, no
 * vendor calls.
 */
export async function loadSwiftPosBudgetRange(
  venueId: string,
  fromKey: string,
  toKey: string,
): Promise<SalesReportBudgetBlock> {
  const days = await prisma.budgetDay.findMany({
    where: {
      date: {
        gte: tradingDayKeyToDate(fromKey),
        lte: tradingDayKeyToDate(toKey),
      },
      period: { venueId, deletedAt: null },
    },
    select: {
      date: true,
      isWorkingDay: true,
      allocations: {
        where: { category: { deletedAt: null } },
        select: { amount: true, category: { select: { name: true } } },
      },
    },
  })
  return buildSalesReportBudgetBlock({
    from: fromKey,
    to: toKey,
    days: days.map((day) => {
      let revenue = 0
      for (const allocation of day.allocations) {
        if (allocation.category.name.toUpperCase() === 'REVENUE') {
          revenue += allocation.amount
        }
      }
      return {
        date: dateToTradingDayKey(day.date),
        isWorkingDay: day.isWorkingDay,
        revenue,
      }
    }),
  })
}
