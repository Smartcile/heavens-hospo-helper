// Pure, Prisma-free brain for the SALES VS BUDGET dashboard widget (#370/#442).
//
// Three jobs:
// 1. Pace: compare actual GST-inclusive gross sales so far against today's
//    budgeted REVENUE paced linearly across the 24-hour venue trading day
//    (`Venue.swiftPosTradingDayStart`, default 06:00). The linear assumption is
//    deliberate and is stated in the widget; weighted/hourly budgets can replace
//    `computeSalesPace`'s elapsed-fraction input later without touching the UI.
// 2. Budget achievement: compare actual gross against a full budget (today's
//    day budget, or month-to-date budget through the venue-local trading-day
//    date key) with `computeBudgetAchievement`.
// 3. Hourly series: turn `groupBy=hour` vendor rows into a deterministic 24
//    bucket (00..23) series with the venue-local current hour highlighted and
//    post-current hours flagged `isFuture` (#496).
//
// All money is rounded to 2dp; numbers are deterministic for a given input.

import type { SwiftPosGroupedSalesRow } from './swiftpos-grouped'
import type { ServiceWindow } from './service-windows'
import {
  DEFAULT_SWIFTPOS_TRADING_DAY_START,
  isTradingDayKey,
  resolveSwiftPosTradingDayStart,
  swiftPosTimeToMinutes,
  venueLocalClock,
} from './swiftpos-trading-day'

/** ±% band around expected-to-date that still counts as ON_TRACK. */
export const SALES_PACE_ON_TRACK_BAND_PCT = 5
export const SALES_PACE_ASSUMPTION =
  'LINEAR PACE — ASSUMES EVEN SALES ACROSS THE TRADING DAY'
/** Service-hours pace wording (#495). */
export const SALES_PACE_SERVICE_ASSUMPTION =
  'LINEAR PACE — ASSUMES EVEN SALES ACROSS SERVICE HOURS'

export type SalesPaceOpenHoursMode = 'SERVICES' | 'CLOSED' | 'FALLBACK'

/**
 * Additive `pace.openHours` block (#495).
 * - SERVICES: today's opening windows are paced linearly (0 before first open,
 *   frozen between windows, 1 after last close).
 * - CLOSED: services are configured but there are no windows today — no pace.
 * - FALLBACK: no active service with slots/exceptions (or the read failed) —
 *   the legacy 24-hour trading-day pace applies.
 */
export interface SalesPaceOpenHours {
  mode: SalesPaceOpenHoursMode
  configured: boolean
  closed: boolean
  windows: ServiceWindow[]
  totalMinutes: number
  elapsedOpenMinutes: number
  firstOpen: string | null
  lastClose: string | null
  caption: string
}

export interface SalesPaceBudget {
  /** Venue-local trading-day date key (YYYY-MM-DD). */
  date: string
  /** Budgeted REVENUE (GST inclusive). */
  amount: number
}

/**
 * Month-to-date budget vs sales block (#442) with whole-month budget figures
 * (#624). The range follows the venue-local **trading-day** date keys: `from`
 * is the 1st of the month `to` (today's trading day) belongs to, so pre-06:00
 * on the 1st stays in the prior month. `budgetAmount` is null when the venue
 * has no budget days in range; `actualGross` is null when the month sales read
 * failed or was skipped. `monthEnd`, `monthTarget` and `monthAllocated` are
 * null on legacy payloads or when unavailable.
 */
export interface SalesPaceMonthToDate {
  /** Venue-local trading-day date key of the month start (YYYY-MM-DD). */
  from: string
  /** Today's venue-local trading-day date key (YYYY-MM-DD). */
  to: string
  /** Last calendar day of the budget month (YYYY-MM-DD); null on legacy payloads. */
  monthEnd: string | null
  /** Sum of live REVENUE allocations for the month through today; null when no budget days exist. */
  budgetAmount: number | null
  /** Whole-month budget target (live BudgetPeriod.totalBudget); null when unavailable. */
  monthTarget: number | null
  /** Whole-month sum of live REVENUE daily allocations; null when unavailable. */
  monthAllocated: number | null
  /** Month-to-date GST-inclusive gross sales; null when unavailable. */
  actualGross: number | null
  /** False when the vendor month read failed or drifted. */
  salesOk: boolean
  /** True when the vendor month totals are known incomplete. */
  salesPartial?: boolean
}

