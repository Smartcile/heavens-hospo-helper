import { describe, it, expect, vi, beforeEach } from 'vitest'

const { prisma } = vi.hoisted(() => ({
  prisma: {
    menuItemInventoryItem: { findMany: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))

import { loadEquipmentByMenuItem, loadEventEquipment } from '@/lib/event-equipment.server'

beforeEach(() => {
  prisma.menuItemInventoryItem.findMany.mockReset()
  prisma.menuItemInventoryItem.findMany.mockResolvedValue([])
})

describe('loadEquipmentByMenuItem', () => {
  it('returns an empty map without querying when there are no ids', async () => {
    expect(await loadEquipmentByMenuItem('v1', [])).toEqual({})
    expect(await loadEquipmentByMenuItem('', ['m1'])).toEqual({})
    expect(prisma.menuItemInventoryItem.findMany).not.toHaveBeenCalled()
  })

  it('loads every link in one venue/soft-delete filtered query and normalises qtyBasis', async () => {
    prisma.menuItemInventoryItem.findMany.mockResolvedValue([
      {
        menuItemId: 'm1',
        inventoryItemId: 'i1',
        qty: 1,
        note: 'BOARD',
        qtyBasis: null,
        inventoryItem: { name: 'SERVING BOARD', unit: 'EA' },
      },
      {
        menuItemId: 'm1',
        inventoryItemId: 'i2',
        qty: 2,
        note: null,
        qtyBasis: 'FIXED',
        inventoryItem: { name: 'TONG', unit: 'EA' },
      },
    ])

    const map = await loadEquipmentByMenuItem('v1', ['m1', 'm1', 'm2'])

    expect(prisma.menuItemInventoryItem.findMany).toHaveBeenCalledTimes(1)
    expect(prisma.menuItemInventoryItem.findMany).toHaveBeenCalledWith({
      where: {
        menuItemId: { in: ['m1', 'm2'] },
        deletedAt: null,
        menuItem: { venueId: 'v1', deletedAt: null },
        inventoryItem: { venueId: 'v1', deletedAt: null },
      },
      select: {
        menuItemId: true,
        inventoryItemId: true,
        qty: true,
        note: true,
        qtyBasis: true,
        inventoryItem: { select: { name: true, unit: true } },
      },
      orderBy: { createdAt: 'asc' },
    })
    expect(map).toEqual({
      m1: [
        {
          inventoryItemId: 'i1',
          name: 'SERVING BOARD',
          unit: 'EA',
          qty: 1,
          note: 'BOARD',
          qtyBasis: 'PER_UNIT',
        },
        {
          inventoryItemId: 'i2',
          name: 'TONG',
          unit: 'EA',
          qty: 2,
          note: null,
          qtyBasis: 'FIXED',
        },
      ],
    })
  })

  it('does not leak a shared (foreign) product: the query pins the acting venue on both sides', async () => {
    // The DB only returns rows for the venue's own products/stock — the shared
    // product id resolves to no rows even though it is in the id list.
    prisma.menuItemInventoryItem.findMany.mockImplementation(
      async ({ where }: { where: { menuItemId: { in: string[] } } }) =>
        where.menuItemId.in.includes('own')
          ? [
              {
                menuItemId: 'own',
                inventoryItemId: 'i1',
                qty: 1,
                note: null,
                qtyBasis: null,
                inventoryItem: { name: 'NAPKIN', unit: 'EA' },
              },
            ]
          : [],
    )

    const map = await loadEquipmentByMenuItem('v1', ['own', 'shared-from-v2'])

    expect(Object.keys(map)).toEqual(['own'])
    expect(map['shared-from-v2']).toBeUndefined()
    const call = prisma.menuItemInventoryItem.findMany.mock.calls[0][0]
    expect(call.where.menuItem).toEqual({ venueId: 'v1', deletedAt: null })
    expect(call.where.inventoryItem).toEqual({ venueId: 'v1', deletedAt: null })
  })
})

describe('loadEventEquipment', () => {
  it('derives the packing rows using the event guest count and package picks', async () => {
    prisma.menuItemInventoryItem.findMany.mockResolvedValue([
      {
        menuItemId: 'beef',
        inventoryItemId: 'i1',
        qty: 1,
        note: null,
        qtyBasis: 'PER_UNIT',
        inventoryItem: { name: 'NAPKIN', unit: 'EA' },
      },
      {
        menuItemId: 'beef',
        inventoryItemId: 'i2',
        qty: 1,
        note: 'ONCE',
        qtyBasis: 'FIXED',
        inventoryItem: { name: 'BOARD', unit: 'EA' },
      },
    ])

    const rows = await loadEventEquipment({
      venueId: 'v1',
      blocks: [
        {
          type: 'MENU_SELECTION',
          config: {
            items: [],
            packageChoices: [
              { groupId: 'g', groupName: 'MAIN', choiceId: 'beef', choiceName: 'BEEF', priceDelta: 0 },
            ],
          },
        },
      ],
      menuItems: [{ id: 'beef', name: 'BEEF MAIN', price: 42, pricingMode: 'PER_PERSON' }],
      guestCount: 30,
      package: { id: 'set', name: 'SET MENU', price: 95 },
    })

    expect(rows).toEqual([
      {
        inventoryItemId: 'i1',
        name: 'NAPKIN',
        unit: 'EA',
        totalQty: 30,
        sources: [{ menuItemId: 'beef', menuItemName: 'BEEF MAIN', qty: 30, note: null }],
      },
      {
        inventoryItemId: 'i2',
        name: 'BOARD',
        unit: 'EA',
        totalQty: 1,
        sources: [{ menuItemId: 'beef', menuItemName: 'BEEF MAIN', qty: 1, note: 'ONCE' }],
      },
    ])
  })
})
