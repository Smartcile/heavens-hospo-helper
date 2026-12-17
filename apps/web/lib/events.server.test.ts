import { describe, it, expect, vi, beforeEach } from 'vitest'

const db = vi.hoisted(() => ({
  menuMenuItem: { findMany: vi.fn(async () => [] as unknown[]) },
  menuGroup: { findMany: vi.fn(async () => [] as unknown[]) },
  menuItemInventoryItem: { findMany: vi.fn(async () => [] as unknown[]) },
  beoTemplate: { findFirst: vi.fn() },
  event: { create: vi.fn(), findFirst: vi.fn() },
}))

const { findSetupForVenue } = vi.hoisted(() => ({ findSetupForVenue: vi.fn() }))
const { loadPricedMenuItemsForVenue } = vi.hoisted(() => ({
  loadPricedMenuItemsForVenue: vi.fn(async () => [] as unknown[]),
}))

vi.mock('@hospo-ops/db', () => ({ prisma: db, Prisma: {} }))
vi.mock('@/lib/public-api', () => ({ hashApiKey: (s: string) => s }))
vi.mock('@/lib/floorplan-scope.server', () => ({ findSetupForVenue }))
vi.mock('@/lib/venue-sharing.server', () => ({ loadPricedMenuItemsForVenue }))
vi.mock('@/lib/beo-blocks', async () => {
  const actual = await vi.importActual<typeof import('@/lib/beo-blocks')>('@/lib/beo-blocks')
  return actual
})

import { buildBeoPdfData, buildEventData, buildEventPricing, createEventFromTemplate } from './events.server'

describe('buildEventData', () => {
  it('accepts an areaId (the room the event occupies)', () => {
    const { data, error } = buildEventData({ areaId: 'a1' })
    expect(error).toBeUndefined()
    expect(data.areaId).toBe('a1')
  })

  it('clears the room when areaId is blank or null', () => {
    expect(buildEventData({ areaId: '' }).data.areaId).toBeNull()
    expect(buildEventData({ areaId: null }).data.areaId).toBeNull()
  })

  it('leaves the room untouched when areaId is omitted', () => {
    expect(buildEventData({ name: 'WEDDING' }).data).not.toHaveProperty('areaId')
  })
})

describe('createEventFromTemplate — layout scope (#318)', () => {
  const overrides = { name: 'WEDDING', eventDate: new Date('2026-12-12T00:00:00Z') }

  beforeEach(() => {
    db.beoTemplate.findFirst.mockReset()
    db.event.create.mockReset()
    findSetupForVenue.mockReset()
    db.beoTemplate.findFirst.mockResolvedValue({ id: 't1', name: 'MASTER', blocks: [], defaultSetupId: 's1' })
    db.event.create.mockImplementation(async ({ data }: { data: unknown }) => ({ id: 'e1', ...(data as object) }))
  })

  it('copies a default layout the venue may use, with its room', async () => {
    findSetupForVenue.mockResolvedValue({
      id: 's1',
      name: 'LAYOUT',
      areaId: 'a1',
      floorPlanId: 'p1',
      floorPlan: { slug: 'main', name: 'MAIN' },
    })

    await createEventFromTemplate('t1', 'v1', overrides)

    expect(findSetupForVenue).toHaveBeenCalledWith('s1', 'v1')
    expect(db.event.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ setupId: 's1', areaId: 'a1' }),
      include: expect.anything(),
    })
  })

  it('drops a foreign default layout instead of copying it', async () => {
    findSetupForVenue.mockResolvedValue(null)

    await createEventFromTemplate('t1', 'v1', overrides)

    expect(db.event.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ setupId: null, areaId: null }),
      include: expect.anything(),
    })
  })
})

