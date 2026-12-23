import { describe, expect, it } from 'vitest'
import {
  buildGiftCardPosLinkReport,
  isGiftCardMember,
  isGiftCardMemberType,
  matchesGiftCardGroup,
  parseSwiftPosMemberNumber,
  parseSwiftPosMembers,
  parseSwiftPosMembersPayload,
  resolveMemberCategory,
  stripSwiftPosMemberPii,
  type GiftCardPosLinkCardInput,
  type SwiftPosMember,
} from './swiftpos-members'

const MAPPING = { typeActive: 3, typeRemoved: 9, statusActive: 1, statusRemoved: 0 }

function member(overrides: Partial<SwiftPosMember> = {}): SwiftPosMember {
  return {
    memberNumber: 20260001,
    membershipType: 3,
    membershipTypeDescription: 'GIFT CARD',
    membershipGroup: 1,
    membershipGroupDescription: 'MEMBERS',
    membershipStatus: 1,
    accountBalance: 50,
    accountTotalSales: 0,
    accountLastSale: null,
    pointsBalance: 50,
    ...overrides,
  }
}

function card(overrides: Partial<GiftCardPosLinkCardInput> = {}): GiftCardPosLinkCardInput {
  return {
    id: 'gc-1',
    number: '20260001',
    status: 'ISSUED',
    amount: 50,
    redeemedAmount: 0,
    expiresAt: null,
    membership: null,
    ...overrides,
  }
}

describe('parseSwiftPosMemberNumber', () => {
  it('accepts SQL int numbers and 8-digit YYYY#### strings safely', () => {
    expect(parseSwiftPosMemberNumber(42)).toBe(42)
    expect(parseSwiftPosMemberNumber(20260001)).toBe(20260001)
    expect(parseSwiftPosMemberNumber('20260001')).toBe(20260001)
    expect(parseSwiftPosMemberNumber('  20260001  ')).toBe(20260001)
    expect(parseSwiftPosMemberNumber('0001')).toBe(1)
    expect(parseSwiftPosMemberNumber('2147483647')).toBe(2_147_483_647)
    expect(parseSwiftPosMemberNumber(2_147_483_647)).toBe(2_147_483_647)
  })

  it('rejects signs, decimals, suffixes, non-digits, zero and values outside SQL int', () => {
    for (const raw of [
      0,
      -1,
      1.5,
      2_147_483_648,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      '0',
      '0000',
      '-5',
      '+5',
      '20260001.1',
      '20260001.2',
      '20260001A',
      '2026 0001',
      '2147483648',
      '99999999999',
      '',
      '   ',
      null,
      undefined,
      true,
      {},
      [],
    ]) {
      expect(parseSwiftPosMemberNumber(raw)).toBeNull()
    }
  })
})

describe('stripSwiftPosMemberPii', () => {
  it('strips email, phone, address and name keys in camel/Pascal/snake variants', () => {
    const raw = {
      memberNumber: 20260001,
      membershipType: 3,
      membershipTypeDescription: 'GIFT CARD',
      membershipStatus: 1,
      accountBalance: 50,
      accountTotalSales: 120,
      accountLastSale: '2026-12-01T10:00:00',
      pointsBalance: 50,
      firstName: 'Alice',
      FirstName: 'Alice',
      Member_Firstname: 'Alice',
      secondName: 'B',
      surname: 'Secret',
      Member_Surname: 'Secret',
      name: 'Alice Secret',
      email: 'alice@example.com',
      Member_Internet_Address: 'alice@example.com',
      mobile: '0211234567',
      mobilePhone: '0211234567',
      homePhone: '095551234',
      Member_Home_Phone: '095551234',
      workPhone: '095559999',
      address: '1 Private Road',
      address1: '1 Private Road',
      address2: 'Flat 2',
      postalAddress: 'PO Box 1',
      street: 'Private Road',
      postcode: '1010',
      city: 'Auckland',
    }
    const safe = stripSwiftPosMemberPii(raw)

    expect(safe).toEqual({
      memberNumber: 20260001,
      membershipType: 3,
      membershipTypeDescription: 'GIFT CARD',
      membershipStatus: 1,
      accountBalance: 50,
      accountTotalSales: 120,
      accountLastSale: '2026-12-01T10:00:00',
      pointsBalance: 50,
    })
    expect(raw.email).toBe('alice@example.com')
  })
})

