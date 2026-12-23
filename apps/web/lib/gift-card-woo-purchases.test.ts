import { describe, expect, it } from 'vitest'
import {
  classifyGiftCardWooLifecycle,
  deriveGiftCardWooState,
  giftCardWooExpectedAmount,
  parseGiftCardWooOrderPayload,
  planGiftCardWooTransition,
  summarizeGiftCardWooPurchase,
  wooCardLockError,
  wooPurchaseBlocksCard,
  type GiftCardWooOrderPayload,
} from './gift-card-woo-purchases'

const baseOrder = {
  orderId: 501,
  orderNumber: '501',
  status: 'processing',
  paid: true,
  paidAt: '2026-12-23T00:00:00.000Z',
  customerName: '  Liam Heaven  ',
  customerEmail: ' liam@example.com ',
  message: ' Happy birthday ',
  currency: 'nzd',
  total: 150,
  refundedTotal: 0,
  lines: [
    { productId: 11, variationId: 12, name: 'Gift Card $100', sku: 'GIFT-100', qty: 1, unitPrice: 100, total: 100 },
    { productId: 11, name: 'Gift Card $50', sku: 'GIFT-50', qty: 1, unitPrice: 50.004, total: 50 },
  ],
}

function parse(overrides: Record<string, unknown> = {}) {
  const result = parseGiftCardWooOrderPayload({ ...baseOrder, ...overrides })
  if (!result.ok) throw new Error(result.error)
  return result.payload
}

