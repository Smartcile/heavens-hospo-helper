import { beforeEach, describe, it, expect, vi } from 'vitest'
import {
  createGiftCardsFromSwiftPos,
  deleteGiftCards,
  giftCardNumberForYear,
  issuePremade,
  nextDraft,
  nextPremadeNumber,
  parseGiftCardNumber,
  premadeCards,
  reconcileGiftCardsWithSwiftPos,
  replaceGiftCard,
} from './gift-cards'
import { syncGiftCardMembership } from './customer-memberships.server'

vi.mock('./gift-card-issue', () => ({
  issueGiftCardPdf: vi.fn(async ({ number }: { number: string }) => `/tmp/Gift Card - ${number}.pdf`),
}))
vi.mock('./customer-memberships.server', () => ({
  syncGiftCardMembership: vi.fn(async () => ({ ok: true })),
}))

const mocks = vi.hoisted(() => ({
  prisma: {
    venue: { findUnique: vi.fn() },
    giftCardWooPurchase: { findFirst: vi.fn() },
    giftCard: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      createMany: vi.fn(),
      updateMany: vi.fn(),
    },
    customerMembership: { updateMany: vi.fn() },
    $transaction: vi.fn(),
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))

const currentYear = new Date().getUTCFullYear()

beforeEach(() => {
  vi.clearAllMocks()
  mocks.prisma.venue.findUnique.mockResolvedValue({ timezone: 'UTC' })
  mocks.prisma.giftCardWooPurchase.findFirst.mockResolvedValue(null)
  mocks.prisma.giftCard.findFirst.mockResolvedValue(null)
  mocks.prisma.giftCard.findMany.mockResolvedValue([])
  mocks.prisma.giftCard.create.mockImplementation(async ({ data }: { data: { number: string } }) => ({
    id: `id-${data.number}`,
    number: data.number,
  }))
  mocks.prisma.giftCard.createMany.mockResolvedValue({ count: 1 })
  mocks.prisma.giftCard.updateMany.mockResolvedValue({ count: 1 })
  mocks.prisma.customerMembership.updateMany.mockResolvedValue({ count: 0 })
  mocks.prisma.$transaction.mockImplementation(async (cb: (tx: typeof mocks.prisma) => unknown) =>
    cb(mocks.prisma),
  )
})

describe('giftCardNumberForYear', () => {
  it('formats sequence 1 as 0001', () => {
    expect(giftCardNumberForYear(2026, 1)).toBe('20260001')
  })

  it('formats sequence 42 as 0042', () => {
    expect(giftCardNumberForYear(2026, 42)).toBe('20260042')
  })

  it('formats sequence 9999 with zero padding', () => {
    expect(giftCardNumberForYear(2026, 9999)).toBe('20269999')
  })

  it('handles different years', () => {
    expect(giftCardNumberForYear(2025, 100)).toBe('20250100')
  })
})

describe('parseGiftCardNumber', () => {
  it('parses valid number', () => {
    expect(parseGiftCardNumber('20260001')).toEqual({ year: 2026, sequence: 1 })
  })

  it('parses number with larger sequence', () => {
    expect(parseGiftCardNumber('20260123')).toEqual({ year: 2026, sequence: 123 })
  })

  it('returns null for invalid format', () => {
    expect(parseGiftCardNumber('abc')).toBeNull()
  })

  it('returns null for wrong length', () => {
    expect(parseGiftCardNumber('20261')).toBeNull()
  })

  it('returns null for non-numeric', () => {
    expect(parseGiftCardNumber('ABCD0001')).toBeNull()
  })
})

describe('premadeCards', () => {
  it('defaults to the current venue year when year is omitted', async () => {
    await premadeCards('v1', 2)
    expect(mocks.prisma.giftCard.createMany).toHaveBeenCalledWith({
      data: [
        { venueId: 'v1', number: `${currentYear}0001`, amount: 0, status: 'DRAFT' },
        { venueId: 'v1', number: `${currentYear}0002`, amount: 0, status: 'DRAFT' },
      ],
    })
  })

  it('creates a future year series when requested', async () => {
    const futureYear = currentYear + 1
    mocks.prisma.giftCard.findMany.mockResolvedValue([{ number: `${futureYear}0004` }])
    const numbers = await premadeCards('v1', 3, 0, futureYear)
    expect(numbers).toEqual([
      `${futureYear}0005`,
      `${futureYear}0006`,
      `${futureYear}0007`,
    ])
    expect(mocks.prisma.giftCard.createMany).toHaveBeenCalledWith({
      data: [
        { venueId: 'v1', number: `${futureYear}0005`, amount: 0, status: 'DRAFT' },
        { venueId: 'v1', number: `${futureYear}0006`, amount: 0, status: 'DRAFT' },
        { venueId: 'v1', number: `${futureYear}0007`, amount: 0, status: 'DRAFT' },
      ],
    })
  })

  it('includes soft-deleted rows so retired numbers are never reused', async () => {
    await premadeCards('v1', 1, 0, currentYear)
    const query = mocks.prisma.giftCard.findMany.mock.calls[0][0]
    expect(query.where).toEqual({
      venueId: 'v1',
      number: { startsWith: String(currentYear) },
    })
    expect(query.where.deletedAt).toBeUndefined()

    // The highest row is a soft-deleted card — the next sequence is max+1.
    mocks.prisma.giftCard.findMany.mockResolvedValueOnce([
      { number: `${currentYear}0009` },
      { number: `${currentYear}0003` },
    ])
    await premadeCards('v1', 2, 0, currentYear)
    const data = mocks.prisma.giftCard.createMany.mock.calls[1][0].data
    expect(data.map((row: { number: string }) => row.number)).toEqual([
      `${currentYear}0010`,
      `${currentYear}0011`,
    ])
  })

  it.each([
    ['past year', () => currentYear - 1],
    ['too far ahead', () => currentYear + 4],
    ['non-integer year', () => currentYear + 0.5],
    ['string year', () => String(currentYear + 1)],
  ])('rejects an invalid year (%s)', async (_label, makeYear) => {
    await expect(premadeCards('v1', 1, 0, makeYear() as number)).rejects.toThrow(/YEAR MUST BE/)
    expect(mocks.prisma.giftCard.createMany).not.toHaveBeenCalled()
  })

  it.each([0, 1001, 1.5])('rejects an invalid count (%s)', async (count) => {
    await expect(premadeCards('v1', count)).rejects.toThrow(/Count must be between 1 and 1000/)
    expect(mocks.prisma.giftCard.createMany).not.toHaveBeenCalled()
  })
})

describe('deleteGiftCards', () => {
  it('dedupes ids, soft-deletes DRAFT + VOIDED and deactivates memberships in one transaction', async () => {
    mocks.prisma.giftCard.findMany.mockResolvedValue([
      { id: 'c1', number: '20260001', status: 'DRAFT' },
      { id: 'c2', number: '20260002', status: 'VOIDED' },
    ])
    mocks.prisma.giftCard.updateMany.mockResolvedValue({ count: 2 })

    const result = await deleteGiftCards('v1', ['c1', 'c1', 'c2'])

    expect(result).toEqual({ deleted: 2, skipped: [] })
    expect(mocks.prisma.giftCard.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['c1', 'c2'] }, venueId: 'v1', deletedAt: null },
      select: { id: true, number: true, status: true },
    })
    expect(mocks.prisma.giftCard.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ['c1', 'c2'] },
        venueId: 'v1',
        deletedAt: null,
        status: { in: ['DRAFT', 'VOIDED'] },
      },
      data: { deletedAt: expect.any(Date) },
    })
    expect(mocks.prisma.customerMembership.updateMany).toHaveBeenCalledWith({
      where: { venueId: 'v1', giftCardId: { in: ['c1', 'c2'] } },
      data: { isActive: false },
    })
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1)
  })

  it('skips ISSUED/SENT/REDEEMED/EXPIRED cards instead of voiding them', async () => {
    mocks.prisma.giftCard.findMany.mockResolvedValue([
      { id: 'd1', number: '20260001', status: 'DRAFT' },
      { id: 'v1', number: '20260002', status: 'VOIDED' },
      { id: 'i1', number: '20260003', status: 'ISSUED' },
      { id: 's1', number: '20260004', status: 'SENT' },
      { id: 'r1', number: '20260005', status: 'REDEEMED' },
      { id: 'e1', number: '20260006', status: 'EXPIRED' },
    ])
    mocks.prisma.giftCard.updateMany.mockResolvedValue({ count: 2 })

    const result = await deleteGiftCards('v1', ['d1', 'v1', 'i1', 's1', 'r1', 'e1'])

    expect(result.deleted).toBe(2)
    expect(result.skipped).toEqual([
      { id: 'i1', number: '20260003', status: 'ISSUED' },
      { id: 's1', number: '20260004', status: 'SENT' },
      { id: 'r1', number: '20260005', status: 'REDEEMED' },
      { id: 'e1', number: '20260006', status: 'EXPIRED' },
    ])
    expect(mocks.prisma.giftCard.updateMany.mock.calls[0][0].where.id).toEqual({ in: ['d1', 'v1'] })
  })

  it('does nothing when no card is deletable', async () => {
    mocks.prisma.giftCard.findMany.mockResolvedValue([
      { id: 'i1', number: '20260001', status: 'ISSUED' },
    ])
    const result = await deleteGiftCards('v1', ['i1'])
    expect(result).toEqual({
      deleted: 0,
      skipped: [{ id: 'i1', number: '20260001', status: 'ISSUED' }],
    })
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('skips a card issued between selection and deletion (conditional update)', async () => {
    mocks.prisma.giftCard.findMany
      .mockResolvedValueOnce([
        { id: 'c1', number: '20260001', status: 'DRAFT' },
        { id: 'c2', number: '20260002', status: 'DRAFT' },
      ])
      .mockResolvedValueOnce([
        { id: 'c1', number: '20260001', status: 'DRAFT', deletedAt: new Date() },
        { id: 'c2', number: '20260002', status: 'ISSUED', deletedAt: null },
      ])
    mocks.prisma.giftCard.updateMany.mockResolvedValue({ count: 1 })

    const result = await deleteGiftCards('v1', ['c1', 'c2'])

    expect(result).toEqual({
      deleted: 1,
      skipped: [{ id: 'c2', number: '20260002', status: 'ISSUED' }],
    })
    expect(mocks.prisma.customerMembership.updateMany).toHaveBeenCalledWith({
      where: { venueId: 'v1', giftCardId: { in: ['c1'] } },
      data: { isActive: false },
    })
  })

  it('rejects empty, invalid and over-cap id lists', async () => {
    await expect(deleteGiftCards('v1', [])).rejects.toThrow('Select at least one gift card')
    await expect(deleteGiftCards('v1', 'c1')).rejects.toThrow('Select at least one gift card')
    await expect(deleteGiftCards('v1', [123])).rejects.toThrow('Select at least one gift card')
    const tooMany = Array.from({ length: 501 }, (_, i) => `c${i}`)
    await expect(deleteGiftCards('v1', tooMany)).rejects.toThrow('Too many cards — max 500')
    expect(mocks.prisma.giftCard.findMany).not.toHaveBeenCalled()
  })

  it('keeps refusing reconciled ISSUED cards (only DRAFT / VOIDED are deletable)', async () => {
    mocks.prisma.giftCard.findMany.mockResolvedValue([
      { id: 'r1', number: '20260001', status: 'ISSUED' },
    ])
    const result = await deleteGiftCards('v1', ['r1'])
    expect(result).toEqual({
      deleted: 0,
      skipped: [{ id: 'r1', number: '20260001', status: 'ISSUED' }],
    })
    expect(mocks.prisma.giftCard.updateMany).not.toHaveBeenCalled()
  })
})

