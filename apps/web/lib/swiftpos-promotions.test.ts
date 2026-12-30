import { describe, expect, it } from 'vitest'
import {
  SWIFTPOS_PROMOTIONS_UNAVAILABLE_MESSAGE,
  SWIFTPOS_PROMOTIONS_UNEXPECTED_RESPONSE,
  formatPromotionTimestamp,
  parsePromotionsPayload,
  planPromotionSync,
  promotionClock,
  promotionDaysLabel,
  promotionItemSummary,
  promotionLifecycle,
  promotionLocationsSummary,
  promotionRuleSummary,
  promotionWindowSummary,
  type PromotionSyncExistingRow,
  type SwiftPosPromotionDefinition,
} from './swiftpos-promotions'

// Pinned contract fixture — docs/hhh-integration.md §5.13 (SwiftDOSnet #107/#108).
// Synthetic rows only (no personal data).
const FULL_PAYLOAD = {
  promotions: [
    {
      promotionId: 25,
      name: 'Cocktail Happy Hour',
      promotionType: 1,
      enabled: true,
      startDate: '1970-01-01T00:00:00',
      endDate: '2050-12-31T00:00:00',
      daysOfWeek: 113,
      startTime: '15:00:00',
      endTime: '23:59:59',
      locations: '1',
      locationNumber: 0,
      promotionGroup: 0,
      notes: null,
      lastChangeDate: '2026-12-01T09:00:00',
      items: [
        {
          inventoryCode: 'APEROL',
          priceLevel: 1,
          promotionPrice: 14.0,
          promotionCategory: 0,
          bonusPoints: 0,
          rebate: 0,
          promotionFamily: 0,
          rebateType: 0,
          description: 'Aperol Spritz',
          masterGroup: 2,
          masterGroupName: 'Beverage',
        },
      ],
    },
  ],
  happyHours: [
    {
      hhid: 7,
      name: 'Late Happy Hour',
      daysOfWeek: 31,
      startTime: '21:00:00',
      endTime: '23:00:00',
      active: 1,
      status: 1,
      notes: null,
      lastChangeDate: null,
      items: [
        {
          productCode: 'BEER',
          priceLevel: 1,
          happyHourPrice: 6.0,
          prePrice: 10.0,
          postPrice: 10.0,
          happyHourCategory: 2,
          postCategory: 2,
          bonusPoints: 0,
          rebate: 0,
          description: 'Beer',
          masterGroup: 2,
          masterGroupName: 'Beverage',
        },
      ],
    },
  ],
  discounts: [
    {
      discountId: 11,
      name: '10% Discount',
      enabled: true,
      discountType: 0,
      discountAmount: 10.0,
      productFamily: 0,
      priceLevels: '1,2',
      classifications: '',
      locations: '1,2',
      daysOfWeek: 127,
      startTime: '09:00:00',
      endTime: '17:00:00',
      startDate: '2026-01-01T00:00:00',
      endDate: '2026-12-31T00:00:00',
      autoApply: true,
      discountProductType: false,
      discountInventoryCode: null,
      minimumQty: 1.0,
      maximumAllowableQty: 5.0,
      qtyBased: true,
      qtyPerLine: 2,
      saleDiscount: true,
      membersOnly: false,
      excludePromo: true,
      lastChangeDate: null,
    },
  ],
  mixAndMatch: [
    {
      mmid: 2,
      ruleName: 'Kids Eat Free Promo',
      ruleType: 3,
      familyId: 47,
      daysOfWeek: 127,
      startTime: null,
      endTime: null,
      startDate: null,
      endDate: null,
      locations: '1',
      priceLevels: '1',
      values: [2, 15.5, null],
      strings: ['weekday', 'kids'],
      familyProducts: [
        {
          familyId: 47,
          productCode: 'KIDS-PIZZA',
          changeDate: '2026-12-01T00:00:00',
          sortOrder: 1,
        },
      ],
    },
  ],
  combos: [
    {
      comboId: 5,
      comboName: 'Bucket Beer',
      comboPrice: 35.0,
      links: [{ comboLinkId: 1, comboId: 5, inventoryCode: 'BEER' }],
      sizes: [
        {
          comboProductSizeId: 1,
          comboId: 5,
          comboProductSizeName: 'JUG',
          zOrder: 1,
        },
      ],
    },
  ],
  priceLevels: [{ priceLevel: 1, description: 'Normal/Eatery', displayName: 'Eatery' }],
}

