import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GiftCardWooOrderPayload } from './gift-card-woo-purchases'

const mocks = vi.hoisted(() => ({
  prisma: {
    giftCardWooPurchase: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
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
  isWooPurchaseClaimStale,
  issueWooGiftCardPurchase,
  upsertWooGiftCardPurchase,
  voidWooGiftCardPurchase,
  WooPurchaseBusyError,
  WOO_PURCHASE_ISSUE_CLAIM_TIMEOUT_MS,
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
    { productId: '11', variationId: null, name: 'Gift Card $100', sku: 'GIFT-100', qty: 1, unitPrice: 100, total: 100, customAmount: null },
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

// In-memory purchase row so reload-after-updateMany returns the fresh state.
let storeRow: ReturnType<typeof purchaseRow> | null = null

function setExisting(overrides: Record<string, unknown> = {}) {
  storeRow = purchaseRow(overrides)
  return storeRow
}

beforeEach(() => {
  vi.clearAllMocks()
  storeRow = null
  mocks.prisma.giftCardWooPurchase.findFirst.mockImplementation(async () => storeRow)
  mocks.prisma.giftCardWooPurchase.findMany.mockResolvedValue([])
  mocks.prisma.giftCardWooPurchase.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => {
      storeRow = purchaseRow(data)
      return storeRow
    },
  )
  mocks.prisma.giftCardWooPurchase.updateMany.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => {
      if (!storeRow) return { count: 0 }
      storeRow = { ...storeRow, ...data }
      return { count: 1 }
    },
  )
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

  it('persists customAmount inside the purchase lines JSON snapshot (#610)', async () => {
    const result = await upsertWooGiftCardPurchase(
      'v1',
      payload({
        total: 175,
        expectedAmount: 175,
        lines: [
          { productId: '11', variationId: null, name: 'Gift Card $100', sku: 'GIFT-100', qty: 1, unitPrice: 100, total: 100, customAmount: null },
          { productId: '12', variationId: null, name: 'Custom Gift Card', sku: 'GIFT-CUSTOM', qty: 1, unitPrice: 75, total: 75, customAmount: 75 },
        ],
      }),
    )
    expect(result.outcome).toBe('CREATED')
    const data = mocks.prisma.giftCardWooPurchase.create.mock.calls[0][0].data
    expect(data.amount).toBe(175)
    expect(data.lines).toEqual([
      expect.objectContaining({ name: 'Gift Card $100', customAmount: null }),
      expect.objectContaining({ name: 'Custom Gift Card', customAmount: 75 }),
    ])
  })

  it('is idempotent — replaying the same push updates the one row, never duplicates', async () => {
    setExisting({ status: 'PENDING', paid: true })
    const result = await upsertWooGiftCardPurchase('v1', payload())
    expect(result.outcome).toBe('UPDATED')
    expect(mocks.prisma.giftCardWooPurchase.create).not.toHaveBeenCalled()
    expect(mocks.prisma.giftCardWooPurchase.updateMany).toHaveBeenCalledTimes(1)
    expect(
      mocks.prisma.giftCardWooPurchase.updateMany.mock.calls[0][0].where,
    ).toMatchObject({
      id: 'p1',
      venueId: 'v1',
      status: 'PENDING',
      paid: true,
      giftCardId: null,
      issuedAt: null,
      deletedAt: null,
    })
  })

  it('re-reads and replays once on a concurrent-create unique violation', async () => {
    const race = Object.assign(new Error('unique'), { code: 'P2002' })
    mocks.prisma.giftCardWooPurchase.create.mockRejectedValueOnce(race)
    let reads = 0
    setExisting({ status: 'PENDING', paid: true })
    mocks.prisma.giftCardWooPurchase.findFirst.mockImplementation(async () => {
      reads += 1
      return reads === 1 ? null : storeRow
    })
    const result = await upsertWooGiftCardPurchase('v1', payload())
    expect(result.outcome).toBe('UPDATED')
    // read null -> P2002 -> re-read existing -> reload after conditional update
    expect(mocks.prisma.giftCardWooPurchase.findFirst).toHaveBeenCalledTimes(3)
    expect(mocks.prisma.giftCardWooPurchase.create).toHaveBeenCalledTimes(1)
  })

  it('cancels a pending purchase conditionally on expected status/paid/link/claim state', async () => {
    setExisting({ status: 'PENDING', paid: false })
    const result = await upsertWooGiftCardPurchase(
      'v1',
      payload({ status: 'cancelled', refundedTotal: 100 }),
    )
    expect(result.outcome).toBe('CANCELLED')
    const call = mocks.prisma.giftCardWooPurchase.updateMany.mock.calls[0][0]
    expect(call.where).toEqual({
      id: 'p1',
      venueId: 'v1',
      status: 'PENDING',
      deletedAt: null,
      paid: false,
      giftCardId: null,
      issuedAt: null,
    })
    expect(call.data.status).toBe('CANCELLED')
    expect(call.data.cancelledAt).toBeInstanceOf(Date)
    expect(mocks.prisma.giftCard.updateMany).not.toHaveBeenCalled()
  })

  it('voids the issued card on refund/cancel after issue and guards the conditional purchase update', async () => {
    setExisting({
      status: 'ISSUED',
      paid: true,
      giftCardId: 'c1',
      issuedAt: new Date('2026-12-23T01:00:00.000Z'),
      giftCard: { id: 'c1', status: 'SENT' },
    })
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
    const purchaseCall = mocks.prisma.giftCardWooPurchase.updateMany.mock.calls[0][0]
    expect(purchaseCall.where).toMatchObject({
      id: 'p1',
      venueId: 'v1',
      status: 'ISSUED',
      paid: true,
      giftCardId: 'c1',
      issuedAt: new Date('2026-12-23T01:00:00.000Z'),
      deletedAt: null,
    })
    expect(purchaseCall.data).toMatchObject({
      status: 'VOIDED',
      voidedAt: expect.any(Date),
    })
    expect(mocks.syncGiftCardMembership).toHaveBeenCalledWith('c1')
  })

  it('leaves a REDEEMED/EXPIRED card unchanged on refund, voids the purchase and warns for review', async () => {
    for (const cardStatus of ['REDEEMED', 'EXPIRED']) {
      vi.clearAllMocks()
      storeRow = null
      mocks.prisma.giftCardWooPurchase.findFirst.mockImplementation(async () => storeRow)
      mocks.prisma.giftCardWooPurchase.updateMany.mockImplementation(
        async ({ data }: { data: Record<string, unknown> }) => {
          if (!storeRow) return { count: 0 }
          storeRow = { ...storeRow, ...data }
          return { count: 1 }
        },
      )
      setExisting({
        status: 'ISSUED',
        paid: true,
        giftCardId: 'c1',
        issuedAt: new Date('2026-12-23T01:00:00.000Z'),
        giftCard: { id: 'c1', status: cardStatus },
      })
      mocks.prisma.giftCard.findFirst.mockResolvedValue(cardRow({ status: cardStatus }))
      const result = await upsertWooGiftCardPurchase(
        'v1',
        payload({ status: 'refunded', refundedTotal: 100 }),
      )
      expect(result.outcome).toBe('WARNED')
      expect(result.cardAction).toBe('WARN_REDEEMED')
      expect(mocks.prisma.giftCard.updateMany).not.toHaveBeenCalled()
      expect(mocks.prisma.giftCard.update).toHaveBeenCalledTimes(1)
      const cardHistory = mocks.prisma.giftCard.update.mock.calls[0][0].data.history
      expect(cardHistory.at(-1).note).toContain(`REFUND/CANCEL AFTER CARD ${cardStatus}`)
      const purchaseUpdate = mocks.prisma.giftCardWooPurchase.updateMany.mock.calls[0][0]
      expect(purchaseUpdate.where).toMatchObject({
        status: 'ISSUED',
        paid: true,
        giftCardId: 'c1',
      })
      expect(purchaseUpdate.data.status).toBe('VOIDED')
      expect(purchaseUpdate.data.voidedAt).toBeInstanceOf(Date)
      expect(purchaseUpdate.data.warning).toContain('MANUAL REVIEW')
    }
  })

  it('flags a partial refund without voiding or cancelling', async () => {
    setExisting({
      status: 'ISSUED',
      paid: true,
      giftCardId: 'c1',
      issuedAt: new Date('2026-12-23T01:00:00.000Z'),
    })
    const result = await upsertWooGiftCardPurchase('v1', payload({ refundedTotal: 25 }))
    expect(result.outcome).toBe('WARNED')
    const data = mocks.prisma.giftCardWooPurchase.updateMany.mock.calls[0][0].data
    expect(data.status).toBe('ISSUED')
    expect(data.refundedTotal).toBe(25)
    expect(data.warning).toContain('PARTIAL REFUND $25.00')
    expect(mocks.prisma.giftCard.updateMany).not.toHaveBeenCalled()
  })

  it('keeps the paid/issued/link/issuedAt guards so stale pushes cannot clobber ISSUED', async () => {
    const issuedAt = new Date('2026-12-23T01:00:00.000Z')
    setExisting({
      status: 'ISSUED',
      paid: true,
      giftCardId: 'c1',
      issuedAt,
    })
    const result = await upsertWooGiftCardPurchase('v1', payload({ paid: false, paidAt: null }))
    expect(result.outcome).toBe('UPDATED')
    const call = mocks.prisma.giftCardWooPurchase.updateMany.mock.calls[0][0]
    expect(call.where).toEqual({
      id: 'p1',
      venueId: 'v1',
      status: 'ISSUED',
      deletedAt: null,
      paid: true,
      giftCardId: 'c1',
      issuedAt,
    })
    expect(call.data).toMatchObject({ status: 'ISSUED', paid: true, amount: 100 })
  })

  it('re-reads and retries when a conditional transition loses a race (no stale overwrite)', async () => {
    setExisting({ status: 'PENDING', paid: false })
    let attempts = 0
    mocks.prisma.giftCardWooPurchase.updateMany.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => {
        attempts += 1
        if (attempts === 1) {
          // Another request issued the purchase while this refund push read PENDING.
          storeRow = purchaseRow({
            status: 'ISSUED',
            paid: true,
            giftCardId: 'c1',
            issuedAt: new Date('2026-12-23T01:00:00.000Z'),
            giftCard: { id: 'c1', status: 'ISSUED' },
          })
          return { count: 0 }
        }
        if (!storeRow) return { count: 0 }
        storeRow = { ...storeRow, ...data }
        return { count: 1 }
      },
    )
    mocks.prisma.giftCard.findFirst.mockResolvedValue(cardRow({ status: 'ISSUED' }))

    const result = await upsertWooGiftCardPurchase(
      'v1',
      payload({ status: 'refunded', refundedTotal: 100 }),
    )
    expect(result.outcome).toBe('VOIDED')
    expect(attempts).toBe(2)
    // The retried write was against ISSUED, not the stale PENDING read.
    const second = mocks.prisma.giftCardWooPurchase.updateMany.mock.calls[1][0]
    expect(second.where).toMatchObject({ status: 'ISSUED', paid: true, giftCardId: 'c1' })
    expect(storeRow?.status).toBe('VOIDED')
  })

  it('throws a busy error instead of clobbering a PENDING row claimed by ISSUE', async () => {
    const claimedAt = new Date('2026-12-23T01:00:00.000Z')
    setExisting({
      status: 'PENDING',
      paid: true,
      issuedAt: claimedAt,
    })
    await expect(
      upsertWooGiftCardPurchase(
        'v1',
        payload({ status: 'cancelled', refundedTotal: 100 }),
        new Date('2026-12-23T01:02:00.000Z'),
      ),
    ).rejects.toBeInstanceOf(WooPurchaseBusyError)
    expect(mocks.prisma.giftCardWooPurchase.updateMany).not.toHaveBeenCalled()
  })

  it('releases a stale abandoned ISSUE claim then applies a refund/cancel push', async () => {
    const staleClaimAt = new Date('2026-12-23T01:00:00.000Z')
    setExisting({ status: 'PENDING', paid: false, issuedAt: staleClaimAt })
    const result = await upsertWooGiftCardPurchase(
      'v1',
      payload({ status: 'cancelled', refundedTotal: 100 }),
      new Date('2026-12-23T01:10:00.000Z'),
    )
    expect(result.outcome).toBe('CANCELLED')
    expect(mocks.prisma.giftCardWooPurchase.updateMany).toHaveBeenCalledTimes(2)
    const release = mocks.prisma.giftCardWooPurchase.updateMany.mock.calls[0][0]
    expect(release.where).toMatchObject({
      status: 'PENDING',
      paid: false,
      giftCardId: null,
      issuedAt: staleClaimAt,
    })
    expect(release.data).toEqual({ issuedAt: null })
    const cancel = mocks.prisma.giftCardWooPurchase.updateMany.mock.calls[1][0]
    expect(cancel.data).toMatchObject({ status: 'CANCELLED' })
    expect(cancel.where).toMatchObject({ issuedAt: null })
    expect(storeRow?.status).toBe('CANCELLED')
  })

  it('treats VOIDED as terminal (no writes on a late push)', async () => {
    setExisting({ status: 'VOIDED', paid: true, giftCardId: 'c1' })
    const result = await upsertWooGiftCardPurchase('v1', payload())
    expect(result.outcome).toBe('UNCHANGED')
    expect(mocks.prisma.giftCardWooPurchase.updateMany).not.toHaveBeenCalled()
    expect(mocks.prisma.giftCard.updateMany).not.toHaveBeenCalled()
  })

  it('revives a cancelled no-card purchase only when a later paid payload arrives', async () => {
    setExisting({ status: 'CANCELLED', paid: false })
    const unpaid = await upsertWooGiftCardPurchase('v1', payload({ paid: false }))
    expect(unpaid.outcome).toBe('UNCHANGED')

    const paid = await upsertWooGiftCardPurchase('v1', payload({ paid: true }))
    expect(paid.outcome).toBe('UPDATED')
    const call = mocks.prisma.giftCardWooPurchase.updateMany.mock.calls[0][0]
    expect(call.where).toMatchObject({ status: 'CANCELLED', paid: false, giftCardId: null })
    expect(call.data.status).toBe('PENDING')
    expect(call.data.cancelledAt).toBeNull()
  })
})

describe('issueWooGiftCardPurchase', () => {
  it('claims the pending purchase before issuing, then links the card', async () => {
    setExisting({ status: 'PENDING', paid: true })
    const result = await issueWooGiftCardPurchase('v1', 'p1')
    expect(result.status).toBe(200)
    expect(mocks.prisma.giftCardWooPurchase.updateMany).toHaveBeenCalledTimes(2)
    const claim = mocks.prisma.giftCardWooPurchase.updateMany.mock.calls[0][0]
    expect(claim.where).toEqual({
      id: 'p1',
      venueId: 'v1',
      status: 'PENDING',
      paid: true,
      deletedAt: null,
      giftCardId: null,
      issuedAt: null,
    })
    expect(claim.data.issuedAt).toBeInstanceOf(Date)
    expect(mocks.issuePremade).toHaveBeenCalledWith('v1', {
      amount: 100,
      customerName: 'LIAM',
      customerEmail: 'liam@example.com',
      message: 'Enjoy',
      notes: 'WOOCOMMERCE ORDER #501',
    })
    expect(mocks.issuePremade.mock.calls[0][1].wooOrderId).toBeUndefined()
    const link = mocks.prisma.giftCardWooPurchase.updateMany.mock.calls[1][0]
    expect(link.where).toMatchObject({
      id: 'p1',
      venueId: 'v1',
      status: 'PENDING',
      paid: true,
      giftCardId: null,
      issuedAt: claim.data.issuedAt,
    })
    expect(link.data).toMatchObject({ status: 'ISSUED', giftCardId: 'c1' })
    expect(mocks.logGiftCardEvent).toHaveBeenCalledWith(
      'c1',
      'ISSUED',
      expect.stringContaining('AWAITING SWIFT POS CREDIT'),
    )
    expect(storeRow).toMatchObject({ status: 'ISSUED', giftCardId: 'c1' })
    expect(result.body.purchase).toMatchObject({ id: 'p1', status: 'ISSUED', giftCardId: 'c1' })
  })

  it('never double-hashes when orderNumber is null', async () => {
    setExisting({ status: 'PENDING', paid: true, orderNumber: null })
    await issueWooGiftCardPurchase('v1', 'p1')
    expect(mocks.issuePremade.mock.calls[0][1].notes).toBe('WOOCOMMERCE ORDER #501')
    expect(mocks.logGiftCardEvent.mock.calls[0][2]).toContain('ORDER #501 — EXPECTED')
    expect(mocks.logGiftCardEvent.mock.calls[0][2]).not.toContain('##')
  })

  it('refuses an unpaid purchase — issue only when paid (no claim, no draft)', async () => {
    setExisting({ status: 'PENDING', paid: false })
    const result = await issueWooGiftCardPurchase('v1', 'p1')
    expect(result.status).toBe(409)
    expect(result.body.error).toContain('UNPAID — ISSUE ONLY WHEN PAID')
    expect(mocks.prisma.giftCardWooPurchase.updateMany).not.toHaveBeenCalled()
    expect(mocks.issuePremade).not.toHaveBeenCalled()
  })

  it('is idempotent for an already issued purchase', async () => {
    setExisting({ status: 'ISSUED', paid: true, giftCardId: 'c1' })
    const result = await issueWooGiftCardPurchase('v1', 'p1')
    expect(result.status).toBe(200)
    expect(result.body.alreadyIssued).toBe(true)
    expect(mocks.issuePremade).not.toHaveBeenCalled()
  })

  it('refuses cancelled/voided purchases and missing rows without consuming a draft', async () => {
    setExisting({ status: 'CANCELLED' })
    expect((await issueWooGiftCardPurchase('v1', 'p1')).status).toBe(409)
    setExisting({ status: 'VOIDED' })
    expect((await issueWooGiftCardPurchase('v1', 'p1')).status).toBe(409)
    storeRow = null
    expect((await issueWooGiftCardPurchase('v1', 'p1')).status).toBe(404)
    expect(mocks.issuePremade).not.toHaveBeenCalled()
  })

  it('loses a concurrent claim without consuming a draft (winner returned idempotently)', async () => {
    setExisting({ status: 'PENDING', paid: true })
    let claimAttempts = 0
    mocks.prisma.giftCardWooPurchase.updateMany.mockImplementation(
      async () => {
        claimAttempts += 1
        // Another ISSUE request won the claim and finished linking.
        storeRow = purchaseRow({
          status: 'ISSUED',
          paid: true,
          giftCardId: 'c-winner',
          issuedAt: new Date('2026-12-23T02:00:00.000Z'),
        })
        return { count: 0 }
      },
    )
    mocks.prisma.giftCard.findFirst.mockResolvedValue(cardRow({ id: 'c-winner' }))

    const result = await issueWooGiftCardPurchase('v1', 'p1')
    expect(result.status).toBe(200)
    expect(result.body.alreadyIssued).toBe(true)
    expect(claimAttempts).toBe(1)
    expect(mocks.issuePremade).not.toHaveBeenCalled()
    expect(mocks.prisma.giftCard.updateMany).not.toHaveBeenCalled()
  })

  it('loses the claim to a cancel/refund before issue — no number consumed', async () => {
    setExisting({ status: 'PENDING', paid: true })
    mocks.prisma.giftCardWooPurchase.updateMany.mockImplementation(async () => {
      // A refund push cancelled the purchase before ISSUE claimed it.
      storeRow = purchaseRow({ status: 'CANCELLED', paid: false, cancelledAt: new Date() })
      return { count: 0 }
    })
    const result = await issueWooGiftCardPurchase('v1', 'p1')
    expect(result.status).toBe(409)
    expect(result.body.error).toContain('PURCHASE IS CANCELLED')
    expect(mocks.issuePremade).not.toHaveBeenCalled()
  })

  it('releases the claim when issuePremade fails so a later attempt can issue', async () => {
    setExisting({ status: 'PENDING', paid: true })
    mocks.issuePremade.mockRejectedValueOnce(new Error('NO GIFT CARDS COULD BE PREMADE — TRY AGAIN'))
    const result = await issueWooGiftCardPurchase('v1', 'p1')
    expect(result.status).toBe(400)
    expect(result.body.error).toContain('NO GIFT CARDS COULD BE PREMADE')
    // Claim, release
    expect(mocks.prisma.giftCardWooPurchase.updateMany).toHaveBeenCalledTimes(2)
    const release = mocks.prisma.giftCardWooPurchase.updateMany.mock.calls[1][0]
    expect(release.data).toEqual({ issuedAt: null })
    expect(release.where).toMatchObject({ status: 'PENDING', paid: true, giftCardId: null })
    expect(storeRow).toMatchObject({ status: 'PENDING', issuedAt: null })
  })

  it('compensates (voids the minted card) when the link update loses a race', async () => {
    setExisting({ status: 'PENDING', paid: true })
    let writeCalls = 0
    mocks.prisma.giftCardWooPurchase.updateMany.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => {
        writeCalls += 1
        if (writeCalls === 1) {
          // Claim succeeds.
          storeRow = { ...storeRow!, ...data }
          return { count: 1 }
        }
        // Link (and release) fail — purchase changed out from under the claim.
        return { count: 0 }
      },
    )
    mocks.prisma.giftCard.findFirst.mockResolvedValue(cardRow())
    const result = await issueWooGiftCardPurchase('v1', 'p1')
    expect(result.status).toBe(409)
    expect(mocks.prisma.giftCard.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'c1', status: { in: ['ISSUED', 'SENT'] } }),
        data: expect.objectContaining({ status: 'VOIDED' }),
      }),
    )
    expect(mocks.syncGiftCardMembership).toHaveBeenCalledWith('c1')
  })

  it('releases the claim and voids the minted card when the link phase throws', async () => {
    setExisting({ status: 'PENDING', paid: true, issuedAt: null })
    let writeCalls = 0
    mocks.prisma.giftCardWooPurchase.updateMany.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => {
        writeCalls += 1
        if (writeCalls === 1) {
          // Claim succeeds.
          storeRow = { ...storeRow!, ...data }
          return { count: 1 }
        }
        if (writeCalls === 2) {
          // Link phase throws (e.g. transient DB failure).
          throw new Error('db down during link')
        }
        storeRow = { ...storeRow!, ...data }
        return { count: 1 }
      },
    )
    mocks.prisma.giftCard.findFirst.mockResolvedValue(cardRow())
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const result = await issueWooGiftCardPurchase('v1', 'p1')
    expect(result.status).toBe(500)
    expect(result.body.error).toContain('ISSUE FAILED AFTER CARD MINTED')
    expect(writeCalls).toBe(3) // claim, throwing link, release claim
    const release = mocks.prisma.giftCardWooPurchase.updateMany.mock.calls[2][0]
    expect(release.data).toEqual({ issuedAt: null })
    expect(storeRow).toMatchObject({ status: 'PENDING', issuedAt: null, giftCardId: null })
    expect(mocks.prisma.giftCard.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'c1', status: { in: ['ISSUED', 'SENT'] } }),
        data: expect.objectContaining({ status: 'VOIDED' }),
      }),
    )
    expect(mocks.syncGiftCardMembership).toHaveBeenCalledWith('c1')
    spy.mockRestore()
  })

  it('reclaims a stale abandoned claim for ISSUE (release/reclaim instead of wedging)', async () => {
    const staleClaimAt = new Date('2026-12-23T01:00:00.000Z')
    setExisting({ status: 'PENDING', paid: true, issuedAt: staleClaimAt })
    const result = await issueWooGiftCardPurchase('v1', 'p1', {
      now: new Date('2026-12-23T01:10:00.000Z'),
    })
    expect(result.status).toBe(200)
    const claim = mocks.prisma.giftCardWooPurchase.updateMany.mock.calls[0][0]
    expect(claim.where).toMatchObject({ status: 'PENDING', paid: true, issuedAt: staleClaimAt })
    expect(claim.data.issuedAt).toBeInstanceOf(Date)
    expect(claim.data.issuedAt).not.toEqual(staleClaimAt)
    expect(mocks.issuePremade).toHaveBeenCalledTimes(1)
    expect(storeRow).toMatchObject({ status: 'ISSUED', giftCardId: 'c1' })
  })

  it('keeps a fresh in-flight claim busy (no reclaim, no draft consumed)', async () => {
    const claimedAt = new Date('2026-12-23T01:00:00.000Z')
    setExisting({ status: 'PENDING', paid: true, issuedAt: claimedAt })
    const result = await issueWooGiftCardPurchase('v1', 'p1', {
      now: new Date('2026-12-23T01:02:00.000Z'),
    })
    expect(result.status).toBe(409)
    expect(result.body.error).toContain('PURCHASE IS BEING ISSUED — RETRY')
    expect(mocks.prisma.giftCardWooPurchase.findFirst).toHaveBeenCalledTimes(2)
    expect(mocks.prisma.giftCardWooPurchase.updateMany).not.toHaveBeenCalled()
    expect(mocks.issuePremade).not.toHaveBeenCalled()
  })
})