export interface SalesPaceWholeMonthBudget {
  /** Whole-month target (BudgetPeriod.totalBudget); null when unavailable. */
  target: number | null
  /** Whole-month allocated total (sum of daily REVENUE allocations); null when unavailable. */
  allocated: number | null
  /** True when both figures are present and differ (daily budgets round to $100; pins are exact). */
  allocatedDiffers: boolean
  /** Month-to-date actual sales compared against the whole-month target; null when unavailable. */
  achievement: BudgetAchievementResult | null
  /** Actual sales ÷ whole-month target × 100; null without actuals, without a target, or at zero target. */
  achievedPercent: number | null
  /** Whole-month target − month-to-date actual sales (negative when above target); null when unavailable. */
  remaining: number | null
}

/** Additive `pace` payload on GET /api/admin/swiftpos/sales/summary?pace=1. */
export interface SalesPacePayload {
  /** Raw vendor `groupBy=hour` rows (empty when the hourly read failed). */
  hourly: SwiftPosGroupedSalesRow[]
  hourTruncated: boolean
  /** True when the hourly read failed or its totals are incomplete. */
  hourPartial: boolean
  hourOk: boolean
  /** True when the location read failed (sales totals come from the hourly read). */
  locationPartial: boolean
  /** Venue-local hour at response time (0-23). */
  currentHour: number | null
  /** Venue-local wall clock at response time (HH:mm). */
  nowClock: string
  /** Elapsed fraction of the venue trading day (0-1). */
  elapsedFraction: number
  tradingDayStart: string
  /** Additive service opening-hours block (#495); null for legacy payloads. */
  openHours: SalesPaceOpenHours | null
  /** False when the viewer lacks performance.budget.view at the venue. */
  budgetAccess: boolean
  /** Today's budgeted REVENUE, or null when no budget day exists / no access. */
  budget: SalesPaceBudget | null
  /** Month-to-date budget vs actual (#442); null when absent/legacy or no budget access. */
  monthToDate: SalesPaceMonthToDate | null
}

export type SalesPaceStatus = 'AHEAD' | 'BEHIND' | 'ON_TRACK' | 'NO_BUDGET' | 'ZERO_BUDGET'

export interface SalesPaceInput {
  actualGross: number
  /** null = no budget day for today. 0 = a real zero budget (e.g. a closed day). */
  budgetAmount: number | null
  /** Elapsed fraction of the trading day (0-1); clamped. */
  elapsedFraction: number
}

export interface SalesPaceResult {
  status: SalesPaceStatus
  actual: number
  budget: number | null
  elapsedFraction: number
  expectedToDate: number | null
  /** actual - expectedToDate (null without a budget). */
  variance: number | null
  /** variance / expectedToDate × 100 (null at zero expected or no budget). */
  variancePercent: number | null
  /** actual / budget × 100 (null at zero budget or no budget). */
  budgetAchievedPercent: number | null
  /** budget - actual (null without a budget). */
  remaining: number | null
}

export type BudgetAchievementStatus = 'ABOVE' | 'BELOW' | 'ON_TARGET' | 'NO_BUDGET' | 'ZERO_BUDGET'

export interface BudgetAchievementInput {
  actualGross: number
  /** null = no budget. 0 = a real zero budget (e.g. a closed day/month). */
  budgetAmount: number | null
}

export interface BudgetAchievementResult {
  status: BudgetAchievementStatus
  actual: number
  budget: number | null
  /** actual - budget (null without a budget). */
  variance: number | null
  /** variance / budget × 100 (null at zero budget or no budget). */
  variancePercent: number | null
  /** actual / budget × 100 (null at zero budget or no budget). */
  achievedPercent: number | null
  /** budget - actual (null without a budget). */
  remaining: number | null
}

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.round(value * 100) / 100
}

function safeNumber(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : 0
}

function clampFraction(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}

/** Widget assumption caption for the pace card (#495). */
export function salesPaceAssumption(openHours: SalesPaceOpenHours | null | undefined): string {
  return openHours?.mode === 'SERVICES' ? SALES_PACE_SERVICE_ASSUMPTION : SALES_PACE_ASSUMPTION
}

