import { describe, expect, it } from 'vitest'
import {
  buildGiftCardPosReconcilePreview,
  giftCardNumberInRanges,
  parseGiftCardNumberRanges,
  selectReconcileCardIdsInRanges,
} from './gift-card-pos-reconcile'
import type {
  GiftCardPosLinkReport,
  GiftCardPosLinkRow,
  SwiftPosMember,
} from './swiftpos-members'

function member(memberNumber: number, pointsBalance: number | null): SwiftPosMember {
  return {
    memberNumber,
    membershipType: 4,
    membershipTypeDescription: 'GIFT CARD',
    membershipGroup: 1,
    membershipGroupDescription: 'GIFT CARDS',
    membershipStatus: 1,
    accountBalance: 0,
    accountTotalSales: null,
    accountLastSale: null,
    pointsBalance,
  }
}

function row(overrides: Partial<GiftCardPosLinkRow> & { cardId: string; number: string }): GiftCardPosLinkRow {
  return {
    status: 'DRAFT',
    amount: 0,
    redeemedAmount: 0,
    expiresAt: null,
    linkState: 'LINKED',
    member: member(Number(overrides.number), 0),
    category: null,
    categoryMismatch: false,
    statusMismatch: false,
    membershipNumberMismatch: false,
    ambiguous: false,
    swiftPosMemberNumber: null,
    linkedManually: false,
    expectedType: null,
    expectedStatus: null,
    expectedBasis: null,
    ...overrides,
  }
}

function linkedDraft(cardId: string, number: string, pointsBalance: number | null): GiftCardPosLinkRow {
  return row({
    cardId,
    number,
    linkState: 'LINKED',
    member: member(Number(number), pointsBalance),
  })
}