describe('parseSwiftPosMembers', () => {
  it('parses camelCase and PascalCase rows and removes PII from the result', () => {
    const raw = [
      {
        memberNumber: 20260001,
        firstName: 'Alice',
        surname: 'Secret',
        membershipType: 3,
        membershipTypeDescription: 'GIFT CARD',
        membershipGroup: 1,
        membershipGroupDescription: 'GIFT CARDS',
        membershipStatus: 1,
        email: 'alice@example.com',
        mobile: '0211234567',
        homePhone: '095551234',
        address: '1 Private Road',
        accountBalance: '50.0000',
        accountTotalSales: 120.5,
        accountLastSale: '2026-12-01T10:00:00',
        pointsBalance: '75.5000',
      },
      {
        Member_Number: '20260002',
        Member_Firstname: 'Bob',
        Member_Surname: 'Hidden',
        Membership_Type: '4',
        Membership_Type_Description: 'STAFF',
        Membership_Group: 2,
        MembershipGroupDescription: 'TEAM',
        Membership_Status: 0,
        Member_Internet_Address: 'bob@example.com',
        Member_Mobile: '0277654321',
        Member_Home_Phone: '095558888',
        PointsBalance: 0,
      },
    ]

    const parsed = parseSwiftPosMembers(raw)

    expect(parsed).toEqual([
      {
        memberNumber: 20260001,
        membershipType: 3,
        membershipTypeDescription: 'GIFT CARD',
        membershipGroup: 1,
        membershipGroupDescription: 'GIFT CARDS',
        membershipStatus: 1,
        accountBalance: 50,
        accountTotalSales: 120.5,
        accountLastSale: '2026-12-01T10:00:00',
        pointsBalance: 75.5,
      },
      {
        memberNumber: 20260002,
        membershipType: 4,
        membershipTypeDescription: 'STAFF',
        membershipGroup: 2,
        membershipGroupDescription: 'TEAM',
        membershipStatus: 0,
        accountBalance: null,
        accountTotalSales: null,
        accountLastSale: null,
        pointsBalance: 0,
      },
    ])
    const text = JSON.stringify(parsed)
    for (const value of [
      'Alice',
      'Secret',
      'Bob',
      'Hidden',
      'alice@example.com',
      'bob@example.com',
      '0211234567',
      '0277654321',
      '095551234',
      '095558888',
      '1 Private Road',
    ]) {
      expect(text).not.toContain(value)
    }
    expect(Object.keys(parsed[0]).sort()).toEqual(
      [
        'accountBalance',
        'accountLastSale',
        'accountTotalSales',
        'memberNumber',
        'membershipGroup',
        'membershipGroupDescription',
        'membershipStatus',
        'membershipType',
        'membershipTypeDescription',
        'pointsBalance',
      ].sort(),
    )
  })

  it('treats optional #85 fields and missing values as null, preserving raw zero/negative balances', () => {
    const parsed = parseSwiftPosMembers([
      { MemberNumber: 1 },
      {
        memberNumber: 2,
        membershipType: null,
        membershipStatus: null,
        accountBalance: 0,
        accountTotalSales: null,
        accountLastSale: '',
      },
      {
        memberNumber: 3,
        accountBalance: -25.5,
        accountTotalSales: 'not-a-number',
        accountLastSale: '  2026-12-01T10:00:00  ',
      },
    ])

    expect(parsed[0]).toEqual({
      memberNumber: 1,
      membershipType: null,
      membershipTypeDescription: null,
      membershipGroup: null,
      membershipGroupDescription: null,
      membershipStatus: null,
      accountBalance: null,
      accountTotalSales: null,
      accountLastSale: null,
      pointsBalance: null,
    })
    expect(parsed[1]).toMatchObject({
      membershipType: null,
      membershipStatus: null,
      accountBalance: 0,
      accountTotalSales: null,
      accountLastSale: null,
    })
    expect(parsed[2]).toMatchObject({
      accountBalance: -25.5,
      accountTotalSales: null,
      accountLastSale: '2026-12-01T10:00:00',
    })
  })

  it('parses optional pointsBalance and nulls absent, null and malformed values', () => {
    const parsed = parseSwiftPosMembers([
      { memberNumber: 1, pointsBalance: 49.5 },
      { memberNumber: 2, PointsBalance: '50.25' },
      { memberNumber: 3, pointsBalance: 0 },
      { memberNumber: 4, points_balance: '0.00' },
      { memberNumber: 5, pointsBalance: -12.5 },
      { memberNumber: 6, pointsBalance: null },
      { memberNumber: 7, pointsBalance: 'not-a-number' },
      { memberNumber: 8, pointsBalance: Number.POSITIVE_INFINITY },
      { memberNumber: 9 },
    ])

    expect(parsed.map((row) => row.pointsBalance)).toEqual([
      49.5,
      50.25,
      0,
      0,
      -12.5,
      null,
      null,
      null,
      null,
    ])
  })

  it('skips malformed rows and tolerates array / members / rows / items / data envelopes', () => {
    const rows = [
      null,
      'row',
      [],
      { memberNumber: 'abc' },
      { memberNumber: 0 },
      { memberNumber: 2_147_483_648 },
      { memberNumber: 20260003, membershipType: 3 },
    ]
    expect(parseSwiftPosMembers(rows).map((row) => row.memberNumber)).toEqual([20260003])
    expect(parseSwiftPosMembers({ members: rows }).map((row) => row.memberNumber)).toEqual([20260003])
    expect(parseSwiftPosMembers({ rows }).map((row) => row.memberNumber)).toEqual([20260003])
    expect(parseSwiftPosMembers({ Members: rows }).map((row) => row.memberNumber)).toEqual([20260003])
    expect(parseSwiftPosMembers({ items: rows }).map((row) => row.memberNumber)).toEqual([20260003])
    expect(parseSwiftPosMembers({ data: rows }).map((row) => row.memberNumber)).toEqual([20260003])
    expect(parseSwiftPosMembers({ Data: [] })).toEqual([])
    expect(parseSwiftPosMembers([])).toEqual([])
  })

  it('throws SyntaxError for an unrecognised 200 shape instead of returning an empty list', () => {
    for (const raw of [null, undefined, 'oops', 42, { nope: 1 }, { members: null }, { data: 'nope' }]) {
      expect(() => parseSwiftPosMembers(raw)).toThrow(SyntaxError)
      expect(() => parseSwiftPosMembersPayload(raw)).toThrow(SyntaxError)
    }
  })

  it('reports whether optional balance fields were present even when every value is null', () => {
    const oldBuild = parseSwiftPosMembersPayload([{ memberNumber: 1 }])
    expect(oldBuild.fields).toEqual({ accountBalance: false, pointsBalance: false })
    expect(oldBuild.members[0]).toMatchObject({ accountBalance: null, pointsBalance: null })

    const nullFields = parseSwiftPosMembersPayload([
      { Member_Number: 1, Account_Balance: null, Points_Balance: null },
    ])
    expect(nullFields.fields).toEqual({ accountBalance: true, pointsBalance: true })
    expect(nullFields.members[0]).toMatchObject({ accountBalance: null, pointsBalance: null })
  })
})