describe('voidWooGiftCardPurchase', () => {
  it('voids an issued card and purchase conditionally, logging history', async () => {
    setExisting({
      status: 'ISSUED',
      paid: true,
      giftCardId: 'c1',
      issuedAt: new Date('2026-12-23T01:00:00.000Z'),
    })
    const result = await voidWooGiftCardPurchase('v1', 'p1', { actorName: 'BEA' })
    expect(result.status).toBe(200)
    const cardCall = mocks.prisma.giftCard.updateMany.mock.calls[0][0]
    expect(cardCall.data.status).toBe('VOIDED')
    expect(cardCall.data.history.at(-1).note).toContain('WOO PURCHASE VOIDED')
    expect(cardCall.data.history.at(-1).note).toContain('BY BEA')
    const purchaseCall = mocks.prisma.giftCardWooPurchase.updateMany.mock.calls[0][0]
    expect(purchaseCall.where).toEqual({
      id: 'p1',
      venueId: 'v1',
      status: 'ISSUED',
      deletedAt: null,
      paid: true,
      giftCardId: 'c1',
      issuedAt: new Date('2026-12-23T01:00:00.000Z'),
    })
    expect(purchaseCall.data).toMatchObject({
      status: 'VOIDED',
      voidedAt: expect.any(Date),
    })
    expect(mocks.syncGiftCardMembership).toHaveBeenCalledWith('c1')
  })

  it('cancels a pending purchase without touching a card and with guarded update', async () => {
    setExisting({ status: 'PENDING', paid: false })
    const result = await voidWooGiftCardPurchase('v1', 'p1')
    expect(result.status).toBe(200)
    const call = mocks.prisma.giftCardWooPurchase.updateMany.mock.calls[0][0]
    expect(call.where).toMatchObject({
      status: 'PENDING',
      paid: false,
      giftCardId: null,
      issuedAt: null,
    })
    expect(call.data.status).toBe('CANCELLED')
    expect(mocks.prisma.giftCard.updateMany).not.toHaveBeenCalled()
  })

  it('is idempotent on VOIDED and refuses REDEEMED/EXPIRED cards', async () => {
    setExisting({ status: 'VOIDED', paid: true, giftCardId: 'c1' })
    expect((await voidWooGiftCardPurchase('v1', 'p1')).status).toBe(200)

    setExisting({ status: 'ISSUED', paid: true, giftCardId: 'c1', issuedAt: new Date() })
    mocks.prisma.giftCard.findFirst.mockResolvedValue(cardRow({ status: 'EXPIRED' }))
    const res = await voidWooGiftCardPurchase('v1', 'p1')
    expect(res.status).toBe(409)
    expect(mocks.prisma.giftCard.updateMany).not.toHaveBeenCalled()
    expect(mocks.prisma.giftCardWooPurchase.updateMany).not.toHaveBeenCalled()
  })

  it('does not clobber a purchase that changed after the read (conditional void race)', async () => {
    setExisting({
      status: 'ISSUED',
      paid: true,
      giftCardId: 'c1',
      issuedAt: new Date('2026-12-23T01:00:00.000Z'),
    })
    let writes = 0
    mocks.prisma.giftCardWooPurchase.updateMany.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => {
        writes += 1
        if (writes === 1) {
          // Another request voided it first.
          storeRow = purchaseRow({ ...storeRow!, ...data, voidedAt: new Date() })
          return { count: 0 }
        }
        storeRow = { ...storeRow!, ...data }
        return { count: 1 }
      },
    )
    const res = await voidWooGiftCardPurchase('v1', 'p1')
    expect(res.status).toBe(200)
    expect(writes).toBe(1) // second read sees VOIDED -> idempotent return
    expect(storeRow?.status).toBe('VOIDED')
  })

  it('refuses to cancel a PENDING purchase with a fresh in-flight ISSUE claim', async () => {
    const claimedAt = new Date('2026-12-23T01:00:00.000Z')
    setExisting({
      status: 'PENDING',
      paid: true,
      issuedAt: claimedAt,
    })
    const res = await voidWooGiftCardPurchase('v1', 'p1', {
      now: new Date('2026-12-23T01:02:00.000Z'),
    })
    expect(res.status).toBe(409)
    expect(res.body.error).toContain('PURCHASE IS BEING ISSUED')
    expect(mocks.prisma.giftCardWooPurchase.updateMany).not.toHaveBeenCalled()
  })

  it('cancels a PENDING purchase after releasing a stale abandoned ISSUE claim', async () => {
    const staleClaimAt = new Date('2026-12-23T01:00:00.000Z')
    setExisting({ status: 'PENDING', paid: false, issuedAt: staleClaimAt })
    const res = await voidWooGiftCardPurchase('v1', 'p1', {
      now: new Date('2026-12-23T01:10:00.000Z'),
    })
    expect(res.status).toBe(200)
    expect(res.body.purchase).toMatchObject({ status: 'CANCELLED' })
    expect(mocks.prisma.giftCardWooPurchase.updateMany).toHaveBeenCalledTimes(2)
    const release = mocks.prisma.giftCardWooPurchase.updateMany.mock.calls[0][0]
    expect(release.where).toMatchObject({ status: 'PENDING', issuedAt: staleClaimAt })
    expect(release.data).toEqual({ issuedAt: null })
    expect(mocks.prisma.giftCardWooPurchase.updateMany.mock.calls[1][0].data).toMatchObject({
      status: 'CANCELLED',
    })
    expect(storeRow?.status).toBe('CANCELLED')
  })
})

describe('isWooPurchaseClaimStale', () => {
  it('treats claims older than the named timeout as stale, recent/absent as live', () => {
    const now = new Date('2026-12-23T02:00:00.000Z')
    expect(isWooPurchaseClaimStale(null, now)).toBe(false)
    expect(isWooPurchaseClaimStale(undefined, now)).toBe(false)
    expect(
      isWooPurchaseClaimStale(
        new Date(now.getTime() - WOO_PURCHASE_ISSUE_CLAIM_TIMEOUT_MS),
        now,
      ),
    ).toBe(false)
    expect(
      isWooPurchaseClaimStale(
        new Date(now.getTime() - WOO_PURCHASE_ISSUE_CLAIM_TIMEOUT_MS - 1),
        now,
      ),
    ).toBe(true)
    expect(isWooPurchaseClaimStale('not-a-date', now)).toBe(true)
    expect(WOO_PURCHASE_ISSUE_CLAIM_TIMEOUT_MS).toBe(5 * 60 * 1000)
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
