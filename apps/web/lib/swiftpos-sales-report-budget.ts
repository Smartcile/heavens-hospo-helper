// Actual-vs-budget brain for the /admin/sales date-range report (#625).
//
// Pure and Prisma-free (client-safe): the report route and the budget range
// loader build the additive `budget` block with `buildSalesReportBudgetBlock`,
// the browser parses it tolerantly with `normaliseSalesReportBudget`, and both
// halves share the same state machine, variance / achieved % maths, full day
// grid and chart-overlay series. Budgets are venue-wide live REVENUE
// allocations; closed days count $0, missing days stay null and are never
// extrapolated. All money is rounded to 2dp.

import {
  computeBudgetAchievement,
  type BudgetAchievementStatus,
} from './sales-pace'
import type { SwiftPosGroupedSalesRow } from './swiftpos-grouped'
import { isTradingDayKey, tradingDayRangeKeys } from './swiftpos-trading-day'

export type SalesReportBudgetState = 'NO_ACCESS' | 'NO_BUDGET' | 'ZERO_BUDGET' | 'OK'

export const SALES_REPORT_BUDGET_NO_ACCESS_COPY =
  'NO BUDGET ACCESS — NEEDS THE BUDGET VIEW PERMISSION.'
export const SALES_REPORT_BUDGET_NO_BUDGET_COPY = 'NO BUDGET SET FOR THIS RANGE.'
export const SALES_REPORT_BUDGET_ZERO_COPY =
  'ZERO BUDGET FOR THIS RANGE — NO ACHIEVED % TO COMPARE.'
export const SALES_REPORT_BUDGET_VENUE_WIDE_CAVEAT =
  'BUDGET IS VENUE-WIDE — NOT SPLIT BY SWIFT POS LOCATION'

export interface SalesReportBudgetDay {
  /** Trading-day date key (YYYY-MM-DD). */
  date: string
  /** GST-inclusive budgeted REVENUE; 0 on a closed day; null when no live BudgetDay exists. */
  amount: number | null
  /** True when the BudgetDay is marked not a working day (closed → $0). */
  closed: boolean
}

/**
 * Additive `budget` block on `GET /api/admin/swiftpos/sales/report` OK
 * responses for `groupBy=day`. `NO_ACCESS` never carries amounts, days or the
 * range echo.
 */
export interface SalesReportBudgetBlock {
  /** False when the viewer lacks `performance.budget.view` at the venue. */
  access: boolean
  state: SalesReportBudgetState
  /** Requested range echoed back; absent on NO_ACCESS. */
  from?: string
  to?: string
  /** Known-day budget total (closed days count $0, missing days excluded); null on NO_BUDGET. */
  total?: number | null
  /** Days in the range with no live BudgetDay row (missing; never extrapolated). */
  missingDayCount?: number
  /** One entry per calendar day in from..to; missing days have `amount: null`. */
  days?: SalesReportBudgetDay[]
}

export interface SalesReportBudgetDayInput {
  date: string
  isWorkingDay: boolean
  /** Sum of live REVENUE allocations for the day (ignored on closed days). */
  revenue: number
}

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.round(value * 100) / 100
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function text(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function numOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'string' && value.trim() === '') return null
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : null
}

/**
 * Server-side builder: turns the live BudgetDay rows for `from..to` (already
 * filtered to live periods + live REVENUE categories) into the additive
 * budget block.
 *
 * - closed day (`isWorkingDay: false`) → `$0.00` (a known day)
 * - missing day (no live BudgetDay row) → `null` (`—`), counted in
 *   `missingDayCount`, excluded from `total`, never extrapolated
 * - no rows in range → NO_BUDGET; rows exist but REVENUE total is 0 →
 *   ZERO_BUDGET; otherwise OK
 */
export function buildSalesReportBudgetBlock(input: {
  from: string
  to: string
  days: readonly SalesReportBudgetDayInput[]
}): SalesReportBudgetBlock {
  const rangeKeys = tradingDayRangeKeys(input.from, input.to)
  const byDate = new Map<string, SalesReportBudgetDayInput>()
  for (const day of input.days ?? []) {
    if (!day || !isTradingDayKey(day.date)) continue
    byDate.set(day.date, day)
  }
  let totalRaw = 0
  let known = 0
  let missing = 0
  const days: SalesReportBudgetDay[] = []
  for (const date of rangeKeys) {
    const entry = byDate.get(date)
    if (!entry) {
      missing += 1
      days.push({ date, amount: null, closed: false })
      continue
    }
    known += 1
    const closed = entry.isWorkingDay === false
    const amount = closed
      ? 0
      : round2(typeof entry.revenue === 'number' && Number.isFinite(entry.revenue) ? entry.revenue : 0)
    totalRaw += amount
    days.push({ date, amount, closed })
  }
  const total = round2(totalRaw)
  const state: SalesReportBudgetState =
    known === 0 ? 'NO_BUDGET' : total === 0 ? 'ZERO_BUDGET' : 'OK'
  return {
    access: true,
    state,
    from: input.from,
    to: input.to,
    total: known === 0 ? null : total,
    missingDayCount: missing,
    days,
  }
}