function report(cards: GiftCardPosLinkRow[], overrides: Partial<GiftCardPosLinkReport> = {}): GiftCardPosLinkReport {
  return {
    venueId: 'v1',
    venueName: 'VENUE V1',
    state: 'OK',
    error: null,
    fetchedAt: '2026-12-22T00:00:00.000Z',
    cached: false,
    summary: {
      cards: cards.length,
      matched: cards.filter((c) => c.linkState === 'LINKED').length,
      unmatched: cards.filter((c) => c.linkState === 'NOT_IN_SWIFT_POS').length,
      notConnected: cards.filter((c) => c.linkState === 'NOT_CONNECTED').length,
      draft: cards.filter((c) => c.status === 'DRAFT').length,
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
    cards,
    posGiftCardsNotInHhh: [],
    ...overrides,
  }
}

describe('buildGiftCardPosReconcilePreview', () => {
  const cards: GiftCardPosLinkRow[] = [
    linkedDraft('c1', '20260001', 50),
    linkedDraft('c2', '20260002', 0),
    linkedDraft('c3', '20260003', null),
    row({ cardId: 'c4', number: '20260004', linkState: 'NOT_IN_SWIFT_POS', member: null }),
    row({ cardId: 'c5', number: '20260005', linkState: 'NOT_IN_SWIFT_POS', member: null, ambiguous: true }),
    row({
      cardId: 'c6',
      number: '20260006',
      status: 'ISSUED',
      member: member(20260006, 100),
    }),
    linkedDraft('c7', '20260007', 12.345),
    linkedDraft('c8', '20270001', 10),
    row({
      cardId: 'c9',
      number: '20260009',
      linkedManually: true,
      swiftPosMemberNumber: 20269999,
      member: member(20269999, 25),
    }),
  ]

  it('classifies DRAFT cards and preselects only pointsBalance > 0', () => {
    const preview = buildGiftCardPosReconcilePreview({
      report: report(cards),
      currentYear: 2026,
    })

    expect(preview.year).toBe(2026)
    expect(preview.allYears).toBe(false)
    // Only DRAFT cards in the 2026 series are listed (ISSUED + 2027 excluded).
    expect(preview.rows.map((r) => r.number)).toEqual([
      '20260001',
      '20260002',
      '20260003',
      '20260004',
      '20260005',
      '20260007',
      '20260009',
    ])

    const byNumber = new Map(preview.rows.map((r) => [r.number, r]))
    expect(byNumber.get('20260001')).toMatchObject({
      signal: 'POS_BALANCE',
      pointsBalance: 50,
      preselected: true,
      amount: 50,
    })
    expect(byNumber.get('20260002')).toMatchObject({
      signal: 'AMBIGUOUS_ZERO',
      pointsBalance: 0,
      preselected: false,
      amount: 0,
    })
    expect(byNumber.get('20260003')).toMatchObject({
      signal: 'UNKNOWN',
      pointsBalance: null,
      preselected: false,
      amount: 0,
    })
    expect(byNumber.get('20260004')).toMatchObject({
      signal: 'NOT_IN_POS',
      pointsBalance: null,
      preselected: false,
    })
    expect(byNumber.get('20260005')).toMatchObject({
      signal: 'AMBIGUOUS',
      preselected: false,
    })
    // 1 point = $1; amount rounds to cents.
    expect(byNumber.get('20260007')).toMatchObject({
      signal: 'POS_BALANCE',
      pointsBalance: 12.345,
      amount: 12.35,
      preselected: true,
    })
    // Manual POS link resolves the member number.
    expect(byNumber.get('20260009')).toMatchObject({
      memberNumber: 20269999,
      swiftPosMemberNumber: 20269999,
      linkedManually: true,
      preselected: true,
      amount: 25,
    })

    expect(preview.summary).toEqual({
      drafts: 7,
      posBalance: 3,
      ambiguousZero: 1,
      unknown: 1,
      notInPos: 1,
      ambiguous: 1,
      notConnected: 0,
    })
  })

  it('defaults to the current year and includes future-year drafts only with allYears or an explicit year', () => {
    const r = report(cards)

    const current = buildGiftCardPosReconcilePreview({ report: r, currentYear: 2026 })
    expect(current.rows.some((row) => row.number === '20270001')).toBe(false)

    const all = buildGiftCardPosReconcilePreview({ report: r, currentYear: 2026, allYears: true })
    expect(all.year).toBeNull()
    expect(all.allYears).toBe(true)
    expect(all.rows.map((row) => row.number)).toContain('20270001')
    // Still DRAFT only — the ISSUED 2026 card never appears.
    expect(all.rows.map((row) => row.number)).not.toContain('20260006')

    const nextYear = buildGiftCardPosReconcilePreview({
      report: r,
      currentYear: 2026,
      year: 2027,
    })
    expect(nextYear.year).toBe(2027)
    expect(nextYear.rows.map((row) => row.number)).toEqual(['20270001'])
  })

  it('fails closed when POS is not connected and never preselects', () => {
    const notConnected = cards.slice(0, 3).map((c) => ({
      ...c,
      linkState: 'NOT_CONNECTED' as const,
      member: null,
    }))
    const preview = buildGiftCardPosReconcilePreview({
      report: report(notConnected, {
        state: 'NOT_CONNECTED',
        error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE',
        fetchedAt: null,
      }),
      currentYear: 2026,
    })
    expect(preview.state).toBe('NOT_CONNECTED')
    expect(preview.rows).toHaveLength(3)
    for (const r of preview.rows) {
      expect(r.signal).toBe('NOT_CONNECTED')
      expect(r.preselected).toBe(false)
      expect(r.amount).toBe(0)
      expect(r.pointsBalance).toBeNull()
    }
    expect(preview.summary.notConnected).toBe(3)
    expect(preview.summary.posBalance).toBe(0)
  })

  it('treats a non-OK report state as not connected (fail closed)', () => {
    const preview = buildGiftCardPosReconcilePreview({
      report: report(cards.slice(0, 2), { state: 'AUTH_FAILED', error: 'AUTH FAILED' }),
      currentYear: 2026,
    })
    expect(preview.rows.every((r) => r.signal === 'NOT_CONNECTED' && !r.preselected)).toBe(true)
  })
})

describe('parseGiftCardNumberRanges', () => {
  it('parses a single range with hyphen, en dash or spaces around the dash', () => {
    for (const input of ['20260001-20260011', '20260001–20260011', '20260001 - 20260011']) {
      const parsed = parseGiftCardNumberRanges(input)
      expect(parsed).toEqual({ ok: true, ranges: [{ start: 20260001, end: 20260011 }] })
    }
    // Owner's live range parses as the full inclusive numeric span.
    expect(parseGiftCardNumberRanges('20260001-20260111')).toEqual({
      ok: true,
      ranges: [{ start: 20260001, end: 20260111 }],
    })
  })

  it('parses singles and multiple ranges separated by commas or whitespace', () => {
    expect(parseGiftCardNumberRanges('20260001, 20260005-20260006 20270001')).toEqual({
      ok: true,
      ranges: [
        { start: 20260001, end: 20260001 },
        { start: 20260005, end: 20260006 },
        { start: 20270001, end: 20270001 },
      ],
    })
  })

  it('rejects empty input, invalid numbers, reversed ranges and malformed tokens', () => {
    expect(parseGiftCardNumberRanges('').ok).toBe(false)
    expect(parseGiftCardNumberRanges('abc').ok).toBe(false)
    expect(parseGiftCardNumberRanges('2026001').ok).toBe(false)
    expect(parseGiftCardNumberRanges('20260111-20260001').ok).toBe(false)
    expect(parseGiftCardNumberRanges('20260001-20260002-20260003').ok).toBe(false)
  })
})

describe('range selection', () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({
    cardId: `c${i + 1}`,
    number: `2026${String(i + 1).padStart(4, '0')}`,
  }))
  const rowsWithNextYear = [...rows, { cardId: 'n1', number: '20270001' }]

  it('matches inclusive card numbers inside the range only', () => {
    const parsed = parseGiftCardNumberRanges('20260001-20260011')
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(selectReconcileCardIdsInRanges(rowsWithNextYear, parsed.ranges)).toEqual(
      rows.slice(0, 11).map((r) => r.cardId),
    )
    expect(giftCardNumberInRanges('20260011', parsed.ranges)).toBe(true)
    expect(giftCardNumberInRanges('20260012', parsed.ranges)).toBe(false)
    expect(giftCardNumberInRanges('20270001', parsed.ranges)).toBe(false)
    expect(giftCardNumberInRanges('not-a-number', parsed.ranges)).toBe(false)
  })

  it('includes the owner range 20260001-20260111 across its full span', () => {
    const parsed = parseGiftCardNumberRanges('20260001-20260111')
    if (!parsed.ok) throw new Error('expected valid range')
    expect(giftCardNumberInRanges('20260001', parsed.ranges)).toBe(true)
    expect(giftCardNumberInRanges('20260012', parsed.ranges)).toBe(true)
    expect(giftCardNumberInRanges('20260111', parsed.ranges)).toBe(true)
    expect(giftCardNumberInRanges('20260112', parsed.ranges)).toBe(false)
  })
})
