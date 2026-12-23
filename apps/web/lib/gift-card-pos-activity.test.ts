import { describe, expect, it } from 'vitest'
import {
  activityLocalDateKey,
  activityWallClockToUtc,
  classifyGiftCardActivityRow,
  compareGiftCardActivityIds,
  formatActivityLocalDateTime,
  matchWooOrderForFunding,
  parseGiftCardActivityPage,
  planGiftCardPosEvents,
  resolveGiftCardActivityWindow,
  sortGiftCardPosEvents,
  type GiftCardPosCardInput,
  type RawGiftCardActivityRow,
} from './gift-card-pos-activity'
import { normaliseSwiftPosGiftCardConfig } from './swiftpos-gift-cards'

const TZ = 'Pacific/Auckland'

const config = normaliseSwiftPosGiftCardConfig({
  enabled: true,
  purchaseProductCodes: ['GIFTCARD'],
  purchaseMasterGroups: ['5', 'GIFT CARDS'],
  redemptionMediaIds: ['30', '31'],
  media: [
    { mediaId: '30', mediaName: 'Redemption', fundingSource: 'ON_SITE', label: null },
    { mediaId: '31', mediaName: 'Gift Card Online', fundingSource: 'WOOCOMMERCE', label: 'ONLINE' },
  ],
})

function row(overrides: Partial<RawGiftCardActivityRow> = {}): RawGiftCardActivityRow {
  return {
    transactionNumber: '455321',
    receiptNumber: '77891',
    locationNumber: 1,
    receiptDateTime: '2026-11-30T18:02:11',
    memberNumber: 200,
    lines: [],
    tenders: [],
    ...overrides,
  }
}

function purchaseLine(overrides: Partial<RawGiftCardActivityRow['lines'][number]> = {}) {
  return {
    transactionNumber: '455321',
    lineCounter: 1,
    inventoryCode: 'GIFTCARD',
    description: 'Gift Card $50',
    quantity: 1,
    salesInc: 50,
    masterGroup: '5',
    masterGroupDescription: 'Gift Cards',
    ...overrides,
  }
}

function redemptionTender(overrides: Partial<RawGiftCardActivityRow['tenders'][number]> = {}) {
  return {
    id: '9001',
    transactionNumber: '455321',
    mediaType: '30',
    mediaDescription: 'Redemption',
    amount: 30,
    hasAccountNumber: false,
    hasCardPrefix: false,
    hasExternalId: false,
    ...overrides,
  }
}

function card(overrides: Partial<GiftCardPosCardInput> = {}): GiftCardPosCardInput {
  return {
    id: 'card-1',
    number: '200',
    status: 'ISSUED',
    amount: 50,
    redeemedAmount: 0,
    redeemedAt: null,
    issuedAt: null,
    swiftPosMemberNumber: null,
    swiftPosReconciledAt: null,
    wooOrderId: null,
    ...overrides,
  }
}

function purchaseEvent(overrides: Partial<RawGiftCardActivityRow> = {}) {
  const transactionNumber = overrides.transactionNumber ?? '455321'
  const events = classifyGiftCardActivityRow(
    row({
      lines: [purchaseLine({ transactionNumber })],
      ...overrides,
    }),
    config,
    { timezone: TZ },
  )
  expect(events).toHaveLength(1)
  return events[0]
}

function redemptionEvent(overrides: Partial<RawGiftCardActivityRow> = {}) {
  const events = classifyGiftCardActivityRow(
    row({ tenders: [redemptionTender()], ...overrides }),
    config,
    { timezone: TZ },
  )
  expect(events).toHaveLength(1)
  return events[0]
}

describe('gift-card-activity local timestamps', () => {
  it('converts unqualified local wall-clock time with the venue timezone', () => {
    // 2026-12-22T02:00:00 in Pacific/Auckland (NZDT, UTC+13) = 2026-12-21T13:00:00Z.
    expect(activityWallClockToUtc('2026-12-22T02:00:00', TZ)?.toISOString()).toBe(
      '2026-12-21T13:00:00.000Z',
    )
    expect(activityWallClockToUtc('2026-06-22T02:00:00', TZ)?.toISOString()).toBe(
      '2026-06-21T14:00:00.000Z',
    )
  })

  it('formats venue-local wall-clock values and date keys', () => {
    const instant = new Date('2026-12-21T13:00:00.000Z')
    expect(formatActivityLocalDateTime(instant, TZ)).toBe('2026-12-22T02:00:00')
    expect(activityLocalDateKey(instant, TZ)).toBe('2026-12-22')
  })
})

describe('resolveGiftCardActivityWindow', () => {
  const now = new Date('2026-12-22T00:00:00.000Z') // 2026-12-22 13:00 NZDT

  it('defaults the initial backfill to the last 90 days', () => {
    const window = resolveGiftCardActivityWindow({ now, timezone: TZ })
    expect(window.floorDateKey).toBe('2026-09-23')
    expect(window.initialFrom).toBe('2026-09-23T00:00:00')
    expect(window.to).toBe('2026-12-22T13:00:00')
    expect(window.overlapFrom).toBeNull()
  })

  it('narrows the floor with syncStartDate only when later than 90 days ago', () => {
    expect(
      resolveGiftCardActivityWindow({ now, timezone: TZ, syncStartDate: '2026-12-01' }).floorDateKey,
    ).toBe('2026-12-01')
    expect(
      resolveGiftCardActivityWindow({ now, timezone: TZ, syncStartDate: '2026-01-01' }).floorDateKey,
    ).toBe('2026-09-23')
  })

  it('adds a 48 hour overlap window after a prior success, clamped to the floor', () => {
    const window = resolveGiftCardActivityWindow({
      now,
      timezone: TZ,
      lastSuccessAt: new Date('2026-12-21T00:00:00.000Z'), // 2026-12-21 13:00 local
    })
    expect(window.overlapFrom).toBe('2026-12-19T00:00:00')

    const clamped = resolveGiftCardActivityWindow({
      now,
      timezone: TZ,
      lastSuccessAt: new Date('2026-09-24T00:00:00.000Z'),
    })
    expect(clamped.overlapFrom).toBe('2026-09-23T00:00:00')
  })
})