describe('resolveMemberCategory', () => {
  it('resolves Membership_Type + description and the group label alongside', () => {
    expect(resolveMemberCategory(member())).toEqual({
      type: { code: 3, description: 'GIFT CARD', label: 'TYPE 3 — GIFT CARD' },
      group: { code: 1, description: 'MEMBERS', label: 'GROUP 1 — MEMBERS' },
    })
    expect(
      resolveMemberCategory(
        member({
          membershipType: 7,
          membershipTypeDescription: '  ',
          membershipGroup: null,
          membershipGroupDescription: null,
        }),
      ),
    ).toEqual({
      type: { code: 7, description: '  ', label: 'TYPE 7' },
      group: { code: null, description: null, label: 'GROUP UNKNOWN' },
    })
    expect(
      resolveMemberCategory(
        member({
          membershipType: null,
          membershipTypeDescription: 'VIP',
          membershipGroup: null,
          membershipGroupDescription: 'LOYALTY',
        }),
      ),
    ).toMatchObject({
      type: { label: 'VIP' },
      group: { label: 'LOYALTY' },
    })
  })
})

describe('buildGiftCardPosLinkReport', () => {
  it('links a card to a POS member by its 8-digit number and resolves the category', () => {
    const result = buildGiftCardPosLinkReport({
      cards: [card()],
      members: [member()],
      mapping: MAPPING,
    })

    expect(result.summary).toMatchObject({
      cards: 1,
      matched: 1,
      unmatched: 0,
      notConnected: 0,
      categoryMismatch: 0,
      statusMismatch: 0,
      ambiguous: 0,
      posMembers: 1,
      posMembersMatched: 1,
      posMembersUnmatched: 0,
      balanceProvided: true,
      pointsProvided: true,
    })
    expect(result.cards[0]).toMatchObject({
      cardId: 'gc-1',
      number: '20260001',
      status: 'ISSUED',
      linkState: 'LINKED',
      member: member(),
      category: {
        type: { label: 'TYPE 3 — GIFT CARD' },
        group: { label: 'GROUP 1 — MEMBERS' },
      },
      categoryMismatch: false,
      statusMismatch: false,
      membershipNumberMismatch: false,
      ambiguous: false,
    })
  })

  it('marks missing numbers as NOT IN SWIFT POS and never silently picks a duplicate member', () => {
    const result = buildGiftCardPosLinkReport({
      cards: [
        card({ id: 'gc-missing', number: '20260002' }),
        card({ id: 'gc-ambiguous', number: '20260003' }),
        card({ id: 'gc-non-numeric', number: 'ABC' }),
        card({ id: 'gc-too-big', number: '99999999999' }),
      ],
      members: [
        member({ memberNumber: 20260001 }),
        member({ memberNumber: 20260003, membershipType: 3 }),
        member({ memberNumber: 20260003, membershipType: 9 }),
        member({ memberNumber: 202600010 }),
      ],
      mapping: MAPPING,
    })

    expect(result.cards.map((row) => row.linkState)).toEqual([
      'NOT_IN_SWIFT_POS',
      'NOT_IN_SWIFT_POS',
      'NOT_IN_SWIFT_POS',
      'NOT_IN_SWIFT_POS',
    ])
    expect(result.cards[0]).toMatchObject({ member: null, category: null, ambiguous: false })
    expect(result.cards[1]).toMatchObject({ member: null, category: null, ambiguous: true })
    expect(result.cards[2]).toMatchObject({ member: null, ambiguous: false })
    expect(result.cards[3]).toMatchObject({ member: null, ambiguous: false })
    expect(result.summary).toMatchObject({
      cards: 4,
      matched: 0,
      unmatched: 4,
      ambiguous: 1,
      posMembers: 3,
      posMembersMatched: 0,
      posMembersUnmatched: 3,
    })
  })

  it('flags a Membership_Type mismatch against the group mapping', () => {
    const result = buildGiftCardPosLinkReport({
      cards: [card({ status: 'SENT' })],
      members: [member({ membershipType: 9, membershipTypeDescription: 'REMOVED' })],
      mapping: MAPPING,
    })

    expect(result.cards[0]).toMatchObject({
      linkState: 'LINKED',
      categoryMismatch: true,
      statusMismatch: false,
    })
    expect(result.summary.categoryMismatch).toBe(1)
  })

  it('does not flag CATEGORY MISMATCH when the POS membershipType is null', () => {
    const result = buildGiftCardPosLinkReport({
      cards: [card({ status: 'SENT' })],
      members: [member({ membershipType: null, membershipStatus: null })],
      mapping: MAPPING,
    })

    expect(result.cards[0]).toMatchObject({
      linkState: 'LINKED',
      categoryMismatch: false,
      statusMismatch: false,
    })
    expect(result.summary.categoryMismatch).toBe(0)
  })

  it('handles VOIDED, EXPIRED and DRAFT cards as non-members with the removed mapping', () => {
    const voided = buildGiftCardPosLinkReport({
      cards: [
        card({ id: 'gc-voided', number: '20260001', status: 'VOIDED' }),
        card({ id: 'gc-expired', number: '20260002', status: 'EXPIRED' }),
        card({ id: 'gc-draft', number: '20260003', status: 'DRAFT' }),
        card({ id: 'gc-past-expiry', number: '20260004', status: 'ISSUED', expiresAt: '2020-01-01T00:00:00.000Z' }),
      ],
      members: [
        member({ memberNumber: 20260001, membershipType: 9, membershipStatus: 0 }),
        member({ memberNumber: 20260002, membershipType: 9, membershipStatus: 0 }),
        member({ memberNumber: 20260003, membershipType: 3, membershipStatus: 1 }),
        member({ memberNumber: 20260004, membershipType: 3, membershipStatus: 1 }),
      ],
      mapping: MAPPING,
      now: new Date('2026-06-01T00:00:00.000Z'),
    })

    expect(voided.cards[0]).toMatchObject({
      status: 'VOIDED',
      linkState: 'LINKED',
      categoryMismatch: false,
      statusMismatch: false,
    })
    expect(voided.cards[1]).toMatchObject({
      status: 'EXPIRED',
      linkState: 'LINKED',
      categoryMismatch: false,
      statusMismatch: false,
    })
    // DRAFT cards are exported with the active codes (#553), so a DRAFT member
    // with the active mapping codes is correct and is NOT flagged (#579).
    expect(voided.cards[2]).toMatchObject({
      status: 'DRAFT',
      linkState: 'LINKED',
      categoryMismatch: false,
      statusMismatch: false,
      expectedType: 3,
      expectedStatus: 1,
      expectedBasis: 'DRAFT',
    })
    // An expired ISSUED card should use the removed type/status in SwiftPOS.
    expect(voided.cards[3]).toMatchObject({
      status: 'ISSUED',
      expiresAt: '2020-01-01T00:00:00.000Z',
      linkState: 'LINKED',
      categoryMismatch: true,
      statusMismatch: true,
      expectedType: 9,
      expectedStatus: 0,
      expectedBasis: 'EXPIRED',
    })
    expect(voided.summary).toMatchObject({
      draft: 1,
      voided: 1,
      expired: 1,
      categoryMismatch: 1,
      statusMismatch: 1,
    })
  })

  it('flags a DRAFT card with the removed status code and a genuine active mismatch inline', () => {
    const liveMapping = { typeActive: 4, typeRemoved: 4, statusActive: 1, statusRemoved: 0 }
    const draftRemoved = buildGiftCardPosLinkReport({
      cards: [card({ id: 'gc-draft', number: '20260001', status: 'DRAFT' })],
      members: [member({ memberNumber: 20260001, membershipType: 4, membershipStatus: 0 })],
      mapping: liveMapping,
    })
    expect(draftRemoved.cards[0]).toMatchObject({
      linkState: 'LINKED',
      categoryMismatch: false,
      statusMismatch: true,
      expectedType: 4,
      expectedStatus: 1,
      expectedBasis: 'DRAFT',
    })
    expect(draftRemoved.summary.statusMismatch).toBe(1)

    const draftActive = buildGiftCardPosLinkReport({
      cards: [card({ id: 'gc-draft', number: '20260001', status: 'DRAFT' })],
      members: [member({ memberNumber: 20260001, membershipType: 4, membershipStatus: 1 })],
      mapping: liveMapping,
    })
    expect(draftActive.cards[0]).toMatchObject({
      linkState: 'LINKED',
      categoryMismatch: false,
      statusMismatch: false,
      expectedType: 4,
      expectedStatus: 1,
      expectedBasis: 'DRAFT',
    })

    const redeemed = buildGiftCardPosLinkReport({
      cards: [card({ id: 'gc-redeemed', number: '20260002', status: 'REDEEMED' })],
      members: [member({ memberNumber: 20260002, membershipType: 4, membershipStatus: 1 })],
      mapping: liveMapping,
    })
    expect(redeemed.cards[0]).toMatchObject({
      linkState: 'LINKED',
      categoryMismatch: false,
      statusMismatch: true,
      expectedType: 4,
      expectedStatus: 0,
      expectedBasis: 'REDEEMED',
    })
  })

  it('prefers a persisted manual link over card-number matching and counts it as matched', () => {
    const result = buildGiftCardPosLinkReport({
      cards: [
        card({
          id: 'gc-manual',
          number: '20260001',
          swiftPosMemberNumber: 20260009,
        }),
      ],
      members: [
        member({ memberNumber: 20260001 }),
        member({ memberNumber: 20260002 }),
        member({ memberNumber: 20260009 }),
      ],
      mapping: MAPPING,
    })

    expect(result.cards[0]).toMatchObject({
      linkState: 'LINKED',
      linkedManually: true,
      swiftPosMemberNumber: 20260009,
      member: member({ memberNumber: 20260009 }),
    })
    expect(result.summary).toMatchObject({
      matched: 1,
      posMembers: 3,
      posMembersMatched: 1,
      posMembersUnmatched: 2,
      posGiftCardMembers: 3,
      posGiftCardMembersMatched: 1,
      posGiftCardMembersNotInHhh: 2,
    })
    expect(result.posGiftCardsNotInHhh.map((m) => m.memberNumber)).toEqual([20260001, 20260002])
  })

  it('keeps a dangling manual link NOT_IN_SWIFT_POS instead of using the card number', () => {
    const result = buildGiftCardPosLinkReport({
      cards: [
        card({
          id: 'gc-dangling',
          number: '20260001',
          swiftPosMemberNumber: 20269999,
        }),
      ],
      members: [member({ memberNumber: 20260001 })],
      mapping: MAPPING,
    })

    expect(result.cards[0]).toMatchObject({
      linkState: 'NOT_IN_SWIFT_POS',
      member: null,
      linkedManually: true,
      swiftPosMemberNumber: 20269999,
      expectedType: null,
      expectedStatus: null,
    })
    expect(result.summary).toMatchObject({
      matched: 0,
      unmatched: 1,
      posMembersMatched: 0,
      posGiftCardMembersNotInHhh: 1,
    })
    expect(result.posGiftCardsNotInHhh.map((m) => m.memberNumber)).toEqual([20260001])
  })

  it('returns to automatic card-number matching when the manual link is absent', () => {
    const result = buildGiftCardPosLinkReport({
      cards: [card({ number: '20260001', swiftPosMemberNumber: null })],
      members: [member({ memberNumber: 20260001 })],
      mapping: MAPPING,
    })

    expect(result.cards[0]).toMatchObject({
      linkState: 'LINKED',
      linkedManually: false,
      swiftPosMemberNumber: null,
      member: member({ memberNumber: 20260001 }),
    })
  })

  it('keeps manual link fields when SwiftPOS is not connected', () => {
    const result = buildGiftCardPosLinkReport({
      cards: [card({ swiftPosMemberNumber: 20260009 })],
      members: [],
      connected: false,
      mapping: MAPPING,
    })

    expect(result.cards[0]).toMatchObject({
      linkState: 'NOT_CONNECTED',
      linkedManually: true,
      swiftPosMemberNumber: 20260009,
    })
    expect(result.posGiftCardsNotInHhh).toEqual([])
  })

  it('scopes POS gift-card counters to mapped membership types and lists not-in-HHH members', () => {
    const mapping = { typeActive: 4, typeRemoved: 4, statusActive: 1, statusRemoved: 0 }
    const result = buildGiftCardPosLinkReport({
      cards: [card({ number: '20260001' })],
      members: [
        member({ memberNumber: 20260001, membershipType: 4, membershipStatus: 1 }),
        member({ memberNumber: 20260002, membershipType: 4, membershipStatus: 0 }),
        member({ memberNumber: 20260003, membershipType: 7, membershipStatus: 1 }),
        member({ memberNumber: 20260004, membershipType: null, membershipStatus: 1 }),
        member({ memberNumber: 20260005, membershipType: 9, membershipStatus: 0 }),
      ],
      mapping,
    })

    expect(isGiftCardMemberType(4, mapping)).toBe(true)
    expect(isGiftCardMemberType(7, mapping)).toBe(false)
    expect(isGiftCardMemberType(null, mapping)).toBe(false)
    expect(isGiftCardMemberType(4, null)).toBe(false)
    expect(result.summary).toMatchObject({
      posMembers: 5,
      posMembersMatched: 1,
      posMembersUnmatched: 4,
      posGiftCardMembers: 2,
      posGiftCardMembersMatched: 1,
      posGiftCardMembersNotInHhh: 1,
      otherPosMembers: 3,
    })
    expect(result.posGiftCardsNotInHhh.map((m) => m.memberNumber)).toEqual([20260002])
  })

  it('treats every POS member as other when no mapping is available', () => {
    const result = buildGiftCardPosLinkReport({
      cards: [card()],
      members: [member()],
      mapping: null,
    })
    expect(result.summary).toMatchObject({
      posMembers: 1,
      posMembersMatched: 1,
      posGiftCardMembers: 0,
      posGiftCardMembersMatched: 0,
      posGiftCardMembersNotInHhh: 0,
      otherPosMembers: 1,
    })
    expect(result.posGiftCardsNotInHhh).toEqual([])
    expect(result.cards[0]).toMatchObject({
      expectedType: null,
      expectedStatus: null,
      expectedBasis: null,
    })
  })

  it('flags an active card whose POS status is removed and ignores category checks without a mapping', () => {
    const mismatch = buildGiftCardPosLinkReport({
      cards: [card()],
      members: [member({ membershipType: 3, membershipStatus: 0 })],
      mapping: MAPPING,
    })
    expect(mismatch.cards[0].statusMismatch).toBe(true)

    const noMapping = buildGiftCardPosLinkReport({
      cards: [card()],
      members: [member({ membershipType: 99, membershipStatus: 0 })],
      mapping: null,
    })
    expect(noMapping.cards[0]).toMatchObject({
      linkState: 'LINKED',
      categoryMismatch: false,
      statusMismatch: false,
    })
  })

  it('labels every card NOT CONNECTED when SwiftPOS is unavailable', () => {
    const result = buildGiftCardPosLinkReport({
      cards: [card(), card({ id: 'gc-2', number: '20260002' })],
      members: [],
      connected: false,
      mapping: MAPPING,
    })

    expect(result.cards.map((row) => row.linkState)).toEqual(['NOT_CONNECTED', 'NOT_CONNECTED'])
    expect(result.cards[0]).toMatchObject({ member: null, category: null })
    expect(result.summary).toMatchObject({
      cards: 2,
      matched: 0,
      unmatched: 0,
      notConnected: 2,
      posMembers: 0,
      posMembersMatched: 0,
      posMembersUnmatched: 0,
      balanceProvided: false,
      pointsProvided: false,
    })
  })

  it('uses the mirrored membership number as a fallback and flags a card/membership mismatch', () => {
    const result = buildGiftCardPosLinkReport({
      cards: [
        card({
          id: 'gc-mismatch',
          number: '20260001',
          membership: { membershipNumber: '20260002', memberType: 'GIFT CARD', isActive: true },
        }),
        card({
          id: 'gc-fallback',
          number: 'not-a-number',
          membership: { membershipNumber: '20260001', memberType: 'GIFT CARD', isActive: true },
        }),
        card({
          id: 'gc-missing',
          number: 'not-a-number',
          membership: { membershipNumber: '20269999', memberType: 'GIFT CARD', isActive: true },
        }),
      ],
      members: [member({ memberNumber: 20260001 }), member({ memberNumber: 20260002 })],
      mapping: MAPPING,
    })

    expect(result.cards[0]).toMatchObject({
      linkState: 'LINKED',
      membershipNumberMismatch: true,
    })
    expect(result.cards[0].member?.memberNumber).toBe(20260001)
    expect(result.cards[1]).toMatchObject({
      linkState: 'LINKED',
      membershipNumberMismatch: false,
    })
    expect(result.cards[1].member?.memberNumber).toBe(20260001)
    expect(result.cards[2]).toMatchObject({
      linkState: 'NOT_IN_SWIFT_POS',
      membershipNumberMismatch: false,
    })
  })

  it('reports balanceProvided only when at least one linked member has a non-null Account_Balance', () => {
    const absent = buildGiftCardPosLinkReport({
      cards: [card()],
      members: [member({ accountBalance: null })],
      mapping: MAPPING,
    })
    expect(absent.summary.balanceProvided).toBe(false)
    expect(absent.cards[0].member?.accountBalance).toBeNull()

    const zero = buildGiftCardPosLinkReport({
      cards: [card()],
      members: [member({ accountBalance: 0 })],
      mapping: MAPPING,
    })
    expect(zero.summary.balanceProvided).toBe(true)
    expect(zero.cards[0].member?.accountBalance).toBe(0)
  })

  it('reports pointsProvided only when at least one member has a non-null pointsBalance', () => {
    const absent = buildGiftCardPosLinkReport({
      cards: [card()],
      members: [member({ pointsBalance: null })],
      mapping: MAPPING,
    })
    expect(absent.summary.pointsProvided).toBe(false)
    expect(absent.cards[0].member?.pointsBalance).toBeNull()

    const zero = buildGiftCardPosLinkReport({
      cards: [card()],
      members: [
        member({ pointsBalance: 0 }),
        member({ memberNumber: 20269999, pointsBalance: null }),
      ],
      mapping: MAPPING,
    })
    expect(zero.summary.pointsProvided).toBe(true)
    expect(zero.cards[0].member?.pointsBalance).toBe(0)

    const disconnected = buildGiftCardPosLinkReport({
      cards: [card()],
      members: [member({ pointsBalance: 50 })],
      connected: false,
      mapping: MAPPING,
    })
    expect(disconnected.summary.pointsProvided).toBe(false)
  })

  it('tracks balance/points field presence separately from non-null values', () => {
    const fieldsPresent = buildGiftCardPosLinkReport({
      cards: [card()],
      members: [member({ accountBalance: null, pointsBalance: null })],
      fields: { accountBalance: true, pointsBalance: true },
      mapping: MAPPING,
    })
    expect(fieldsPresent.summary).toMatchObject({
      balanceProvided: false,
      pointsProvided: false,
      balanceFieldPresent: true,
      pointsFieldPresent: true,
    })

    const oldBuild = buildGiftCardPosLinkReport({
      cards: [card()],
      members: [member({ accountBalance: null, pointsBalance: null })],
      mapping: MAPPING,
    })
    expect(oldBuild.summary).toMatchObject({
      balanceProvided: false,
      pointsProvided: false,
      balanceFieldPresent: false,
      pointsFieldPresent: false,
    })

    const disconnected = buildGiftCardPosLinkReport({
      cards: [card()],
      members: [member()],
      fields: { accountBalance: true, pointsBalance: true },
      connected: false,
      mapping: MAPPING,
    })
    expect(disconnected.summary).toMatchObject({
      balanceFieldPresent: false,
      pointsFieldPresent: false,
    })
  })
})

