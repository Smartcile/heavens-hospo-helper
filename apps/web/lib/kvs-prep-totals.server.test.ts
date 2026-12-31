import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  prisma: {
    menuItem: { findMany: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))

import { loadKvsCompositionMap } from '@/lib/kvs-prep-totals.server'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.prisma.menuItem.findMany.mockResolvedValue([])
})

describe('loadKvsCompositionMap (#467 PR4)', () => {
  it('queries live local MenuItems with option groups and builds the map', async () => {
    mocks.prisma.menuItem.findMany.mockResolvedValue([
      {
        id: 'catch',
        name: "today's catch",
        swiftPosId: 'CATCH',
        optionGroups: [
          {
            id: 'g1',
            name: 'SIDE',
            quantityBasis: 'PER_COVER',
            choices: [
              {
                id: 'ch1',
                name: 'fries',
                swiftPosCode: 'FRIES',
                componentQty: 1,
                menuItemId: null,
                recipeId: null,
                inventoryItemId: null,
                menuItem: null,
              },
            ],
          },
        ],
      },
    ])

    const map = await loadKvsCompositionMap('v1')

    expect(mocks.prisma.menuItem.findMany).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.menuItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v1', deletedAt: null },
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
    expect(map).toEqual({
      CATCH: {
        role: 'PARENT',
        productName: "TODAY'S CATCH",
        choiceName: null,
        parent: null,
        itemId: 'catch',
      },
      FRIES: {
        role: 'COMPONENT',
        productName: 'FRIES',
        choiceName: 'FRIES',
        parent: { itemId: 'catch', productName: "TODAY'S CATCH" },
        componentQty: 1,
        quantityBasis: 'PER_COVER',
        choiceId: 'ch1',
      },
    })
  })

  it('returns an empty map when the venue has no option groups', async () => {
    mocks.prisma.menuItem.findMany.mockResolvedValue([
      { id: 'p1', name: 'PLAIN', swiftPosId: 'PLAIN', optionGroups: [] },
    ])
    expect(await loadKvsCompositionMap('v1')).toEqual({})
  })
})