describe('parseGiftCardActivityPage', () => {
  it('throws SyntaxError on an unrecognised envelope, never treating it as empty', () => {
    expect(() => parseGiftCardActivityPage(null)).toThrow(SyntaxError)
    expect(() => parseGiftCardActivityPage({ source: 'postgres' })).toThrow(SyntaxError)
    expect(() => parseGiftCardActivityPage({ rows: 'nope' })).toThrow(SyntaxError)
  })

  it('parses, sanitises and sorts rows, lines and tenders with 64-bit-safe string ids', () => {
    const page = parseGiftCardActivityPage({
      source: 'sqlserver',
      limit: 500,
      hasMore: true,
      nextCursor: '9007199254740993',
      rows: [
        {
          transactionNumber: '9007199254740993',
          receiptNumber: 12,
          locationNumber: 1,
          receiptDateTime: '2026-11-30T18:02:11',
          memberNumber: 200,
          memberName: 'SHOULD BE DROPPED',
          lines: [
            { lineCounter: 2, inventoryCode: 'B', quantity: 1, salesInc: 5, masterGroup: 5 },
            { lineCounter: 1, inventoryCode: 'A', quantity: 1, salesInc: 50, masterGroup: 5, masterGroupDescription: 'Gift Cards' },
            { lineCounter: 3, inventoryCode: 'C' },
          ],
          tenders: [
            { id: 2, mediaType: 30, mediaDescription: 'Redemption', amount: 10, cardPrefix: '411111' },
            { id: 1, mediaType: 2, amount: 40, accountNumber: 0 },
          ],
        },
        { transactionNumber: 'bad' },
      ],
    })
    expect(page.source).toBe('sqlserver')
    expect(page.limit).toBe(500)
    expect(page.hasMore).toBe(true)
    expect(page.nextCursor).toBe('9007199254740993')
    expect(page.rows).toHaveLength(1)
    const parsed = page.rows[0]
    expect(parsed.memberNumber).toBe(200)
    expect(parsed.lines.map((line) => line.inventoryCode)).toEqual(['A', 'B', 'C'])
    expect(parsed.lines[2].lineCounter).toBe(3)
    expect(parsed.tenders.map((tender) => tender.id)).toEqual(['1', '2'])
    expect(parsed.tenders[1].hasCardPrefix).toBe(true)
    expect(parsed.tenders[0].hasAccountNumber).toBe(false)
    // Raw tender card values are never retained.
    expect(JSON.stringify(page)).not.toContain('411111')
    expect(JSON.stringify(page)).not.toContain('SHOULD BE DROPPED')
  })

  it('compares large ids numerically (BigInt) rather than lexically', () => {
    expect(compareGiftCardActivityIds('10', '9')).toBe(1)
    expect(compareGiftCardActivityIds('9007199254740993', '9007199254740992')).toBe(1)
    expect(compareGiftCardActivityIds('100', '100')).toBe(0)
  })
})

