// Serving-option pricing (#666 Phase 1): a serve can carry its own POS code
// and GST-inclusive price, plus optional weekly time-based price periods
// (happy-hour schedule). Null price falls back to the product's MenuItem.price.
//
// Pure and Prisma-free so the serves route, the editor and the reference table
// share one definition. The caller supplies the venue-local day-of-week +
// "HH:mm" — no helper here reads a clock.

import { DAY_LABELS, END_OF_DAY, isValidHHmm } from './checklist-activation'
import { validateWindowRow } from './menu-availability'

/** Monday-first day selector order (0 = Sunday .. 6 = Saturday). */
export const PRICE_PERIOD_DAYS = [1, 2, 3, 4, 5, 6, 0].map((value) => ({
  value,
  label: DAY_LABELS[value],
}))

export interface ServePricePeriodLike {
  label?: string | null
  price: number
  dayOfWeek: number
  fromTime: string
  toTime?: string | null
  sortOrder?: number
}

/** A validated, sorted price period ready to be written. */
export interface CleanServePricePeriod {
  label: string | null
  price: number
  dayOfWeek: number
  fromTime: string
  toTime: string | null
  sortOrder: number
}

export interface ServePricePeriodsValidation {
  ok: boolean
  periods: CleanServePricePeriod[]
  error?: string
}

function isValidPrice(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

/**
 * Parse a nullable serve price: absent/blank = null; a finite number >= 0 =
 * number; anything else = undefined (invalid — the route turns this into 400).
 */
export function parseServePrice(raw: unknown): number | null | undefined {
  if (raw === null || raw === undefined || raw === '') return null
  if (typeof raw !== 'number' && typeof raw !== 'string') return undefined
  const n = typeof raw === 'number' ? raw : Number(raw.trim())
  if (!Number.isFinite(n) || n < 0) return undefined
  return n
}

/**
 * Validate + normalise + sort a serve's `pricePeriods` payload. Omitted/null
 * means no periods; a non-list, invalid time/day, negative price, bad time
 * order or duplicate (dayOfWeek, fromTime) returns `ok: false` with an
 * UPPERCASE message. Same weekly-window rules as MenuServingWindow.
 */
export function cleanServePricePeriods(raw: unknown): ServePricePeriodsValidation {
  if (raw === undefined || raw === null) return { ok: true, periods: [] }
  if (!Array.isArray(raw)) {
    return { ok: false, periods: [], error: 'PRICE PERIODS MUST BE A LIST' }
  }

  const rows: Omit<CleanServePricePeriod, 'sortOrder'>[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    const window = validateWindowRow(item, 'PRICE PERIOD')
    if (!window.ok || !window.row) {
      return { ok: false, periods: [], error: window.error ?? 'INVALID PRICE PERIOD ROW' }
    }
    const row = item as { label?: unknown; price?: unknown }
    if (!isValidPrice(row.price)) {
      return { ok: false, periods: [], error: 'PRICE PERIOD PRICE MUST BE A FINITE NUMBER ZERO OR MORE' }
    }
    const key = `${window.row.dayOfWeek}:${window.row.fromTime}`
    if (seen.has(key)) {
      return { ok: false, periods: [], error: 'DUPLICATE PRICE PERIOD' }
    }
    seen.add(key)
    rows.push({
      label:
        typeof row.label === 'string' && row.label.trim()
          ? row.label.trim().toUpperCase()
          : null,
      price: row.price,
      dayOfWeek: window.row.dayOfWeek,
      fromTime: window.row.fromTime,
      toTime: window.row.toTime,
    })
  }

  rows.sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.fromTime.localeCompare(b.fromTime))
  return {
    ok: true,
    periods: rows.map((row, i) => ({ ...row, sortOrder: i })),
  }
}

export type ServePriceSource = 'PERIOD' | 'SERVE' | 'PRODUCT'

export interface EffectiveServePriceInput {
  price?: number | null
  label?: string | null
  productPrice?: number | null
  menuItem?: { price?: number | null } | null
}

export interface EffectiveServePrice {
  price: number | null
  source: ServePriceSource
  label: string | null
}

/**
 * The price a serve should show at a venue-local day-of-week + "HH:mm".
 * Precedence: a matching PERIOD (inclusive start/end; null toTime = 23:59)
 * beats the serve's own price, which beats the product price. Overlapping
 * periods resolve deterministically to the latest fromTime. Never reads a
 * clock — the caller passes venue-local values.
 */
export function effectiveServePrice(
  serve: EffectiveServePriceInput,
  periods: readonly ServePricePeriodLike[] | null | undefined,
  dayOfWeek: number,
  timeHHmm: string,
): EffectiveServePrice {
  if (isValidHHmm(timeHHmm)) {
    let match: ServePricePeriodLike | null = null
    for (const period of periods ?? []) {
      if (!Number.isInteger(dayOfWeek) || dayOfWeek < 0 || dayOfWeek > 6) break
      if (period.dayOfWeek !== dayOfWeek) continue
      if (!isValidHHmm(period.fromTime)) continue
      if (period.toTime != null && period.toTime !== '' && !isValidHHmm(period.toTime)) continue
      const end = period.toTime || END_OF_DAY
      if (timeHHmm < period.fromTime || timeHHmm > end) continue
      if (!isValidPrice(period.price)) continue
      if (!match || period.fromTime > match.fromTime) match = period
    }
    if (match) {
      return { price: match.price, source: 'PERIOD', label: match.label?.trim() || null }
    }
  }

  if (isValidPrice(serve.price)) {
    return { price: serve.price, source: 'SERVE', label: serve.label?.trim() || null }
  }

  const productPrice = serve.productPrice ?? serve.menuItem?.price ?? null
  return {
    price: isValidPrice(productPrice) ? productPrice : null,
    source: 'PRODUCT',
    label: null,
  }
}

function formatPrice(value: number): string {
  return `$${value.toFixed(2)}`
}

/** "HAPPY HOUR MON 16:00–18:00 $10.00" — one period for reference/display. */
export function formatServePricePeriod(period: ServePricePeriodLike): string {
  const bits: string[] = []
  if (period.label?.trim()) bits.push(period.label.trim().toUpperCase())
  const day = DAY_LABELS[period.dayOfWeek] ?? '?'
  bits.push(`${day} ${period.fromTime}–${period.toTime || END_OF_DAY}`)
  bits.push(formatPrice(period.price))
  return bits.join(' ')
}

/**
 * Reference-table price suffix for one serve: its own price (when set) plus
 * any price periods, e.g. "$12.50 · HAPPY HOUR MON 16:00–18:00 $10.00". Null
 * when the serve has neither (existing SERVE column output is unchanged).
 */
export function describeServePrice(serve: {
  price?: number | null
  pricePeriods?: readonly ServePricePeriodLike[] | null
}): string | null {
  const parts: string[] = []
  if (isValidPrice(serve.price)) parts.push(formatPrice(serve.price))
  const periods = [...(serve.pricePeriods ?? [])].sort(
    (a, b) => a.dayOfWeek - b.dayOfWeek || a.fromTime.localeCompare(b.fromTime),
  )
  for (const period of periods) {
    if (!isValidPrice(period.price)) continue
    parts.push(formatServePricePeriod(period))
  }
  return parts.length ? parts.join(' · ') : null
}