describe('buildEventPricing (#192)', () => {
  beforeEach(() => {
    db.menuMenuItem.findMany.mockReset()
    db.menuMenuItem.findMany.mockResolvedValue([])
    db.menuGroup.findMany.mockReset()
    db.menuGroup.findMany.mockResolvedValue([])
  })

  it('lets a menu line minQty win over the product default', async () => {
    db.menuMenuItem.findMany.mockResolvedValue([{ menuItemId: 'm1', minQty: 20 }])
    const { menuItems } = await buildEventPricing({ menuId: 'menu1' }, [
      { id: 'm1', name: 'CANAPE', price: 4, minQty: 5 },
      { id: 'm2', name: 'OTHER', price: 9, minQty: 2 },
    ])
    expect(menuItems.find((m) => m.id === 'm1')?.minQty).toBe(20)
    expect(menuItems.find((m) => m.id === 'm2')?.minQty).toBe(2)
  })

  it('prices a PER_PERSON bound menu as a package and passes its choice groups', async () => {
    db.menuGroup.findMany.mockResolvedValue([
      { id: 'g1', name: 'MAIN', minSelect: 1, maxSelect: 1 },
    ])
    const { options } = await buildEventPricing(
      {
        menuId: 'menu1',
        menu: { id: 'menu1', name: 'SET', pricingMode: 'PER_PERSON', pricePerPerson: 95, deletedAt: null },
      },
      [],
    )
    expect(options.package).toEqual({ id: 'menu1', name: 'SET', price: 95 })
    expect(options.packages).toEqual([{ id: 'menu1', name: 'SET', price: 95 }])
    expect(options.choiceGroups).toEqual([{ id: 'g1', name: 'MAIN', minSelect: 1, maxSelect: 1 }])
    expect(options.missingPackage).toBeUndefined()
  })

  it('does not package a menu that is sold EACH', async () => {
    const { options } = await buildEventPricing(
      {
        menuId: 'menu1',
        menu: { id: 'menu1', name: 'A LA CARTE', pricingMode: null, pricePerPerson: null, deletedAt: null },
      },
      [],
    )
    expect(options.package).toBeUndefined()
    expect(options.missingPackage).toBeUndefined()
  })

  it('reports a soft-deleted bound menu as missing, never a $0 package', async () => {
    const { options } = await buildEventPricing(
      {
        menuId: 'menu1',
        menu: {
          id: 'menu1',
          name: 'OLD SET MENU',
          pricingMode: 'PER_PERSON',
          pricePerPerson: 95,
          deletedAt: new Date(),
        },
      },
      [],
    )
    expect(options.package).toBeUndefined()
    expect(options.missingPackage).toEqual({ id: 'menu1', name: 'OLD SET MENU' })
  })
})

describe('buildBeoPdfData — equipment / packing list (#463)', () => {
  beforeEach(() => {
    db.menuItemInventoryItem.findMany.mockReset()
    db.menuItemInventoryItem.findMany.mockResolvedValue([])
    loadPricedMenuItemsForVenue.mockReset()
    loadPricedMenuItemsForVenue.mockResolvedValue([
      {
        id: 'm1',
        name: 'ROAST LAMB',
        price: 40,
        pricingMode: 'EACH',
        servesMin: null,
        servesMax: null,
        minQty: null,
        leadTimeDays: null,
        wooCategoryId: null,
      },
    ])
    db.event.findFirst.mockReset()
    db.event.findFirst.mockResolvedValue({
      id: 'e1',
      venueId: 'v1',
      venue: { name: 'AKARANA EATERY' },
      name: 'SMITH WEDDING',
      eventType: 'WEDDING',
      status: 'CONFIRMED',
      eventDate: new Date('2026-11-14T00:00:00.000Z'),
      startTime: '16:00',
      endTime: '23:00',
      guestCount: 10,
      diningStyle: 'PLATED',
      contactName: null,
      contactEmail: null,
      contactPhone: null,
      customer: null,
      menuId: null,
      menu: null,
      setupId: null,
      setup: null,
      notes: null,
      internalNotes: null,
      depositAmount: 0,
      blocks: [
        {
          type: 'MENU_SELECTION',
          title: null,
          config: { items: [{ menuItemId: 'm1', qty: 2, unit: 'EACH' }] },
        },
        { type: 'PACKING_LIST', title: null, config: {} },
      ],
    })
  })

  it('derives the event equipment rows from the ordered dishes’ links', async () => {
    db.menuItemInventoryItem.findMany.mockResolvedValue([
      {
        menuItemId: 'm1',
        inventoryItemId: 'i1',
        qty: 1,
        note: 'PER GUEST',
        qtyBasis: null,
        inventoryItem: { name: 'NAPKIN', unit: 'EA' },
      },
    ])

    const data = await buildBeoPdfData('e1', 'v1')

    expect(data?.equipment).toEqual([
      {
        inventoryItemId: 'i1',
        name: 'NAPKIN',
        unit: 'EA',
        totalQty: 2,
        sources: [{ menuItemId: 'm1', menuItemName: 'ROAST LAMB', qty: 2, note: 'PER GUEST' }],
      },
    ])
  })

  it('returns no equipment when the product has none', async () => {
    const data = await buildBeoPdfData('e1', 'v1')
    expect(data?.equipment).toEqual([])
  })
})