/** Tolerant client parse of the additive `budget` block; null when absent/malformed. */
export function normaliseSalesReportBudget(raw: unknown): SalesReportBudgetBlock | null {
  if (!isRecord(raw)) return null
  const stateRaw = text(raw.state).toUpperCase()
  if (raw.access !== true) {
    if (raw.access === false || stateRaw === 'NO_ACCESS') {
      return { access: false, state: 'NO_ACCESS' }
    }
    return null
  }
  const state: SalesReportBudgetState | null =
    stateRaw === 'OK' ||
    stateRaw === 'ZERO_BUDGET' ||
    stateRaw === 'NO_BUDGET' ||
    stateRaw === 'NO_ACCESS'
      ? stateRaw
      : null
  if (!state) return null
  if (state === 'NO_ACCESS') return { access: false, state: 'NO_ACCESS' }

  const from = text(raw.from)
  const to = text(raw.to)
  const total = numOrNull(raw.total)
  const missingRaw = Number(raw.missingDayCount)
  const missingDayCount =
    Number.isFinite(missingRaw) && missingRaw >= 0 ? Math.floor(missingRaw) : 0
  const days: SalesReportBudgetDay[] = []
  if (Array.isArray(raw.days)) {
    const seen = new Set<string>()
    for (const entry of raw.days) {
      if (!isRecord(entry)) continue
      const date = text(entry.date)
      if (!isTradingDayKey(date) || seen.has(date)) continue
      seen.add(date)
      const amount = numOrNull(entry.amount)
      days.push({
        date,
        amount: amount === null ? null : round2(amount),
        closed: entry.closed === true,
      })
    }
    days.sort((a, b) => a.date.localeCompare(b.date))
  }
  return {
    access: true,
    state,
    ...(isTradingDayKey(from) ? { from } : {}),
    ...(isTradingDayKey(to) ? { to } : {}),
    total: total === null ? null : round2(total),
    missingDayCount,
    days,
  }
}

/** True when BUDGET / VARIANCE / ACHIEVED % data exists for the range (OK or ZERO_BUDGET). */
export function salesReportBudgetUsable(block: SalesReportBudgetBlock | null | undefined): boolean {
  return Boolean(
    block &&
      block.access &&
      (block.state === 'OK' || block.state === 'ZERO_BUDGET'),
  )
}

/** Widget-matching state copy, or null when the budget block is OK. */
export function salesReportBudgetStateNote(
  block: SalesReportBudgetBlock | null | undefined,
): string | null {
  if (!block) return null
  if (!block.access || block.state === 'NO_ACCESS') return SALES_REPORT_BUDGET_NO_ACCESS_COPY
  if (block.state === 'NO_BUDGET') return SALES_REPORT_BUDGET_NO_BUDGET_COPY
  if (block.state === 'ZERO_BUDGET') return SALES_REPORT_BUDGET_ZERO_COPY
  return null
}

/** Missing-day caveat: known totals only, never extrapolated. */
export function salesReportBudgetMissingCaveat(
  block: SalesReportBudgetBlock | null | undefined,
): string | null {
  if (!block || !block.access) return null
  if (block.state === 'NO_BUDGET' || block.state === 'NO_ACCESS') return null
  const count = block.missingDayCount ?? 0
  if (count <= 0) return null
  return `BUDGET MISSING FOR ${count} DAY${count === 1 ? '' : 'S'} — EXCLUDED FROM THE RANGE TOTAL, NEVER EXTRAPOLATED.`
}

/** Per-day budget lookup keyed by YYYY-MM-DD (empty when no usable budget). */
export function salesReportBudgetDaysByDate(
  block: SalesReportBudgetBlock | null | undefined,
): Record<string, SalesReportBudgetDay> {
  const map: Record<string, SalesReportBudgetDay> = {}
  if (!block || !block.access || !Array.isArray(block.days)) return map
  for (const day of block.days) {
    if (!isTradingDayKey(day.date)) continue
    map[day.date] = day
  }
  return map
}

export interface SalesReportBudgetComparison {
  actual: number
  budget: number | null
  variance: number | null
  achievedPercent: number | null
  status: BudgetAchievementStatus
}

/**
 * Actual vs budget comparison on GST-inclusive counted revenue gross. Same
 * rules as the SALES VS BUDGET widget: null budget → no variance / no %; zero
 * budget → variance equals actual, no achieved %.
 */
