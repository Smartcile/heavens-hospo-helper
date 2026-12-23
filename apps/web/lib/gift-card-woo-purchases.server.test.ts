import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GiftCardWooOrderPayload } from './gift-card-woo-purchases'

const mocks = vi.hoisted(() => ({
  prisma: {
    giftCardWooPurchase: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    giftCard: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
  },
  issuePremade: vi.fn(),
  logGiftCardEvent: vi.fn(),
  syncGiftCardMembership: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('./gift-cards', () => ({ issuePremade: mocks.issuePremade }))
vi.mock('./gift-card-history', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./gift-card-history')>()
  return {
    ...actual,
    logGiftCardEvent: mocks.logGiftCardEvent,
  }
})
vi.mock('./customer-memberships.server', () => ({
  syncGiftCardMembership: mocks.syncGiftCardMembership,
}))

import {
  enrichCardsWithWooState,
  issueWooGiftCardPurchase,
  upsertWooGiftCardPurchase,
  voidWooGiftCardPurchase,
} from './gift-card-woo-purchases.server'

const payload = (overrides: Partial<GiftCardWooOrderPayload> = {}): GiftCardWooOrderPayload => ({
  orderId: '501',
  orderNumber: '501',
  status: 'processing',
  paid: true,
  paidAt: new Date('2026-12-23T00:00:00.000Z'),
  customerName: 'LIAM',
  customerEmail: 'liam@example.com',
  message: 'Enjoy',
  currency: 'NZD',
  total: 100,
  refundedTotal: 0,
  lines: [
    { productId: '11', variationId: null, name: 'Gift Card $100', sku: 'GIFT-100', qty: 1, unitPrice: 100, total: 100 },
  ],
  expectedAmount: 100,
  ...overrides,
})

function purchaseRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'p1',
    venueId: 'v1',
    wooOrderId: '501',
    orderNumber: '501',
    status: 'PENDING',
    paid: false,
    paidAt: null,
    customerName: 'LIAM',
    customerEmail: 'liam@example.com',
    message: 'Enjoy',
    amount: 100,
    refundedTotal: 0,
    currency: 'NZD',
    lines: [],
    warning: null,
    giftCardId: null,
    issuedAt: null,
    cancelledAt: null,
    voidedAt: null,
    createdAt: new Date('2026-12-23T00:00:00.000Z'),
    updatedAt: new Date('2026-12-23T00:00:00.000Z'),
    deletedAt: null,
    giftCard: null,
    ...overrides,
  }
}

function cardRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'c1',
    venueId: 'v1',
    number: '20260001',
    amount: 100,
    redeemedAmount: 0,
    status: 'ISSUED',
    history: [],
    swiftPosPointsBalance: null,
    swiftPosBalanceSyncedAt: null,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.prisma.giftCardWooPurchase.findFirst.mockResolvedValue(null)
  mocks.prisma.giftCardWooPurchase.findMany.mockResolvedValue([])
  mocks.prisma.giftCardWooPurchase.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
    purchaseRow(data),
  )
  mocks.prisma.giftCardWooPurchase.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
    purchaseRow(data),
  )
  mocks.prisma.giftCardWooPurchase.updateMany.mockResolvedValue({ count: 1 })
  mocks.prisma.giftCard.findFirst.mockResolvedValue(cardRow())
  mocks.prisma.giftCard.findMany.mockResolvedValue([])
  mocks.prisma.giftCard.update.mockResolvedValue(cardRow())
  mocks.prisma.giftCard.updateMany.mockResolvedValue({ count: 1 })
  mocks.issuePremade.mockResolvedValue({ id: 'c1', number: '20260001', amount: 100, status: 'ISSUED' })
  mocks.logGiftCardEvent.mockResolvedValue(undefined)
  mocks.syncGiftCardMembership.mockResolvedValue({ ok: true })
})

