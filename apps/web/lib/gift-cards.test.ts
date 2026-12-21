import { beforeEach, describe, it, expect, vi } from 'vitest'
import {
  deleteGiftCards,
  giftCardNumberForYear,
  parseGiftCardNumber,
  premadeCards,
} from './gift-cards'

const mocks = vi.hoisted(() => ({
  prisma: {
    venue: { findUnique: vi.fn() },
    giftCard: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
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
  mocks.prisma.giftCard.findFirst.mockResolvedValue(null)
  mocks.prisma.giftCard.findMany.mockResolvedValue([])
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
})