describe('classifyGiftCardActivityRow', () => {
  it('classifies purchase lines by product code (case-insensitive) and master group, once per line', () => {
    const events = classifyGiftCardActivityRow(
      row({
        lines: [
          purchaseLine({ lineCounter: 1, inventoryCode: 'giftcard', masterGroup: '5' }),
          purchaseLine({ lineCounter: 2, inventoryCode: 'OTHER', description: 'Other', masterGroup: '5' }),
          purchaseLine({
            lineCounter: 3,
            inventoryCode: 'OTHER',
            description: 'Named group',
            masterGroup: '99',
            masterGroupDescription: 'Gift Cards',
          }),
          purchaseLine({ lineCounter: 4, inventoryCode: 'OTHER', masterGroup: '99', masterGroupDescription: 'Food' }),
          purchaseLine({ lineCounter: 5, inventoryCode: 'GIFTCARD', quantity: 0 }),
          purchaseLine({ lineCounter: 6, inventoryCode: 'GIFTCARD', salesInc: 0 }),
        ],
      }),
      config,
      { timezone: TZ },
    )
    expect(events.map((e) => e.lineCounter)).toEqual([1, 2, 3])
    expect(events.every((e) => e.kind === 'PURCHASE' && e.stream === 'PURCHASE')).toBe(true)
    expect(events[0].externalKey).toBe('purchase:455321:1')
    expect(events[0].productCode).toBe('giftcard')
    expect(events[0].amount).toBe(50)
    // Each line one event even though line 1 matches both product + group.
    expect(events.filter((e) => e.lineCounter === 1)).toHaveLength(1)
  })

  it('turns negative purchase lines and negative redemption tenders into REVERSAL events', () => {
    const events = classifyGiftCardActivityRow(
      row({
        lines: [purchaseLine({ lineCounter: 1, quantity: -1, salesInc: -25 })],
        tenders: [redemptionTender({ amount: -10 })],
      }),
      config,
      { timezone: TZ },
    )
    expect(events).toHaveLength(2)
    const purchase = events.find((e) => e.stream === 'PURCHASE')!
    expect(purchase.kind).toBe('REVERSAL')
    expect(purchase.reversalOf).toBe('PURCHASE')
    expect(purchase.amount).toBe(-25)
    const redemption = events.find((e) => e.stream === 'REDEMPTION')!
    expect(redemption.kind).toBe('REVERSAL')
    expect(redemption.reversalOf).toBe('REDEMPTION')
    expect(redemption.amount).toBe(-10)
    expect(redemption.fundingSource).toBe('ON_SITE')
  })

  it('classifies redemption tenders per split tender without double counting, and marks unmapped media', () => {
    const split = classifyGiftCardActivityRow(
      row({
        tenders: [
          redemptionTender({ id: '1', amount: 30 }),
          redemptionTender({ id: '2', amount: 20 }),
          redemptionTender({ id: '3', mediaType: '2', mediaDescription: 'EFTPOS', amount: 50 }),
        ],
      }),
      config,
      { timezone: TZ },
    )
    expect(split).toHaveLength(2)
    expect(split.map((e) => e.tenderId)).toEqual(['1', '2'])
    expect(split.map((e) => e.externalKey)).toEqual([
      'redemption:455321:1',
      'redemption:455321:2',
    ])
    expect(split.reduce((sum, e) => sum + e.amount, 0)).toBe(50)

    const unmappedConfig = normaliseSwiftPosGiftCardConfig({
      enabled: true,
      purchaseProductCodes: ['GIFTCARD'],
      redemptionMediaIds: ['30', '32'],
      media: [{ mediaId: '30', fundingSource: 'ON_SITE' }],
    })
    const unmapped = classifyGiftCardActivityRow(
      row({ tenders: [redemptionTender({ mediaType: '32', mediaDescription: 'Mystery' })] }),
      unmappedConfig,
      { timezone: TZ },
    )
    expect(unmapped).toHaveLength(1)
    expect(unmapped[0].fundingSource).toBe('UNMAPPED')
    expect(unmapped[0].fundingLabel).toBeNull()
  })

  it('uses the header memberNumber as the card anchor and keeps raw card fields as evidence only', () => {
    const events = classifyGiftCardActivityRow(
      row({
        memberNumber: 200,
        tenders: [
          redemptionTender({
            hasAccountNumber: true,
            hasCardPrefix: true,
            hasExternalId: true,
          }),
        ],
      }),
      config,
      { timezone: TZ },
    )
    expect(events[0].memberNumber).toBe(200)
    expect(events[0].cardNumber).toBe('200')
    expect(events[0].detail.rawTenderCardFields).toEqual({
      accountNumber: true,
      cardPrefix: true,
      externalId: true,
    })
    const noMember = classifyGiftCardActivityRow(
      row({ memberNumber: null, tenders: [redemptionTender()] }),
      config,
      { timezone: TZ },
    )
    expect(noMember[0].memberNumber).toBeNull()
    expect(noMember[0].cardNumber).toBeNull()
  })

  it('converts local receipt time to UTC and sorts deterministically', () => {
    const events = sortGiftCardPosEvents([
      classifyGiftCardActivityRow(
        row({
          transactionNumber: '9007199254740993',
          lines: [purchaseLine({ transactionNumber: '9007199254740993' })],
        }),
        config,
        { timezone: TZ },
      )[0],
      classifyGiftCardActivityRow(
        row({
          transactionNumber: '9007199254740992',
          lines: [purchaseLine({ transactionNumber: '9007199254740992' })],
        }),
        config,
        { timezone: TZ },
      )[0],
      purchaseEvent({ transactionNumber: '9007199254740994', receiptDateTime: '2026-11-30T19:00:00' }),
    ])
    expect(events.map((e) => e.transactionNumber)).toEqual([
      '9007199254740992',
      '9007199254740993',
      '9007199254740994',
    ])
    expect(events[0].occurredAt.toISOString()).toBe('2026-11-30T05:02:11.000Z')
  })
})

