// Pure ordering/delivery terms helpers for suppliers (#656). Prisma-free and
// client-safe: shared by the supplier API/UI, purchase-order pre-warnings, the
// worker deliveries screen and the supplier-list PDF.

import { round2 } from '@/lib/purchasing-api'

/** Stored weekday indexes (0=Sun..6=Sat), matching `Task.scheduleDays`. */
export const SUPPLIER_WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] as const

export type SupplierWeekday = 0 | 1 | 2 | 3 | 4 | 5 | 6

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string }

export interface SupplierTermsLike {
  deliveryDays?: readonly number[] | null
  orderingDays?: readonly number[] | null
  minimumDeliverySpend?: number | null
  minimumOrderQty?: number | null
  freightCharge?: number | null
  freightFreeThreshold?: number | null
}

export interface PurchaseOrderDraftTotals {
  /** Draft subtotal EX GST. */
  subtotal: number
  /** Sum of draft line quantities (mixed units, so the check is approximate). */
  qty: number
}

/** Display order for weekday toggles and labels: Mon -> Sun. */
export function orderedWeekdaysMonFirst(): SupplierWeekday[] {
  return [1, 2, 3, 4, 5, 6, 0]
}

export function weekdayLabel(day: number): string {
  return SUPPLIER_WEEKDAYS[day] ?? '?'
}

/**
 * Validate a stored weekday list. Accepts only an array of whole numbers 0-6
 * (Sun-Sat), deduped and sorted ascending. Never returns null — callers turn a
 * cleared field into `[]` before calling.
 */
export function parseWeekdays(value: unknown, label = 'DAYS'): ParseResult<number[]> {
  if (!Array.isArray(value)) {
    return { ok: false, error: `${label} MUST BE A LIST OF WEEKDAYS (0-6)` }
  }
  const days = new Set<number>()
  for (const raw of value) {
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > 6) {
      return { ok: false, error: `${label} MUST ONLY CONTAIN WHOLE NUMBERS 0-6 (SUN-SAT)` }
    }
    days.add(raw)
  }
  return { ok: true, value: [...days].sort((a, b) => a - b) }
}

function parseOptionalNonNegative(
  value: unknown,
  label: string,
  roundMoney: boolean,
): ParseResult<number | null> {
  if (value === null || value === undefined) return { ok: true, value: null }
  let n: number
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed === '') return { ok: true, value: null }
    if (!/^[+-]?(\d+(\.\d+)?|\.\d+)$/.test(trimmed)) {
      return { ok: false, error: `${label} MUST BE A NUMBER` }
    }
    n = Number(trimmed)
  } else if (typeof value === 'number') {
    n = value
  } else {
    return { ok: false, error: `${label} MUST BE A NUMBER` }
  }
  if (!Number.isFinite(n)) return { ok: false, error: `${label} MUST BE A NUMBER` }
  if (n < 0) return { ok: false, error: `${label} CANNOT BE NEGATIVE` }
  return { ok: true, value: roundMoney ? round2(n) : n }
}

/**
 * Blank / null / undefined -> null. Otherwise a finite number (or numeric
 * string) >= 0, rounded to 2 decimal places. Rejects negatives, junk strings
 * and Infinity/NaN (deliberately stricter than `toFiniteNumber`).
 */
export function parseOptionalMoney(value: unknown, label = 'AMOUNT'): ParseResult<number | null> {
  return parseOptionalNonNegative(value, label, true)
}

/** Like `parseOptionalMoney`, but without rounding (fractional units allowed). */
export function parseOptionalQty(value: unknown, label = 'QUANTITY'): ParseResult<number | null> {
  return parseOptionalNonNegative(value, label, false)
}

/** Mon-first day labels, e.g. `[1, 4]` -> `MON, THU`. Empty -> `NOT SET`. */
export function describeWeekdays(days: readonly number[] | null | undefined): string {
  if (!days || days.length === 0) return 'NOT SET'
  const set = new Set(days)
  const labels = orderedWeekdaysMonFirst()
    .filter((day) => set.has(day))
    .map(weekdayLabel)
  return labels.length ? labels.join(', ') : 'NOT SET'
}

export function formatSupplierMoney(value: number): string {
  return `$${round2(value).toFixed(2)}`
}

export function formatSupplierQty(value: number): string {
  return String(round2(value))
}

