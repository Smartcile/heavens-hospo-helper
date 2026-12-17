import { describe, it, expect } from 'vitest'
import {
  deriveEventEquipment,
  equipmentMapFromMenuItems,
  formatEquipmentQty,
  normaliseEquipmentQtyBasis,
  type EquipmentLink,
} from '@/lib/event-equipment'
import type { MenuPrice } from '@/lib/event-pricing'

const PRODUCTS: MenuPrice[] = [
  { id: 'beef', name: 'BEEF MAIN', price: 42, pricingMode: 'PER_PERSON' },
  { id: 'canape', name: 'CANAPE', price: 4, pricingMode: 'EACH' },
  { id: 'platter', name: 'ANTIPASTO', price: 65, pricingMode: 'PER_PLATTER' },
]

const LINKS: Record<string, EquipmentLink[]> = {
  beef: [
    { inventoryItemId: 'i-napkin', name: 'NAPKIN', unit: 'EA', qty: 1, note: null, qtyBasis: null },
    { inventoryItemId: 'i-board', name: 'SERVING BOARD', unit: 'EA', qty: 1, note: 'ONE PER EVENT', qtyBasis: 'FIXED' },
  ],
  canape: [
    { inventoryItemId: 'i-tongs', name: 'TONG', unit: 'EA', qty: 2, note: null, qtyBasis: 'PER_UNIT' },
  ],
  platter: [
    { inventoryItemId: 'i-board', name: 'SERVING BOARD', unit: 'EA', qty: 1, note: 'GARNISH', qtyBasis: null },
  ],
}

function menuBlock(items: unknown[]) {
  return { type: 'MENU_SELECTION', config: { items } }
}

describe('normaliseEquipmentQtyBasis / formatEquipmentQty', () => {
  it('defaults unknown values to PER_UNIT and recognises FIXED', () => {
    expect(normaliseEquipmentQtyBasis(null)).toBe('PER_UNIT')
    expect(normaliseEquipmentQtyBasis(undefined)).toBe('PER_UNIT')
    expect(normaliseEquipmentQtyBasis('per_unit')).toBe('PER_UNIT')
    expect(normaliseEquipmentQtyBasis('fixed')).toBe('FIXED')
    expect(normaliseEquipmentQtyBasis('FIXED')).toBe('FIXED')
    expect(normaliseEquipmentQtyBasis('WHATEVER')).toBe('PER_UNIT')
  })

  it('formats quantities without float noise', () => {
    expect(formatEquipmentQty(100)).toBe('100')
    expect(formatEquipmentQty(2.5)).toBe('2.5')
    expect(formatEquipmentQty(0.30000000000000004)).toBe('0.3')
    expect(formatEquipmentQty(Number.NaN)).toBe('0')
  })
})

describe('equipmentMapFromMenuItems', () => {
  it('groups product equipment arrays and ignores empty/missing ones', () => {
    expect(
      equipmentMapFromMenuItems([
        { id: 'm1', equipment: [LINKS.beef[0]] },
        { id: 'm2', equipment: [] },
        { id: 'm3' },
        { id: '', equipment: [LINKS.beef[0]] },
      ]),
    ).toEqual({ m1: [LINKS.beef[0]] })
  })
})

