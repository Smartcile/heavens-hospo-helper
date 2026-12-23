// Pure helpers for WooCommerce gift-card purchases (#609, phase 2 of #605).
//
// SwiftPOS controls the credit (owner answer Q1=B): the WordPress plugin
// pushes gift-card orders directly to the app with the venue API key, staff
// issue a premade HHH card from that purchase once it is paid, and the card
// is only balanced once the existing read-only SwiftPOS activity sync records
// a POS balance snapshot on it. This module is Prisma-free and client-safe so
// the public route, admin routes, panels and worker UI share the exact same
// validation, lifecycle, refund and derived-credit rules.

import { MAX_GIFT_CARD_AMOUNT, roundMoney } from './gift-card-redemption'

export const WOO_PURCHASE_MAX_BODY_BYTES = 128 * 1024
export const WOO_PURCHASE_MAX_LINES = 100
export const WOO_PURCHASE_MAX_ORDER_TOTAL = 1_000_000
export const WOO_PURCHASE_NAME_MAX = 200
export const WOO_PURCHASE_EMAIL_MAX = 254
export const WOO_PURCHASE_MESSAGE_MAX = 500
export const WOO_PURCHASE_ORDER_REF_MAX = 64
export const WOO_PURCHASE_SKU_MAX = 100
export const WOO_PURCHASE_CURRENCY_MAX = 8
export const WOO_PURCHASE_QTY_MAX = 1000
export const WOO_PURCHASE_TOLERANCE = 0.005

export const GIFT_CARD_WOO_PURCHASE_STATUSES = [
  'PENDING',
  'ISSUED',
  'CANCELLED',
  'VOIDED',
] as const
export type GiftCardWooPurchaseStatus = (typeof GIFT_CARD_WOO_PURCHASE_STATUSES)[number]

export interface GiftCardWooLine {
  productId: string | null
  variationId: string | null
  name: string
  sku: string | null
  qty: number
  unitPrice: number
  total: number
  /**
   * The customer-entered custom amount for a custom-amount gift-card line
   * (#610), or null for a fixed denomination / variable-priced product. The
   * line `total` is what the customer actually paid (incl. store tax rules);
   * the explicit amount is kept in the line snapshot for audit/admin display.
   */
  customAmount: number | null
}

export interface GiftCardWooOrderPayload {
  orderId: string
  orderNumber: string | null
  status: string
  paid: boolean
  paidAt: Date | null
  customerName: string | null
  customerEmail: string | null
  message: string | null
  currency: string | null
  total: number
  refundedTotal: number
  lines: GiftCardWooLine[]
  /** Summed gift-card line totals — the expected face value of the card. */
  expectedAmount: number
}

export type GiftCardWooParseResult =
  | { ok: true; payload: GiftCardWooOrderPayload }
  | { ok: false; error: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function optionalText(
  raw: unknown,
  field: string,
  max: number,
): { value: string | null } | { error: string } {
  if (raw === undefined || raw === null) return { value: null }
  if (typeof raw !== 'string') return { error: `${field} MUST BE TEXT` }
  const trimmed = raw.trim()
  if (trimmed.length > max) return { error: `${field} MUST BE ${max} CHARACTERS OR FEWER` }
  return { value: trimmed === '' ? null : trimmed }
}

function optionalRef(raw: unknown, field: string): { value: string | null } | { error: string } {
  if (raw === undefined || raw === null) return { value: null }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || !Number.isInteger(raw) || raw < 0) {
      return { error: `${field} MUST BE A WHOLE NUMBER` }
    }
    return { value: String(raw) }
  }
  if (typeof raw !== 'string') return { error: `${field} MUST BE TEXT OR A NUMBER` }
  const trimmed = raw.trim()
  if (trimmed.length > WOO_PURCHASE_ORDER_REF_MAX) {
    return { error: `${field} MUST BE ${WOO_PURCHASE_ORDER_REF_MAX} CHARACTERS OR FEWER` }
  }
  return { value: trimmed === '' ? null : trimmed }
}

function finiteNumber(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null
}

/** Sum the gift-card lines into one expected card value (one card per order). */
export function giftCardWooExpectedAmount(
  lines: readonly { total: number }[],
): number {
  return roundMoney(lines.reduce((sum, line) => sum + (Number(line.total) || 0), 0))
}