const EMPTY_PAYLOAD = {
  promotions: [],
  happyHours: [],
  discounts: [],
  mixAndMatch: [],
  combos: [],
  priceLevels: [],
}

function rowFor(
  def: SwiftPosPromotionDefinition,
  overrides: Partial<PromotionSyncExistingRow> = {},
): PromotionSyncExistingRow {
  return {
    id: `row-${def.section}-${def.externalId}`,
    section: def.section,
    externalId: def.externalId,
    name: def.name,
    kind: def.kind,
    active: def.active,
    startsOn: def.startsOn,
    endsOn: def.endsOn,
    daysOfWeek: def.daysOfWeek,
    startTime: def.startTime,
    endTime: def.endTime,
    locations: def.locations,
    priceLevels: def.priceLevels,
    familyId: def.familyId,
    detail: def.detail,
    raw: def.raw,
    deletedAt: null,
    ...overrides,
  }
}

describe('parsePromotionsPayload — real contract shape (§5.13)', () => {
  it('parses all six sections and keeps raw vendor values verbatim', () => {
    const parsed = parsePromotionsPayload(FULL_PAYLOAD)

    expect(parsed.valid).toBe(true)
    expect(parsed.complete).toBe(true)
    expect(parsed.truncated).toBe(false)
    expect(parsed.malformedRows).toBe(0)
    expect(parsed.error).toBeNull()
    expect(parsed.total).toBe(6)
    expect(parsed.counts).toEqual({
      PROMOTION: 1,
      HAPPY_HOUR: 1,
      DISCOUNT: 1,
      MIX_MATCH: 1,
      COMBO: 1,
      PRICE_LEVEL: 1,
    })

    const promotion = parsed.sections.PROMOTION[0]
    expect(promotion).toMatchObject({
      section: 'PROMOTION',
      externalId: '25',
      name: 'Cocktail Happy Hour',
      kind: '1',
      active: true,
      startsOn: '1970-01-01T00:00:00',
      endsOn: '2050-12-31T00:00:00',
      daysOfWeek: 113,
      startTime: '15:00:00',
      endTime: '23:59:59',
      locations: '1',
      priceLevels: null,
      familyId: null,
    })
    expect(promotion.raw).toMatchObject({ promotionId: 25, promotionType: 1 })
    expect(promotion.detail.items).toEqual([
      expect.objectContaining({
        inventoryCode: 'APEROL',
        promotionPrice: 14,
        description: 'Aperol Spritz',
        masterGroup: 2,
        masterGroupName: 'Beverage',
      }),
    ])

    const happyHour = parsed.sections.HAPPY_HOUR[0]
    expect(happyHour).toMatchObject({
      externalId: '7',
      name: 'Late Happy Hour',
      kind: null,
      active: true,
      startsOn: null,
      endsOn: null,
      daysOfWeek: 31,
      startTime: '21:00:00',
      endTime: '23:00:00',
    })
    expect(happyHour.detail.items).toEqual([
      expect.objectContaining({ inventoryCode: 'BEER', happyHourPrice: 6, prePrice: 10 }),
    ])
    expect(happyHour.detail.status).toBe(1)

    const discount = parsed.sections.DISCOUNT[0]
    expect(discount).toMatchObject({
      externalId: '11',
      name: '10% Discount',
      kind: '0',
      active: true,
      startsOn: '2026-01-01T00:00:00',
      endsOn: '2026-12-31T00:00:00',
      locations: '1,2',
      priceLevels: '1,2',
    })
    expect(discount.detail).toMatchObject({
      discountAmount: 10,
      autoApply: true,
      discountInventoryCode: null,
    })

    const mix = parsed.sections.MIX_MATCH[0]
    expect(mix).toMatchObject({
      externalId: '2',
      name: 'Kids Eat Free Promo',
      kind: '3',
      familyId: '47',
      active: null,
      locations: '1',
      priceLevels: '1',
    })
    expect(mix.detail.values).toEqual([2, 15.5, null])
    expect(mix.detail.strings).toEqual(['weekday', 'kids'])
    expect(mix.detail.familyProducts).toEqual([
      expect.objectContaining({ familyId: '47', productCode: 'KIDS-PIZZA', sortOrder: 1 }),
    ])

    const combo = parsed.sections.COMBO[0]
    expect(combo).toMatchObject({ externalId: '5', name: 'Bucket Beer', kind: null, active: null })
    expect(combo.detail.comboPrice).toBe(35)
    expect(combo.detail.links).toEqual([
      expect.objectContaining({ comboLinkId: 1, comboId: 5, inventoryCode: 'BEER' }),
    ])
    expect(combo.detail.sizes).toEqual([
      expect.objectContaining({ comboProductSizeId: 1, comboProductSizeName: 'JUG', zOrder: 1 }),
    ])

    const priceLevel = parsed.sections.PRICE_LEVEL[0]
    expect(priceLevel).toMatchObject({ externalId: '1', name: 'Eatery', kind: null, active: null })
    expect(priceLevel.detail).toMatchObject({ description: 'Normal/Eatery', displayName: 'Eatery' })
  })

  it('accepts PascalCase envelopes and fields', () => {
    const parsed = parsePromotionsPayload({
      Promotions: [
        {
          PromotionId: 18,
          Name: 'Pascal Promo',
          PromotionType: 1,
          Enabled: false,
          StartDate: '2026-01-01T00:00:00',
          EndDate: '2026-12-31T00:00:00',
          DaysOfWeek: 127,
          StartTime: '09:00:00',
          EndTime: '17:00:00',
          Locations: '1',
          Items: [{ InventoryCode: 'COFFEE', PromotionPrice: 4.5, PriceLevel: 1 }],
        },
      ],
      HappyHours: [],
      Discounts: [],
      MixAndMatch: [],
      Combos: [],
      PriceLevels: [{ PriceLevel: -1, Description: 'Open Price', DisplayName: 'Open' }],
    })

    expect(parsed.valid).toBe(true)
    expect(parsed.complete).toBe(true)
    expect(parsed.sections.PROMOTION[0]).toMatchObject({
      externalId: '18',
      name: 'Pascal Promo',
      kind: '1',
      active: false,
      locations: '1',
    })
    expect(parsed.sections.PROMOTION[0].detail.items).toEqual([
      expect.objectContaining({ inventoryCode: 'COFFEE', promotionPrice: 4.5 }),
    ])
    expect(parsed.sections.PRICE_LEVEL[0]).toMatchObject({ externalId: '-1', name: 'Open' })
  })

  it('treats six empty arrays as a valid, complete empty envelope', () => {
    const parsed = parsePromotionsPayload(EMPTY_PAYLOAD)
    expect(parsed.valid).toBe(true)
    expect(parsed.complete).toBe(true)
    expect(parsed.truncated).toBe(false)
    expect(parsed.total).toBe(0)
    expect(parsed.error).toBeNull()
  })

  it('flags missing / non-array sections as truncated without inventing rows', () => {
    const partial = parsePromotionsPayload({
      promotions: FULL_PAYLOAD.promotions,
      discounts: 'not-an-array',
      combos: null,
    })
    expect(partial.valid).toBe(true)
    expect(partial.complete).toBe(false)
    expect(partial.truncated).toBe(true)
    expect(partial.error).toBeNull()
    expect(partial.sections.PROMOTION).toHaveLength(1)
    expect(partial.sections.DISCOUNT).toEqual([])
    expect(partial.sections.HAPPY_HOUR).toEqual([])
  })

  it('counts malformed rows (non-objects / missing ids) and keeps valid rows', () => {
    const parsed = parsePromotionsPayload({
      promotions: [null, 42, { name: 'NO ID' }, FULL_PAYLOAD.promotions[0]],
      happyHours: [],
      discounts: [],
      mixAndMatch: [],
      combos: [],
      priceLevels: [],
    })
    expect(parsed.valid).toBe(true)
    expect(parsed.complete).toBe(true)
    expect(parsed.malformedRows).toBe(3)
    expect(parsed.sections.PROMOTION).toHaveLength(1)
    expect(parsed.total).toBe(1)
  })

  it('rejects non-object / empty envelopes honestly', () => {
    for (const raw of [null, undefined, 'oops', 42, [], {}]) {
      const parsed = parsePromotionsPayload(raw)
      expect(parsed.valid).toBe(false)
      expect(parsed.complete).toBe(false)
      expect(parsed.error).toBe(SWIFTPOS_PROMOTIONS_UNEXPECTED_RESPONSE)
      expect(parsed.total).toBe(0)
    }
  })
})