describe('deriveEventEquipment — quantity scaling', () => {
  it('scales an EACH line by the line quantity', () => {
    const rows = deriveEventEquipment({
      blocks: [menuBlock([{ menuItemId: 'canape', qty: 3, unit: 'EACH' }])],
      menuItems: PRODUCTS,
      equipmentByMenuItem: LINKS,
      guestCount: 80,
    })
    expect(rows).toEqual([
      {
        inventoryItemId: 'i-tongs',
        name: 'TONG',
        unit: 'EA',
        totalQty: 6,
        sources: [{ menuItemId: 'canape', menuItemName: 'CANAPE', qty: 6, note: null }],
      },
    ])
  })

  it('scales a PER_PLATTER line by the platter count, not the guest count', () => {
    const rows = deriveEventEquipment({
      blocks: [menuBlock([{ menuItemId: 'platter', qty: 2, unit: 'PER_PLATTER' }])],
      menuItems: PRODUCTS,
      equipmentByMenuItem: LINKS,
      guestCount: 100,
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ inventoryItemId: 'i-board', totalQty: 2 })
    expect(rows[0].sources[0]).toMatchObject({ menuItemName: 'ANTIPASTO', qty: 2, note: 'GARNISH' })
  })

  it('scales a PER_PERSON line by the guest count', () => {
    const rows = deriveEventEquipment({
      blocks: [menuBlock([{ menuItemId: 'beef', qty: 1, unit: 'PER_PERSON' }])],
      menuItems: PRODUCTS,
      equipmentByMenuItem: { beef: [LINKS.beef[0]] },
      guestCount: 50,
    })
    expect(rows).toEqual([
      {
        inventoryItemId: 'i-napkin',
        name: 'NAPKIN',
        unit: 'EA',
        totalQty: 50,
        sources: [{ menuItemId: 'beef', menuItemName: 'BEEF MAIN', qty: 50, note: null }],
      },
    ])
  })

  it('uses a supplied guest count of 0 as nothing ordered for PER_PERSON lines', () => {
    const rows = deriveEventEquipment({
      blocks: [menuBlock([{ menuItemId: 'beef', qty: 1, unit: 'PER_PERSON' }])],
      menuItems: PRODUCTS,
      equipmentByMenuItem: LINKS,
      guestCount: 0,
    })
    expect(rows).toEqual([])
  })

  it('falls back to the authored quantity when no guest count is supplied', () => {
    const rows = deriveEventEquipment({
      blocks: [menuBlock([{ menuItemId: 'beef', qty: 4, unit: 'PER_PERSON' }])],
      menuItems: PRODUCTS,
      equipmentByMenuItem: { beef: [LINKS.beef[0]] },
      guestCount: null,
    })
    expect(rows[0].totalQty).toBe(4)
  })

  it('keeps a FIXED link at its qty regardless of the dish quantity', () => {
    const rows = deriveEventEquipment({
      blocks: [menuBlock([{ menuItemId: 'beef', qty: 1, unit: 'PER_PERSON' }])],
      menuItems: PRODUCTS,
      equipmentByMenuItem: { beef: [LINKS.beef[1]] },
      guestCount: 100,
    })
    expect(rows).toEqual([
      {
        inventoryItemId: 'i-board',
        name: 'SERVING BOARD',
        unit: 'EA',
        totalQty: 1,
        sources: [
          { menuItemId: 'beef', menuItemName: 'BEEF MAIN', qty: 1, note: 'ONE PER EVENT' },
        ],
      },
    ])
  })

  it('defaults a null qty to 1 and carries notes/units', () => {
    const rows = deriveEventEquipment({
      blocks: [menuBlock([{ menuItemId: 'canape', qty: 4, unit: 'EACH' }])],
      menuItems: PRODUCTS,
      equipmentByMenuItem: {
        canape: [
          { inventoryItemId: 'i-glass', name: 'GLASS', unit: 'EA', qty: null, note: 'CHILLED', qtyBasis: null },
        ],
      },
      guestCount: 10,
    })
    expect(rows[0]).toEqual({
      inventoryItemId: 'i-glass',
      name: 'GLASS',
      unit: 'EA',
      totalQty: 4,
      sources: [{ menuItemId: 'canape', menuItemName: 'CANAPE', qty: 4, note: 'CHILLED' }],
    })
  })
})

describe('deriveEventEquipment — package choices', () => {
  const PACKAGE = { id: 'set', name: 'SET MENU', price: 95 }

  it('includes dishes chosen from the bound PER_PERSON menu at the guest count', () => {
    const rows = deriveEventEquipment({
      blocks: [
        {
          type: 'MENU_SELECTION',
          config: {
            items: [],
            packageChoices: [
              { groupId: 'g-main', groupName: 'MAIN', choiceId: 'beef', choiceName: 'BEEF', priceDelta: 0 },
            ],
          },
        },
      ],
      menuItems: PRODUCTS,
      equipmentByMenuItem: { beef: [LINKS.beef[0]] },
      guestCount: 40,
      package: PACKAGE,
    })
    expect(rows).toEqual([
      {
        inventoryItemId: 'i-napkin',
        name: 'NAPKIN',
        unit: 'EA',
        totalQty: 40,
        sources: [{ menuItemId: 'beef', menuItemName: 'BEEF MAIN', qty: 40, note: null }],
      },
    ])
  })

  it('merges explicit packageChoices options with the block picks and dedupes a repeated pick', () => {
    const rows = deriveEventEquipment({
      blocks: [
        {
          type: 'MENU_SELECTION',
          config: {
            items: [],
            packageChoices: [
              { groupId: 'g-main', groupName: 'MAIN', choiceId: 'beef', choiceName: 'BEEF', priceDelta: 0 },
            ],
          },
        },
      ],
      menuItems: PRODUCTS,
      equipmentByMenuItem: { beef: [LINKS.beef[0]], canape: [LINKS.canape[0]] },
      guestCount: 10,
      package: PACKAGE,
      packageChoices: [
        { groupId: 'g-main', groupName: 'MAIN', choiceId: 'beef', choiceName: 'BEEF', priceDelta: 0 },
        { groupId: 'g-extra', groupName: 'EXTRA', choiceId: 'canape', choiceName: 'CANAPE', priceDelta: 0 },
      ],
    })
    expect(rows.find((r) => r.inventoryItemId === 'i-napkin')?.totalQty).toBe(10)
    // The canape pick is 1 canape per guest × 10 guests × 2 tongs.
    expect(rows.find((r) => r.inventoryItemId === 'i-tongs')?.totalQty).toBe(20)
  })

  it('counts no package dishes when the guest count is unset or 0', () => {
    const base = {
      blocks: [
        {
          type: 'MENU_SELECTION',
          config: {
            packageChoices: [
              { groupId: 'g-main', groupName: 'MAIN', choiceId: 'beef', choiceName: 'BEEF', priceDelta: 0 },
            ],
          },
        },
      ],
      menuItems: PRODUCTS,
      equipmentByMenuItem: { beef: [LINKS.beef[0]] },
      package: PACKAGE,
    }
    expect(deriveEventEquipment({ ...base, guestCount: 0 })).toEqual([])
    expect(deriveEventEquipment({ ...base, guestCount: undefined })).toEqual([])
  })
})