/**
 * Strictly validate a plugin push body. Unknown extra keys are ignored; every
 * consumed field is bounded (line count, string lengths, quantities, amounts)
 * so a compromised/buggy store key cannot write unbounded payloads.
 */
export function parseGiftCardWooOrderPayload(raw: unknown): GiftCardWooParseResult {
  if (!isRecord(raw)) return { ok: false, error: 'BODY MUST BE A JSON OBJECT' }

  // ── order id ─────────────────────────────────────────────────────────
  const rawOrderId = raw.orderId
  let orderId: string
  if (typeof rawOrderId === 'number') {
    if (!Number.isFinite(rawOrderId) || !Number.isInteger(rawOrderId) || rawOrderId <= 0) {
      return { ok: false, error: 'ORDER ID MUST BE A POSITIVE WHOLE NUMBER' }
    }
    orderId = String(rawOrderId)
  } else if (typeof rawOrderId === 'string') {
    orderId = rawOrderId.trim()
  } else {
    return { ok: false, error: 'ORDER ID IS REQUIRED' }
  }
  if (!/^[1-9]\d{0,19}$/.test(orderId)) {
    return { ok: false, error: 'ORDER ID MUST BE A POSITIVE WHOLE NUMBER' }
  }

  const orderNumber = optionalRef(raw.orderNumber, 'ORDER NUMBER')
  if ('error' in orderNumber) return { ok: false, error: orderNumber.error }

  // ── status + paid ────────────────────────────────────────────────────
  if (typeof raw.status !== 'string' || raw.status.trim() === '') {
    return { ok: false, error: 'ORDER STATUS IS REQUIRED' }
  }
  const status = raw.status.trim().toLowerCase()
  if (status.length > 40) return { ok: false, error: 'ORDER STATUS IS TOO LONG' }

  if (typeof raw.paid !== 'boolean') {
    return { ok: false, error: 'PAID MUST BE TRUE OR FALSE' }
  }
  const paid = raw.paid

  let paidAt: Date | null = null
  if (raw.paidAt !== undefined && raw.paidAt !== null && raw.paidAt !== '') {
    if (typeof raw.paidAt !== 'string') return { ok: false, error: 'PAID AT MUST BE AN ISO DATE' }
    const parsed = new Date(raw.paidAt)
    if (Number.isNaN(parsed.getTime())) return { ok: false, error: 'PAID AT MUST BE AN ISO DATE' }
    paidAt = parsed
  }

  // ── customer + message ───────────────────────────────────────────────
  const customerName = optionalText(raw.customerName, 'CUSTOMER NAME', WOO_PURCHASE_NAME_MAX)
  if ('error' in customerName) return { ok: false, error: customerName.error }
  const customerEmail = optionalText(raw.customerEmail, 'CUSTOMER EMAIL', WOO_PURCHASE_EMAIL_MAX)
  if ('error' in customerEmail) return { ok: false, error: customerEmail.error }
  const message = optionalText(raw.message, 'MESSAGE', WOO_PURCHASE_MESSAGE_MAX)
  if ('error' in message) return { ok: false, error: message.error }

  const currencyRaw = optionalText(raw.currency, 'CURRENCY', WOO_PURCHASE_CURRENCY_MAX)
  if ('error' in currencyRaw) return { ok: false, error: currencyRaw.error }
  const currency = currencyRaw.value ? currencyRaw.value.toUpperCase() : null

  // ── totals ───────────────────────────────────────────────────────────
  const total = finiteNumber(raw.total)
  if (total === null || total < 0 || total > WOO_PURCHASE_MAX_ORDER_TOTAL) {
    return { ok: false, error: 'ORDER TOTAL MUST BE A NON-NEGATIVE NUMBER' }
  }
  let refundedTotal = 0
  if (raw.refundedTotal !== undefined && raw.refundedTotal !== null) {
    const parsedRefund = finiteNumber(raw.refundedTotal)
    if (parsedRefund === null || parsedRefund < 0 || parsedRefund > WOO_PURCHASE_MAX_ORDER_TOTAL) {
      return { ok: false, error: 'REFUNDED TOTAL MUST BE A NON-NEGATIVE NUMBER' }
    }
    refundedTotal = roundMoney(parsedRefund)
  }

  // ── gift-card lines ──────────────────────────────────────────────────
  if (!Array.isArray(raw.lines) || raw.lines.length === 0) {
    return { ok: false, error: 'LINES MUST BE A NON-EMPTY ARRAY' }
  }
  if (raw.lines.length > WOO_PURCHASE_MAX_LINES) {
    return {
      ok: false,
      error: `TOO MANY LINES — MAX ${WOO_PURCHASE_MAX_LINES}`,
    }
  }
  const lines: GiftCardWooLine[] = []
  for (let i = 0; i < raw.lines.length; i += 1) {
    const entry = raw.lines[i]
    const label = `LINE ${i + 1}`
    if (!isRecord(entry)) return { ok: false, error: `${label} MUST BE AN OBJECT` }

    if (typeof entry.name !== 'string' || entry.name.trim() === '') {
      return { ok: false, error: `${label} NAME IS REQUIRED` }
    }
    const name = entry.name.trim()
    if (name.length > WOO_PURCHASE_NAME_MAX) {
      return { ok: false, error: `${label} NAME MUST BE ${WOO_PURCHASE_NAME_MAX} CHARACTERS OR FEWER` }
    }
    const sku = optionalText(entry.sku, `${label} SKU`, WOO_PURCHASE_SKU_MAX)
    if ('error' in sku) return { ok: false, error: sku.error }
    const productId = optionalRef(entry.productId, `${label} PRODUCT ID`)
    if ('error' in productId) return { ok: false, error: productId.error }
    const variationId = optionalRef(entry.variationId, `${label} VARIATION ID`)
    if ('error' in variationId) return { ok: false, error: variationId.error }

    const qty = finiteNumber(entry.qty)
    if (qty === null || !Number.isInteger(qty) || qty <= 0 || qty > WOO_PURCHASE_QTY_MAX) {
      return { ok: false, error: `${label} QTY MUST BE A WHOLE NUMBER BETWEEN 1 AND ${WOO_PURCHASE_QTY_MAX}` }
    }
    const lineTotal = finiteNumber(entry.total)
    if (lineTotal === null || lineTotal <= 0 || lineTotal > MAX_GIFT_CARD_AMOUNT) {
      return {
        ok: false,
        error: `${label} TOTAL MUST BE A POSITIVE NUMBER UP TO $${MAX_GIFT_CARD_AMOUNT}`,
      }
    }
    let unitPrice: number
    if (entry.unitPrice !== undefined && entry.unitPrice !== null) {
      const parsedUnit = finiteNumber(entry.unitPrice)
      if (parsedUnit === null || parsedUnit < 0 || parsedUnit > MAX_GIFT_CARD_AMOUNT) {
        return { ok: false, error: `${label} UNIT PRICE MUST BE A NON-NEGATIVE NUMBER` }
      }
      unitPrice = roundMoney(parsedUnit)
    } else {
      unitPrice = roundMoney(lineTotal / qty)
    }

    // Explicit customer-entered custom amount (#610): optional per line and
    // bounded like a card amount. Never required to equal the line total
    // (store tax settings may add tax on top of the entered amount).
    // Validate the rounded amount so sub-cent values cannot round down to $0.
    let customAmount: number | null = null
    if (entry.customAmount !== undefined && entry.customAmount !== null) {
      const parsedCustom = finiteNumber(entry.customAmount)
      if (parsedCustom === null) {
        return {
          ok: false,
          error: `${label} CUSTOM AMOUNT MUST BE A POSITIVE NUMBER UP TO $${MAX_GIFT_CARD_AMOUNT}`,
        }
      }
      const roundedCustom = roundMoney(parsedCustom)
      if (roundedCustom <= 0 || roundedCustom > MAX_GIFT_CARD_AMOUNT) {
        return {
          ok: false,
          error: `${label} CUSTOM AMOUNT MUST BE A POSITIVE NUMBER UP TO $${MAX_GIFT_CARD_AMOUNT}`,
        }
      }
      customAmount = roundedCustom
    }

    lines.push({
      productId: productId.value,
      variationId: variationId.value,
      name,
      sku: sku.value,
      qty,
      unitPrice,
      total: roundMoney(lineTotal),
      customAmount,
    })
  }

  const expectedAmount = giftCardWooExpectedAmount(lines)
  if (expectedAmount <= 0) {
    return { ok: false, error: 'GIFT CARD ORDER HAS NO VALUE' }
  }
  if (expectedAmount > MAX_GIFT_CARD_AMOUNT) {
    return { ok: false, error: `GIFT CARD TOTAL MUST BE $${MAX_GIFT_CARD_AMOUNT} OR LESS` }
  }

  return {
    ok: true,
    payload: {
      orderId,
      orderNumber: orderNumber.value,
      status,
      paid,
      paidAt,
      customerName: customerName.value,
      customerEmail: customerEmail.value,
      message: message.value,
      currency,
      total: roundMoney(total),
      refundedTotal,
      lines,
      expectedAmount,
    },
  }
}

