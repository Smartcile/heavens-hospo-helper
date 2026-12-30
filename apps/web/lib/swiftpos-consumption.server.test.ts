import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DrawdownChoice } from './order-drawdown'

const mocks = vi.hoisted(() => ({
  menuItemFindMany: vi.fn(),
  inventoryFindUnique: vi.fn(),
  loadChoiceDrawdowns: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({
  prisma: {
    menuItem: { findMany: mocks.menuItemFindMany },
    inventoryItem: { findUnique: mocks.inventoryFindUnique },
  },
}))

vi.mock('@/lib/order-drawdown.server', () => ({
  loadChoiceDrawdowns: mocks.loadChoiceDrawdowns,
}))

import { computeSwiftPosConsumption } from './swiftpos-consumption.server'

const EA = { id: 'u-ea', name: 'EA', baseUnit: 'ea', conversionRatio: 1, kind: 'COUNT' }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.loadChoiceDrawdowns.mockResolvedValue(new Map())
  mocks.inventoryFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
    name: where.id.toUpperCase(),
    totalQty: 100,
    densityGramsPerMl: null,
    weightPerUnitGrams: null,
  }))
})

describe('computeSwiftPosConsumption ambiguous codes', () => {
  it('reports duplicate-code sales in errors and never draws them down', async () => {
    mocks.menuItemFindMany.mockResolvedValue([
      { id: 'm1', name: 'ASAHI TAP', swiftPosId: 'TAP ASAHI', serves: [] },
      { id: 'm2', name: 'ASAHI JUG', swiftPosId: 'tap asahi', serves: [] },
    ])

    const result = await computeSwiftPosConsumption('v1', [
      { inventoryCode: 'TAP ASAHI', label: 'Asahi', qty: 3, gross: 30, net: 0 },
    ])

    expect(result.errors).toContain(
      'TAP ASAHI — 2 PRODUCTS SHARE THIS SWIFTPOS CODE (NOT DRAWN DOWN)',
    )
    expect(result.matchedQty).toBe(0)
    expect(result.drawdown).toEqual([])
    expect(result.unmatched).toEqual([])
    expect(mocks.inventoryFindUnique).not.toHaveBeenCalled()
  })
})