describe('parseGiftCardWooOrderPayload', () => {
  it('parses and trims a valid payload, summing gift lines into the expected amount', () => {
    const payload = parse()
    expect(payload).toMatchObject({
      orderId: '501',
      orderNumber: '501',
      status: 'processing',
      paid: true,
      customerName: 'Liam Heaven',
      customerEmail: 'liam@example.com',
      message: 'Happy birthday',
      currency: 'NZD',
      total: 150,
      refundedTotal: 0,
      expectedAmount: 150,
    })
    expect(payload.paidAt).toBeInstanceOf(Date)
    expect(payload.lines).toHaveLength(2)
    expect(payload.lines[0]).toMatchObject({ productId: '11', variationId: '12', qty: 1, total: 100, customAmount: null })
    expect(payload.lines[1].variationId).toBeNull()
    expect(payload.lines[1].customAmount).toBeNull()
  })

  it('accepts a string order id and string order number', () => {
    expect(parse({ orderId: ' 42 ', orderNumber: 42 }).orderId).toBe('42')
    expect(parse({ orderNumber: 42 }).orderNumber).toBe('42')
  })

  it('defaults unitPrice from the line total when omitted and requires qty/total', () => {
    const payload = parse({
      lines: [{ name: 'Gift Card', qty: 2, total: 80 }],
    })
    expect(payload.lines[0]).toMatchObject({ qty: 2, unitPrice: 40, total: 80 })
    expect(payload.expectedAmount).toBe(80)
  })

  it('sums mixed lines into one expected card amount', () => {
    expect(giftCardWooExpectedAmount([{ total: 50 }, { total: 25.55 }, { total: 0.45 }])).toBe(76)
  })

  it('parses an explicit custom amount per line (bounded) and keeps fixed lines null (#610)', () => {
    const payload = parse({
      lines: [
        { name: 'Gift Card', qty: 1, total: 50, customAmount: 50 },
        { name: 'Gift Card $100', qty: 1, total: 100 },
        { name: 'Gift Card 2x $30', qty: 2, total: 60, customAmount: 30.004 },
      ],
    })
    expect(payload.lines[0]).toMatchObject({ total: 50, customAmount: 50 })
    expect(payload.lines[1]).toMatchObject({ total: 100, customAmount: null })
    expect(payload.lines[2]).toMatchObject({ qty: 2, total: 60, customAmount: 30 })
  })

  it('sums a mixed fixed + custom-amount cart into one card', () => {
    const payload = parse({
      lines: [
        { name: 'Gift Card $100', qty: 1, total: 100 },
        { name: 'Custom Gift Card', qty: 1, total: 75, customAmount: 75 },
      ],
    })
    expect(payload.expectedAmount).toBe(175)
  })

  it('rejects invalid custom amounts (zero, negative, non-finite, non-numeric, rounds to zero, over the cap)', () => {
    const badValues: unknown[] = [
      0,
      -10,
      0.004,
      -0.004,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      '50',
      true,
      10000.01,
    ]
    for (const customAmount of badValues) {
      expect(
        parseGiftCardWooOrderPayload({
          ...baseOrder,
          lines: [{ name: 'Custom Gift Card', qty: 1, total: 50, customAmount }],
        }).ok,
      ).toBe(false)
    }
    expect(parse({ lines: [{ name: 'Custom Gift Card', qty: 1, total: 50, customAmount: 0.005 }] }).lines[0].customAmount).toBe(0.01)
    expect(parse({ lines: [{ name: 'Custom Gift Card', qty: 1, total: 50, customAmount: 10000 }] }).lines[0].customAmount).toBe(10000)
  })

  it('rejects a non-object body, invalid order ids and missing status', () => {
    expect(parseGiftCardWooOrderPayload(null)).toEqual({ ok: false, error: 'BODY MUST BE A JSON OBJECT' })
    expect(parseGiftCardWooOrderPayload([]).ok).toBe(false)
    for (const orderId of [0, -1, 1.5, 'abc', '', '01', null, undefined]) {
      expect(parseGiftCardWooOrderPayload({ ...baseOrder, orderId }).ok).toBe(false)
    }
    expect(parseGiftCardWooOrderPayload({ ...baseOrder, status: '  ' }).ok).toBe(false)
    expect(parseGiftCardWooOrderPayload({ ...baseOrder, status: 'x'.repeat(41) }).ok).toBe(false)
  })

  it('requires a boolean paid flag and a valid ISO paidAt', () => {
    for (const paid of ['true', 1, null, undefined]) {
      expect(parseGiftCardWooOrderPayload({ ...baseOrder, paid }).ok).toBe(false)
    }
    expect(parseGiftCardWooOrderPayload({ ...baseOrder, paidAt: 'not-a-date' }).ok).toBe(false)
    expect(parse({ paidAt: null }).paidAt).toBeNull()
  })

  it('rejects empty/missing lines, too many lines and bad line values', () => {
    expect(parseGiftCardWooOrderPayload({ ...baseOrder, lines: [] }).ok).toBe(false)
    expect(parseGiftCardWooOrderPayload({ ...baseOrder, lines: null }).ok).toBe(false)
    expect(
      parseGiftCardWooOrderPayload({
        ...baseOrder,
        lines: Array.from({ length: 101 }, () => ({ name: 'Gift Card', qty: 1, total: 1 })),
      }).ok,
    ).toBe(false)

    const badLines = [
      { name: '', qty: 1, total: 50 },
      { name: 'Card', qty: 0, total: 50 },
      { name: 'Card', qty: 1001, total: 50 },
      { name: 'Card', qty: 1.5, total: 50 },
      { name: 'Card', qty: 1, total: 0 },
      { name: 'Card', qty: 1, total: -5 },
      { name: 'Card', qty: 1, total: Number.POSITIVE_INFINITY },
      { name: 'Card', qty: 1, unitPrice: -1, total: 50 },
      { name: 'x'.repeat(201), qty: 1, total: 50 },
      { name: 'Card', qty: 1, total: 10001 },
      { name: 'Card', qty: 1, total: 50, productId: -1 },
    ]
    for (const line of badLines) {
      expect(parseGiftCardWooOrderPayload({ ...baseOrder, lines: [line] }).ok).toBe(false)
    }
  })

  it('caps the summed expected amount at $10,000 and validates totals/refunds', () => {
    expect(
      parseGiftCardWooOrderPayload({
        ...baseOrder,
        lines: [
          { name: 'A', qty: 1, total: 6000 },
          { name: 'B', qty: 1, total: 5000 },
        ],
      }).ok,
    ).toBe(false)
    expect(parseGiftCardWooOrderPayload({ ...baseOrder, total: -1 }).ok).toBe(false)
    expect(parseGiftCardWooOrderPayload({ ...baseOrder, total: 2_000_000 }).ok).toBe(false)
    expect(parseGiftCardWooOrderPayload({ ...baseOrder, refundedTotal: -1 }).ok).toBe(false)
    expect(parseGiftCardWooOrderPayload({ ...baseOrder, refundedTotal: 2_000_000 }).ok).toBe(false)
    expect(parse({ refundedTotal: 101 }).refundedTotal).toBe(101)
  })

  it('caps text fields (customer, email, message, currency, sku)', () => {
    expect(parseGiftCardWooOrderPayload({ ...baseOrder, message: 'x'.repeat(501) }).ok).toBe(false)
    expect(parseGiftCardWooOrderPayload({ ...baseOrder, customerName: 'x'.repeat(201) }).ok).toBe(false)
    expect(parseGiftCardWooOrderPayload({ ...baseOrder, customerEmail: 'x'.repeat(255) }).ok).toBe(false)
    expect(parseGiftCardWooOrderPayload({ ...baseOrder, currency: 'x'.repeat(9) }).ok).toBe(false)
    expect(
      parseGiftCardWooOrderPayload({
        ...baseOrder,
        lines: [{ name: 'Card', sku: 'x'.repeat(101), qty: 1, total: 50 }],
      }).ok,
    ).toBe(false)
  })
})