describe('next-year DRAFTs wait and premaking continues the current series (#581)', () => {
  it('nextDraft only considers current-year or older DRAFT cards', async () => {
    mocks.prisma.giftCard.findFirst.mockResolvedValue(null)
    await nextDraft('v1')
    const call = mocks.prisma.giftCard.findFirst.mock.calls[0][0]
    expect(call.where).toEqual({
      venueId: 'v1',
      status: 'DRAFT',
      deletedAt: null,
      number: { lt: String(currentYear + 1) },
    })
    expect(call.orderBy).toEqual({ number: 'asc' })
    expect(call.select).toEqual({ id: true, number: true })
  })

  it('premakes the next current-year number (e.g. 20260201) instead of claiming a 2027 draft', async () => {
    mocks.prisma.giftCard.findMany.mockImplementation(
      async (args: { where?: { number?: { startsWith?: string } } }) => {
        if (args?.where?.number?.startsWith === String(currentYear)) {
          return [{ number: `${currentYear}0200` }]
        }
        // A 2027 draft exists in the DB, but no current-year draft remains.
        return [{ number: `${currentYear + 1}0001` }]
      },
    )
    mocks.prisma.giftCard.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'new-card', number: `${currentYear}0201` })
    mocks.prisma.giftCard.updateMany.mockResolvedValue({ count: 1 })

    const issued = await issuePremade('v1', { amount: 50 })

    expect(issued).toMatchObject({ id: 'new-card', number: `${currentYear}0201` })
    expect(mocks.prisma.giftCard.createMany).toHaveBeenCalledWith({
      data: [{ venueId: 'v1', number: `${currentYear}0201`, amount: 0, status: 'DRAFT' }],
    })
    expect(mocks.prisma.giftCard.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'new-card', status: 'DRAFT', deletedAt: null },
        data: expect.objectContaining({ status: 'ISSUED', issuedAt: expect.any(Date) }),
      }),
    )
    for (const [call] of mocks.prisma.giftCard.findFirst.mock.calls) {
      expect(call.where.number).toEqual({ lt: String(currentYear + 1) })
    }
  })

  it('nextPremadeNumber previews the current-year continuation (20260201)', async () => {
    mocks.prisma.giftCard.findMany.mockResolvedValue([{ number: `${currentYear}0200` }])
    await expect(nextPremadeNumber('v1')).resolves.toBe(`${currentYear}0201`)
  })

  it('replaceGiftCard refuses a SwiftPOS-reconciled card', async () => {
    mocks.prisma.giftCard.findFirst.mockResolvedValue({
      id: 'c1',
      venueId: 'v1',
      number: '20260001',
      status: 'ISSUED',
      amount: 50,
      replacesId: null,
      swiftPosReconciledAt: new Date('2026-12-22T00:00:00.000Z'),
      history: [],
    })
    await expect(replaceGiftCard('c1', { reason: 'wrong name' })).rejects.toThrow(
      /REDEEM IN SWIFT POS/,
    )
    expect(mocks.prisma.giftCard.updateMany).not.toHaveBeenCalled()
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('replaceGiftCard refuses a Woo-purchase-linked card (including VOIDED/CANCELLED)', async () => {
    for (const status of ['ISSUED', 'VOIDED', 'CANCELLED']) {
      mocks.prisma.giftCard.updateMany.mockClear()
      mocks.prisma.$transaction.mockClear()
      mocks.prisma.giftCard.findFirst.mockResolvedValue({
        id: 'c1',
        venueId: 'v1',
        number: '20260001',
        status: 'ISSUED',
        amount: 50,
        replacesId: null,
        swiftPosReconciledAt: null,
        history: [],
      })
      mocks.prisma.giftCardWooPurchase.findFirst.mockResolvedValue({ status })
      await expect(replaceGiftCard('c1', { reason: 'wrong name' })).rejects.toThrow(
        /AWAITING SWIFT POS CREDIT|LINKED TO A .* WOOCOMMERCE PURCHASE/,
      )
      expect(mocks.prisma.giftCard.updateMany).not.toHaveBeenCalled()
      expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
    }
  })
})