describe('computeSwiftPosConsumption option groups (#461/#467/#667)', () => {
  it('keeps a parent sale on serves only — options draw from their own matched codes', async () => {
    mocks.menuItemFindMany.mockResolvedValue([
      {
        id: 'set',
        name: '3 COURSE SET MENU',
        swiftPosId: 'SET65',
        serves: [
          {
            recipeId: null,
            inventoryItemId: 'i1',
            qty: 2,
            uom: { id: 'u-ea', name: 'EA', baseUnit: 'ea', conversionRatio: 1, kind: 'COUNT' },
            inventoryItem: { id: 'i1', densityGramsPerMl: null, weightPerUnitGrams: null },
          },
        ],
        // A component choice exists locally but must not be expanded from the
        // parent sale: the $0 component code draws on its own matched row.
        optionGroups: [
          {
            id: 'g1',
            name: 'MAIN',
            quantityBasis: 'PER_COVER',
            choices: [{ id: 'c1', name: 'STEAK', menuItemId: 'child', componentQty: 1 }],
          },
        ],
      },
      { id: 'child', name: 'FRIES', swiftPosId: null, serves: [], optionGroups: [] },
    ])
    mocks.inventoryFindUnique.mockResolvedValue({
      name: 'POTATOES',
      totalQty: 100,
      densityGramsPerMl: null,
      weightPerUnitGrams: null,
    })

    const result = await computeSwiftPosConsumption('v1', [
      { inventoryCode: 'SET65', label: 'Set menu', qty: 3, gross: 195, net: 169.57 },
    ])

    expect(result.matchedQty).toBe(3)
    expect(result.drawdown).toEqual([
      {
        inventoryItemId: 'i1',
        name: 'POTATOES',
        qty: 6,
        unit: 'BASE',
        currentQty: 100,
        variance: 94,
      },
    ])
    expect(mocks.loadChoiceDrawdowns).not.toHaveBeenCalled()
    expect(mocks.menuItemFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          optionGroups: expect.objectContaining({
            where: { deletedAt: null },
            select: expect.objectContaining({
              choices: expect.objectContaining({ where: { deletedAt: null } }),
            }),
          }),
        }),
      }),
    )
  })

  it('draws a uniquely owned option code through shared drawdown helpers (stock, recipe, child) (#667)', async () => {
    mocks.menuItemFindMany.mockResolvedValue([
      {
        id: 'burger',
        name: 'BURGER',
        swiftPosId: 'BURGER',
        serves: [],
        optionGroups: [
          {
            id: 'g1',
            name: 'SIDE',
            choices: [
              { id: 'c-stock', name: 'EXTRA CHEESE', swiftPosCode: 'PLU CHEESE' },
              { id: 'c-recipe', name: 'AIOLI', swiftPosCode: 'PLU AIOLI' },
              { id: 'c-child', name: 'FRIES', swiftPosCode: 'PLU FRIES' },
            ],
          },
        ],
      },
    ])
    const drawdowns: [string, DrawdownChoice][] = [
      [
        'c-stock',
        {
          name: 'EXTRA CHEESE',
          inventoryItemId: 'i-cheese',
          qty: 2,
          uom: EA,
          item: { densityGramsPerMl: null, weightPerUnitGrams: null },
        },
      ],
      [
        'c-recipe',
        {
          name: 'AIOLI',
          resolved: new Map([['i-aioli', 100]]),
          componentQty: 2,
        },
      ],
      [
        'c-child',
        {
          name: 'FRIES',
          resolved: new Map([['i-fries', 1]]),
          componentQty: 3,
        },
      ],
    ]
    mocks.loadChoiceDrawdowns.mockResolvedValue(new Map(drawdowns))

    const result = await computeSwiftPosConsumption('v1', [
      { inventoryCode: 'PLU CHEESE', label: 'Cheese', qty: 2, gross: 0, net: 0 },
      { inventoryCode: 'PLU AIOLI', label: 'Aioli', qty: 1, gross: 0, net: 0 },
      { inventoryCode: 'PLU FRIES', label: 'Fries', qty: 2, gross: 0, net: 0 },
    ])

    expect(mocks.loadChoiceDrawdowns).toHaveBeenCalledWith(['c-stock', 'c-recipe', 'c-child'])
    expect(result.unmatched).toEqual([])
    expect(result.errors).toEqual([])
    expect(result.drawdown).toEqual([
      { inventoryItemId: 'i-aioli', name: 'I-AIOLI', qty: 200, unit: 'BASE', currentQty: 100, variance: -100 },
      { inventoryItemId: 'i-cheese', name: 'I-CHEESE', qty: 4, unit: 'BASE', currentQty: 100, variance: 96 },
      { inventoryItemId: 'i-fries', name: 'I-FRIES', qty: 6, unit: 'BASE', currentQty: 100, variance: 94 },
    ])
  })

  it('composes a REMOVE option sale as a signed drawdown (#667)', async () => {
    mocks.menuItemFindMany.mockResolvedValue([
      {
        id: 'burger',
        name: 'BURGER',
        swiftPosId: 'BURGER',
        serves: [
          {
            recipeId: null,
            inventoryItemId: 'i-fries',
            qty: 1,
            uom: EA,
            inventoryItem: { id: 'i-fries', densityGramsPerMl: null, weightPerUnitGrams: null },
          },
        ],
        optionGroups: [
          {
            id: 'g-fries',
            name: 'FRIES',
            choices: [{ id: 'c-no-fries', name: 'NO FRIES', swiftPosCode: 'NO FRIES' }],
          },
        ],
      },
    ])
    mocks.loadChoiceDrawdowns.mockResolvedValue(
      new Map<string, DrawdownChoice>([
        [
          'c-no-fries',
          {
            name: 'NO FRIES',
            action: 'REMOVE',
            inventoryItemId: 'i-fries',
            qty: 1,
            uom: EA,
            item: { densityGramsPerMl: null, weightPerUnitGrams: null },
          },
        ],
      ]),
    )

    const result = await computeSwiftPosConsumption('v1', [
      { inventoryCode: 'BURGER', label: 'Burger', qty: 2, gross: 30, net: 26 },
      { inventoryCode: 'NO FRIES', label: 'No fries', qty: 1, gross: 0, net: 0 },
    ])

    expect(result.errors).toEqual([])
    expect(result.drawdown).toEqual([
      { inventoryItemId: 'i-fries', name: 'I-FRIES', qty: 1, unit: 'BASE', currentQty: 100, variance: 99 },
    ])
  })

  it('reports an ambiguous option code and does not draw it (#667)', async () => {
    mocks.menuItemFindMany.mockResolvedValue([
      {
        id: 'burger',
        name: 'BURGER',
        swiftPosId: 'BURGER',
        serves: [],
        optionGroups: [
          { id: 'g1', name: 'SIDE', choices: [{ id: 'c1', name: 'FRIES', swiftPosCode: 'SHARED' }] },
        ],
      },
      {
        id: 'wrap',
        name: 'WRAP',
        swiftPosId: 'WRAP',
        serves: [],
        optionGroups: [
          { id: 'g2', name: 'SIDE', choices: [{ id: 'c2', name: 'FRIES', swiftPosCode: 'SHARED' }] },
        ],
      },
    ])

    const result = await computeSwiftPosConsumption('v1', [
      { inventoryCode: 'SHARED', label: 'Fries', qty: 2, gross: 0, net: 0 },
    ])

    expect(result.errors).toContain(
      'SHARED — 2 OPTION CHOICES SHARE THIS SWIFTPOS CODE (NOT DRAWN DOWN)',
    )
    expect(result.drawdown).toEqual([])
    expect(result.unmatched).toEqual([])
    expect(mocks.loadChoiceDrawdowns).not.toHaveBeenCalled()
  })

  it('reports a product-code collision but lets the exact product match keep its serves path (#667)', async () => {
    mocks.menuItemFindMany.mockResolvedValue([
      {
        id: 'burger',
        name: 'BURGER',
        swiftPosId: 'BURGER',
        serves: [
          {
            recipeId: null,
            inventoryItemId: 'i-beef',
            qty: 1,
            uom: EA,
            inventoryItem: { id: 'i-beef', densityGramsPerMl: null, weightPerUnitGrams: null },
          },
        ],
        optionGroups: [],
      },
      {
        id: 'wrap',
        name: 'WRAP',
        swiftPosId: 'WRAP',
        serves: [],
        optionGroups: [
          {
            id: 'g2',
            name: 'SIDE',
            choices: [{ id: 'c-wrap', name: 'BURGER', swiftPosCode: 'BURGER' }],
          },
        ],
      },
    ])

    const result = await computeSwiftPosConsumption('v1', [
      { inventoryCode: 'BURGER', label: 'Burger', qty: 2, gross: 30, net: 26 },
    ])

    expect(result.errors).toContain(
      'BURGER — OPTION CODE COLLIDES WITH A PRODUCT SWIFTPOS CODE (OPTION NOT DRAWN DOWN)',
    )
    expect(result.drawdown).toEqual([
      { inventoryItemId: 'i-beef', name: 'I-BEEF', qty: 2, unit: 'BASE', currentQty: 100, variance: 98 },
    ])
    expect(mocks.loadChoiceDrawdowns).not.toHaveBeenCalled()
  })

  it('uses parentInventoryCode to resolve a shared option code inside its parent (#667)', async () => {
    mocks.menuItemFindMany.mockResolvedValue([
      {
        id: 'set-a',
        name: 'SET A',
        swiftPosId: 'SET-A',
        serves: [],
        optionGroups: [
          { id: 'ga', name: 'SIDE', choices: [{ id: 'ca', name: 'FRIES', swiftPosCode: 'SHARED SIDE' }] },
        ],
      },
      {
        id: 'set-b',
        name: 'SET B',
        swiftPosId: 'SET-B',
        serves: [],
        optionGroups: [
          { id: 'gb', name: 'SIDE', choices: [{ id: 'cb', name: 'FRIES', swiftPosCode: 'SHARED SIDE' }] },
        ],
      },
    ])
    mocks.loadChoiceDrawdowns.mockResolvedValue(
      new Map<string, DrawdownChoice>([
        [
          'ca',
          {
            name: 'FRIES',
            inventoryItemId: 'i-fries',
            qty: 1,
            uom: EA,
            item: { densityGramsPerMl: null, weightPerUnitGrams: null },
          },
        ],
      ]),
    )

    const result = await computeSwiftPosConsumption('v1', [
      {
        inventoryCode: 'SHARED SIDE',
        label: 'Fries',
        qty: 3,
        gross: 0,
        net: 0,
        parentInventoryCode: 'SET-A',
      },
    ])

    expect(mocks.loadChoiceDrawdowns).toHaveBeenCalledWith(['ca'])
    expect(result.errors).toEqual([])
    expect(result.drawdown).toEqual([
      { inventoryItemId: 'i-fries', name: 'I-FRIES', qty: 3, unit: 'BASE', currentQty: 100, variance: 97 },
    ])
  })

  it('reports an unattributable instruction line without guessing or leaving it in unmatched (#667)', async () => {
    mocks.menuItemFindMany.mockResolvedValue([
      { id: 'burger', name: 'BURGER', swiftPosId: 'BURGER', serves: [], optionGroups: [] },
    ])

    const result = await computeSwiftPosConsumption('v1', [
      {
        inventoryCode: 'NO SAUCE',
        label: 'No sauce',
        qty: 1,
        gross: 0,
        net: 0,
        instruction: true,
      },
    ])

    expect(result.errors).toContain(
      'NO SAUCE — INSTRUCTION LINE HAS NO MATCHED OPTION CHOICE (NOT DRAWN DOWN)',
    )
    expect(result.unmatched).toEqual([])
    expect(result.drawdown).toEqual([])
  })
})