// ── Refund / cancel classification ───────────────────────────────────────

const WOO_CANCELLED_STATUSES = new Set(['cancelled', 'canceled', 'refunded', 'failed'])

export interface GiftCardWooLifecycle {
  fullRefundOrCancel: boolean
  partialRefund: boolean
  statusCancelled: boolean
  refundedTotal: number
}

/**
 * Full refund/cancel: a cancelled/refunded/failed store status or
 * `refundedTotal >= total`. A positive refund below the order total is a
 * partial refund (flagged for review, never auto-voided).
 */
export function classifyGiftCardWooLifecycle(
  payload: Pick<GiftCardWooOrderPayload, 'status' | 'total' | 'refundedTotal'>,
): GiftCardWooLifecycle {
  const status = String(payload.status ?? '').trim().toLowerCase()
  const refundedTotal = roundMoney(Math.max(0, Number(payload.refundedTotal) || 0))
  const statusCancelled = WOO_CANCELLED_STATUSES.has(status)
  const fullRefund =
    payload.total > 0 && refundedTotal >= roundMoney(payload.total) - WOO_PURCHASE_TOLERANCE
  const fullRefundOrCancel = statusCancelled || fullRefund
  const partialRefund = !fullRefundOrCancel && refundedTotal > WOO_PURCHASE_TOLERANCE
  return { fullRefundOrCancel, partialRefund, statusCancelled, refundedTotal }
}

