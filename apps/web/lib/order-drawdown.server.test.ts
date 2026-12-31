import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma, explodeRecipeForDrawdown } = vi.hoisted(() => ({
  prisma: {
    menuItemOptionChoice: { findMany: vi.fn() },
  },
  explodeRecipeForDrawdown: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('./inventory-engine', () => ({ explodeRecipeForDrawdown }))

import { loadChoiceDrawdowns } from './order-drawdown.server'

beforeEach(() => {
  vi.clearAllMocks()
  explodeRecipeForDrawdown.mockResolvedValue({ quantities: new Map([['i-recipe', 100]]), warnings: [] })
  prisma.menuItemOptionChoice.findMany.mockResolvedValue([
    {
      id: 'c1',
      inventoryItemId: 'i1',
      qty: 50,
      uom: { id: 'u-ml', name: 'ML', baseUnit: 'ml', conversionRatio: 1, kind: 'VOLUME' },
      inventoryItem: { densityGramsPerMl: 1.2, weightPerUnitGrams: null },
    },
    {
      id: 'c2',
      inventoryItemId: null,
      qty: null,
      uom: null,
      inventoryItem: null,
    },
  ])
})

describe('loadChoiceDrawdowns', () => {
  it('maps choice ids to their live stock drawdown', async () => {
    const map = await loadChoiceDrawdowns(['c1', 'c2'])

    expect(prisma.menuItemOptionChoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ['c1', 'c2'] } } }),
    )
    expect(map.get('c1')).toEqual({
      inventoryItemId: 'i1',
      qty: 50,
      uom: { id: 'u-ml', name: 'ML', baseUnit: 'ml', conversionRatio: 1, kind: 'VOLUME' },
      item: { densityGramsPerMl: 1.2, weightPerUnitGrams: null },
    })
    expect(map.get('c2')?.inventoryItemId).toBeNull()
  })

  it('dedupes ids and skips the query when there is nothing to load', async () => {
    const map = await loadChoiceDrawdowns([])
    expect(map.size).toBe(0)
    expect(prisma.menuItemOptionChoice.findMany).not.toHaveBeenCalled()

    await loadChoiceDrawdowns(['c1', 'c1'])
    expect(prisma.menuItemOptionChoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ['c1'] } } }),
    )
  })

  it('resolves a RECIPE target by exploding the modifier recipe for one unit', async () => {
    prisma.menuItemOptionChoice.findMany.mockResolvedValue([
      {
        id: 'c-recipe',
        inventoryItemId: null,
        qty: null,
        uom: null,
        inventoryItem: null,
        recipeId: 'r1',
        componentQty: 2,
        menuItemId: null,
      },
    ])

    const map = await loadChoiceDrawdowns(['c-recipe'])

    expect(explodeRecipeForDrawdown).toHaveBeenCalledWith('r1', 1, prisma)
    expect(map.get('c-recipe')).toMatchObject({
      componentQty: 2,
      resolved: new Map([['i-recipe', 100]]),
    })
    expect(map.get('c-recipe')?.warning).toBeUndefined()
  })

  it('resolves a MENU_ITEM target through the child product recipe', async () => {
    prisma.menuItemOptionChoice.findMany.mockResolvedValue([
      {
        id: 'c-product',
        inventoryItemId: null,
        qty: null,
        uom: null,
        inventoryItem: null,
        menuItemId: 'child',
        componentQty: 1,
        recipeId: null,
        menuItem: {
          id: 'child',
          name: 'FRIES',
          recipeId: 'r-fries',
          deletedAt: null,
          serves: [],
        },
      },
    ])

    const map = await loadChoiceDrawdowns(['c-product'])

    expect(explodeRecipeForDrawdown).toHaveBeenCalledWith('r-fries', 1, prisma)
    expect(map.get('c-product')?.resolved).toEqual(new Map([['i-recipe', 100]]))
    expect(map.get('c-product')?.warning).toBeUndefined()
  })

  it('keeps the made-stock drawdown AND surfaces its short/unknown warnings', async () => {
    explodeRecipeForDrawdown.mockResolvedValue({
      quantities: new Map([['i-made', 2]]),
      warnings: [
        {
          kind: 'STOCKED_RECIPE_SHORT',
          recipeId: 'r-aioli',
          recipeName: 'AIOLI',
          inventoryItemId: 'i-made',
          message: 'AIOLI — NEEDS 2 EA OF AIOLI, ONLY 1 ON HAND (MADE STOCK SHORT — NEVER EXPLODED)',
        },
      ],
    })
    prisma.menuItemOptionChoice.findMany.mockResolvedValue([
      {
        id: 'c-recipe',
        inventoryItemId: null,
        qty: null,
        uom: null,
        inventoryItem: null,
        recipeId: 'r-aioli',
        componentQty: 1,
        menuItemId: null,
      },
    ])

    const map = await loadChoiceDrawdowns(['c-recipe'])

    expect(map.get('c-recipe')?.resolved).toEqual(new Map([['i-made', 2]]))
    expect(map.get('c-recipe')?.warning).toContain('MADE STOCK SHORT')
    expect(map.get('c-recipe')?.warning).toContain('NEVER EXPLODED')
  })

  it('resolves a MENU_ITEM target through a single child stock serve', async () => {
    prisma.menuItemOptionChoice.findMany.mockResolvedValue([
      {
        id: 'c-product',
        inventoryItemId: null,
        qty: null,
        uom: null,
        inventoryItem: null,
        menuItemId: 'child',
        componentQty: 1,
        recipeId: null,
        menuItem: {
          id: 'child',
          name: 'FRIES',
          recipeId: null,
          deletedAt: null,
          serves: [
            {
              recipeId: null,
              inventoryItemId: 'i-fries',
              qty: 2,
              uom: { id: 'u-ea', name: 'EA', baseUnit: 'ea', conversionRatio: 1, kind: 'COUNT' },
              inventoryItem: { densityGramsPerMl: null, weightPerUnitGrams: null },
            },
          ],
        },
      },
    ])

    const map = await loadChoiceDrawdowns(['c-product'])

    expect(map.get('c-product')?.resolved).toEqual(new Map([['i-fries', 2]]))
  })

  it('carries REMOVE action through for a stock-item choice (#666)', async () => {
    prisma.menuItemOptionChoice.findMany.mockResolvedValue([
      {
        id: 'c-no-fries',
        name: 'NO FRIES',
        action: 'REMOVE',
        inventoryItemId: 'i1',
        qty: 50,
        uom: { id: 'u-ea', name: 'EA', baseUnit: 'ea', conversionRatio: 1, kind: 'COUNT' },
        inventoryItem: { densityGramsPerMl: null, weightPerUnitGrams: 50 },
      },
    ])

    const map = await loadChoiceDrawdowns(['c-no-fries'])

    expect(map.get('c-no-fries')).toMatchObject({
      inventoryItemId: 'i1',
      qty: 50,
      action: 'REMOVE',
      name: 'NO FRIES',
    })
  })

  it('resolves a REMOVE recipe target through the made-stock drawdown path (#666 Phase 2a)', async () => {
    explodeRecipeForDrawdown.mockResolvedValue({ quantities: new Map([['i-made', 2]]), warnings: [] })
    prisma.menuItemOptionChoice.findMany.mockResolvedValue([
      {
        id: 'c-no-aioli',
        name: 'NO AIOLI',
        action: 'REMOVE',
        inventoryItemId: null,
        qty: null,
        uom: null,
        inventoryItem: null,
        recipeId: 'r-aioli',
        componentQty: 1,
        menuItemId: null,
      },
    ])

    const map = await loadChoiceDrawdowns(['c-no-aioli'])

    expect(explodeRecipeForDrawdown).toHaveBeenCalledWith('r-aioli', 1, prisma)
    expect(map.get('c-no-aioli')).toMatchObject({
      action: 'REMOVE',
      name: 'NO AIOLI',
      resolved: new Map([['i-made', 2]]),
    })
  })

  it('leaves ADD choices with the legacy shape (no action property)', async () => {
    prisma.menuItemOptionChoice.findMany.mockResolvedValue([
      {
        id: 'c-add',
        name: 'EXTRA FRIES',
        action: null,
        inventoryItemId: 'i1',
        qty: 50,
        uom: { id: 'u-ea', name: 'EA', baseUnit: 'ea', conversionRatio: 1, kind: 'COUNT' },
        inventoryItem: { densityGramsPerMl: null, weightPerUnitGrams: 50 },
      },
    ])

    const map = await loadChoiceDrawdowns(['c-add'])

    expect(map.get('c-add')).not.toHaveProperty('action')
  })

  it('warns instead of silently no-oping a child product with no recipe or serve', async () => {
    prisma.menuItemOptionChoice.findMany.mockResolvedValue([
      {
        id: 'c-empty',
        inventoryItemId: null,
        qty: null,
        uom: null,
        inventoryItem: null,
        menuItemId: 'child',
        componentQty: 1,
        recipeId: null,
        menuItem: {
          id: 'child',
          name: 'MYSTERY',
          recipeId: null,
          deletedAt: null,
          serves: [],
        },
      },
    ])

    const map = await loadChoiceDrawdowns(['c-empty'])

    expect(map.get('c-empty')?.resolved).toBeUndefined()
    expect(map.get('c-empty')?.warning).toContain('MYSTERY — NO RECIPE AND NO STOCK SERVE')
  })
})