describe('planGiftCardPosEvents — purchases', () => {
  const now = new Date('2026-12-22T00:00:00.000Z')

  it('creates an ISSUED card for a missing purchase using the POS balance snapshot (or purchase amount)', () => {
    const withBalance = planGiftCardPosEvents([purchaseEvent()], [], {
      now,
      memberBalances: { '200': 75 },
    })
    expect(withBalance.counts).toMatchObject({ applied: 1, skipped: 0, conflicts: 0 })
    const plan = withBalance.events[0]
    expect(plan.cardAction?.type).toBe('CREATE')
    if (plan.cardAction?.type === 'CREATE') {
      expect(plan.cardAction.data).toMatchObject({
        number: '200',
        status: 'ISSUED',
        amount: 75,
        redeemedAmount: 0,
        swiftPosReconciledSource: 'POS_ACTIVITY',
        swiftPosPointsBalance: 75,
        swiftPosBalanceSyncedAt: now,
      })
    }
    expect(plan.history?.type).toBe('POS_PURCHASE')

    const withoutBalance = planGiftCardPosEvents([purchaseEvent()], [], { now })
    const plan2 = withoutBalance.events[0]
    expect(plan2.cardAction?.type).toBe('CREATE')
    if (plan2.cardAction?.type === 'CREATE') {
      expect(plan2.cardAction.data.amount).toBe(50)
      expect(plan2.cardAction.data.swiftPosPointsBalance).toBeNull()
    }
  })

  it('activates a DRAFT card and adds/confirms against an existing card', () => {
    const draft = planGiftCardPosEvents([purchaseEvent()], [card({ status: 'DRAFT', amount: 0 })], {
      now,
    })
    expect(draft.events[0].status).toBe('APPLIED')
    expect(draft.events[0].cardAction).toMatchObject({
      type: 'UPDATE',
      data: { status: 'ISSUED', amount: 50 },
    })
    expect(draft.events[0].history?.type).toBe('POS_PURCHASE')

    // Local balance already includes the purchase → confirm only.
    const confirmed = planGiftCardPosEvents([purchaseEvent()], [card({ amount: 50 })], {
      now,
      memberBalances: { '200': 50 },
    })
    expect(confirmed.events[0].status).toBe('APPLIED')
    expect(confirmed.events[0].history?.type).toBe('POS_CONFIRMED')
    expect(confirmed.events[0].cardAction?.type).toBe('UPDATE')
    if (confirmed.events[0].cardAction?.type === 'UPDATE') {
      expect(confirmed.events[0].cardAction.data.amount).toBeUndefined()
      expect(confirmed.events[0].cardAction.data.swiftPosPointsBalance).toBe(50)
    }

    // Local balance + purchase = POS balance → add the purchase amount.
    const added = planGiftCardPosEvents([purchaseEvent()], [card({ amount: 25 })], {
      now,
      memberBalances: { '200': 75 },
    })
    expect(added.events[0].history?.type).toBe('POS_PURCHASE')
    if (added.events[0].cardAction?.type === 'UPDATE') {
      expect(added.events[0].cardAction.data.amount).toBe(75)
    }
    expect(added.drift).toEqual([])
  })

  it('reconciles an existing card to the authoritative POS balance and records drift', () => {
    const result = planGiftCardPosEvents([purchaseEvent()], [card({ amount: 50 })], {
      now,
      memberBalances: { '200': 20 },
    })
    const plan = result.events[0]
    expect(plan.status).toBe('APPLIED')
    expect(plan.reason).toBe('BALANCE_DRIFT')
    expect(plan.drift).toBe(true)
    if (plan.cardAction?.type === 'UPDATE') {
      // POS balance $20 is authoritative: amount 20, redeemed 0 (drift from $50).
      expect(plan.cardAction.data.amount).toBe(20)
      expect(plan.cardAction.data.swiftPosPointsBalance).toBe(20)
    }
    expect(result.drift).toEqual([])
    expect(plan.warning).toContain('RECONCILED TO SWIFT POS BALANCE $20.00')
    expect(plan.history?.note).toContain('LOCAL WAS $50.00')
  })

  it('adds the purchase without confirmation when the POS balance is unavailable', () => {
    const result = planGiftCardPosEvents([purchaseEvent()], [card({ amount: 25 })], { now })
    expect(result.events[0].status).toBe('APPLIED')
    expect(result.events[0].warning).toContain('POS BALANCE UNAVAILABLE')
    if (result.events[0].cardAction?.type === 'UPDATE') {
      expect(result.events[0].cardAction.data.amount).toBe(75)
    }
  })

  it('resolves a manual SwiftPOS member link before card-number matching', () => {
    const result = planGiftCardPosEvents(
      [purchaseEvent({ memberNumber: 200 })],
      [card({ id: 'linked', number: '20260001', swiftPosMemberNumber: 200, amount: 50 })],
      { now, memberBalances: { '200': 50 } },
    )
    expect(result.events[0].cardId).toBe('linked')
    expect(result.events[0].cardNumber).toBe('20260001')
    expect(result.events[0].history?.type).toBe('POS_CONFIRMED')
  })
})

