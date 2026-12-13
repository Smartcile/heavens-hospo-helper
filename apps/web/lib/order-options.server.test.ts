import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma } = vi.hoisted(() => ({
  prisma: {
    menuItem: { findMany: vi.fn() },
    menuItemOptionGroup: { findMany: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))

import { loadOptionGroupsForItems } from './order-options.server'

const SIDE_GROUP = {
  id: 'g-side',
  menuItemId: 'm1',
  name: 'SIDE',
  minSelect: 1,
  maxSelect: 1,
  sortOrder: 0,
  choices: [
    { id: 'c-fries', name: 'FRIES', priceDelta: 0, isDefault: true, sortOrder: 0 },
    { id: 'c-salad', name: 'SALAD', priceDelta: 3, isDefault: false, sortOrder: 1 },
  ],
}

const LIVE_VENUE = {
  id: 'v2',
  name: 'TWO',
  isActive: true,
  deletedAt: null,
  sharingEnabled: true,
  sharingScopes: null,
}

function ownItem(id: string, price: number) {
  return { id, venueId: 'v1', price, isActive: true, venue: LIVE_VENUE, venueShares: [] }
}

function sharedItem(id: string, price: number, override: number | null, source = LIVE_VENUE) {
  return { id, venueId: source.id, price, isActive: true, venue: source, venueShares: [{ priceOverride: override }] }
}

beforeEach(() => {
  vi.clearAllMocks()
  prisma.menuItem.findMany.mockResolvedValue([ownItem('m1', 18), sharedItem('m2', 12, null)])
  prisma.menuItemOptionGroup.findMany.mockResolvedValue([
    SIDE_GROUP,
    { ...SIDE_GROUP, id: 'g-side-2', menuItemId: 'm2' },
  ])
})

describe('loadOptionGroupsForItems', () => {
  it('loads own + shared products, maps prices and reports missing ids', async () => {
    const result = await loadOptionGroupsForItems(['m1', 'm2', 'm3'], 'v1')

    expect(result.missingItemIds).toEqual(['m3'])
    expect(result.priceByItem.get('m1')).toBe(18)
    expect(result.priceByItem.get('m2')).toBe(12)
    expect(result.groupsByItem.get('m1')?.[0].name).toBe('SIDE')
    expect(result.groupsByItem.get('m2')?.[0].id).toBe('g-side-2')
    expect(result.groupsByItem.get('m3')).toBeUndefined()
  })

  it('charges the receiving venue override for a shared product (#320)', async () => {
    prisma.menuItem.findMany.mockResolvedValue([sharedItem('m2', 12, 15)])
    const result = await loadOptionGroupsForItems(['m2'], 'v1')
    expect(result.priceByItem.get('m2')).toBe(15)
    expect(result.missingItemIds).toEqual([])
  })

  it('treats a product whose source disabled sharing as not in this venue', async () => {
    prisma.menuItem.findMany.mockResolvedValue([
      sharedItem('m2', 12, null, { ...LIVE_VENUE, sharingEnabled: false }),
    ])
    const result = await loadOptionGroupsForItems(['m2'], 'v1')
    expect(result.missingItemIds).toEqual(['m2'])
    expect(result.priceByItem.has('m2')).toBe(false)
  })

  it('treats a disabled source product as not in this venue (#319)', async () => {
    prisma.menuItem.findMany.mockResolvedValue([
      { ...sharedItem('m2', 12, null), isActive: false },
    ])
    const result = await loadOptionGroupsForItems(['m2'], 'v1')
    expect(result.missingItemIds).toEqual(['m2'])
    expect(result.priceByItem.has('m2')).toBe(false)
  })

  it('scopes the product lookup to own or live shared-in-venue products', async () => {
    await loadOptionGroupsForItems(['m1'], 'v1')

    expect(prisma.menuItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: { in: ['m1'] },
          deletedAt: null,
          OR: [
            { venueId: 'v1' },
            { venueShares: { some: { venueId: 'v1', isActive: true, deletedAt: null } } },
          ],
        },
      }),
    )
  })

  it('dedupes ids and skips both queries when there is nothing to load', async () => {
    const result = await loadOptionGroupsForItems([], 'v1')
    expect(result.groupsByItem.size).toBe(0)
    expect(result.priceByItem.size).toBe(0)
    expect(result.missingItemIds).toEqual([])
    expect(prisma.menuItem.findMany).not.toHaveBeenCalled()
    expect(prisma.menuItemOptionGroup.findMany).not.toHaveBeenCalled()
  })
})
