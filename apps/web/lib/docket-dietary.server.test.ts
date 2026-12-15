import { describe, it, expect, vi, beforeEach } from 'vitest'

const mocks = vi.hoisted(() => ({
  prisma: {
    menuItem: { findMany: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))

import { loadDocketDietaryMap } from '@/lib/docket-dietary.server'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.prisma.menuItem.findMany.mockResolvedValue([])
})

describe('loadDocketDietaryMap (#396)', () => {
  it('queries live local MenuItems once and returns only requested codes', async () => {
    mocks.prisma.menuItem.findMany.mockResolvedValue([
      { swiftPosId: ' coffee ', dietaryInfo: 'MILK', recipe: null },
      { swiftPosId: 'STEAK', dietaryInfo: 'GLUTEN', recipe: null },
    ])

    const map = await loadDocketDietaryMap('v1', ['coffee', 'UNKNOWN', '', null])

    expect(mocks.prisma.menuItem.findMany).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.menuItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v1', deletedAt: null, swiftPosId: { not: null } },
      }),
    )
    expect(map).toEqual({ COFFEE: ['MILK'] })
  })

  it('unions duplicate codes and includes recipe-derived allergens', async () => {
    mocks.prisma.menuItem.findMany.mockResolvedValue([
      { swiftPosId: 'CAKE', dietaryInfo: 'EGG', recipe: null },
      {
        swiftPosId: ' cake ',
        dietaryInfo: null,
        recipe: {
          lineItems: [
            { inventoryItem: { id: 'i1', name: 'FLOUR', allergyInfo: 'GLUTEN, WHEAT' } },
            { inventoryItem: { id: 'i2', name: 'SUGAR', allergyInfo: null } },
            { childRecipe: { id: 'r1', name: 'ICING' } },
          ],
        },
      },
    ])

    const map = await loadDocketDietaryMap('v1', ['CAKE'])
    expect(map).toEqual({ CAKE: ['EGG', 'GLUTEN', 'WHEAT'] })
  })

  it('skips the query when no codes are present and keeps unknown codes neutral', async () => {
    expect(await loadDocketDietaryMap('v1', ['', null, undefined])).toEqual({})
    expect(mocks.prisma.menuItem.findMany).not.toHaveBeenCalled()

    mocks.prisma.menuItem.findMany.mockResolvedValue([
      { swiftPosId: 'CAKE', dietaryInfo: 'EGG', recipe: null },
    ])
    expect(await loadDocketDietaryMap('v1', ['OTHER'])).toEqual({})
  })
})
