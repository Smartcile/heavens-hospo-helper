import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => {
  class WooPurchaseBusyError extends Error {}
  return {
    venueFromApiKey: vi.fn(),
    upsertWooGiftCardPurchase: vi.fn(),
    WooPurchaseBusyError,
  }
})

vi.mock('@/lib/public-api', () => ({ venueFromApiKey: mocks.venueFromApiKey }))
vi.mock('@/lib/gift-card-woo-purchases.server', () => ({
  upsertWooGiftCardPurchase: mocks.upsertWooGiftCardPurchase,
  WooPurchaseBusyError: mocks.WooPurchaseBusyError,
}))

import { POST } from './route'

const validPayload = {
  orderId: 501,
  orderNumber: '501',
  status: 'processing',
  paid: true,
  paidAt: '2026-12-23T00:00:00.000Z',
  customerName: 'LIAM HEAVEN',
  customerEmail: 'liam@example.com',
  message: 'Happy birthday',
  currency: 'NZD',
  total: 100,
  refundedTotal: 0,
  lines: [
    { productId: 11, variationId: 12, name: 'Gift Card $100', sku: 'GIFT-100', qty: 1, unitPrice: 100, total: 100 },
  ],
}

function postReq(body: unknown, headers: Record<string, string> = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  return new NextRequest('http://localhost/api/public/woocommerce/gift-card-orders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: text,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.venueFromApiKey.mockResolvedValue({ id: 'v1', name: 'Venue', timezone: 'Pacific/Auckland' })
  mocks.upsertWooGiftCardPurchase.mockImplementation(async (_venueId, payload) => ({
    purchase: {
      id: 'p1',
      status: 'PENDING',
      paid: payload.paid,
      amount: payload.expectedAmount,
    },
    outcome: 'CREATED',
    cardAction: null,
  }))
})

describe('POST /api/public/woocommerce/gift-card-orders', () => {
  it('requires the venue API key', async () => {
    mocks.venueFromApiKey.mockResolvedValue(null)
    const res = await POST(postReq(validPayload))
    expect(res.status).toBe(401)
    expect(mocks.upsertWooGiftCardPurchase).not.toHaveBeenCalled()
  })

  it('accepts a valid order payload, sums the gift lines and delegates to the upsert helper', async () => {
    const res = await POST(postReq({
      ...validPayload,
      lines: [
        { name: 'Gift Card $50', qty: 2, unitPrice: 25, total: 50 },
        { name: 'Gift Card $25', qty: 1, unitPrice: 25, total: 25 },
      ],
    }))
    expect(res.status).toBe(200)
    expect(mocks.upsertWooGiftCardPurchase).toHaveBeenCalledTimes(1)
    const [venueId, payload] = mocks.upsertWooGiftCardPurchase.mock.calls[0]
    expect(venueId).toBe('v1')
    expect(payload).toMatchObject({
      orderId: '501',
      orderNumber: '501',
      paid: true,
      customerName: 'LIAM HEAVEN',
      message: 'Happy birthday',
      total: 100,
      expectedAmount: 75,
    })
    expect(await res.json()).toMatchObject({
      ok: true,
      outcome: 'CREATED',
      id: 'p1',
      status: 'PENDING',
      amount: 75,
    })
  })

  it('carries an explicit custom amount through to the purchase payload (#610)', async () => {
    const res = await POST(postReq({
      ...validPayload,
      lines: [
        { name: 'Gift Card $100', qty: 1, unitPrice: 100, total: 100 },
        { name: 'Custom Gift Card', qty: 1, unitPrice: 75, total: 75, customAmount: 75 },
      ],
    }))
    expect(res.status).toBe(200)
    const [, payload] = mocks.upsertWooGiftCardPurchase.mock.calls[0]
    expect(payload.expectedAmount).toBe(175)
    expect(payload.lines[1].customAmount).toBe(75)
    expect(payload.lines[0].customAmount).toBeNull()

    const bad = await POST(postReq({
      ...validPayload,
      lines: [{ name: 'Custom Gift Card', qty: 1, total: 75, customAmount: -5 }],
    }))
    expect(bad.status).toBe(422)
  })

  it('is idempotent across duplicate retries (same helper receipt, no errors)', async () => {
    const first = await POST(postReq(validPayload))
    const second = await POST(postReq(validPayload))
    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(mocks.upsertWooGiftCardPurchase).toHaveBeenCalledTimes(2)
  })

  it('returns 400 for malformed JSON', async () => {
    const res = await POST(postReq('{not json'))
    expect(res.status).toBe(400)
    expect(mocks.upsertWooGiftCardPurchase).not.toHaveBeenCalled()
  })

  it('returns 422 for missing/empty lines, invalid amounts and non-boolean paid', async () => {
    for (const bad of [
      { ...validPayload, lines: [] },
      { ...validPayload, lines: [{ name: 'Card', qty: 1, total: 0 }] },
      { ...validPayload, lines: [{ name: 'Card', qty: 1, total: -5 }] },
      { ...validPayload, lines: [{ name: 'Card', qty: 0, total: 50 }] },
      { ...validPayload, lines: [{ name: '', qty: 1, total: 50 }] },
      { ...validPayload, paid: 'yes' },
      { ...validPayload, total: -1 },
      { ...validPayload, orderId: 'abc' },
      { ...validPayload, lines: Array.from({ length: 101 }, () => ({ name: 'Card', qty: 1, total: 1 })) },
      { ...validPayload, lines: [{ name: 'Card', qty: 1, total: 10001 }] },
      { ...validPayload, message: 'x'.repeat(501) },
    ]) {
      const res = await POST(postReq(bad as unknown))
      expect(res.status).toBe(422)
    }
    expect(mocks.upsertWooGiftCardPurchase).not.toHaveBeenCalled()
  })

  it('caps oversized bodies with 413 (Content-Length header)', async () => {
    const res = await POST(postReq(validPayload, { 'content-length': String(200 * 1024) }))
    expect(res.status).toBe(413)
    expect(mocks.upsertWooGiftCardPurchase).not.toHaveBeenCalled()
  })

  it('caps oversized bodies with 413 even without a Content-Length header', async () => {
    const huge = JSON.stringify({ ...validPayload, message: 'x'.repeat(200 * 1024) })
    const res = await POST(postReq(huge))
    expect(res.status).toBe(413)
    expect(mocks.upsertWooGiftCardPurchase).not.toHaveBeenCalled()
  })

  it('returns 409 when a concurrent ISSUE/cancel claim makes the push retryable', async () => {
    mocks.upsertWooGiftCardPurchase.mockRejectedValueOnce(
      new mocks.WooPurchaseBusyError('PURCHASE IS BEING ISSUED — RETRY'),
    )
    const res = await POST(postReq(validPayload))
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'PURCHASE IS BEING ISSUED — RETRY' })
  })

  it('never leaks internals when the DB write fails', async () => {
    mocks.upsertWooGiftCardPurchase.mockRejectedValue(new Error('postgres://secret connection'))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await POST(postReq(validPayload))
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'COULD NOT SAVE PURCHASE' })
    spy.mockRestore()
  })
})