/**
 * Elapsed caption suffix for the pace card (#495): services mode names the
 * open-hours caption; fallback/legacy names the trading-day start.
 */
export function salesPaceElapsedCaption(input: {
  openHours: SalesPaceOpenHours | null | undefined
  elapsedFraction: number
  nowClock: string
  tradingDayStart: string
}): string {
  const percent = Math.round(clampFraction(input.elapsedFraction) * 100)
  const clock = input.nowClock || '—'
  if (input.openHours?.mode === 'SERVICES' && input.openHours.caption) {
    return `${percent}% ELAPSED AS OF ${clock} (SERVICES ${input.openHours.caption})`
  }
  return `${percent}% ELAPSED AS OF ${clock} (${input.tradingDayStart} START)`
}

/**
 * Elapsed fraction of the venue-local trading day for an instant. The trading
 * day runs 24 h from `start` (default 06:00); 06:00 is 0 and 05:59 the next
 * morning is 1439/1440. Injectable `now` keeps this deterministic in tests.
 */
export function tradingDayElapsedFraction(
  now: Date | number,
  timezone: string,
  start: string = DEFAULT_SWIFTPOS_TRADING_DAY_START,
): number {
  const date = now instanceof Date ? now : new Date(now)
  if (Number.isNaN(date.getTime())) return 0
  const startMinutes = swiftPosTimeToMinutes(resolveSwiftPosTradingDayStart(start)) ?? 6 * 60
  const minutes = venueLocalClock(date, timezone).minutes
  const elapsed = (((minutes - startMinutes) % 1440) + 1440) % 1440
  return Math.min(1, Math.max(0, elapsed / 1440))
}

/**
 * Pace actual gross sales against budgeted REVENUE paced linearly across the
 * trading day. `expectedToDate = budget × elapsedFraction`.
 * - No budget day (`null`) → NO_BUDGET.
 * - A real zero budget → ZERO_BUDGET (variance is the actual, no percentages).
 * - Otherwise AHEAD / ON_TRACK / BEHIND by the ±5% band around expected.
 * - At elapsed 0 there is no percentage; any actual > 0 is AHEAD.
 */
export function computeSalesPace(input: SalesPaceInput): SalesPaceResult {
  const actual = round2(safeNumber(input.actualGross))
  const elapsedFraction = clampFraction(input.elapsedFraction)
  const budgetRaw = input.budgetAmount
  if (budgetRaw === null || budgetRaw === undefined || !Number.isFinite(budgetRaw)) {
    return {
      status: 'NO_BUDGET',
      actual,
      budget: null,
      elapsedFraction,
      expectedToDate: null,
      variance: null,
      variancePercent: null,
      budgetAchievedPercent: null,
      remaining: null,
    }
  }
  const budget = round2(budgetRaw)
  if (budget === 0) {
    return {
      status: 'ZERO_BUDGET',
      actual,
      budget: 0,
      elapsedFraction,
      expectedToDate: 0,
      variance: round2(actual),
      variancePercent: null,
      budgetAchievedPercent: null,
      remaining: round2(-actual),
    }
  }
  const expectedToDate = round2(budget * elapsedFraction)
  const variance = round2(actual - expectedToDate)
  const variancePercent =
    expectedToDate > 0 ? round2((variance / expectedToDate) * 100) : null
  const status: SalesPaceStatus =
    variancePercent === null
      ? variance > 0
        ? 'AHEAD'
        : 'ON_TRACK'
      : variancePercent > SALES_PACE_ON_TRACK_BAND_PCT
        ? 'AHEAD'
        : variancePercent < -SALES_PACE_ON_TRACK_BAND_PCT
          ? 'BEHIND'
          : 'ON_TRACK'
  return {
    status,
    actual,
    budget,
    elapsedFraction,
    expectedToDate,
    variance,
    variancePercent,
    budgetAchievedPercent: round2((actual / budget) * 100),
    remaining: round2(budget - actual),
  }
}

/**
 * Full-budget achievement (#442): actual gross against a complete budget
 * (today's day budget or month-to-date). Same NO_BUDGET / ZERO_BUDGET rules as
 * `computeSalesPace`:
 * - No budget (`null`/non-finite) → NO_BUDGET.
 * - A real zero budget → ZERO_BUDGET (variance is the actual, no percentages).
 * - Otherwise variance = actual − budget with no pace extrapolation;
 *   ABOVE / ON_TARGET / BELOW by the variance sign.
 */