export function compareSalesReportBudget(
  actualGross: number,
  budgetAmount: number | null | undefined,
): SalesReportBudgetComparison {
  const result = computeBudgetAchievement({
    actualGross,
    budgetAmount: budgetAmount ?? null,
  })
  return {
    actual: result.actual,
    budget: result.budget,
    variance: result.variance,
    achievedPercent: result.achievedPercent,
    status: result.status,
  }
}

export function formatSalesReportBudgetPercent(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return `${value.toFixed(1)}%`
}

export interface SalesReportBudgetSummary extends SalesReportBudgetComparison {
  state: SalesReportBudgetState
  missingDayCount: number
}

/**
 * Range summary from the report's vendor `totals.gross` (receipt-time truth,
 * excluding header adjustments) against the known-day budget total. Null when
 * the viewer has no budget access.
 */
export function salesReportBudgetSummary(
  actualGross: number,
  block: SalesReportBudgetBlock | null | undefined,
): SalesReportBudgetSummary | null {
  if (!block || !block.access || block.state === 'NO_ACCESS') return null
  const comparison = compareSalesReportBudget(actualGross, block.total ?? null)
  return {
    state: block.state,
    ...comparison,
    missingDayCount: block.missingDayCount ?? 0,
  }
}

export interface SalesReportBudgetGridRow {
  date: string
  actual: number
  budget: number | null
  closed: boolean
  hasSales: boolean
  variance: number | null
  achievedPercent: number | null
  status: BudgetAchievementStatus
}

/**
 * Full calendar day grid for `from..to`: no-sales days show $0.00 actual,
 * missing budget days show null (`—`), closed days show $0.00 budget. Actuals
 * are the clipped day-row gross (sold time); the range summary uses the
 * receipt-time vendor totals.
 */
export function buildSalesReportBudgetGrid(options: {
  from: string
  to: string
  rows: readonly Pick<SwiftPosGroupedSalesRow, 'key' | 'gross'>[]
  budget: SalesReportBudgetBlock | null | undefined
}): SalesReportBudgetGridRow[] {
  const rangeKeys = tradingDayRangeKeys(options.from, options.to)
  if (rangeKeys.length === 0) return []
  const actualByDate = new Map<string, number>()
  for (const row of options.rows) {
    const key = typeof row.key === 'string' ? row.key.trim() : ''
    if (!isTradingDayKey(key)) continue
    const gross =
      typeof row.gross === 'number' && Number.isFinite(row.gross) ? row.gross : 0
    actualByDate.set(key, (actualByDate.get(key) ?? 0) + gross)
  }
  const budgetByDate = salesReportBudgetDaysByDate(options.budget)
  return rangeKeys.map((date) => {
    const hasSales = actualByDate.has(date)
    const actual = round2(actualByDate.get(date) ?? 0)
    const budgetDay = budgetByDate[date]
    const budget = budgetDay ? budgetDay.amount : null
    const comparison = compareSalesReportBudget(actual, budget)
    return {
      date,
      actual,
      budget,
      closed: budgetDay?.closed === true,
      hasSales,
      variance: comparison.variance,
      achievedPercent: comparison.achievedPercent,
      status: comparison.status,
    }
  })
}

export interface SalesReportBudgetChartOverlay {
  /** Budget amount per chart point key; only YYYY-MM-DD day keys map to daily budgets. */
  budgetByKey: Record<string, number | null>
  hasBudget: boolean
  /** Max of point grosses and known budgets (>= 0) — drives the chart y-axis. */
  maxValue: number
}

/**
 * Budget overlay series for the `/admin/sales` chart. Only daily keys
 * (`YYYY-MM-DD`) map to budgets; week/month key formats and ranked dimensions
 * are ignored. Null when no budget day exists for the key.
 */
export function buildSalesReportBudgetChartOverlay(
  points: readonly { key: string; gross: number }[],
  budget: SalesReportBudgetBlock | null | undefined,
): SalesReportBudgetChartOverlay {
  const usable = salesReportBudgetUsable(budget)
  const budgetByDate = usable ? salesReportBudgetDaysByDate(budget) : {}
  const budgetByKey: Record<string, number | null> = {}
  let hasBudget = false
  let maxValue = 0
  for (const point of points) {
    const key = typeof point.key === 'string' ? point.key.trim() : ''
    if (typeof point.gross === 'number' && Number.isFinite(point.gross) && point.gross > maxValue) {
      maxValue = point.gross
    }
    if (usable && isTradingDayKey(key) && budgetByDate[key]) {
      const amount = budgetByDate[key].amount
      if (typeof amount === 'number' && Number.isFinite(amount)) {
        budgetByKey[key] = amount
        hasBudget = true
        if (amount > maxValue) maxValue = amount
      } else {
        budgetByKey[key] = null
      }
    } else {
      budgetByKey[key] = null
    }
  }
  return { budgetByKey, hasBudget, maxValue: round2(maxValue) }
}