describe('planGiftCardPosEvents — redemptions & reversals', () => {
  const now = new Date('2026-12-22T00:00:00.000Z')

  it('deducts a partial redemption keeping the status, and fully redeems at zero', () => {
    const partial = planGiftCardPosEvents(
      [redemptionEvent()],
      [card({ status: 'SENT', amount: 50 })],
      { now },
    )
    expect(partial.events[0].status).toBe('APPLIED')
    expect(partial.events[0].history?.type).toBe('POS_REDEMPTION')
    if (partial.events[0].cardAction?.type === 'UPDATE') {
      expect(partial.events[0].cardAction.data).toMatchObject({
        redeemedAmount: 30,
      })
      expect(partial.events[0].cardAction.data.redeemedAt).toBeUndefined()
      expect(partial.events[0].cardAction.data.status).toBeUndefined()
    }
    expect(partial.events[0].expected).toEqual({ status: 'SENT', amount: 50, redeemedAmount: 0 })

    const full = planGiftCardPosEvents(
      [redemptionEvent({ tenders: [redemptionTender({ amount: 50 })] })],
      [card({ status: 'ISSUED', amount: 50 })],
      { now },
    )
    if (full.events[0].cardAction?.type === 'UPDATE') {
      expect(full.events[0].cardAction.data).toMatchObject({
        redeemedAmount: 50,
        status: 'REDEEMED',
        redeemedAt: new Date('2026-11-30T05:02:11.000Z'),
      })
    }
  })

  it('allows over-redemption to go negative and mirrors an unknown card with a warning', () => {
    const over = planGiftCardPosEvents(
      [redemptionEvent({ tenders: [redemptionTender({ amount: 80 })] })],
      [card({ status: 'ISSUED', amount: 50 })],
      { now },
    )
    expect(over.events[0].status).toBe('APPLIED')
    expect(over.events[0].reason).toBe('OVER_REDEEM')
    expect(over.events[0].warning).toContain('OVER-REDEEMED')
    expect(over.events[0].drift).toBe(true)
    if (over.events[0].cardAction?.type === 'UPDATE') {
      expect(over.events[0].cardAction.data).toMatchObject({
        redeemedAmount: 80,
        status: 'REDEEMED',
      })
    }

    const unknown = planGiftCardPosEvents([redemptionEvent({ memberNumber: 999 })], [], { now })
    expect(unknown.events[0].status).toBe('APPLIED')
    expect(unknown.events[0].reason).toBe('UNKNOWN_CARD')
    expect(unknown.events[0].cardAction?.type).toBe('CREATE')
    if (unknown.events[0].cardAction?.type === 'CREATE') {
      expect(unknown.events[0].cardAction.data).toMatchObject({
        number: '999',
        amount: 0,
        redeemedAmount: 30,
        status: 'REDEEMED',
      })
    }
    expect(unknown.events[0].warning).toContain('NEGATIVE BALANCE')
    expect(unknown.warnings.some((w) => w.includes('OVER-REDEEMED') || w.includes('NEGATIVE'))).toBe(true)
  })

  it('applies split tenders sequentially without double counting', () => {
    const events = classifyGiftCardActivityRow(
      row({
        tenders: [
          redemptionTender({ id: '1', amount: 30 }),
          redemptionTender({ id: '2', amount: 30 }),
        ],
      }),
      config,
      { timezone: TZ },
    )
    const result = planGiftCardPosEvents(events, [card({ amount: 50 })], { now })
    expect(result.events).toHaveLength(2)
    expect(result.events[0].expected).toEqual({ status: 'ISSUED', amount: 50, redeemedAmount: 0 })
    expect(result.events[1].expected).toEqual({ status: 'ISSUED', amount: 50, redeemedAmount: 30 })
    if (result.events[1].cardAction?.type === 'UPDATE') {
      expect(result.events[1].cardAction.data.redeemedAmount).toBe(60)
      expect(result.events[1].cardAction.data.status).toBe('REDEEMED')
    }
    expect(result.events[1].reason).toBe('OVER_REDEEM')
  })

  it('auto-applies purchase and redemption reversals, and skips unknown reversals', () => {
    const purchaseRefund = classifyGiftCardActivityRow(
      row({
        lines: [purchaseLine({ quantity: -1, salesInc: -20 })],
        memberNumber: 200,
      }),
      config,
      { timezone: TZ },
    )
    const refunded = planGiftCardPosEvents(purchaseRefund, [card({ amount: 50 })], { now })
    expect(refunded.events[0].status).toBe('APPLIED')
    expect(refunded.events[0].history?.type).toBe('POS_REVERSAL')
    if (refunded.events[0].cardAction?.type === 'UPDATE') {
      expect(refunded.events[0].cardAction.data.amount).toBe(30)
    }

    const redemptionRefund = classifyGiftCardActivityRow(
      row({ tenders: [redemptionTender({ amount: -20 })] }),
      config,
      { timezone: TZ },
    )
    const restored = planGiftCardPosEvents(
      redemptionRefund,
      [card({ status: 'REDEEMED', amount: 50, redeemedAmount: 50, redeemedAt: now })],
      { now },
    )
    expect(restored.events[0].status).toBe('APPLIED')
    if (restored.events[0].cardAction?.type === 'UPDATE') {
      expect(restored.events[0].cardAction.data).toMatchObject({
        redeemedAmount: 30,
        status: 'ISSUED',
        redeemedAt: null,
      })
    }

    const unknownRefund = planGiftCardPosEvents(redemptionRefund, [], { now })
    expect(unknownRefund.events[0].status).toBe('SKIPPED')
    expect(unknownRefund.events[0].reason).toBe('UNKNOWN_CARD')
  })

  it('flags VOIDED/EXPIRED cards as conflicts without mutating them', () => {
    const result = planGiftCardPosEvents(
      [redemptionEvent()],
      [card({ status: 'VOIDED', amount: 50 })],
      { now },
    )
    expect(result.events[0].status).toBe('CONFLICT')
    expect(result.events[0].reason).toBe('CARD_VOIDED')
    expect(result.events[0].cardAction).toBeNull()
  })
})