describe('classifyGiftCardWooLifecycle', () => {
  const base = { status: 'processing', total: 150, refundedTotal: 0 }

  it('treats processing/completed as normal', () => {
    expect(classifyGiftCardWooLifecycle(base)).toMatchObject({
      fullRefundOrCancel: false,
      partialRefund: false,
    })
  })

  it('treats cancelled, canceled, refunded and failed as full refund/cancel', () => {
    for (const status of ['cancelled', 'canceled', 'refunded', 'failed']) {
      expect(classifyGiftCardWooLifecycle({ ...base, status }).fullRefundOrCancel).toBe(true)
    }
  })

  it('treats refundedTotal >= total as full refund', () => {
    expect(classifyGiftCardWooLifecycle({ ...base, refundedTotal: 150 }).fullRefundOrCancel).toBe(true)
    expect(classifyGiftCardWooLifecycle({ ...base, refundedTotal: 200 }).fullRefundOrCancel).toBe(true)
  })

  it('flags a positive refund below the total as partial (never auto-void)', () => {
    const r = classifyGiftCardWooLifecycle({ ...base, refundedTotal: 50 })
    expect(r.fullRefundOrCancel).toBe(false)
    expect(r.partialRefund).toBe(true)
  })
})

describe('planGiftCardWooTransition', () => {
  const now = new Date('2026-12-23T12:00:00.000Z')
  const payload = (overrides: Partial<GiftCardWooOrderPayload> = {}): GiftCardWooOrderPayload => ({
    ...parse(),
    ...overrides,
  })
  const existing = (overrides: Record<string, unknown> = {}) => ({
    status: 'PENDING',
    paid: false,
    paidAt: null,
    amount: 150,
    refundedTotal: 0,
    warning: null,
    giftCardId: null,
    cardStatus: null,
    ...overrides,
  })

  it('creates a PENDING row for a normal push and CANCELLED for a cancelled push', () => {
    expect(planGiftCardWooTransition({ existing: null, payload: payload(), now })).toMatchObject({
      action: 'CREATE',
      status: 'PENDING',
      paid: true,
      amount: 150,
    })
    expect(
      planGiftCardWooTransition({
        existing: null,
        payload: payload({ status: 'cancelled' }),
        now,
      }),
    ).toMatchObject({ action: 'CREATE', status: 'CANCELLED' })
  })

  it('marks a pending purchase paid on a paid push without losing existing paid state', () => {
    const plan = planGiftCardWooTransition({
      existing: existing({ paid: true, paidAt: '2026-12-22T00:00:00.000Z' }),
      payload: payload({ paid: false, paidAt: null }),
      now,
    })
    expect(plan).toMatchObject({ action: 'UPDATE', status: 'PENDING', paid: true })
    expect(plan.paidAt).toEqual(new Date('2026-12-22T00:00:00.000Z'))
  })

  it('cancels a pending purchase on full refund/cancel (no number consumed)', () => {
    const plan = planGiftCardWooTransition({
      existing: existing(),
      payload: payload({ status: 'refunded', refundedTotal: 150 }),
      now,
    })
    expect(plan).toMatchObject({
      action: 'UPDATE',
      status: 'CANCELLED',
      refundAction: 'CANCEL_PENDING',
    })
  })

  it('voids an issued card on full refund/cancel', () => {
    const plan = planGiftCardWooTransition({
      existing: existing({ status: 'ISSUED', paid: true, giftCardId: 'c1', cardStatus: 'SENT' }),
      payload: payload({ status: 'cancelled' }),
      now,
    })
    expect(plan).toMatchObject({
      action: 'UPDATE',
      status: 'VOIDED',
      refundAction: 'VOID_ISSUED',
    })
  })

  it('never downgrades an issued purchase from an out-of-order unpaid/normal push', () => {
    const plan = planGiftCardWooTransition({
      existing: existing({
        status: 'ISSUED',
        paid: true,
        amount: 150,
        giftCardId: 'c1',
        cardStatus: 'ISSUED',
      }),
      payload: payload({
        paid: false,
        paidAt: null,
        lines: [
          { productId: null, variationId: null, name: 'Gift Card', sku: null, qty: 1, unitPrice: 50, total: 50, customAmount: null },
        ],
      }),
      now,
    })
    expect(plan).toMatchObject({
      action: 'UPDATE',
      status: 'ISSUED',
      paid: true,
      amount: 150,
      refundAction: 'NONE',
    })
  })

  it('leaves a REDEEMED/EXPIRED card unchanged on refund, voids the purchase and warns for review', () => {
    for (const cardStatus of ['REDEEMED', 'EXPIRED']) {
      const plan = planGiftCardWooTransition({
        existing: existing({ status: 'ISSUED', paid: true, giftCardId: 'c1', cardStatus }),
        payload: payload({ status: 'refunded', refundedTotal: 150 }),
        now,
      })
      expect(plan).toMatchObject({
        status: 'VOIDED',
        refundAction: 'WARN_REDEEMED',
      })
      expect(plan.warning).toContain(`AFTER CARD ${cardStatus}`)
    }
  })

  it('flags a partial refund for review without voiding or cancelling', () => {
    const pending = planGiftCardWooTransition({
      existing: existing(),
      payload: payload({ refundedTotal: 50 }),
      now,
    })
    expect(pending).toMatchObject({
      status: 'PENDING',
      refundedTotal: 50,
      refundAction: 'WARN_PARTIAL',
    })
    expect(pending.warning).toContain('PARTIAL REFUND $50.00')

    const issued = planGiftCardWooTransition({
      existing: existing({ status: 'ISSUED', paid: true, giftCardId: 'c1', cardStatus: 'ISSUED' }),
      payload: payload({ refundedTotal: 50 }),
      now,
    })
    expect(issued).toMatchObject({
      status: 'ISSUED',
      refundAction: 'WARN_PARTIAL',
    })
  })

  it('treats VOIDED as terminal — duplicates/full refunds are no-ops', () => {
    for (const incoming of [payload(), payload({ status: 'cancelled' })]) {
      const plan = planGiftCardWooTransition({
        existing: existing({ status: 'VOIDED', paid: true, giftCardId: 'c1' }),
        payload: incoming,
        now,
      })
      expect(plan.action).toBe('NOOP')
      expect(plan.status).toBe('VOIDED')
    }
  })

  it('revives a cancelled no-card purchase to PENDING only when a later paid payload arrives', () => {
    const unpaid = planGiftCardWooTransition({
      existing: existing({ status: 'CANCELLED', paid: false }),
      payload: payload({ paid: false }),
      now,
    })
    expect(unpaid).toMatchObject({ action: 'NOOP', status: 'CANCELLED' })

    const paid = planGiftCardWooTransition({
      existing: existing({ status: 'CANCELLED', paid: false }),
      payload: payload({ paid: true }),
      now,
    })
    expect(paid).toMatchObject({ action: 'UPDATE', status: 'PENDING', paid: true })
  })
})

