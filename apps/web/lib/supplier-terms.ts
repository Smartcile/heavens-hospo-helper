// Pure ordering/delivery terms helpers for suppliers (#656). Prisma-free and
// client-safe: shared by the supplier API/UI, purchase-order pre-warnings, the
// worker deliveries screen and the supplier-list PDF.

import { isValidHHmm } from '@/lib/checklist-activation'
import { round2 } from '@/lib/purchasing-api'

/** Stored weekday indexes (0=Sun..6=Sat), matching `Task.scheduleDays`. */
export const SUPPLIER_WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] as const

export type SupplierWeekday = 0 | 1 | 2 | 3 | 4 | 5 | 6

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string }

/** Stored delivery methods (#677) — matches the Prisma `SupplierDeliveryMethod` enum. */
export const SUPPLIER_DELIVERY_METHODS = ['SELF_DELIVERY', 'COURIER', 'OTHER'] as const

export type SupplierDeliveryMethod = (typeof SUPPLIER_DELIVERY_METHODS)[number]

export const SUPPLIER_DELIVERY_METHOD_LABELS: Record<SupplierDeliveryMethod, string> = {
  SELF_DELIVERY: 'SELF DELIVERY',
  COURIER: 'COURIER',
  OTHER: 'OTHER',
}

/** Stored ordering methods (#677) — matches the Prisma `SupplierOrderingMethod` enum. */
export const SUPPLIER_ORDERING_METHODS = [
  'HOSPO_APP',
  'OTHER_APP',
  'EMAIL',
  'TEXT',
  'PORTAL',
  'PHONE',
] as const

export type SupplierOrderingMethod = (typeof SUPPLIER_ORDERING_METHODS)[number]

export const SUPPLIER_ORDERING_METHOD_LABELS: Record<SupplierOrderingMethod, string> = {
  HOSPO_APP: 'HOSPO APP',
  OTHER_APP: 'OTHER APP',
  EMAIL: 'EMAIL',
  TEXT: 'TEXT',
  PORTAL: 'PORTAL',
  PHONE: 'PHONE',
}

export interface SupplierTermsLike {
  deliveryDays?: readonly number[] | null
  orderingDays?: readonly number[] | null
  minimumDeliverySpend?: number | null
  minimumOrderQty?: number | null
  freightCharge?: number | null
  freightFreeThreshold?: number | null
  leadTimeDays?: number | null
  deliveryWindowFrom?: string | null
  deliveryWindowTo?: string | null
  deliveryMethod?: SupplierDeliveryMethod | null
  orderCutoffDay?: number | null
  orderCutoffTime?: string | null
  orderingMethods?: readonly SupplierOrderingMethod[] | null
  orderingUrl?: string | null
  orderingNotes?: string | null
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

/** Blank / null / undefined -> null; otherwise a whole number of days >= 0 (0 = same day). */
export function parseOptionalLeadTimeDays(
  value: unknown,
  label = 'LEAD TIME',
): ParseResult<number | null> {
  if (value === null || value === undefined) return { ok: true, value: null }
  let n: number
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed === '') return { ok: true, value: null }
    if (!/^\d+$/.test(trimmed)) {
      return { ok: false, error: `${label} MUST BE A WHOLE NUMBER OF DAYS (0 OR MORE)` }
    }
    n = Number(trimmed)
  } else if (typeof value === 'number') {
    n = value
  } else {
    return { ok: false, error: `${label} MUST BE A WHOLE NUMBER OF DAYS (0 OR MORE)` }
  }
  if (!Number.isSafeInteger(n) || n < 0) {
    return { ok: false, error: `${label} MUST BE A WHOLE NUMBER OF DAYS (0 OR MORE)` }
  }
  return { ok: true, value: n }
}

/** Blank / null / undefined -> null; otherwise a weekday 0-6 (0 = Sun .. 6 = Sat). */
export function parseOptionalCutoffDay(
  value: unknown,
  label = 'ORDER CUT-OFF DAY',
): ParseResult<number | null> {
  if (value === null || value === undefined) return { ok: true, value: null }
  let n: number
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed === '') return { ok: true, value: null }
    if (!/^\d+$/.test(trimmed)) {
      return { ok: false, error: `${label} MUST BE A WEEKDAY 0-6 (SUN-SAT)` }
    }
    n = Number(trimmed)
  } else if (typeof value === 'number') {
    n = value
  } else {
    return { ok: false, error: `${label} MUST BE A WEEKDAY 0-6 (SUN-SAT)` }
  }
  if (!Number.isInteger(n) || n < 0 || n > 6) {
    return { ok: false, error: `${label} MUST BE A WEEKDAY 0-6 (SUN-SAT)` }
  }
  return { ok: true, value: n }
}

