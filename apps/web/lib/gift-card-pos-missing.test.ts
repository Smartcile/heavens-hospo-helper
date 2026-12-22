import { describe, expect, it } from 'vitest'
import {
  GIFT_CARD_POS_MISSING_MAX,
  buildGiftCardPosMissingPreview,
  normaliseGiftCardPosMissingMemberNumbers,
} from './gift-card-pos-missing'
import type { GiftCardPosLinkReport, SwiftPosMember } from './swiftpos-members'

function member(
  memberNumber: number,
  pointsBalance: number | null,
  overrides: Partial<SwiftPosMember> = {},
): SwiftPosMember {
  return {
    memberNumber,
    membershipType: 4,
    membershipTypeDescription: 'GIFT CARDS',
    membershipGroup: 1,
    membershipGroupDescription: 'GIFT CARDS',
    membershipStatus: 1,
    accountBalance: 0,
    accountTotalSales: null,
    accountLastSale: null,
    pointsBalance,
    ...overrides,
  }
}

function report(overrides: Partial<GiftCardPosLinkReport> = {}): GiftCardPosLinkReport {
  return {
    venueId: 'v1',
    venueName: 'VENUE V1',
    state: 'OK',
    error: null,
    fetchedAt: '2026-12-22T00:00:00.000Z',
    cached: false,
    summary: {
      cards: 0,
      matched: 0,
      unmatched: 0,
      notConnected: 0,
      draft: 0,
      voided: 0,
      expired: 0,
      categoryMismatch: 0,
      statusMismatch: 0,
      ambiguous: 0,
      posMembers: 0,
      posMembersMatched: 0,
      posMembersUnmatched: 0,
      posGiftCardMembers: 0,
      posGiftCardMembersMatched: 0,
      posGiftCardMembersNotInHhh: 0,
      otherPosMembers: 0,
      balanceProvided: false,
      pointsProvided: true,
      balanceFieldPresent: false,
      pointsFieldPresent: true,
    },
    cards: [],
    posGiftCardsNotInHhh: [],
    ...overrides,
  }
}

describe('buildGiftCardPosMissingPreview (#568 Phase 4)', () => {
  it('builds rows with balance signals, amounts and numeric sorting', () => {
    const preview = buildGiftCardPosMissingPreview({
      report: report({
        posGiftCardsNotInHhh: [
          member(123456, null),
          member(20260010, 42.5),
          member(12, 0),
          member(999, 10),
        ],
      }),
    })

    expect(preview.rows.map((row) => row.number)).toEqual([
      '12',
      '999',
      '123456',
      '20260010',
    ])
    expect(preview.rows[0]).toMatchObject({
      memberNumber: 12,
      number: '12',
      pointsBalance: 0,
      signal: 'ZERO_BALANCE',
      amount: 0,
      creatable: true,
      collision: null,
    })
    expect(preview.rows[1]).toMatchObject({
      signal: 'POS_BALANCE',
      pointsBalance: 10,
      amount: 10,
    })
    expect(preview.rows[2]).toMatchObject({
      signal: 'UNKNOWN',
      pointsBalance: null,
      amount: 0,
    })
    expect(preview.rows[3]).toMatchObject({
      signal: 'POS_BALANCE',
      pointsBalance: 42.5,
      amount: 42.5,
    })
    expect(preview.summary).toEqual({
      missing: 4,
      creatable: 4,
      collisions: 0,
      posBalance: 2,
      zeroBalance: 1,
      unknownBalance: 1,
    })
  })

  it('flags collisions against soft-deleted, live VOIDED/EXPIRED cards and never marks them creatable', () => {
    const preview = buildGiftCardPosMissingPreview({
      report: report({
        posGiftCardsNotInHhh: [
          member(1001, 50),
          member(1002, 20),
          member(1003, 5),
          member(1004, 7),
        ],
      }),
      existingCards: [
        { id: 'c1', number: '1001', status: 'ISSUED', deletedAt: new Date() },
        { id: 'c2', number: '1002', status: 'VOIDED', deletedAt: null },
        { id: 'c3', number: '1003', status: 'EXPIRED', deletedAt: null },
      ],
    })

    expect(preview.rows.map((row) => [row.number, row.creatable, row.collision?.status, row.collision?.deleted])).toEqual([
      ['1001', false, 'ISSUED', true],
      ['1002', false, 'VOIDED', false],
      ['1003', false, 'EXPIRED', false],
      ['1004', true, undefined, undefined],
    ])
    expect(preview.summary).toMatchObject({ missing: 4, creatable: 1, collisions: 3 })
  })

  it('handles negative points as zero balance with a $0 amount', () => {
    const preview = buildGiftCardPosMissingPreview({
      report: report({ posGiftCardsNotInHhh: [member(77, -5)] }),
    })
    expect(preview.rows[0]).toMatchObject({
      signal: 'ZERO_BALANCE',
      pointsBalance: -5,
      amount: 0,
    })
  })

  it('returns an empty preview when POS is not connected (report state preserved)', () => {
    const preview = buildGiftCardPosMissingPreview({
      report: report({
        state: 'NOT_CONNECTED',
        error: 'SWIFT POS NOT CONNECTED',
        fetchedAt: null,
        posGiftCardsNotInHhh: [],
      }),
    })
    expect(preview).toMatchObject({
      state: 'NOT_CONNECTED',
      error: 'SWIFT POS NOT CONNECTED',
      rows: [],
      summary: { missing: 0, creatable: 0, collisions: 0 },
    })
  })
})

describe('normaliseGiftCardPosMissingMemberNumbers', () => {
  it('accepts numbers/digit strings, dedupes and keeps order', () => {
    expect(normaliseGiftCardPosMissingMemberNumbers(['1002', 1001, '1002', 42])).toEqual([
      1002, 1001, 42,
    ])
  })

  it('rejects empty, invalid, signed and over-cap lists', () => {
    expect(() => normaliseGiftCardPosMissingMemberNumbers(null)).toThrow('Select at least one gift card')
    expect(() => normaliseGiftCardPosMissingMemberNumbers([])).toThrow('Select at least one gift card')
    expect(() => normaliseGiftCardPosMissingMemberNumbers(['abc'])).toThrow(
      'INVALID SWIFT POS MEMBER NUMBER',
    )
    expect(() => normaliseGiftCardPosMissingMemberNumbers([0])).toThrow(
      'INVALID SWIFT POS MEMBER NUMBER',
    )
    expect(() => normaliseGiftCardPosMissingMemberNumbers([-5])).toThrow(
      'INVALID SWIFT POS MEMBER NUMBER',
    )
    const tooMany = Array.from({ length: GIFT_CARD_POS_MISSING_MAX + 1 }, (_, i) => i + 1)
    expect(() => normaliseGiftCardPosMissingMemberNumbers(tooMany)).toThrow(
      'Too many cards — max 500',
    )
  })
})