describe('planGiftCardPosEvents — multi-event POS balance reconciliation', () => {
  const now = new Date('2026-12-22T00:00:00.000Z')
  const buy = (txn: string, time: string, member = 200, amt = 50) =>
    classifyGiftCardActivityRow(
      row({
        transactionNumber: txn,
        receiptDateTime: time,
        memberNumber: member,
        lines: [purchaseLine({ transactionNumber: txn, salesInc: amt })],
      }),
      config,
      { timezone: TZ },
    )[0]
  const redeem = (txn: string, time: string, member = 200, amt = 20) =>
    classifyGiftCardActivityRow(
      row({
        transactionNumber: txn,
        receiptDateTime: time,
        memberNumber: member,
        tenders: [redemptionTender({ id: '9001', transactionNumber: txn, amount: amt })],
      }),
      config,
      { timezone: TZ },
    )[0]

  it('applies an existing card purchase then redemption chronologically and emits no false drift', () => {
    const result = planGiftCardPosEvents(
      [
        buy('100', '2026-11-30T10:00:00'),
        redeem('101', '2026-11-30T11:00:00', 200, 20),
      ],
      [card({ amount: 50 })],
      { now, memberBalances: { '200': 80 } },
    )
    expect(result.counts).toMatchObject({ applied: 2, skipped: 0, conflicts: 0 })
    expect(result.warnings.filter((w) => w.includes('RECONCILED'))).toEqual([])
    expect(result.drift).toEqual([])
    expect(result.events[0].warning).toBeNull()
    expect(result.events[1].warning).toBeNull()
    // purchase adds 50 (local 100), redemption deducts 20 → final 80 = POS.
    expect(result.events[1].cardAction?.type).toBe('UPDATE')
    if (result.events[1].cardAction?.type === 'UPDATE') {
      expect(result.events[1].cardAction.data.redeemedAmount).toBe(20)
      expect(result.events[1].cardAction.data.amount).toBeUndefined()
    }
    expect(result.events[1].expected).toEqual({
      status: 'ISSUED',
      amount: 100,
      redeemedAmount: 0,
    })
  })

  it('applies an existing card redemption then purchase chronologically and reaches the POS balance', () => {
    const result = planGiftCardPosEvents(
      [redeem('100', '2026-11-30T10:00:00', 200, 20), buy('101', '2026-11-30T11:00:00', 200, 30)],
      [card({ amount: 50 })],
      { now, memberBalances: { '200': 60 } },
    )
    expect(result.counts.applied).toBe(2)
    expect(result.warnings.filter((w) => w.includes('RECONCILED'))).toEqual([])
    expect(result.drift).toEqual([])
    if (result.events[1].cardAction?.type === 'UPDATE') {
      expect(result.events[1].cardAction.data.amount).toBe(80)
    }
    expect(result.events[1].expected).toEqual({
      status: 'ISSUED',
      amount: 50,
      redeemedAmount: 20,
    })
  })

  it('builds a missing or DRAFT card through multiple events locally and only reconciles the final balance', () => {
    const missing = planGiftCardPosEvents(
      [buy('100', '2026-11-30T10:00:00'), redeem('101', '2026-11-30T11:00:00', 200, 20)],
      [],
      { now, memberBalances: { '200': 30 } },
    )
    expect(missing.warnings.filter((w) => w.includes('RECONCILED'))).toEqual([])
    expect(missing.drift).toEqual([])
    expect(missing.events[0].cardAction?.type).toBe('CREATE')
    if (missing.events[0].cardAction?.type === 'CREATE') {
      expect(missing.events[0].cardAction.data).toMatchObject({
        number: '200',
        amount: 50,
        redeemedAmount: 0,
        status: 'ISSUED',
      })
    }
    expect(missing.events[1].expected).toEqual({
      status: 'ISSUED',
      amount: 50,
      redeemedAmount: 0,
    })
    if (missing.events[1].cardAction?.type === 'UPDATE') {
      expect(missing.events[1].cardAction.data.redeemedAmount).toBe(20)
    }

    const draft = planGiftCardPosEvents(
      [buy('100', '2026-11-30T10:00:00'), redeem('101', '2026-11-30T11:00:00', 200, 20)],
      [card({ status: 'DRAFT', amount: 0 })],
      { now, memberBalances: { '200': 30 } },
    )
    expect(draft.warnings.filter((w) => w.includes('RECONCILED'))).toEqual([])
    expect(draft.drift).toEqual([])
    if (draft.events[0].cardAction?.type === 'UPDATE') {
      expect(draft.events[0].cardAction.data).toMatchObject({
        status: 'ISSUED',
        amount: 50,
      })
    }
    if (draft.events[1].cardAction?.type === 'UPDATE') {
      expect(draft.events[1].cardAction.data.redeemedAmount).toBe(20)
    }
  })

  it('reconciles the final balance once when events leave a residual difference', () => {
    // Local chronology: 50 + purchase 50 - redemption 30 = 70; POS says 60.
    const result = planGiftCardPosEvents(
      [buy('100', '2026-11-30T10:00:00'), redeem('101', '2026-11-30T11:00:00', 200, 30)],
      [card({ amount: 50 })],
      { now, memberBalances: { '200': 60 } },
    )
    expect(result.warnings.filter((w) => w.includes('RECONCILED'))).toHaveLength(1)
    expect(result.warnings.join(' ')).toContain('LOCAL WAS $70.00')
    expect(result.events[1].warning).toContain('RECONCILED TO SWIFT POS BALANCE $60.00')
    // Patched into the last APPLIED event: amount = 60 + redeemed 30 = 90.
    if (result.events[1].cardAction?.type === 'UPDATE') {
      expect(result.events[1].cardAction.data.amount).toBe(90)
      expect(result.events[1].cardAction.data.redeemedAmount).toBe(30)
    }
    expect(result.drift).toEqual([])
  })
})

