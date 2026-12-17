import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma, explodeRecipe } = vi.hoisted(() => ({
  prisma: {
    menuItemOptionChoice: { findMany: vi.fn() },
  },
  explodeRecipe: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('./inventory-engine', () => ({ explodeRecipe }))

import { loadChoiceDrawdowns } from './order-drawdown.server'

beforeEach(() => {
  vi.clearAllMocks()
  explodeRecipe.mockResolvedValue(new Map([['i-recipe', 100]]))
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

    expect(explodeRecipe).toHaveBeenCalledWith('r1', 1, prisma)
    expect(map.get('c-recipe')).toMatchObject({
      componentQty: 2,
      resolved: new Map([['i-recipe', 100]]),
    })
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

    expect(explodeRecipe).toHaveBeenCalledWith('r-fries', 1, prisma)
    expect(map.get('c-product')?.resolved).toEqual(new Map([['i-recipe', 100]]))
    expect(map.get('c-product')?.warning).toBeUndefined()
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