describe('deriveGiftCardWooState', () => {
  const purchase = {
    id: 'p1',
    status: 'ISSUED',
    wooOrderId: '501',
    orderNumber: '501',
    amount: 100,
    paid: true,
    warning: null,
  }
  const card = {
    status: 'ISSUED',
    amount: 100,
    redeemedAmount: 0,
    swiftPosPointsBalance: null,
    swiftPosBalanceSyncedAt: null,
  }

  it('returns null when no purchase is linked', () => {
    expect(deriveGiftCardWooState(null, card)).toBeNull()
  })

  it('shows AWAITING_SWIFT_POS_CREDIT with the expected face amount after issue', () => {
    const state = deriveGiftCardWooState(purchase, card)
    expect(state).toMatchObject({
      creditState: 'AWAITING_SWIFT_POS_CREDIT',
      awaitingSwiftPosCredit: true,
      swiftPosConfirmed: false,
      blocked: true,
      expectedAmount: 100,
      detail: 'EXPECTED $100.00 — AWAITING SWIFT POS CREDIT — LOAD/REDEEM IN SWIFT POS',
    })
  })

  it('derives SWIFT_POS_CONFIRMED from the POS snapshot columns (no new columns)', () => {
    const state = deriveGiftCardWooState(purchase, {
      ...card,
      status: 'SENT',
      swiftPosPointsBalance: 100,
      swiftPosBalanceSyncedAt: new Date('2026-12-24T00:00:00.000Z'),
    })
    expect(state).toMatchObject({
      creditState: 'SWIFT_POS_CONFIRMED',
      awaitingSwiftPosCredit: false,
      swiftPosConfirmed: true,
      blocked: true,
      swiftPosBalance: 100,
      drift: false,
      detail: 'SWIFT POS CONFIRMED $100.00',
    })
  })

  it('shows expected vs reconciled SwiftPOS balance on drift', () => {
    const state = deriveGiftCardWooState(purchase, {
      ...card,
      amount: 120,
      swiftPosPointsBalance: 120,
      swiftPosBalanceSyncedAt: new Date('2026-12-24T00:00:00.000Z'),
    })
    expect(state).toMatchObject({
      creditState: 'SWIFT_POS_CONFIRMED',
      drift: true,
      expectedAmount: 100,
      swiftPosBalance: 120,
      detail: 'EXPECTED $100.00 → SWIFT POS $120.00 (RECONCILED)',
    })
  })

  it('does not flag drift when the card was partially redeemed in SwiftPOS', () => {
    const state = deriveGiftCardWooState(purchase, {
      ...card,
      amount: 100,
      redeemedAmount: 20,
      swiftPosPointsBalance: 80,
      swiftPosBalanceSyncedAt: new Date('2026-12-24T00:00:00.000Z'),
    })
    expect(state).toMatchObject({ drift: false, swiftPosBalance: 80, creditState: 'SWIFT_POS_CONFIRMED' })
  })

  it('derives VOIDED for a voided purchase/card but keeps the linked card locked', () => {
    expect(
      deriveGiftCardWooState({ ...purchase, status: 'VOIDED' }, { ...card, status: 'VOIDED' }),
    ).toMatchObject({ creditState: 'VOIDED', blocked: true, label: 'VOIDED' })
    expect(deriveGiftCardWooState({ ...purchase, status: 'CANCELLED' }, card)).toMatchObject({
      creditState: 'CANCELLED',
      blocked: true,
    })
    expect(deriveGiftCardWooState(purchase, { ...card, status: 'VOIDED' })).toMatchObject({
      creditState: 'VOIDED',
      blocked: true,
    })
  })

  it('derives REFUNDED (card unchanged) for a voided purchase whose card was already REDEEMED', () => {
    expect(
      deriveGiftCardWooState({ ...purchase, status: 'VOIDED', warning: 'REFUND/CANCEL AFTER CARD REDEEMED — CARD LEFT UNCHANGED — MANUAL REVIEW' }, { ...card, status: 'REDEEMED' }),
    ).toMatchObject({
      creditState: 'VOIDED',
      blocked: true,
      label: 'REFUNDED — CARD REDEEMED',
      detail: expect.stringContaining('CARD REDEEMED LEFT UNCHANGED — MANUAL REVIEW'),
    })
  })

  it('summarizes purchase rows with ISO dates', () => {
    const summary = summarizeGiftCardWooPurchase({
      id: 'p1',
      status: 'ISSUED',
      wooOrderId: '501',
      orderNumber: '501',
      paid: true,
      paidAt: new Date('2026-12-23T00:00:00.000Z'),
      amount: 100,
      giftCardId: 'c1',
      createdAt: new Date('2026-12-23T00:00:00.000Z'),
    })
    expect(summary).toMatchObject({
      id: 'p1',
      status: 'ISSUED',
      paidAt: '2026-12-23T00:00:00.000Z',
      createdAt: '2026-12-23T00:00:00.000Z',
      giftCardId: 'c1',
    })
  })
})