describe('planGiftCardPosEvents — funding, drift & ordering', () => {
  const now = new Date('2026-12-22T00:00:00.000Z')

  it('links a WOOCOMMERCE-funded tender to a WooOrder only when unambiguous', () => {
    const event = redemptionEvent({
      tenders: [
        redemptionTender({
          mediaType: '31',
          mediaDescription: 'Gift Card Online',
          amount: 40,
        }),
      ],
    })
    // Unique matching order (amount + within 48h) links.
    const unique = planGiftCardPosEvents([event], [card()], {
      now,
      wooOrders: [
        { id: 'order-1', orderNumber: 'WOO-1001', totalAmount: 40, createdAt: '2026-11-30T10:00:00Z' },
        { id: 'order-2', orderNumber: 'WOO-1002', totalAmount: 99, createdAt: '2026-11-30T10:00:00Z' },
      ],
    })
    expect(unique.events[0].wooOrderId).toBe('order-1')
    expect(unique.events[0].fundingLabel).toContain('WOO ORDER WOO-1001')

    // Two candidates → never guess; label fallback.
    const ambiguous = planGiftCardPosEvents([event], [card()], {
      now,
      wooOrders: [
        { id: 'order-1', orderNumber: 'WOO-1001', totalAmount: 40, createdAt: '2026-11-30T10:00:00Z' },
        { id: 'order-2', orderNumber: 'WOO-1002', totalAmount: 40, createdAt: '2026-11-30T11:00:00Z' },
      ],
    })
    expect(ambiguous.events[0].wooOrderId).toBeNull()
    expect(ambiguous.events[0].warning).toContain('MULTIPLE WOO ORDERS')
    expect(ambiguous.events[0].fundingLabel).toContain('WOOCOMMERCE')

    // Card's own linked WooOrder wins.
    const linked = planGiftCardPosEvents([event], [card({ wooOrderId: 'order-9' })], {
      now,
      wooOrders: [],
    })
    expect(linked.events[0].wooOrderId).toBe('order-9')
    expect(matchWooOrderForFunding({ cardWooOrderId: 'x', amount: 1, occurredAt: now })).toEqual({
      wooOrderId: 'x',
      orderNumber: null,
      ambiguous: false,
    })
  })

  it('aggregates unmapped finalisers and drift rows', () => {
    const unmappedConfig = normaliseSwiftPosGiftCardConfig({
      enabled: true,
      purchaseProductCodes: ['GIFTCARD'],
      redemptionMediaIds: ['32'],
      media: [],
    })
    const unmappedEvents = classifyGiftCardActivityRow(
      row({
        transactionNumber: '1',
        tenders: [
          redemptionTender({
            transactionNumber: '1',
            mediaType: '32',
            mediaDescription: 'Mystery',
            amount: 15,
          }),
        ],
      }),
      unmappedConfig,
      { timezone: TZ },
    )
    const result = planGiftCardPosEvents(
      unmappedEvents,
      [card({ amount: 50, redeemedAmount: 0 }), card({ id: 'card-2', number: '201', amount: 10 })],
      { now, memberBalances: { '200': 25, '201': 5 } },
    )
    expect(result.counts.unmapped).toBe(1)
    expect(result.unmapped).toEqual([
      {
        mediaType: '32',
        mediaDescription: 'Mystery',
        events: 1,
        amount: 15,
        sampleTransactions: ['1'],
      },
    ])
    // Card #200 is reconciled once against the FINAL POS balance (local 35 →
    // POS 25) and surfaces a warning instead of a permanent drift row; the
    // untouched card #201 still reports local vs POS drift.
    expect(result.events[0].warning).toContain('RECONCILED TO SWIFT POS BALANCE $25.00')
    expect(result.events[0].warning).toContain('LOCAL WAS $35.00')
    if (result.events[0].cardAction?.type === 'UPDATE') {
      expect(result.events[0].cardAction.data.amount).toBe(40)
      expect(result.events[0].cardAction.data.redeemedAmount).toBe(15)
    }
    expect(result.drift).toEqual([
      {
        cardId: 'card-2',
        number: '201',
        memberNumber: 201,
        localBalance: 10,
        posBalance: 5,
        delta: 5,
        negativeBalance: false,
      },
    ])
  })

  it('orders events by occurredAt then numeric transaction id and rounds money to cents', () => {
    const events = classifyGiftCardActivityRow(
      row({
        transactionNumber: '10',
        lines: [
          purchaseLine({ transactionNumber: '10', lineCounter: 2, salesInc: 0.1 + 0.2 }),
          purchaseLine({ transactionNumber: '10', lineCounter: 1, salesInc: 5 }),
        ],
      }),
      config,
      { timezone: TZ },
    )
    const later = purchaseEvent({ transactionNumber: '9', lines: [purchaseLine({ transactionNumber: '9' })] })
    const result = planGiftCardPosEvents([later, ...events], [], { now })
    expect(result.events.map((p) => p.event.externalKey)).toEqual([
      'purchase:9:1',
      'purchase:10:1',
      'purchase:10:2',
    ])
    const amounts = result.events.map((p) =>
      p.cardAction?.type === 'CREATE' ? p.cardAction.data.amount : p.cardAction?.data.amount,
    )
    expect(amounts).toEqual([50, 55, 55.3])
  })
})