export function computeBudgetAchievement(input: BudgetAchievementInput): BudgetAchievementResult {
  const actual = round2(safeNumber(input.actualGross))
  const budgetRaw = input.budgetAmount
  if (budgetRaw === null || budgetRaw === undefined || !Number.isFinite(budgetRaw)) {
    return {
      status: 'NO_BUDGET',
      actual,
      budget: null,
      variance: null,
      variancePercent: null,
      achievedPercent: null,
      remaining: null,
    }
  }
  const budget = round2(budgetRaw)
  if (budget === 0) {
    return {
      status: 'ZERO_BUDGET',
      actual,
      budget: 0,
      variance: actual,
      variancePercent: null,
      achievedPercent: null,
      remaining: round2(-actual),
    }
  }
  const variance = round2(actual - budget)
  const status: BudgetAchievementStatus =
    variance > 0 ? 'ABOVE' : variance < 0 ? 'BELOW' : 'ON_TARGET'
  return {
    status,
    actual,
    budget,
    variance,
    variancePercent: round2((variance / budget) * 100),
    achievedPercent: round2((actual / budget) * 100),
    remaining: round2(budget - actual),
  }
}

/**
 * Whole-month budget figures for the MONTH TO DATE block (#624): compares
 * month-to-date actual sales against the whole-month target (BudgetPeriod
 * totalBudget) and flags when the sum of the month's daily REVENUE allocations
 * differs from it. Returns null for legacy payloads without whole-month data.
 */
export function computeWholeMonthBudget(
  monthToDate:
    | Pick<SalesPaceMonthToDate, 'monthTarget' | 'monthAllocated' | 'actualGross' | 'salesOk'>
    | null
    | undefined,
): SalesPaceWholeMonthBudget | null {
  if (!monthToDate) return null
  const targetRaw = monthToDate.monthTarget
  const allocatedRaw = monthToDate.monthAllocated
  const target =
    typeof targetRaw === 'number' && Number.isFinite(targetRaw) ? round2(targetRaw) : null
  const allocated =
    typeof allocatedRaw === 'number' && Number.isFinite(allocatedRaw)
      ? round2(allocatedRaw)
      : null
  if (target === null && allocated === null) return null
  const actual =
    monthToDate.salesOk &&
    typeof monthToDate.actualGross === 'number' &&
    Number.isFinite(monthToDate.actualGross)
      ? round2(monthToDate.actualGross)
      : null
  const achievement =
    target !== null && actual !== null
      ? computeBudgetAchievement({ actualGross: actual, budgetAmount: target })
      : null
  return {
    target,
    allocated,
    allocatedDiffers: target !== null && allocated !== null && target !== allocated,
    achievement,
    achievedPercent: achievement?.achievedPercent ?? null,
    remaining: achievement?.remaining ?? null,
  }
}

const MONTH_LABELS = [
  'JAN',
  'FEB',
  'MAR',
  'APR',
  'MAY',
  'JUN',
  'JUL',
  'AUG',
  'SEP',
  'OCT',
  'NOV',
  'DEC',
] as const

function monthDayLabel(dateKey: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey)
  if (!match) return null
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  return `${day} ${MONTH_LABELS[month - 1]}`
}

/** Range caption for month-to-date: `1 DEC – 15 DEC`. Falls back to the raw keys. */
export function monthToDateCaption(fromKey: string, toKey: string): string {
  const from = monthDayLabel(fromKey)
  const to = monthDayLabel(toKey)
  if (!from || !to) return `${fromKey} – ${toKey}`
  return `${from} – ${to}`
}

export interface SalesHourlyBucket {
  hour: number
  /** Two-digit hour label (`00`..`23`). */
  label: string
  gross: number
  net: number
  receipts: number
  qty: number
  isCurrent: boolean
  /** Hour is after the venue-local current hour (`currentHour !== null`); never charted (#496). */
  isFuture: boolean
}

export interface SalesFutureHour {
  hour: number
  label: string
  gross: number
  receipts: number
}