describe('upsertWooGiftCardPurchase', () => {
  it('creates a pending purchase for a new paid order', async () => {
    const result = await upsertWooGiftCardPurchase('v1', payload())
    expect(result.outcome).toBe('CREATED')
    const data = mocks.prisma.giftCardWooPurchase.create.mock.calls[0][0].data
    expect(data).toMatchObject({
      venueId: 'v1',
      wooOrderId: '501',
      status: 'PENDING',
      paid: true,
      amount: 100,
      orderNumber: '501',
    })
    expect(data.lines).toHaveLength(1)
  })

  it('is idempotent — replaying the same push updates the one row, never duplicates', async () => {
    mocks.prisma.giftCardWooPurchase.findFirst.mockResolvedValue(
      purchaseRow({ status: 'PENDING', paid: true }),
    )
    const result = await upsertWooGiftCardPurchase('v1', payload())
    expect(result.outcome).toBe('UPDATED')
    expect(mocks.prisma.giftCardWooPurchase.create).not.toHaveBeenCalled()
    expect(mocks.prisma.giftCardWooPurchase.update).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.giftCardWooPurchase.update.mock.calls[0][0].data.status).toBe('PENDING')
  })

  it('re-reads and replays once on a concurrent-create unique violation', async () => {
    const race = Object.assign(new Error('unique'), { code: 'P2002' })
    mocks.prisma.giftCardWooPurchase.create.mockRejectedValueOnce(race)
    mocks.prisma.giftCardWooPurchase.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(purchaseRow({ status: 'PENDING', paid: true }))
    const result = await upsertWooGiftCardPurchase('v1', payload())
    expect(result.outcome).toBe('UPDATED')
    expect(mocks.prisma.giftCardWooPurchase.findFirst).toHaveBeenCalledTimes(2)
  })

  it('cancels a pending purchase on full refund/cancel — no number consumed', async () => {
    mocks.prisma.giftCardWooPurchase.findFirst.mockResolvedValue(purchaseRow({ status: 'PENDING' }))
    const result = await upsertWooGiftCardPurchase(
      'v1',
      payload({ status: 'cancelled', refundedTotal: 100 }),
    )
    expect(result.outcome).toBe('CANCELLED')
    const data = mocks.prisma.giftCardWooPurchase.update.mock.calls[0][0].data
    expect(data.status).toBe('CANCELLED')
    expect(data.cancelledAt).toBeInstanceOf(Date)
    expect(mocks.prisma.giftCard.updateMany).not.toHaveBeenCalled()
  })

  it('voids the issued card on refund/cancel after issue and logs history', async () => {
    mocks.prisma.giftCardWooPurchase.findFirst.mockResolvedValue(
      purchaseRow({ status: 'ISSUED', paid: true, giftCardId: 'c1', giftCard: { id: 'c1', status: 'SENT' } }),
    )
    mocks.prisma.giftCard.findFirst.mockResolvedValue(cardRow({ status: 'SENT' }))
    const result = await upsertWooGiftCardPurchase(
      'v1',
      payload({ status: 'refunded', refundedTotal: 100 }),
    )
    expect(result.outcome).toBe('VOIDED')
    expect(result.cardAction).toBe('VOIDED')
    const cardCall = mocks.prisma.giftCard.updateMany.mock.calls[0][0]
    expect(cardCall.where).toMatchObject({
      id: 'c1',
      venueId: 'v1',
      status: { in: ['ISSUED', 'SENT'] },
    })
    expect(cardCall.data.status).toBe('VOIDED')
    expect(cardCall.data.history.at(-1).note).toContain('WOO REFUND/CANCEL')
    expect(cardCall.data.history.at(-1).note).toContain('REMOVE/ADJUST CREDIT IN SWIFT POS')
    expect(mocks.prisma.giftCardWooPurchase.update.mock.calls[0][0].data).toMatchObject({
      status: 'VOIDED',
      voidedAt: expect.any(Date),
    })
    expect(mocks.syncGiftCardMembership).toHaveBeenCalledWith('c1')
  })

  it('leaves a REDEEMED/EXPIRED card untouched on refund and warns for manual review', async () => {
    mocks.prisma.giftCardWooPurchase.findFirst.mockResolvedValue(
      purchaseRow({
        status: 'ISSUED',
        paid: true,
        giftCardId: 'c1',
        giftCard: { id: 'c1', status: 'REDEEMED' },
      }),
    )
    mocks.prisma.giftCard.findFirst.mockResolvedValue(cardRow({ status: 'REDEEMED' }))
    const result = await upsertWooGiftCardPurchase(
      'v1',
      payload({ status: 'refunded', refundedTotal: 100 }),
    )
    expect(result.outcome).toBe('WARNED')
    expect(result.cardAction).toBe('WARN_REDEEMED')
    expect(mocks.prisma.giftCard.updateMany).not.toHaveBeenCalled()
    expect(mocks.prisma.giftCard.update).toHaveBeenCalledTimes(1)
    const cardHistory = mocks.prisma.giftCard.update.mock.calls[0][0].data.history
    expect(cardHistory.at(-1).note).toContain('REFUND/CANCEL AFTER CARD REDEEMED')
    const purchaseUpdate = mocks.prisma.giftCardWooPurchase.update.mock.calls[0][0].data
    expect(purchaseUpdate.status).toBe('VOIDED')
    expect(purchaseUpdate.voidedAt).toBeInstanceOf(Date)
    expect(purchaseUpdate.warning).toContain('MANUAL REVIEW')
  })

  it('flags a partial refund without voiding or cancelling', async () => {
    mocks.prisma.giftCardWooPurchase.findFirst.mockResolvedValue(
      purchaseRow({ status: 'ISSUED', paid: true, giftCardId: 'c1' }),
    )
    const result = await upsertWooGiftCardPurchase('v1', payload({ refundedTotal: 25 }))
    expect(result.outcome).toBe('WARNED')
    const data = mocks.prisma.giftCardWooPurchase.update.mock.calls[0][0].data
    expect(data.status).toBe('ISSUED')
    expect(data.refundedTotal).toBe(25)
    expect(data.warning).toContain('PARTIAL REFUND $25.00')
    expect(mocks.prisma.giftCard.updateMany).not.toHaveBeenCalled()
  })

  it('never lets an unpaid push downgrade an issued purchase', async () => {
    mocks.prisma.giftCardWooPurchase.findFirst.mockResolvedValue(
      purchaseRow({ status: 'ISSUED', paid: true, giftCardId: 'c1' }),
    )
    const result = await upsertWooGiftCardPurchase('v1', payload({ paid: false, paidAt: null }))
    expect(result.outcome).toBe('UPDATED')
    const data = mocks.prisma.giftCardWooPurchase.update.mock.calls[0][0].data
    expect(data).toMatchObject({ status: 'ISSUED', paid: true, amount: 100 })
  })

  it('treats VOIDED as terminal (no writes on a late push)', async () => {
    mocks.prisma.giftCardWooPurchase.findFirst.mockResolvedValue(
      purchaseRow({ status: 'VOIDED', paid: true, giftCardId: 'c1' }),
    )
    const result = await upsertWooGiftCardPurchase('v1', payload())
    expect(result.outcome).toBe('UNCHANGED')
    expect(mocks.prisma.giftCardWooPurchase.update).not.toHaveBeenCalled()
    expect(mocks.prisma.giftCard.updateMany).not.toHaveBeenCalled()
  })

  it('revives a cancelled no-card purchase only when a later paid payload arrives', async () => {
    mocks.prisma.giftCardWooPurchase.findFirst.mockResolvedValue(
      purchaseRow({ status: 'CANCELLED', paid: false }),
    )
    const unpaid = await upsertWooGiftCardPurchase('v1', payload({ paid: false }))
    expect(unpaid.outcome).toBe('UNCHANGED')

    const paid = await upsertWooGiftCardPurchase('v1', payload({ paid: true }))
    expect(paid.outcome).toBe('UPDATED')
    const data = mocks.prisma.giftCardWooPurchase.update.mock.calls[0][0].data
    expect(data.status).toBe('PENDING')
    expect(data.cancelledAt).toBeNull()
  })
})