describe('promotionLifecycle — venue-local wall clock (no vendor Date parsing)', () => {
  // 2026-12-30 is a Wednesday (dayOfWeek 3).
  const wed16 = promotionClock('2026-12-30', 16, 0)
  const wed14 = promotionClock('2026-12-30', 14, 59)
  const wed18 = promotionClock('2026-12-30', 18, 0)

  const window = {
    startsOn: '2026-01-01T00:00:00',
    endsOn: '2026-12-31T00:00:00',
    daysOfWeek: 127,
    startTime: '15:00:00',
    endTime: '17:00:00',
  }

  it('derives the weekday from the date key with UTC math only', () => {
    expect(wed16.dayOfWeek).toBe(3)
    expect(promotionClock('2026-12-27', 0, 0).dayOfWeek).toBe(0) // Sunday
    expect(promotionClock('2027-01-02', 12, 0).dayOfWeek).toBe(6) // Saturday
    expect(wed16.minutes).toBe(16 * 60)
  })

  it('is ACTIVE inside the date, day and time window (boundaries inclusive)', () => {
    expect(promotionLifecycle(window, wed16)).toBe('ACTIVE')
    expect(promotionLifecycle(window, promotionClock('2026-12-30', 15, 0))).toBe('ACTIVE')
    expect(promotionLifecycle(window, promotionClock('2026-12-30', 17, 0))).toBe('ACTIVE')
  })

  it('is UPCOMING before startTime / startDate and on unscheduled weekdays', () => {
    expect(promotionLifecycle(window, wed14)).toBe('UPCOMING')
    expect(promotionLifecycle(window, promotionClock('2025-12-31', 16, 0))).toBe('UPCOMING')
    // Monday-only mask (bit 1) on a Wednesday.
    expect(promotionLifecycle({ ...window, daysOfWeek: 1 << 1 }, wed16)).toBe('UPCOMING')
    // Wednesday-only mask (bit 3) on a Wednesday.
    expect(promotionLifecycle({ ...window, daysOfWeek: 1 << 3 }, wed16)).toBe('ACTIVE')
  })

  it('is ENDED after endTime or after endDate', () => {
    expect(promotionLifecycle(window, wed18)).toBe('ENDED')
    expect(promotionLifecycle(window, promotionClock('2027-01-01', 16, 0))).toBe('ENDED')
    // End date today, end time already passed → ENDED.
    expect(
      promotionLifecycle({ ...window, endsOn: '2026-12-30T00:00:00' }, wed18),
    ).toBe('ENDED')
    // End date today, still inside the window → ACTIVE.
    expect(
      promotionLifecycle({ ...window, endsOn: '2026-12-30T00:00:00' }, wed16),
    ).toBe('ACTIVE')
  })

  it('handles windows that cross midnight and definitions with no window', () => {
    const late = { ...window, startTime: '21:00:00', endTime: '02:00:00' }
    expect(promotionLifecycle(late, promotionClock('2026-12-30', 23, 0))).toBe('ACTIVE')
    expect(promotionLifecycle(late, promotionClock('2026-12-30', 1, 0))).toBe('ACTIVE')
    expect(promotionLifecycle(late, wed16)).toBe('UPCOMING')
    expect(
      promotionLifecycle(
        { startsOn: null, endsOn: null, daysOfWeek: null, startTime: null, endTime: null },
        wed16,
      ),
    ).toBe('ACTIVE')
  })
})