/** Blank / null / undefined -> null; otherwise a zero-padded 24h "HH:mm" string. */
export function parseOptionalTimeHHmm(
  value: unknown,
  label = 'TIME',
): ParseResult<string | null> {
  if (value === null || value === undefined) return { ok: true, value: null }
  if (typeof value !== 'string') {
    return { ok: false, error: `${label} MUST BE A VALID TIME (HH:MM)` }
  }
  const trimmed = value.trim()
  if (trimmed === '') return { ok: true, value: null }
  if (!isValidHHmm(trimmed)) {
    return { ok: false, error: `${label} MUST BE A VALID TIME (HH:MM)` }
  }
  return { ok: true, value: trimmed }
}

function isDeliveryMethod(value: string): value is SupplierDeliveryMethod {
  return (SUPPLIER_DELIVERY_METHODS as readonly string[]).includes(value)
}

/** Blank / null / undefined -> null; otherwise one of the stored delivery methods. */
export function parseDeliveryMethod(
  value: unknown,
  label = 'DELIVERY METHOD',
): ParseResult<SupplierDeliveryMethod | null> {
  if (value === null || value === undefined) return { ok: true, value: null }
  if (typeof value !== 'string') {
    return { ok: false, error: `${label} MUST BE SELF_DELIVERY, COURIER OR OTHER` }
  }
  const trimmed = value.trim()
  if (trimmed === '') return { ok: true, value: null }
  if (!isDeliveryMethod(trimmed)) {
    return { ok: false, error: `${label} MUST BE SELF_DELIVERY, COURIER OR OTHER` }
  }
  return { ok: true, value: trimmed }
}

function isOrderingMethod(value: string): value is SupplierOrderingMethod {
  return (SUPPLIER_ORDERING_METHODS as readonly string[]).includes(value)
}

/**
 * Validate a list of ordering methods. Deduped and returned in the canonical
 * declaration order. Callers turn a cleared field into `[]` before calling.
 */
export function parseOrderingMethods(
  value: unknown,
  label = 'ORDERING METHODS',
): ParseResult<SupplierOrderingMethod[]> {
  if (!Array.isArray(value)) {
    return { ok: false, error: `${label} MUST BE A LIST OF ORDERING METHODS` }
  }
  const chosen = new Set<SupplierOrderingMethod>()
  for (const raw of value) {
    const trimmed = typeof raw === 'string' ? raw.trim() : ''
    if (!isOrderingMethod(trimmed)) {
      return {
        ok: false,
        error: `${label} MUST ONLY CONTAIN ${SUPPLIER_ORDERING_METHODS.join(', ')}`,
      }
    }
    chosen.add(trimmed)
  }
  return {
    ok: true,
    value: SUPPLIER_ORDERING_METHODS.filter((method) => chosen.has(method)),
  }
}

/** Blank / null / undefined -> null; otherwise an http(s) URL (no credentials stored). */
export function parseOptionalHttpUrl(
  value: unknown,
  label = 'ORDERING LINK',
): ParseResult<string | null> {
  if (value === null || value === undefined) return { ok: true, value: null }
  if (typeof value !== 'string') {
    return { ok: false, error: `${label} MUST BE A VALID http(s) URL` }
  }
  const trimmed = value.trim()
  if (trimmed === '') return { ok: true, value: null }
  if (!/^https?:\/\/\S+$/i.test(trimmed)) {
    return { ok: false, error: `${label} MUST BE A VALID http(s) URL` }
  }
  return { ok: true, value: trimmed }
}

/**
 * Both-or-neither delivery window, with `to > from` (no overnight wrap — same
 * rule as menu serving windows). `HH:mm` is zero-padded, so compare as text.
 */
export function validateDeliveryWindow(
  from: string | null | undefined,
  to: string | null | undefined,
): ParseResult<{ from: string | null; to: string | null }> {
  const cleanFrom = typeof from === 'string' && from.trim() ? from.trim() : null
  const cleanTo = typeof to === 'string' && to.trim() ? to.trim() : null
  if (!cleanFrom && !cleanTo) return { ok: true, value: { from: null, to: null } }
  if (!cleanFrom || !cleanTo) {
    return { ok: false, error: 'DELIVERY WINDOW NEEDS BOTH A START AND AN END TIME' }
  }
  if (!isValidHHmm(cleanFrom) || !isValidHHmm(cleanTo)) {
    return { ok: false, error: 'DELIVERY WINDOW TIMES MUST BE VALID HH:MM' }
  }
  if (cleanTo <= cleanFrom) {
    return { ok: false, error: 'DELIVERY WINDOW END MUST BE AFTER THE START' }
  }
  return { ok: true, value: { from: cleanFrom, to: cleanTo } }
}