describe('planGiftCardPosEvents — gift-card member scope (#603)', () => {
  const now = new Date('2026-12-22T00:00:00.000Z')

  it('skips out-of-scope purchase, redemption and reversal events without card actions', () => {
    const reversalEvents = classifyGiftCardActivityRow(
      row({
        transactionNumber: '702',
        memberNumber: 995,
        lines: [purchaseLine({ transactionNumber: '702', quantity: -1, salesInc: -20 })],
        tenders: [redemptionTender({ id: '7021', transactionNumber: '702', amount: -10 })],
      }),
      config,
      { timezone: TZ },
    )
    const result = planGiftCardPosEvents(
      [
        purchaseEvent({ transactionNumber: '700', memberNumber: 995 }),
        redemptionEvent({
          transactionNumber: '701',
          memberNumber: 995,
          tenders: [redemptionTender({ transactionNumber: '701' })],
        }),
        ...reversalEvents,
      ],
      [],
      { now, giftCardMemberNumbers: new Set(['200']) },
    )
    expect(result.counts).toMatchObject({ total: 4, applied: 0, skipped: 4, conflicts: 0 })
    for (const plan of result.events) {
      expect(plan.status).toBe('SKIPPED')
      expect(plan.reason).toBe('NOT_GIFT_CARD_MEMBER')
      expect(plan.cardAction).toBeNull()
      expect(plan.history).toBeNull()
      expect(plan.warning).toBeNull()
      expect(plan.cardNumber).toBeNull()
      expect(plan.cardId).toBeNull()
    }
    expect(result.warnings).toEqual([])
  })

  it('keeps existing purchase, redemption and reversal rules for in-scope gift-card members', () => {
    const scope = new Set(['200'])
    const purchase = planGiftCardPosEvents([purchaseEvent()], [], {
      now,
      memberBalances: { '200': 60 },
      giftCardMemberNumbers: scope,
    })
    expect(purchase.events[0].status).toBe('APPLIED')
    expect(purchase.events[0].cardAction?.type).toBe('CREATE')

    const redemption = planGiftCardPosEvents([redemptionEvent()], [card({ amount: 50 })], {
      now,
      giftCardMemberNumbers: scope,
    })
    expect(redemption.events[0].status).toBe('APPLIED')
    expect(redemption.events[0].history?.type).toBe('POS_REDEMPTION')

    const reversal = planGiftCardPosEvents(
      [redemptionEvent({ tenders: [redemptionTender({ amount: -10 })] })],
      [card({ amount: 50, redeemedAmount: 10, status: 'ISSUED' })],
      { now, giftCardMemberNumbers: scope },
    )
    expect(reversal.events[0].status).toBe('APPLIED')
    expect(reversal.events[0].history?.type).toBe('POS_REVERSAL')
  })

  it('applies only in-scope events and leaves out-of-scope cards untouched', () => {
    const events = [
      redemptionEvent({
        transactionNumber: '710',
        memberNumber: 200,
        tenders: [redemptionTender({ id: '1', transactionNumber: '710', amount: 10 })],
      }),
      purchaseEvent({ transactionNumber: '711', memberNumber: 995 }),
    ]
    const result = planGiftCardPosEvents(
      events,
      [card({ amount: 50 }), card({ id: 'legacy-card', number: '995', amount: 50 })],
      { now, giftCardMemberNumbers: new Set(['200']) },
    )
    expect(result.counts).toMatchObject({ applied: 1, skipped: 1 })
    expect(result.events[0]).toMatchObject({
      status: 'APPLIED',
      cardId: 'card-1',
      history: { type: 'POS_REDEMPTION' },
    })
    expect(result.events[1]).toMatchObject({
      status: 'SKIPPED',
      reason: 'NOT_GIFT_CARD_MEMBER',
      cardId: null,
      cardNumber: null,
      cardAction: null,
      history: null,
    })
  })

  it('excludes NOT_GIFT_CARD_MEMBER events from unmapped finaliser rows', () => {
    const unmappedConfig = normaliseSwiftPosGiftCardConfig({
      enabled: true,
      purchaseProductCodes: ['GIFTCARD'],
      redemptionMediaIds: ['32'],
      media: [],
    })
    const inScope = classifyGiftCardActivityRow(
      row({
        transactionNumber: '720',
        memberNumber: 200,
        tenders: [
          redemptionTender({ id: '1', transactionNumber: '720', mediaType: '32', amount: 12 }),
        ],
      }),
      unmappedConfig,
      { timezone: TZ },
    )
    const outOfScope = classifyGiftCardActivityRow(
      row({
        transactionNumber: '721',
        memberNumber: 995,
        tenders: [
          redemptionTender({ id: '1', transactionNumber: '721', mediaType: '32', amount: 18 }),
        ],
      }),
      unmappedConfig,
      { timezone: TZ },
    )
    const result = planGiftCardPosEvents([inScope[0], outOfScope[0]], [card({ amount: 50 })], {
      now,
      giftCardMemberNumbers: new Set(['200']),
    })
    expect(result.counts).toMatchObject({ applied: 1, skipped: 1, unmapped: 1 })
    expect(result.unmapped).toEqual([
      {
        mediaType: '32',
        mediaDescription: 'Redemption',
        events: 1,
        amount: 12,
        sampleTransactions: ['720'],
      },
    ])
  })

  it('still reports drift rows for existing cards while out-of-scope events are skipped', () => {
    const result = planGiftCardPosEvents(
      [redemptionEvent({ memberNumber: 995 })],
      [card({ id: 'card-2', number: '201', amount: 10 })],
      { now, memberBalances: { '201': 5 }, giftCardMemberNumbers: new Set(['200']) },
    )
    expect(result.counts).toMatchObject({ applied: 0, skipped: 1 })
    expect(result.events[0]).toMatchObject({
      status: 'SKIPPED',
      reason: 'NOT_GIFT_CARD_MEMBER',
    })
    expect(result.drift).toEqual([
      {
        cardId: 'card-2',
        number: '201',
        memberNumber: 201,
        localBalance: 10,
        posBalance: 5,
        delta: 5,
        negativeBalance: false,
      },
    ])
  })

  it('keeps unguarded legacy behaviour when omitted and skips all events with an empty set', () => {
    const legacy = planGiftCardPosEvents([purchaseEvent({ memberNumber: 995 })], [], { now })
    expect(legacy.events[0].status).toBe('APPLIED')
    expect(legacy.events[0].cardAction?.type).toBe('CREATE')

    const empty = planGiftCardPosEvents([purchaseEvent()], [], {
      now,
      giftCardMemberNumbers: new Set(),
    })
    expect(empty.counts).toMatchObject({ applied: 0, skipped: 1 })
    expect(empty.events[0]).toMatchObject({
      status: 'SKIPPED',
      reason: 'NOT_GIFT_CARD_MEMBER',
      cardAction: null,
      history: null,
      cardNumber: null,
    })
  })
})
