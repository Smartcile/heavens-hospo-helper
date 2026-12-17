import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  menuItemFindMany: vi.fn(),
  inventoryFindUnique: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({
  prisma: {
    menuItem: { findMany: mocks.menuItemFindMany },
    inventoryItem: { findUnique: mocks.inventoryFindUnique },
  },
}))

import { computeSwiftPosConsumption } from './swiftpos-consumption.server'

beforeEach(() => {
  vi.clearAllMocks()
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

describe('computeSwiftPosConsumption option groups (#461/#467)', () => {
  it('stays serves-only — a parent sale never expands its option components', async () => {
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
        // A component choice exists locally but must not be expanded here: the
        // $0 component code draws on its own matched row.
        optionGroups: [
          {
            id: 'g1',
            quantityBasis: 'PER_COVER',
            choices: [{ id: 'c1', menuItemId: 'child', componentQty: 1 }],
          },
        ],
      },
      { id: 'child', name: 'FRIES', swiftPosId: null, serves: [] },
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
    expect(mocks.menuItemFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.not.objectContaining({ optionGroups: expect.anything() }),
      }),
    )
  })
})