/** Both-or-neither order cut-off day (0-6) + "HH:mm" time. */
export function validateOrderCutoff(
  day: number | null | undefined,
  time: string | null | undefined,
): ParseResult<{ day: number | null; time: string | null }> {
  const cleanTime = typeof time === 'string' && time.trim() ? time.trim() : null
  if (day === null || day === undefined) {
    if (!cleanTime) return { ok: true, value: { day: null, time: null } }
    return { ok: false, error: 'ORDER CUT-OFF NEEDS BOTH A DAY AND A TIME' }
  }
  if (!cleanTime) {
    return { ok: false, error: 'ORDER CUT-OFF NEEDS BOTH A DAY AND A TIME' }
  }
  if (!Number.isInteger(day) || day < 0 || day > 6) {
    return { ok: false, error: 'ORDER CUT-OFF DAY MUST BE A WEEKDAY 0-6 (SUN-SAT)' }
  }
  if (!isValidHHmm(cleanTime)) {
    return { ok: false, error: 'ORDER CUT-OFF TIME MUST BE A VALID TIME (HH:MM)' }
  }
  return { ok: true, value: { day, time: cleanTime } }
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

/** `SAME DAY` / `1 DAY` / `2 DAYS`; null when unset or invalid. */
export function describeLeadTime(days: number | null | undefined): string | null {
  if (days == null || !Number.isInteger(days) || days < 0) return null
  if (days === 0) return 'SAME DAY'
  return days === 1 ? '1 DAY' : `${days} DAYS`
}

/** `06:00–12:00`; null unless both times are valid and set. */
export function describeDeliveryWindow(
  from: string | null | undefined,
  to: string | null | undefined,
): string | null {
  if (!from || !to || !isValidHHmm(from) || !isValidHHmm(to)) return null
  return `${from}\u2013${to}`
}

export function describeDeliveryMethod(
  method: SupplierDeliveryMethod | null | undefined,
): string | null {
  if (!method) return null
  return SUPPLIER_DELIVERY_METHOD_LABELS[method] ?? null
}

/** `TUE 15:00`; null unless both a valid weekday and time are set. */
export function describeOrderCutoff(
  day: number | null | undefined,
  time: string | null | undefined,
): string | null {
  if (day == null || !Number.isInteger(day) || day < 0 || day > 6) return null
  if (!time || !isValidHHmm(time)) return null
  return `${weekdayLabel(day)} ${time}`
}

/** `EMAIL, PORTAL` in canonical order; null when no valid methods are set. */
export function describeOrderingMethods(
  methods: readonly SupplierOrderingMethod[] | null | undefined,
): string | null {
  if (!methods || methods.length === 0) return null
  const labels = SUPPLIER_ORDERING_METHODS.filter((method) => methods.includes(method)).map(
    (method) => SUPPLIER_ORDERING_METHOD_LABELS[method],
  )
  return labels.length > 0 ? labels.join(', ') : null
}

/** At-a-glance terms lines for a supplier. Unset terms are omitted. */
export function describeSupplierTerms(supplier: SupplierTermsLike): string[] {
  const lines: string[] = []
  if (supplier.deliveryDays && supplier.deliveryDays.length > 0) {
    lines.push(`DELIVERS: ${describeWeekdays(supplier.deliveryDays)}`)
  }
  const deliveryWindow = describeDeliveryWindow(supplier.deliveryWindowFrom, supplier.deliveryWindowTo)
  if (deliveryWindow) lines.push(`DELIVERY WINDOW: ${deliveryWindow}`)
  const deliveryMethod = describeDeliveryMethod(supplier.deliveryMethod)
  if (deliveryMethod) lines.push(`DELIVERY METHOD: ${deliveryMethod}`)
  const leadTime = describeLeadTime(supplier.leadTimeDays)
  if (leadTime) lines.push(`LEAD TIME: ${leadTime}`)
  if (supplier.orderingDays && supplier.orderingDays.length > 0) {
    lines.push(`ORDERS: ${describeWeekdays(supplier.orderingDays)}`)
  }
  const cutoff = describeOrderCutoff(supplier.orderCutoffDay, supplier.orderCutoffTime)
  if (cutoff) lines.push(`ORDER CUT-OFF: ${cutoff}`)
  const orderingMethods = describeOrderingMethods(supplier.orderingMethods)
  if (orderingMethods) lines.push(`ORDER VIA: ${orderingMethods}`)
  if (supplier.orderingUrl && supplier.orderingUrl.trim()) {
    lines.push(`ORDERING LINK: ${supplier.orderingUrl.trim()}`)
  }
  if (supplier.orderingNotes && supplier.orderingNotes.trim()) {
    lines.push(`ORDERING NOTES: ${supplier.orderingNotes.trim()}`)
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

  const timingBits: string[] = []
  const leadTime = describeLeadTime(supplier.leadTimeDays)
  if (leadTime) timingBits.push(`LEAD TIME ${leadTime}`)
  const deliveryWindow = describeDeliveryWindow(supplier.deliveryWindowFrom, supplier.deliveryWindowTo)
  if (deliveryWindow) timingBits.push(`DELIVERY ${deliveryWindow}`)
  const deliveryMethod = describeDeliveryMethod(supplier.deliveryMethod)
  if (deliveryMethod) timingBits.push(deliveryMethod)
  const cutoff = describeOrderCutoff(supplier.orderCutoffDay, supplier.orderCutoffTime)
  if (cutoff) timingBits.push(`CUT-OFF ${cutoff}`)
  const orderingMethods = describeOrderingMethods(supplier.orderingMethods)
  if (orderingMethods) timingBits.push(`ORDER VIA ${orderingMethods}`)
  if (timingBits.length > 0) lines.push(timingBits.join(' · '))

  return lines
}