describe('issueWooGiftCardPurchase', () => {
  it('issues the next premade card for a paid pending purchase and links it', async () => {
    mocks.prisma.giftCardWooPurchase.findFirst
      .mockResolvedValueOnce(purchaseRow({ status: 'PENDING', paid: true }))
      .mockResolvedValue(purchaseRow({ status: 'ISSUED', paid: true, giftCardId: 'c1' }))
    const result = await issueWooGiftCardPurchase('v1', 'p1')
    expect(result.status).toBe(200)
    expect(mocks.issuePremade).toHaveBeenCalledWith('v1', {
      amount: 100,
      customerName: 'LIAM',
      customerEmail: 'liam@example.com',
      message: 'Enjoy',
      notes: 'WOOCOMMERCE ORDER #501',
    })
    // No WooOrder stub is ever referenced.
    expect(mocks.issuePremade.mock.calls[0][1].wooOrderId).toBeUndefined()
    expect(mocks.prisma.giftCardWooPurchase.updateMany).toHaveBeenCalledWith({
      where: { id: 'p1', venueId: 'v1', status: 'PENDING', paid: true, deletedAt: null },
      data: { status: 'ISSUED', giftCardId: 'c1', issuedAt: expect.any(Date) },
    })
    expect(mocks.logGiftCardEvent).toHaveBeenCalledWith(
      'c1',
      'ISSUED',
      expect.stringContaining('AWAITING SWIFT POS CREDIT'),
    )
    expect(result.body.purchase).toMatchObject({ id: 'p1', status: 'ISSUED', giftCardId: 'c1' })
  })

  it('refuses an unpaid purchase — issue only when paid', async () => {
    mocks.prisma.giftCardWooPurchase.findFirst.mockResolvedValue(
      purchaseRow({ status: 'PENDING', paid: false }),
    )
    const result = await issueWooGiftCardPurchase('v1', 'p1')
    expect(result.status).toBe(409)
    expect(result.body.error).toContain('UNPAID — ISSUE ONLY WHEN PAID')
    expect(mocks.issuePremade).not.toHaveBeenCalled()
  })

  it('is idempotent for an already issued purchase', async () => {
    mocks.prisma.giftCardWooPurchase.findFirst.mockResolvedValue(
      purchaseRow({ status: 'ISSUED', paid: true, giftCardId: 'c1' }),
    )
    const result = await issueWooGiftCardPurchase('v1', 'p1')
    expect(result.status).toBe(200)
    expect(result.body.alreadyIssued).toBe(true)
    expect(mocks.issuePremade).not.toHaveBeenCalled()
  })

  it('refuses cancelled/voided purchases and missing rows', async () => {
    mocks.prisma.giftCardWooPurchase.findFirst.mockResolvedValue(null)
    expect((await issueWooGiftCardPurchase('v1', 'p1')).status).toBe(404)

    for (const status of ['CANCELLED', 'VOIDED']) {
      mocks.prisma.giftCardWooPurchase.findFirst.mockResolvedValue(purchaseRow({ status }))
      const result = await issueWooGiftCardPurchase('v1', 'p1')
      expect(result.status).toBe(409)
    }
    expect(mocks.issuePremade).not.toHaveBeenCalled()
  })
})