export interface SalesFutureHourSummary {
  /** Non-zero future buckets in chronological order. */
  hours: SalesFutureHour[]
  gross: number
  receipts: number
}

/**
 * Parse an hour the vendor might key as `6`, `06`, `06:00` or `6:00` (and
 * tolerate a range label like `06:00-07:00`). Returns 0-23 or null.
 */
export function parseHourBucket(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const text = String(value).trim()
  if (!text) return null
  const match = /^(\d{1,2})(?::\d{2})?(?:\s*[-–]\s*\d{1,2}(?::\d{2})?)?$/.exec(text)
  if (!match) return null
  const hour = Number(match[1])
  return Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : null
}

/**
 * Fill a deterministic 24-hour series (00..23) from `groupBy=hour` rows.
 * Rows whose key/label is not an hour are dropped; duplicate hours are summed.
 * `currentHour` (0-23) marks exactly one bucket as current and flags every
 * later hour as `isFuture`; a null/absent `currentHour` flags none.
 */
export function buildHourlySalesSeries(
  rows: readonly Pick<SwiftPosGroupedSalesRow, 'key' | 'label' | 'gross' | 'net' | 'receipts' | 'qty'>[],
  options: { currentHour?: number | null } = {},
): SalesHourlyBucket[] {
  const currentRaw = options.currentHour
  const currentHour =
    typeof currentRaw === 'number' && Number.isInteger(currentRaw) && currentRaw >= 0 && currentRaw <= 23
      ? currentRaw
      : null
  const totals = Array.from({ length: 24 }, () => ({ gross: 0, net: 0, receipts: 0, qty: 0 }))
  for (const row of rows) {
    const hour = parseHourBucket(row.key) ?? parseHourBucket(row.label)
    if (hour === null) continue
    const bucket = totals[hour]
    bucket.gross += safeNumber(row.gross)
    bucket.net += safeNumber(row.net)
    bucket.receipts += safeNumber(row.receipts)
    bucket.qty += safeNumber(row.qty)
  }
  return totals.map((bucket, hour) => ({
    hour,
    label: String(hour).padStart(2, '0'),
    gross: round2(bucket.gross),
    net: round2(bucket.net),
    receipts: round2(bucket.receipts),
    qty: round2(bucket.qty),
    isCurrent: currentHour !== null && hour === currentHour,
    isFuture: currentHour !== null && hour > currentHour,
  }))
}

/**
 * Collect non-zero future-hour buckets (#496). The vendor buckets by sold time
 * while its range filter is receipt time, so date-only `from`/`to` bounds can
 * return sales for hours after the venue clock (e.g. yesterday's tabs receipted
 * today). Those amounts are inside `totals.gross`; the widget surfaces them in
 * a note instead of charting them or dropping them silently.
 */