describe('reconcileGiftCardsWithSwiftPos', () => {
  const now = new Date('2026-12-22T00:00:00.000Z')

  function draft(overrides: Record<string, unknown> = {}) {
    return {
      id: 'c1',
      number: '20260108',
      status: 'DRAFT',
      history: [],
      ...overrides,
    }
  }

  it('marks selected DRAFT cards ISSUED with the POS balance snapshot, provenance and POS_RECONCILED history', async () => {
    mocks.prisma.giftCard.findMany.mockResolvedValue([
      draft({ id: 'c1', number: '20260108', history: [] }),
      draft({
        id: 'c2',
        number: '20260001',
        history: [{ at: '2026-01-01T00:00:00.000Z', type: 'CREATED', note: 'PREMAKE' }],
      }),
    ])
    mocks.prisma.giftCard.updateMany.mockResolvedValue({ count: 1 })

    const result = await reconcileGiftCardsWithSwiftPos({
      venueId: 'v1',
      cardIds: ['c1', 'c2', 'c1'],
      actor: 'BEA',
      posBalances: { c1: 50, c2: 0 },
      posState: 'OK',
      posFetchedAt: '2026-12-22T00:00:00.000Z',
      now,
    })

    expect(result).toEqual({ reconciled: 2, reconciledIds: ['c1', 'c2'], skipped: [] })
    expect(mocks.prisma.giftCard.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['c1', 'c2'] }, venueId: 'v1', deletedAt: null },
      select: { id: true, number: true, status: true, history: true },
    })

    const first = mocks.prisma.giftCard.updateMany.mock.calls[0][0]
    expect(first.where).toEqual({ id: 'c1', venueId: 'v1', status: 'DRAFT', deletedAt: null })
    expect(first.data).toMatchObject({
      status: 'ISSUED',
      amount: 50,
      redeemedAmount: 0,
      redeemedAt: null,
      issuedAt: null,
      pdfPath: null,
      swiftPosReconciledAt: now,
      swiftPosReconciledSource: 'POS_BALANCE',
      swiftPosReconciledBy: 'BEA',
    })
    expect(first.data.number).toBeUndefined()
    expect(first.data.history).toHaveLength(1)
    expect(first.data.history[0]).toMatchObject({ type: 'POS_RECONCILED' })
    expect(first.data.history[0].note).toContain('$50.00')
    expect(first.data.history[0].note).toContain('POS POINTS BALANCE (1 POINT = $1)')
    expect(first.data.history[0].note).toContain('POS READ 2026-12-22T00:00:00.000Z')
    expect(first.data.history[0].note).toContain('CARD #20260108')
    expect(first.data.history[0].note).toContain('BY BEA')

    const second = mocks.prisma.giftCard.updateMany.mock.calls[1][0]
    expect(second.data).toMatchObject({
      status: 'ISSUED',
      amount: 0,
      redeemedAmount: 0,
      issuedAt: null,
      pdfPath: null,
      swiftPosReconciledAt: now,
      swiftPosReconciledSource: 'MANUAL',
      swiftPosReconciledBy: 'BEA',
    })
    expect(second.data.history).toHaveLength(2)
    expect(second.data.history[1]).toMatchObject({ type: 'POS_RECONCILED' })
    expect(second.data.history[1].note).toContain('MANUAL SELECTION')
    expect(second.data.history[1].note).toContain('$0.00')
    expect(second.data.history[1].note).toContain('CARD #20260001')
  })

  it('is idempotent: a repeat apply skips cards that are no longer DRAFT and reports them', async () => {
    mocks.prisma.giftCard.findMany
      .mockResolvedValueOnce([draft()])
      .mockResolvedValueOnce([draft({ status: 'ISSUED' })])
    mocks.prisma.giftCard.updateMany.mockResolvedValue({ count: 1 })

    const first = await reconcileGiftCardsWithSwiftPos({
      venueId: 'v1',
      cardIds: ['c1'],
      posBalances: { c1: 20 },
      now,
    })
    expect(first).toEqual({ reconciled: 1, reconciledIds: ['c1'], skipped: [] })

    const second = await reconcileGiftCardsWithSwiftPos({
      venueId: 'v1',
      cardIds: ['c1', 'missing'],
      posBalances: { c1: 20 },
      now,
    })
    expect(second).toEqual({
      reconciled: 0,
      reconciledIds: [],
      skipped: [{ id: 'c1', number: '20260108', status: 'ISSUED' }],
    })
    expect(mocks.prisma.giftCard.updateMany).toHaveBeenCalledTimes(1)
  })

  it('skips non-DRAFT cards from the initial read', async () => {
    mocks.prisma.giftCard.findMany.mockResolvedValue([
      draft({ id: 'c1', status: 'ISSUED' }),
      draft({ id: 'c2', number: '20260002', status: 'REDEEMED' }),
    ])
    const result = await reconcileGiftCardsWithSwiftPos({ venueId: 'v1', cardIds: ['c1', 'c2'] })
    expect(result.reconciled).toBe(0)
    expect(result.skipped).toEqual([
      { id: 'c1', number: '20260108', status: 'ISSUED' },
      { id: 'c2', number: '20260002', status: 'REDEEMED' },
    ])
    expect(mocks.prisma.giftCard.updateMany).not.toHaveBeenCalled()
  })

  it('reports a conditional-update race with the fresh status instead of reconciled', async () => {
    mocks.prisma.giftCard.findMany
      .mockResolvedValueOnce([draft()])
      .mockResolvedValueOnce([
        { id: 'c1', number: '20260108', status: 'ISSUED', deletedAt: null },
      ])
    mocks.prisma.giftCard.updateMany.mockResolvedValue({ count: 0 })

    const result = await reconcileGiftCardsWithSwiftPos({
      venueId: 'v1',
      cardIds: ['c1'],
      posBalances: { c1: 50 },
      now,
    })

    expect(result).toEqual({
      reconciled: 0,
      reconciledIds: [],
      skipped: [{ id: 'c1', number: '20260108', status: 'ISSUED' }],
    })
    expect(mocks.prisma.giftCard.findMany.mock.calls[1][0]).toEqual({
      where: { id: { in: ['c1'] }, venueId: 'v1' },
      select: { id: true, number: true, status: true, deletedAt: true },
    })
  })

  it('works manually with $0 and notes POS unavailability when POS is disconnected', async () => {
    mocks.prisma.giftCard.findMany.mockResolvedValue([draft({ id: 'c1', number: '20260001' })])
    mocks.prisma.giftCard.updateMany.mockResolvedValue({ count: 1 })

    const result = await reconcileGiftCardsWithSwiftPos({
      venueId: 'v1',
      cardIds: ['c1'],
      posBalances: {},
      posState: 'NOT_CONNECTED',
      posFetchedAt: null,
      now,
    })

    expect(result.reconciled).toBe(1)
    const call = mocks.prisma.giftCard.updateMany.mock.calls[0][0]
    expect(call.data).toMatchObject({
      status: 'ISSUED',
      amount: 0,
      swiftPosReconciledSource: 'MANUAL',
      swiftPosReconciledBy: null,
    })
    expect(call.data.history[0].note).toContain('MANUAL SELECTION')
    expect(call.data.history[0].note).toContain('POS NOT_CONNECTED')
  })

  it('rejects empty, invalid and over-cap id lists without touching the DB', async () => {
    await expect(reconcileGiftCardsWithSwiftPos({ venueId: 'v1', cardIds: [] })).rejects.toThrow(
      'Select at least one gift card',
    )
    await expect(
      reconcileGiftCardsWithSwiftPos({ venueId: 'v1', cardIds: 'c1' }),
    ).rejects.toThrow('Select at least one gift card')
    await expect(
      reconcileGiftCardsWithSwiftPos({ venueId: 'v1', cardIds: [123] }),
    ).rejects.toThrow('Select at least one gift card')
    const tooMany = Array.from({ length: 501 }, (_, i) => `c${i}`)
    await expect(
      reconcileGiftCardsWithSwiftPos({ venueId: 'v1', cardIds: tooMany }),
    ).rejects.toThrow('Too many cards — max 500')
    expect(mocks.prisma.giftCard.findMany).not.toHaveBeenCalled()
    expect(mocks.prisma.giftCard.updateMany).not.toHaveBeenCalled()
  })

  it('scopes the read and conditional update to the requested venue', async () => {
    // Foreign-venue / missing ids are not returned by the venue-scoped read.
    mocks.prisma.giftCard.findMany.mockResolvedValue([])
    const result = await reconcileGiftCardsWithSwiftPos({
      venueId: 'v1',
      cardIds: ['foreign-card'],
      posBalances: { 'foreign-card': 99 },
    })
    expect(result).toEqual({ reconciled: 0, reconciledIds: [], skipped: [] })
    expect(mocks.prisma.giftCard.findMany.mock.calls[0][0].where).toEqual({
      id: { in: ['foreign-card'] },
      venueId: 'v1',
      deletedAt: null,
    })
    expect(mocks.prisma.giftCard.updateMany).not.toHaveBeenCalled()
  })
})