describe('wooCardLockError / wooPurchaseBlocksCard', () => {
  it('blocks ANY linked purchase — PENDING/ISSUED/VOIDED/CANCELLED all stay locked', () => {
    expect(wooPurchaseBlocksCard(null)).toBe(false)
    expect(wooPurchaseBlocksCard({ status: 'PENDING' })).toBe(true)
    expect(wooPurchaseBlocksCard({ status: 'ISSUED' })).toBe(true)
    expect(wooPurchaseBlocksCard({ status: 'VOIDED' })).toBe(true)
    expect(wooPurchaseBlocksCard({ status: 'CANCELLED' })).toBe(true)
  })

  it('returns the awaiting/confirmed/locked message per status and action', () => {
    expect(
      wooCardLockError({ number: '20260001', status: 'ISSUED' }, { status: 'ISSUED' }, 'redeem'),
    ).toContain('AWAITING SWIFT POS CREDIT — LOAD/REDEEM IN SWIFT POS')
    expect(
      wooCardLockError(
        { number: '20260001', status: 'ISSUED', swiftPosPointsBalance: 100, swiftPosBalanceSyncedAt: new Date() },
        { status: 'ISSUED' },
        'reset',
      ),
    ).toContain('LINKED TO A WOOCOMMERCE PURCHASE — REDEEM IN SWIFT POS')
    expect(
      wooCardLockError({ number: '20260001', status: 'VOIDED' }, { status: 'VOIDED' }, 'reset'),
    ).toContain('LINKED TO A VOIDED WOOCOMMERCE PURCHASE — IT IS LOCKED IN HHH')
    expect(
      wooCardLockError({ number: '20260001', status: 'ISSUED' }, { status: 'CANCELLED' }, 'redeem'),
    ).toContain('LINKED TO A CANCELLED WOOCOMMERCE PURCHASE')
    expect(
      wooCardLockError({ number: '20260001', status: 'ISSUED' }, null, 'reset'),
    ).toBeNull()
  })
})