describe('planPromotionSync — idempotent create / update / unchanged / deactivate', () => {
  const full = parsePromotionsPayload(FULL_PAYLOAD)
  const defs = [
    ...full.sections.PROMOTION,
    ...full.sections.HAPPY_HOUR,
    ...full.sections.DISCOUNT,
    ...full.sections.MIX_MATCH,
    ...full.sections.COMBO,
    ...full.sections.PRICE_LEVEL,
  ]

  it('creates every definition on an empty venue', () => {
    const plan = planPromotionSync([], full)
    expect(plan.create).toHaveLength(6)
    expect(plan.update).toEqual([])
    expect(plan.unchangedIds).toEqual([])
    expect(plan.deactivateIds).toEqual([])
    expect(plan.counts).toEqual({ create: 6, update: 0, unchanged: 0, deactivate: 0 })
  })

  it('is idempotent: identical rows are unchanged (even when raw key order differs)', () => {
    const existing = defs.map((def) => rowFor(def))
    // Reordered raw keys must still compare equal (canonical JSON snapshot).
    const reordered = parsePromotionsPayload({
      ...FULL_PAYLOAD,
      priceLevels: [{ displayName: 'Eatery', description: 'Normal/Eatery', priceLevel: 1 }],
    })
    const plan = planPromotionSync(existing, reordered)
    expect(plan.create).toEqual([])
    expect(plan.update).toEqual([])
    expect(plan.unchangedIds).toHaveLength(6)
    expect(plan.deactivateIds).toEqual([])
    expect(plan.counts).toEqual({ create: 0, update: 0, unchanged: 6, deactivate: 0 })
  })

  it('updates changed rows and revives soft-deleted rows in place', () => {
    const existing = defs.map((def, index) =>
      rowFor(def, index === 0 ? { name: 'OLD NAME' } : index === 1 ? { deletedAt: new Date() } : {}),
    )
    const plan = planPromotionSync(existing, full)
    expect(plan.create).toEqual([])
    expect(plan.update.map((u) => u.definition.externalId).sort()).toEqual(['25', '7'])
    expect(plan.update.find((u) => u.definition.externalId === '25')?.revive).toBe(false)
    expect(plan.update.find((u) => u.definition.externalId === '7')?.revive).toBe(true)
    expect(plan.unchangedIds).toHaveLength(4)
  })

  it('deactivates live rows missing from a complete, clean payload only', () => {
    const existing = [
      rowFor(defs[0]),
      rowFor(defs[2], { id: 'row-gone' }), // absent from incoming
      rowFor(defs[1], { id: 'row-soft', deletedAt: new Date() }), // already soft-deleted, absent
    ]
    const incoming = {
      sections: {
        PROMOTION: full.sections.PROMOTION,
        HAPPY_HOUR: [],
        DISCOUNT: [],
        MIX_MATCH: [],
        COMBO: [],
        PRICE_LEVEL: [],
      },
      complete: true,
      malformedRows: 0,
    }
    const plan = planPromotionSync(existing, incoming)
    expect(plan.deactivateIds).toEqual(['row-gone'])
    expect(plan.unchangedIds).toEqual([rowFor(defs[0]).id])
  })

  it('never deactivates on a truncated or partly malformed payload', () => {
    const existing = [rowFor(defs[2], { id: 'row-gone' })]
    const truncated = { sections: full.sections, complete: false, malformedRows: 0 }
    expect(planPromotionSync(existing, truncated).deactivateIds).toEqual([])
    const malformed = { sections: full.sections, complete: true, malformedRows: 1 }
    expect(planPromotionSync(existing, malformed).deactivateIds).toEqual([])
  })

  it('keeps the first duplicate id inside one payload', () => {
    const duplicate = {
      ...full.sections.PROMOTION[0],
      name: 'SECOND COPY',
    }
    const incoming = {
      sections: {
        PROMOTION: [full.sections.PROMOTION[0], duplicate],
        HAPPY_HOUR: [],
        DISCOUNT: [],
        MIX_MATCH: [],
        COMBO: [],
        PRICE_LEVEL: [],
      },
      complete: true,
      malformedRows: 0,
    }
    const plan = planPromotionSync([], incoming)
    expect(plan.create).toHaveLength(1)
    expect(plan.create[0].name).toBe('Cocktail Happy Hour')
  })
})