describe('voidWooGiftCardPurchase', () => {
  it('voids an issued card and purchase, logging history', async () => {
    mocks.prisma.giftCardWooPurchase.findFirst.mockResolvedValue(
      purchaseRow({ status: 'ISSUED', paid: true, giftCardId: 'c1' }),
    )
    const result = await voidWooGiftCardPurchase('v1', 'p1', { actorName: 'BEA' })
    expect(result.status).toBe(200)
    const cardCall = mocks.prisma.giftCard.updateMany.mock.calls[0][0]
    expect(cardCall.data.status).toBe('VOIDED')
    expect(cardCall.data.history.at(-1).note).toContain('WOO PURCHASE VOIDED')
    expect(cardCall.data.history.at(-1).note).toContain('BY BEA')
    expect(mocks.prisma.giftCardWooPurchase.update.mock.calls[0][0].data).toMatchObject({
      status: 'VOIDED',
      voidedAt: expect.any(Date),
    })
    expect(mocks.syncGiftCardMembership).toHaveBeenCalledWith('c1')
  })

  it('cancels a pending purchase without touching a card', async () => {
    mocks.prisma.giftCardWooPurchase.findFirst.mockResolvedValue(purchaseRow({ status: 'PENDING' }))
    const result = await voidWooGiftCardPurchase('v1', 'p1')
    expect(result.status).toBe(200)
    expect(mocks.prisma.giftCardWooPurchase.update.mock.calls[0][0].data.status).toBe('CANCELLED')
    expect(mocks.prisma.giftCard.updateMany).not.toHaveBeenCalled()
  })

  it('is idempotent on VOIDED and refuses REDEEMED/EXPIRED cards', async () => {
    mocks.prisma.giftCardWooPurchase.findFirst.mockResolvedValue(
      purchaseRow({ status: 'VOIDED', paid: true, giftCardId: 'c1' }),
    )
    expect((await voidWooGiftCardPurchase('v1', 'p1')).status).toBe(200)

    mocks.prisma.giftCardWooPurchase.findFirst.mockResolvedValue(
      purchaseRow({ status: 'ISSUED', paid: true, giftCardId: 'c1' }),
    )
    mocks.prisma.giftCard.findFirst.mockResolvedValue(cardRow({ status: 'EXPIRED' }))
    const res = await voidWooGiftCardPurchase('v1', 'p1')
    expect(res.status).toBe(409)
    expect(mocks.prisma.giftCard.updateMany).not.toHaveBeenCalled()
  })
})

describe('enrichCardsWithWooState', () => {
  it('returns [] without querying when there are no cards', async () => {
    expect(await enrichCardsWithWooState('v1', [])).toEqual([])
    expect(mocks.prisma.giftCardWooPurchase.findMany).not.toHaveBeenCalled()
  })

  it('attaches purchase summary and derived state to matching cards', async () => {
    mocks.prisma.giftCardWooPurchase.findMany.mockResolvedValue([
      purchaseRow({ status: 'ISSUED', paid: true, giftCardId: 'c1' }),
    ])
    const [enriched] = await enrichCardsWithWooState('v1', [
      { id: 'c1', status: 'ISSUED', amount: 100, redeemedAmount: 0, swiftPosPointsBalance: null, swiftPosBalanceSyncedAt: null },
    ])
    expect(enriched.wooPurchase).toMatchObject({ id: 'p1', orderNumber: '501' })
    expect(enriched.wooCreditState).toMatchObject({
      creditState: 'AWAITING_SWIFT_POS_CREDIT',
      blocked: true,
    })
  })
})