// ── Purchase transition planner (pure) ──────────────────────────────────

export type GiftCardWooRefundAction =
  | 'NONE'
  | 'CANCEL_PENDING'
  | 'VOID_ISSUED'
  | 'WARN_REDEEMED'
  | 'WARN_PARTIAL'

export interface GiftCardWooExistingPurchase {
  status: GiftCardWooPurchaseStatus | string
  paid: boolean
  paidAt?: Date | string | null
  amount: number
  refundedTotal?: number | null
  warning?: string | null
  giftCardId?: string | null
  cardStatus?: string | null
}

export interface GiftCardWooTransitionPlan {
  action: 'CREATE' | 'UPDATE' | 'NOOP'
  status: GiftCardWooPurchaseStatus
  paid: boolean
  paidAt: Date | null
  amount: number
  refundedTotal: number
  warning: string | null
  refundAction: GiftCardWooRefundAction
}

function dateOrNull(value: Date | string | null | undefined): Date | null {
  if (!value) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function asPurchaseStatus(raw: string): GiftCardWooPurchaseStatus {
  return (GIFT_CARD_WOO_PURCHASE_STATUSES as readonly string[]).includes(raw)
    ? (raw as GiftCardWooPurchaseStatus)
    : 'PENDING'
}

function partialWarning(refundedTotal: number): string {
  return `PARTIAL REFUND $${refundedTotal.toFixed(2)} — REVIEW BEFORE ISSUING OR VOIDING`
}

/**
 * Decide how a plugin push changes an existing purchase (or creates one).
 *
 * Rules (plan #605 Q6 + out-of-order guard):
 * - NEVER downgrade ISSUED/VOIDED/CANCELLED from an unpaid payload.
 * - VOIDED is terminal; nothing changes it.
 * - A cancelled no-card purchase revives to PENDING when a later PAID payload
 *   arrives (an unpaid payload leaves it cancelled).
 * - Full refund/cancel: PENDING -> CANCELLED (no number consumed);
 *   ISSUED -> VOIDED through the card void path (unless the card is already
 *   REDEEMED/EXPIRED -> warn + manual review, card untouched).
 * - Partial refund: record refundedTotal, flag warning, never auto-void.
 */
export function planGiftCardWooTransition(input: {
  existing: GiftCardWooExistingPurchase | null
  payload: GiftCardWooOrderPayload
  now?: Date
}): GiftCardWooTransitionPlan {
  const now = input.now ?? new Date()
  const { existing, payload } = input
  const lifecycle = classifyGiftCardWooLifecycle(payload)
  const partial = lifecycle.partialRefund ? partialWarning(payload.refundedTotal) : null
  const incomingPaidAt = payload.paidAt

  if (!existing) {
    if (lifecycle.fullRefundOrCancel) {
      return {
        action: 'CREATE',
        status: 'CANCELLED',
        paid: payload.paid,
        paidAt: payload.paidAt,
        amount: payload.expectedAmount,
        refundedTotal: payload.refundedTotal,
        warning: null,
        refundAction: 'NONE',
      }
    }
    return {
      action: 'CREATE',
      status: 'PENDING',
      paid: payload.paid,
      paidAt: payload.paidAt,
      amount: payload.expectedAmount,
      refundedTotal: payload.refundedTotal,
      warning: partial,
      refundAction: 'NONE',
    }
  }

  const existingStatus = asPurchaseStatus(String(existing.status).toUpperCase())
  const existingPaidAt = dateOrNull(existing.paidAt)
  const existingPaid = Boolean(existing.paid)
  const existingAmount = roundMoney(Number(existing.amount) || 0)
  const existingWarning = existing.warning ?? null
  const cardStatus = existing.cardStatus ? String(existing.cardStatus).toUpperCase() : null

  const noop = (refundAction: GiftCardWooRefundAction = 'NONE'): GiftCardWooTransitionPlan => ({
    action: 'NOOP',
    status: existingStatus,
    paid: existingPaid,
    paidAt: existingPaidAt,
    amount: existingAmount,
    refundedTotal: roundMoney(Number(existing.refundedTotal) || 0),
    warning: existingWarning,
    refundAction,
  })

  // VOIDED is terminal — a late/duplicate push never rewrites it.
  if (existingStatus === 'VOIDED') return noop()

  if (existingStatus === 'CANCELLED') {
    if (lifecycle.fullRefundOrCancel) return noop()
    if (!payload.paid) return noop()
    return {
      action: 'UPDATE',
      status: 'PENDING',
      paid: true,
      paidAt: incomingPaidAt ?? now,
      amount: payload.expectedAmount,
      refundedTotal: payload.refundedTotal,
      warning: partial,
      refundAction: lifecycle.partialRefund ? 'WARN_PARTIAL' : 'NONE',
    }
  }

  if (existingStatus === 'PENDING') {
    if (lifecycle.fullRefundOrCancel) {
      return {
        action: 'UPDATE',
        status: 'CANCELLED',
        paid: existingPaid,
        paidAt: existingPaidAt,
        amount: existingAmount || payload.expectedAmount,
        refundedTotal: payload.refundedTotal,
        warning: null,
        refundAction: 'CANCEL_PENDING',
      }
    }
    const paid = existingPaid || payload.paid
    return {
      action: 'UPDATE',
      status: 'PENDING',
      paid,
      paidAt: existingPaidAt ?? incomingPaidAt ?? (paid ? now : null),
      amount: payload.expectedAmount,
      refundedTotal: payload.refundedTotal,
      warning: partial ?? existingWarning,
      refundAction: lifecycle.partialRefund ? 'WARN_PARTIAL' : 'NONE',
    }
  }

  // existing ISSUED (non-terminal)
  if (lifecycle.fullRefundOrCancel) {
    if (cardStatus === 'REDEEMED' || cardStatus === 'EXPIRED') {
      return {
        action: 'UPDATE',
        status: 'VOIDED',
        paid: true,
        paidAt: existingPaidAt ?? incomingPaidAt ?? now,
        amount: existingAmount,
        refundedTotal: payload.refundedTotal,
        warning: `REFUND/CANCEL AFTER CARD ${cardStatus} — CARD LEFT UNCHANGED — MANUAL REVIEW`,
        refundAction: 'WARN_REDEEMED',
      }
    }
    return {
      action: 'UPDATE',
      status: 'VOIDED',
      paid: true,
      paidAt: existingPaidAt ?? incomingPaidAt ?? now,
      amount: existingAmount,
      refundedTotal: payload.refundedTotal,
      warning: null,
      refundAction: 'VOID_ISSUED',
    }
  }

  // Normal update / partial refund on an issued purchase: paid/amount/status
  // are never downgraded by an out-of-order payload.
  return {
    action: 'UPDATE',
    status: 'ISSUED',
    paid: true,
    paidAt: existingPaidAt ?? incomingPaidAt ?? (payload.paid ? now : null),
    amount: existingAmount,
    refundedTotal: payload.refundedTotal,
    warning: partial ?? existingWarning,
    refundAction: lifecycle.partialRefund ? 'WARN_PARTIAL' : 'NONE',
  }
}

// ── Derived SwiftPOS credit state (pure) ────────────────────────────────

export type GiftCardWooCreditState =
  | 'AWAITING_SWIFT_POS_CREDIT'
  | 'SWIFT_POS_CONFIRMED'
  | 'VOIDED'
  | 'CANCELLED'

export interface GiftCardWooPurchaseLike {
  id: string
  status: GiftCardWooPurchaseStatus | string
  wooOrderId: string
  orderNumber?: string | null
  paid?: boolean
  paidAt?: Date | string | null
  customerName?: string | null
  customerEmail?: string | null
  message?: string | null
  amount: number
  refundedTotal?: number | null
  currency?: string | null
  lines?: unknown
  warning?: string | null
  giftCardId?: string | null
  issuedAt?: Date | string | null
  cancelledAt?: Date | string | null
  voidedAt?: Date | string | null
  createdAt?: Date | string | null
  updatedAt?: Date | string | null
}

export interface GiftCardWooCardLike {
  status: string
  amount: number
  redeemedAmount?: number | null
  swiftPosPointsBalance?: number | null
  swiftPosBalanceSyncedAt?: Date | string | null
  swiftPosMemberNumber?: number | null
}

export interface GiftCardWooCardState {
  linked: true
  purchaseId: string
  purchaseStatus: GiftCardWooPurchaseStatus
  /** True when HHH redeem/reset/replace/amount/status edits are blocked. */
  blocked: boolean
  creditState: GiftCardWooCreditState
  awaitingSwiftPosCredit: boolean
  swiftPosConfirmed: boolean
  expectedAmount: number
  swiftPosBalance: number | null
  drift: boolean
  label: string
  detail: string
  badge: string
  orderNumber: string | null
  orderRef: string
  warning: string | null
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function money(value: number): string {
  const abs = Math.abs(value).toFixed(2)
  return value < 0 ? `-$${abs}` : `$${abs}`
}

/**
 * Derive the card's Woo/SwiftPOS credit state from the linked purchase and
 * the existing GiftCard columns the SwiftPOS activity sync already writes
 * (`swiftPosPointsBalance` / `swiftPosBalanceSyncedAt`). No new GiftCard
 * columns and no sync-engine edits — a non-null snapshot means SwiftPOS has
 * confirmed the balance. Returns null when no purchase is linked.
 */
export function deriveGiftCardWooState(
  purchase: GiftCardWooPurchaseLike | null | undefined,
  card: GiftCardWooCardLike,
): GiftCardWooCardState | null {
  if (!purchase) return null
  const purchaseStatus = asPurchaseStatus(String(purchase.status).toUpperCase())
  const expectedAmount = roundMoney(Number(purchase.amount) || 0)
  const orderRef = purchase.orderNumber || `ORDER #${purchase.wooOrderId}`
  const warning = purchase.warning ?? null
  const points = isFiniteNumber(card.swiftPosPointsBalance)
    ? roundMoney(card.swiftPosPointsBalance)
    : null
  const syncedAt =
    card.swiftPosBalanceSyncedAt !== null && card.swiftPosBalanceSyncedAt !== undefined
      ? dateOrNull(card.swiftPosBalanceSyncedAt)
      : null
  const synced = Boolean(syncedAt) || points !== null

  const cardStatusUpper = String(card.status).toUpperCase()
  const base = {
    linked: true as const,
    purchaseId: purchase.id,
    purchaseStatus,
    expectedAmount,
    orderNumber: purchase.orderNumber ?? null,
    orderRef,
    warning,
  }

  if (purchaseStatus === 'VOIDED' || cardStatusUpper === 'VOIDED') {
    const consumedCard =
      cardStatusUpper === 'REDEEMED' || cardStatusUpper === 'EXPIRED'
    return {
      ...base,
      blocked: true,
      creditState: 'VOIDED',
      awaitingSwiftPosCredit: false,
      swiftPosConfirmed: false,
      swiftPosBalance: points,
      drift: false,
      label: consumedCard ? `REFUNDED — CARD ${cardStatusUpper}` : 'VOIDED',
      badge: consumedCard ? `REFUNDED — CARD ${cardStatusUpper}` : 'VOIDED',
      detail: consumedCard
        ? `WOO REFUND/CANCEL — CARD ${cardStatusUpper} LEFT UNCHANGED — MANUAL REVIEW — ${orderRef}`
        : `VOIDED — WOO REFUND/CANCEL — ${orderRef} — LOCKED IN HHH`,
    }
  }

  if (purchaseStatus === 'CANCELLED') {
    return {
      ...base,
      blocked: true,
      creditState: 'CANCELLED',
      awaitingSwiftPosCredit: false,
      swiftPosConfirmed: false,
      swiftPosBalance: points,
      drift: false,
      label: 'CANCELLED',
      badge: 'CANCELLED',
      detail: `CANCELLED — WOO ORDER ${orderRef} — LOCKED IN HHH`,
    }
  }

  const redeemed = Number.isFinite(Number(card.redeemedAmount))
    ? roundMoney(Number(card.redeemedAmount))
    : 0
  const swiftPosBalance = synced
    ? points ?? roundMoney(Math.max(0, Number(card.amount) - redeemed))
    : null
  const observedFace = points !== null ? roundMoney(redeemed + points) : roundMoney(Number(card.amount))
  const drift =
    synced &&
    Math.abs(roundMoney(observedFace - expectedAmount)) > WOO_PURCHASE_TOLERANCE

  if (!synced || swiftPosBalance === null) {
    return {
      ...base,
      blocked: true,
      creditState: 'AWAITING_SWIFT_POS_CREDIT',
      awaitingSwiftPosCredit: true,
      swiftPosConfirmed: false,
      swiftPosBalance: null,
      drift: false,
      label: 'AWAITING SWIFT POS CREDIT',
      badge: 'AWAITING SWIFT POS CREDIT',
      detail: `EXPECTED ${money(expectedAmount)} — AWAITING SWIFT POS CREDIT — LOAD/REDEEM IN SWIFT POS`,
    }
  }

  const detail = drift
    ? `EXPECTED ${money(expectedAmount)} → SWIFT POS ${money(swiftPosBalance)} (RECONCILED)`
    : `SWIFT POS CONFIRMED ${money(swiftPosBalance)}`

  return {
    ...base,
    blocked: true,
    creditState: 'SWIFT_POS_CONFIRMED',
    awaitingSwiftPosCredit: false,
    swiftPosConfirmed: true,
    swiftPosBalance,
    drift,
    label: 'SWIFT POS CONFIRMED',
    badge: 'SWIFT POS CONFIRMED',
    detail,
  }
}

/**
 * True for ANY card linked to a `GiftCardWooPurchase` row — including VOIDED
 * and CANCELLED purchases. Woo-linked cards stay under SwiftPOS control for
 * their whole life (owner rule): HHH redeem/reset/replace/amount/status edits
 * are blocked; only an explicit VOID transition or the existing delete rules
 * stay allowed.
 */
export function wooPurchaseBlocksCard(
  purchase: { status: GiftCardWooPurchaseStatus | string } | null | undefined,
): boolean {
  return Boolean(purchase)
}

export type WooCardLockAction = 'redeem' | 'reset' | 'replace' | 'editAmount' | 'editStatus'

const LOCK_VERBS: Record<WooCardLockAction, string> = {
  redeem: 'REDEEMED',
  reset: 'RESET',
  replace: 'REPLACED',
  editAmount: 'AMOUNT EDITED',
  editStatus: 'STATUS CHANGED',
}

/**
 * Human-readable 409 message for a blocked HHH card action, or null when the
 * action is allowed. Mirrors the existing SwiftPOS-reconciled wording.
 */
export function wooCardLockError(
  card: {
    number: string
    status?: string | null
    swiftPosPointsBalance?: number | null
    swiftPosBalanceSyncedAt?: Date | string | null
  },
  purchase: { status: GiftCardWooPurchaseStatus | string } | null | undefined,
  action: WooCardLockAction = 'redeem',
): string | null {
  if (!wooPurchaseBlocksCard(purchase)) return null
  const purchaseStatus = String(purchase?.status ?? '').toUpperCase()
  const verb = LOCK_VERBS[action]
  if (purchaseStatus === 'VOIDED' || purchaseStatus === 'CANCELLED') {
    return `CARD #${card.number} IS LINKED TO A ${purchaseStatus} WOOCOMMERCE PURCHASE — IT IS LOCKED IN HHH AND CANNOT BE ${verb}`
  }
  const synced =
    card.swiftPosBalanceSyncedAt !== null && card.swiftPosBalanceSyncedAt !== undefined
      ? dateOrNull(card.swiftPosBalanceSyncedAt) !== null
      : isFiniteNumber(card.swiftPosPointsBalance)
  if (!synced) {
    return `CARD #${card.number} IS AWAITING SWIFT POS CREDIT — LOAD/REDEEM IN SWIFT POS; IT CANNOT BE ${verb} IN HHH`
  }
  return `CARD #${card.number} IS LINKED TO A WOOCOMMERCE PURCHASE — REDEEM IN SWIFT POS; IT CANNOT BE ${verb} IN HHH`
}

// ── API summary shape ────────────────────────────────────────────────────

export interface GiftCardWooPurchaseSummary {
  id: string
  wooOrderId: string
  orderNumber: string | null
  status: GiftCardWooPurchaseStatus
  paid: boolean
  paidAt: string | null
  customerName: string | null
  customerEmail: string | null
  message: string | null
  amount: number
  refundedTotal: number
  currency: string | null
  lines: unknown
  warning: string | null
  giftCardId: string | null
  issuedAt: string | null
  cancelledAt: string | null
  voidedAt: string | null
  createdAt: string | null
  updatedAt: string | null
}

function isoOrNull(value: Date | string | null | undefined): string | null {
  const date = dateOrNull(value)
  return date ? date.toISOString() : null
}

/** Shape a purchase row for admin/worker API responses (dates as ISO). */
export function summarizeGiftCardWooPurchase(
  purchase: GiftCardWooPurchaseLike,
): GiftCardWooPurchaseSummary {
  return {
    id: purchase.id,
    wooOrderId: purchase.wooOrderId,
    orderNumber: purchase.orderNumber ?? null,
    status: asPurchaseStatus(String(purchase.status).toUpperCase()),
    paid: Boolean(purchase.paid),
    paidAt: isoOrNull(purchase.paidAt),
    customerName: purchase.customerName ?? null,
    customerEmail: purchase.customerEmail ?? null,
    message: purchase.message ?? null,
    amount: roundMoney(Number(purchase.amount) || 0),
    refundedTotal: roundMoney(Number(purchase.refundedTotal) || 0),
    currency: purchase.currency ?? null,
    lines: purchase.lines ?? [],
    warning: purchase.warning ?? null,
    giftCardId: purchase.giftCardId ?? null,
    issuedAt: isoOrNull(purchase.issuedAt),
    cancelledAt: isoOrNull(purchase.cancelledAt),
    voidedAt: isoOrNull(purchase.voidedAt),
    createdAt: isoOrNull(purchase.createdAt),
    updatedAt: isoOrNull(purchase.updatedAt),
  }
}