const money = formatSupplierMoney
const qty = formatSupplierQty

/** Freight description for one supplier, or null when neither value is set. */
export function describeFreightTerms(
  supplier: Pick<SupplierTermsLike, 'freightCharge' | 'freightFreeThreshold'>,
): string | null {
  const charge = supplier.freightCharge
  const threshold = supplier.freightFreeThreshold
  if (charge != null && threshold != null) {
    return `FREIGHT ${money(charge)} · FREE OVER ${money(threshold)}`
  }
  if (charge != null) return `FREIGHT ${money(charge)}`
  if (threshold != null) return `FREE OVER ${money(threshold)}`
  return null
}

/** At-a-glance terms lines for a supplier. Unset terms are omitted. */
export function describeSupplierTerms(supplier: SupplierTermsLike): string[] {
  const lines: string[] = []
  if (supplier.deliveryDays && supplier.deliveryDays.length > 0) {
    lines.push(`DELIVERS: ${describeWeekdays(supplier.deliveryDays)}`)
  }
  if (supplier.orderingDays && supplier.orderingDays.length > 0) {
    lines.push(`ORDERS: ${describeWeekdays(supplier.orderingDays)}`)
  }
  if (supplier.minimumDeliverySpend != null) {
    lines.push(`MIN SPEND: ${money(supplier.minimumDeliverySpend)}`)
  }
  if (supplier.minimumOrderQty != null) {
    lines.push(`MIN QTY: ${qty(supplier.minimumOrderQty)}`)
  }
  const freight = describeFreightTerms(supplier)
  if (freight) lines.push(freight)
  return lines
}

/**
 * Non-blocking warnings/info for a draft purchase order (#656). Callers must
 * never block SAVE PO or auto-add freight — these lines only explain the
 * supplier's terms. Money comparisons use the subtotal EX GST; minimum order
 * qty compares against the sum of draft line quantities (mixed units make it
 * approximate).
 */
export function purchaseOrderTermWarnings(
  supplier: SupplierTermsLike,
  draft: PurchaseOrderDraftTotals,
): string[] {
  const lines: string[] = []
  const subtotal = Number.isFinite(draft.subtotal) ? Math.max(0, draft.subtotal) : 0
  const totalQty = Number.isFinite(draft.qty) ? Math.max(0, draft.qty) : 0

  if (supplier.minimumDeliverySpend != null && subtotal < supplier.minimumDeliverySpend) {
    const short = supplier.minimumDeliverySpend - subtotal
    lines.push(
      `BELOW MIN DELIVERY SPEND — ${money(short)} MORE (MIN ${money(supplier.minimumDeliverySpend)})`,
    )
  }
  if (supplier.minimumOrderQty != null && totalQty < supplier.minimumOrderQty) {
    const short = supplier.minimumOrderQty - totalQty
    lines.push(`BELOW MIN ORDER QTY — ${qty(short)} MORE (MIN ${qty(supplier.minimumOrderQty)})`)
  }

  const charge = supplier.freightCharge
  const threshold = supplier.freightFreeThreshold
  if (charge != null && threshold != null) {
    if (subtotal >= threshold) {
      lines.push(`FREE FREIGHT (OVER ${money(threshold)})`)
    } else {
      lines.push(
        `FREIGHT ${money(charge)} — ${money(threshold - subtotal)} MORE FOR FREE FREIGHT (OVER ${money(threshold)})`,
      )
    }
  } else if (threshold != null) {
    if (subtotal >= threshold) {
      lines.push(`FREE FREIGHT (OVER ${money(threshold)})`)
    } else {
      lines.push(`${money(threshold - subtotal)} MORE FOR FREE FREIGHT (OVER ${money(threshold)})`)
    }
  } else if (charge != null) {
    lines.push(`FREIGHT ${money(charge)}`)
  }

  const dayBits: string[] = []
  if (supplier.deliveryDays && supplier.deliveryDays.length > 0) {
    dayBits.push(`DELIVERS ${describeWeekdays(supplier.deliveryDays)}`)
  }
  if (supplier.orderingDays && supplier.orderingDays.length > 0) {
    dayBits.push(`ORDER BY ${describeWeekdays(supplier.orderingDays)}`)
  }
  if (dayBits.length > 0) lines.push(dayBits.join(' · '))

  return lines
}