describe('deriveEventEquipment — aggregation, skips and tolerance', () => {
  it('aggregates by inventory item across dishes/blocks and keeps the per-dish breakdown', () => {
    const rows = deriveEventEquipment({
      blocks: [
        menuBlock([{ menuItemId: 'canape', qty: 3, unit: 'EACH' }]),
        menuBlock([{ menuItemId: 'platter', qty: 2, unit: 'PER_PLATTER' }]),
      ],
      menuItems: PRODUCTS,
      equipmentByMenuItem: {
        canape: [{ inventoryItemId: 'i-napkin', name: 'NAPKIN', unit: 'EA', qty: 2, note: null, qtyBasis: null }],
        platter: [{ inventoryItemId: 'i-napkin', name: 'NAPKIN', unit: 'EA', qty: 1, note: 'PLATTER', qtyBasis: null }],
      },
      guestCount: 50,
    })
    expect(rows).toEqual([
      {
        inventoryItemId: 'i-napkin',
        name: 'NAPKIN',
        unit: 'EA',
        totalQty: 8,
        sources: [
          { menuItemId: 'canape', menuItemName: 'CANAPE', qty: 6, note: null },
          { menuItemId: 'platter', menuItemName: 'ANTIPASTO', qty: 2, note: 'PLATTER' },
        ],
      },
    ])
  })

  it('merges duplicate lines of the same dish across blocks into one dish count', () => {
    const rows = deriveEventEquipment({
      blocks: [
        menuBlock([{ menuItemId: 'canape', qty: 2, unit: 'EACH' }]),
        menuBlock([{ menuItemId: 'canape', qty: 3, unit: 'EACH' }]),
      ],
      menuItems: PRODUCTS,
      equipmentByMenuItem: { canape: [LINKS.canape[0]] },
      guestCount: 20,
    })
    expect(rows[0].totalQty).toBe(10)
    expect(rows[0].sources).toHaveLength(1)
  })

  it('skips a purged product and a purged inventory item', () => {
    const rows = deriveEventEquipment({
      blocks: [
        menuBlock([{ menuItemId: 'gone', qty: 5, unit: 'EACH' }]),
        menuBlock([{ menuItemId: 'canape', qty: 1, unit: 'EACH' }]),
      ],
      menuItems: PRODUCTS,
      equipmentByMenuItem: {
        gone: [{ inventoryItemId: 'i-ghost', name: 'GHOST', qty: 1 }],
        canape: [
          { inventoryItemId: 'i-deleted', name: '', qty: 1 },
          { inventoryItemId: '', name: 'NO ID', qty: 1 },
          LINKS.canape[0],
        ],
      },
      guestCount: 10,
    })
    expect(rows.map((r) => r.inventoryItemId)).toEqual(['i-tongs'])
  })

  it('skips dishes with no equipment links', () => {
    const rows = deriveEventEquipment({
      blocks: [menuBlock([{ menuItemId: 'canape', qty: 1, unit: 'EACH' }])],
      menuItems: PRODUCTS,
      equipmentByMenuItem: {},
      guestCount: 10,
    })
    expect(rows).toEqual([])
  })

  it('tolerates malformed blocks/configs and a missing equipment map', () => {
    expect(
      deriveEventEquipment({
        blocks: [
          { type: 'MENU_SELECTION', config: null },
          { type: 'MENU_SELECTION', config: { items: 'not-an-array' } },
          { type: 'MENU_SELECTION', config: { items: [null, 3, { menuItemId: 42 }, { menuItemId: 'canape', qty: 'x' }] } },
          { type: 'NOTES', config: { text: 'HI' } },
        ],
        menuItems: PRODUCTS,
        equipmentByMenuItem: null,
        guestCount: 10,
      }),
    ).toEqual([])

    expect(
      deriveEventEquipment({
        blocks: null,
        menuItems: PRODUCTS,
        equipmentByMenuItem: undefined,
        guestCount: null,
      }),
    ).toEqual([])
  })

  it('accepts a Map for equipmentByMenuItem', () => {
    const map = new Map<string, EquipmentLink[]>([['canape', [LINKS.canape[0]]]])
    const rows = deriveEventEquipment({
      blocks: [menuBlock([{ menuItemId: 'canape', qty: 1, unit: 'EACH' }])],
      menuItems: PRODUCTS,
      equipmentByMenuItem: map,
      guestCount: 10,
    })
    expect(rows[0].totalQty).toBe(2)
  })
})