export function summariseFutureHours(series: readonly SalesHourlyBucket[]): SalesFutureHourSummary {
  const hours = series
    .filter((bucket) => bucket.isFuture && (bucket.gross !== 0 || bucket.receipts !== 0))
    .map((bucket) => ({
      hour: bucket.hour,
      label: bucket.label,
      gross: bucket.gross,
      receipts: bucket.receipts,
    }))
  return {
    hours,
    gross: round2(hours.reduce((sum, bucket) => sum + bucket.gross, 0)),
    receipts: round2(hours.reduce((sum, bucket) => sum + bucket.receipts, 0)),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function text(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function num(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : 0
}

function numOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'string' && value.trim() === '') return null
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : null
}

function normaliseHourlyRows(raw: unknown): SwiftPosGroupedSalesRow[] {
  if (!Array.isArray(raw)) return []
  const rows: SwiftPosGroupedSalesRow[] = []
  for (const entry of raw) {
    if (!isRecord(entry)) continue
    const key = text(entry.key)
    if (!key) continue
    rows.push({
      key,
      label: text(entry.label),
      gross: num(entry.gross),
      net: num(entry.net),
      gst: num(entry.gst),
      receipts: num(entry.receipts),
      qty: num(entry.qty),
      avg: numOrNull(entry.avg),
    })
  }
  return rows
}

function parseMonthToDate(raw: unknown): SalesPaceMonthToDate | null {
  if (!isRecord(raw)) return null
  const from = text(raw.from)
  const to = text(raw.to)
  if (!isTradingDayKey(from) || !isTradingDayKey(to)) return null
  const monthEnd = text(raw.monthEnd)
  const budgetAmount = numOrNull(raw.budgetAmount)
  const monthTarget = numOrNull(raw.monthTarget)
  const monthAllocated = numOrNull(raw.monthAllocated)
  const actualGross = numOrNull(raw.actualGross)
  return {
    from,
    to,
    monthEnd: isTradingDayKey(monthEnd) ? monthEnd : null,
    budgetAmount: budgetAmount === null ? null : round2(budgetAmount),
    monthTarget: monthTarget === null ? null : round2(monthTarget),
    monthAllocated: monthAllocated === null ? null : round2(monthAllocated),
    actualGross: actualGross === null ? null : round2(actualGross),
    salesOk: raw.salesOk === true,
    ...(raw.salesPartial === true ? { salesPartial: true } : {}),
  }
}

const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/

function parseServiceWindows(raw: unknown): ServiceWindow[] {
  if (!Array.isArray(raw)) return []
  const windows: ServiceWindow[] = []
  for (const entry of raw) {
    if (!isRecord(entry)) continue
    const startMins = numOrNull(entry.startMins)
    const endMins = numOrNull(entry.endMins)
    if (startMins === null || endMins === null) continue
    if (startMins < 0 || endMins <= startMins || endMins > 1440) continue
    const names = Array.isArray(entry.names)
      ? entry.names.filter((name): name is string => typeof name === 'string' && name.trim().length > 0)
      : []
    windows.push({ startMins: Math.round(startMins), endMins: Math.round(endMins), names })
  }
  return windows.sort((a, b) => a.startMins - b.startMins || a.endMins - b.endMins)
}

function parseOpenHours(raw: unknown): SalesPaceOpenHours | null {
  if (!isRecord(raw)) return null
  const modeText = text(raw.mode).toUpperCase()
  const mode: SalesPaceOpenHoursMode | null =
    modeText === 'SERVICES' || modeText === 'CLOSED' || modeText === 'FALLBACK' ? modeText : null
  if (!mode) return null
  const firstOpen = text(raw.firstOpen)
  const lastClose = text(raw.lastClose)
  return {
    mode,
    configured: raw.configured === true,
    closed: raw.closed === true,
    windows: mode === 'SERVICES' ? parseServiceWindows(raw.windows) : [],
    totalMinutes: Math.max(0, Math.round(num(raw.totalMinutes))),
    elapsedOpenMinutes: Math.max(0, Math.round(num(raw.elapsedOpenMinutes))),
    firstOpen: HHMM_RE.test(firstOpen) ? firstOpen : null,
    lastClose: HHMM_RE.test(lastClose) ? lastClose : null,
    caption: text(raw.caption),
  }
}

/** Tolerantly parse the additive `pace` payload; null when absent/malformed. */
export function parseSalesPacePayload(raw: unknown): SalesPacePayload | null {
  if (!isRecord(raw)) return null
  const currentRaw = raw.currentHour
  const currentHour =
    typeof currentRaw === 'number' && Number.isInteger(currentRaw) && currentRaw >= 0 && currentRaw <= 23
      ? currentRaw
      : null
  const budgetRaw = raw.budget
  let budget: SalesPaceBudget | null = null
  if (isRecord(budgetRaw) && typeof budgetRaw.amount === 'number' && Number.isFinite(budgetRaw.amount)) {
    budget = {
      date: text(budgetRaw.date),
      amount: round2(budgetRaw.amount),
    }
  }
  const elapsed = clampFraction(num(raw.elapsedFraction))
  return {
    hourly: normaliseHourlyRows(raw.hourly),
    hourTruncated: raw.hourTruncated === true,
    hourPartial: raw.hourPartial === true,
    hourOk: raw.hourOk === true,
    locationPartial: raw.locationPartial === true,
    currentHour,
    nowClock: text(raw.nowClock),
    elapsedFraction: elapsed,
    tradingDayStart: text(raw.tradingDayStart) || DEFAULT_SWIFTPOS_TRADING_DAY_START,
    openHours: parseOpenHours(raw.openHours),
    budgetAccess: raw.budgetAccess === true,
    budget,
    monthToDate: parseMonthToDate(raw.monthToDate),
  }
}