describe('gift-card membership group scope (#599)', () => {
  const SCOPED = {
    typeActive: 4,
    typeRemoved: 4,
    statusActive: 1,
    statusRemoved: 0,
    groupCode: 0,
  }

  it('matches the mapped gift-card group (0 is valid) and fails closed when scoped', () => {
    expect(matchesGiftCardGroup(0, SCOPED)).toBe(true)
    expect(matchesGiftCardGroup(1, SCOPED)).toBe(false)
    expect(matchesGiftCardGroup(null, SCOPED)).toBe(false)
    expect(matchesGiftCardGroup(undefined, SCOPED)).toBe(false)

    const unscoped = { ...SCOPED, groupCode: null }
    expect(matchesGiftCardGroup(0, unscoped)).toBe(true)
    expect(matchesGiftCardGroup(1, unscoped)).toBe(true)
    expect(matchesGiftCardGroup(null, unscoped)).toBe(true)
    expect(matchesGiftCardGroup(null, null)).toBe(true)

    expect(isGiftCardMember({ membershipType: 4, membershipGroup: 0 }, SCOPED)).toBe(true)
    expect(isGiftCardMember({ membershipType: 4, membershipGroup: 1 }, SCOPED)).toBe(false)
    expect(isGiftCardMember({ membershipType: 4, membershipGroup: null }, SCOPED)).toBe(false)
    expect(isGiftCardMember({ membershipType: 7, membershipGroup: 0 }, SCOPED)).toBe(false)
    expect(isGiftCardMember({ membershipType: null, membershipGroup: 0 }, SCOPED)).toBe(false)
    expect(isGiftCardMember({ membershipType: 4, membershipGroup: 1 }, unscoped)).toBe(true)
    expect(isGiftCardMember({ membershipType: 4, membershipGroup: null }, unscoped)).toBe(true)
    expect(isGiftCardMember({ membershipType: 4, membershipGroup: 0 }, null)).toBe(false)
  })

  it('scopes the POS gift-card counters/list and excludes out-of-scope groups', () => {
    const result = buildGiftCardPosLinkReport({
      cards: [card({ number: '20260001' })],
      members: [
        member({ memberNumber: 20260001, membershipType: 4, membershipGroup: 0, membershipStatus: 1 }),
        member({ memberNumber: 20260002, membershipType: 4, membershipGroup: 0, membershipStatus: 1 }),
        member({ memberNumber: 20260003, membershipType: 4, membershipGroup: 1, membershipStatus: 1 }),
        member({ memberNumber: 20240001, membershipType: 4, membershipGroup: 1, membershipStatus: 1 }),
        member({ memberNumber: 20260004, membershipType: 7, membershipGroup: 0, membershipStatus: 1 }),
        member({ memberNumber: 20260005, membershipType: 4, membershipGroup: null, membershipStatus: 1 }),
      ],
      mapping: SCOPED,
    })

    expect(result.summary).toMatchObject({
      posMembers: 6,
      posMembersMatched: 1,
      posMembersUnmatched: 5,
      posGiftCardMembers: 2,
      posGiftCardMembersMatched: 1,
      posGiftCardMembersNotInHhh: 1,
      otherPosMembers: 4,
      categoryMismatch: 0,
      statusMismatch: 0,
    })
    expect(result.posGiftCardsNotInHhh.map((m) => m.memberNumber)).toEqual([20260002])
    expect(result.cards[0]).toMatchObject({
      linkState: 'LINKED',
      member: { memberNumber: 20260001 },
      category: { group: { code: 0 } },
    })
  })

  it('never auto-matches an out-of-scope member by card number', () => {
    const outOfScope = buildGiftCardPosLinkReport({
      cards: [card({ number: '20260001' })],
      members: [
        member({
          memberNumber: 20260001,
          membershipType: 4,
          membershipGroup: 1,
          membershipStatus: 1,
        }),
      ],
      mapping: SCOPED,
    })
    expect(outOfScope.cards[0]).toMatchObject({
      linkState: 'NOT_IN_SWIFT_POS',
      member: null,
      category: null,
    })
    expect(outOfScope.summary).toMatchObject({
      matched: 0,
      posMembersMatched: 0,
      posGiftCardMembers: 0,
      otherPosMembers: 1,
    })
    expect(outOfScope.posGiftCardsNotInHhh).toEqual([])

    // A same-number out-of-scope row is ignored, so the in-scope member links.
    const mixed = buildGiftCardPosLinkReport({
      cards: [card({ number: '20260001' })],
      members: [
        member({ memberNumber: 20260001, membershipType: 4, membershipGroup: 1, membershipStatus: 1 }),
        member({ memberNumber: 20260001, membershipType: 4, membershipGroup: 0, membershipStatus: 1 }),
      ],
      mapping: SCOPED,
    })
    expect(mixed.cards[0]).toMatchObject({
      linkState: 'LINKED',
      ambiguous: false,
      member: { memberNumber: 20260001, membershipGroup: 0 },
    })
    expect(mixed.summary.ambiguous).toBe(0)
  })

  it('still resolves in-scope members with the wrong type or status and flags mismatches', () => {
    const result = buildGiftCardPosLinkReport({
      cards: [card({ number: '20260001', status: 'ISSUED' })],
      members: [
        member({
          memberNumber: 20260001,
          membershipType: 7,
          membershipGroup: 0,
          membershipStatus: 0,
          membershipTypeDescription: 'STAFF',
        }),
      ],
      mapping: SCOPED,
    })

    expect(result.cards[0]).toMatchObject({
      linkState: 'LINKED',
      member: { memberNumber: 20260001, membershipGroup: 0 },
      categoryMismatch: true,
      statusMismatch: true,
      expectedType: 4,
      expectedStatus: 1,
    })
    expect(result.summary).toMatchObject({
      matched: 1,
      categoryMismatch: 1,
      statusMismatch: 1,
      posGiftCardMembers: 0,
      otherPosMembers: 1,
    })
  })

  it('keeps existing behaviour when no group scope is configured', () => {
    const unscoped = { ...SCOPED, groupCode: null }
    const result = buildGiftCardPosLinkReport({
      cards: [card({ number: '20260001' })],
      members: [
        member({ memberNumber: 20260001, membershipType: 4, membershipGroup: 1, membershipStatus: 1 }),
        member({ memberNumber: 20260002, membershipType: 4, membershipGroup: 1, membershipStatus: 1 }),
      ],
      mapping: unscoped,
    })
    expect(result.cards[0]).toMatchObject({
      linkState: 'LINKED',
      member: { memberNumber: 20260001, membershipGroup: 1 },
    })
    expect(result.summary).toMatchObject({
      posGiftCardMembers: 2,
      posGiftCardMembersMatched: 1,
      posGiftCardMembersNotInHhh: 1,
      otherPosMembers: 0,
    })
    expect(result.posGiftCardsNotInHhh.map((m) => m.memberNumber)).toEqual([20260002])
  })
})