describe('promotion UI summaries', () => {
  const parsed = parsePromotionsPayload(FULL_PAYLOAD)
  const promotion = parsed.sections.PROMOTION[0]
  const happyHour = parsed.sections.HAPPY_HOUR[0]
  const discount = parsed.sections.DISCOUNT[0]
  const mix = parsed.sections.MIX_MATCH[0]
  const combo = parsed.sections.COMBO[0]
  const priceLevel = parsed.sections.PRICE_LEVEL[0]

  it('renders rule, items, window and locations honestly', () => {
    expect(promotionRuleSummary(promotion)).toBe('TYPE 1 · 1 ITEM')
    expect(promotionItemSummary(promotion)).toBe('APEROL')
    expect(promotionWindowSummary(promotion)).toBe(
      '1970-01-01 → 2050-12-31 · 15:00–23:59 · SUN, THU, FRI, SAT',
    )
    expect(promotionLocationsSummary(promotion)).toBe('1')

    expect(promotionRuleSummary(happyHour)).toBe('1 ITEM')
    expect(promotionItemSummary(happyHour)).toBe('BEER')
    expect(promotionWindowSummary(happyHour)).toBe('21:00–23:00 · SUN, MON, TUE, WED, THU')

    expect(promotionRuleSummary(discount)).toBe('TYPE 0 · 10 · AUTO APPLY')
    expect(promotionItemSummary(discount)).toBe('—')
    expect(promotionLocationsSummary(discount)).toBe('1, 2')

    expect(promotionRuleSummary(mix)).toBe('TYPE 3 · FAMILY 47 · 1 PRODUCT')
    expect(promotionItemSummary(mix)).toBe('KIDS-PIZZA')
    expect(promotionWindowSummary(mix)).toBe('DAILY')

    expect(promotionRuleSummary(combo)).toBe('$35.00 · 1 LINK · 1 SIZE')
    expect(promotionItemSummary(combo)).toBe('BEER')

    expect(promotionRuleSummary(priceLevel)).toBe('LEVEL 1 · Normal/Eatery')
    expect(promotionItemSummary(priceLevel)).toBe('Normal/Eatery')
  })

  it('never treats a blank locations CSV as all locations', () => {
    expect(promotionLocationsSummary({ locations: null })).toBe('—')
    expect(promotionLocationsSummary({ locations: '  ' })).toBe('—')
    expect(promotionDaysLabel(127)).toBe('DAILY')
    expect(promotionDaysLabel(0)).toBeNull()
    expect(promotionDaysLabel(null)).toBeNull()
  })

  it('formats timestamps deterministically and exposes honest message copy', () => {
    expect(formatPromotionTimestamp('2026-12-30T04:05:06.000Z')).toBe('2026-12-30 04:05')
    expect(formatPromotionTimestamp(null)).toBe('—')
    expect(SWIFTPOS_PROMOTIONS_UNAVAILABLE_MESSAGE).toContain('NOT AVAILABLE ON THIS SWIFTDOSNET BUILD')
  })
})