describe('createGiftCardsFromSwiftPos (#568 Phase 4)', () => {
  const now = new Date('2026-12-22T00:00:00.000Z')

  it('creates selected missing cards ISSUED with POS balance snapshot, provenance and POS_RECONCILED history', async () => {
    mocks.prisma.giftCard.findMany.mockResolvedValue([])

    const result = await createGiftCardsFromSwiftPos({
      venueId: 'v1',
      memberNumbers: [20260010, 1002],
      posBalances: { '20260010': 50, '1002': null },
      posState: 'OK',
      posFetchedAt: '2026-12-22T00:00:00.000Z',
      actor: 'BEA',
      now,
    })

    expect(result).toEqual({
      created: 2,
      createdCards: [
        { id: 'id-20260010', memberNumber: 20260010, number: '20260010', amount: 50 },
        { id: 'id-1002', memberNumber: 1002, number: '1002', amount: 0 },
      ],
      skipped: [],
    })
    expect(mocks.prisma.giftCard.findMany).toHaveBeenCalledWith({
      where: { venueId: 'v1', number: { in: ['20260010', '1002'] } },
      select: { id: true, number: true, status: true, deletedAt: true },
    })

    const first = mocks.prisma.giftCard.create.mock.calls[0][0]
    expect(first.select).toEqual({ id: true, number: true })
    expect(first.data).toMatchObject({
      venueId: 'v1',
      number: '20260010',
      status: 'ISSUED',
      amount: 50,
      redeemedAmount: 0,
      redeemedAt: null,
      issuedAt: null,
      pdfPath: null,
      swiftPosReconciledAt: now,
      swiftPosReconciledSource: 'POS_BALANCE',
      swiftPosReconciledBy: 'BEA',
    })
    expect(first.data.history).toHaveLength(1)
    expect(first.data.history[0]).toMatchObject({ type: 'POS_RECONCILED' })
    expect(first.data.history[0].note).toContain('CREATED FROM SWIFT POS')
    expect(first.data.history[0].note).toContain('$50.00')
    expect(first.data.history[0].note).toContain('POS POINTS BALANCE (1 POINT = $1)')
    expect(first.data.history[0].note).toContain('POS READ 2026-12-22T00:00:00.000Z')
    expect(first.data.history[0].note).toContain('CARD #20260010')
    expect(first.data.history[0].note).toContain('BY BEA')

    const second = mocks.prisma.giftCard.create.mock.calls[1][0]
    expect(second.data).toMatchObject({
      venueId: 'v1',
      number: '1002',
      status: 'ISSUED',
      amount: 0,
      redeemedAmount: 0,
      issuedAt: null,
      pdfPath: null,
      swiftPosReconciledSource: 'POS_MISSING',
      swiftPosReconciledBy: 'BEA',
    })
    expect(second.data.history[0].note).toContain('CREATED FROM SWIFT POS')
    expect(second.data.history[0].note).toContain('$0.00')
    expect(second.data.history[0].note).toContain('POS POINTS BALANCE NOT PROVIDED')
    expect(syncGiftCardMembership).toHaveBeenCalledTimes(2)
  })

  it('is idempotent: skips numbers already in HHH (including soft-deleted rows) and creates only new ones', async () => {
    mocks.prisma.giftCard.findMany.mockResolvedValue([
      { id: 'old', number: '1001', status: 'ISSUED', deletedAt: new Date() },
      { id: 'live', number: '1002', status: 'VOIDED', deletedAt: null },
    ])

    const result = await createGiftCardsFromSwiftPos({
      venueId: 'v1',
      memberNumbers: [1001, 1002, 1003],
      posBalances: { '1001': 10, '1002': 5, '1003': 20 },
      now,
    })

    expect(result.created).toBe(1)
    expect(result.createdCards).toEqual([
      { id: 'id-1003', memberNumber: 1003, number: '1003', amount: 20 },
    ])
    expect(result.skipped).toEqual([
      {
        memberNumber: 1001,
        number: '1001',
        reason: 'NUMBER ALREADY USED BY A DELETED HHH CARD (ISSUED)',
      },
      {
        memberNumber: 1002,
        number: '1002',
        reason: 'NUMBER ALREADY EXISTS IN HHH (VOIDED)',
      },
    ])
    expect(mocks.prisma.giftCard.create).toHaveBeenCalledTimes(1)
  })

  it('skips numbers not in the current SwiftPOS missing list', async () => {
    const result = await createGiftCardsFromSwiftPos({
      venueId: 'v1',
      memberNumbers: [1004],
      posBalances: {},
      now,
    })
    expect(result).toEqual({
      created: 0,
      createdCards: [],
      skipped: [
        {
          memberNumber: 1004,
          number: '1004',
          reason: 'NOT IN THE CURRENT SWIFT POS MISSING LIST',
        },
      ],
    })
    expect(mocks.prisma.giftCard.create).not.toHaveBeenCalled()
  })

  it('reports a unique-constraint race as skipped and rethrows other errors', async () => {
    const race = Object.assign(new Error('unique'), { code: 'P2002' })
    mocks.prisma.giftCard.create.mockRejectedValueOnce(race)

    const result = await createGiftCardsFromSwiftPos({
      venueId: 'v1',
      memberNumbers: [1005],
      posBalances: { '1005': 30 },
      now,
    })
    expect(result).toEqual({
      created: 0,
      createdCards: [],
      skipped: [
        {
          memberNumber: 1005,
          number: '1005',
          reason: 'NUMBER WAS CREATED BY ANOTHER REQUEST',
        },
      ],
    })

    mocks.prisma.giftCard.create.mockRejectedValueOnce(new Error('db down'))
    await expect(
      createGiftCardsFromSwiftPos({
        venueId: 'v1',
        memberNumbers: [1006],
        posBalances: { '1006': 30 },
        now,
      }),
    ).rejects.toThrow('db down')
  })

  it('rejects empty, invalid and over-cap selections without touching the DB', async () => {
    await expect(
      createGiftCardsFromSwiftPos({ venueId: 'v1', memberNumbers: [] }),
    ).rejects.toThrow('Select at least one gift card')
    await expect(
      createGiftCardsFromSwiftPos({ venueId: 'v1', memberNumbers: ['abc'] }),
    ).rejects.toThrow('INVALID SWIFT POS MEMBER NUMBER')
    const tooMany = Array.from({ length: 501 }, (_, i) => i + 1)
    await expect(
      createGiftCardsFromSwiftPos({ venueId: 'v1', memberNumbers: tooMany }),
    ).rejects.toThrow('Too many cards — max 500')
    expect(mocks.prisma.giftCard.findMany).not.toHaveBeenCalled()
    expect(mocks.prisma.giftCard.create).not.toHaveBeenCalled()
  })
})
