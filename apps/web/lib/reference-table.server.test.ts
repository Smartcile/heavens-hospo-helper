import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma } = vi.hoisted(() => ({
  prisma: { menuItem: { findMany: vi.fn() } },
}))

vi.mock('@hospo-ops/db', () => ({ prisma, Prisma: {} }))

import {
  REFERENCE_MENU_ITEM_SELECT,
  loadMenuItemIndex,
  toReferenceMenuItem,
} from './reference-table.server'

const ROW = {
  id: 'm1',
  name: 'BEEF BURGER',
  price: 24,
  description: 'House-made',
  imageUrl: null,
  dietaryInfo: 'GLUTEN, MILK',
  tastingNotes: null,
  vintage: null,
  howToServe: null,
  variations: [
    { name: 'GLASS', price: 12 },
    { name: 'BOTTLE', price: 48 },
  ],
  recipe: {
    name: 'BEEF BURGER',
    lineItems: [
      {
        qty: 1.5,
        notes: null,
        uom: { name: 'KILOGRAM' },
        inventoryItem: { name: 'BEEF MINCE' },
        childRecipe: null,
        ingredientReference: null,
      },
      {
        qty: 0.25,
        notes: 'house-made',
        uom: { name: 'LITRE' },
        inventoryItem: null,
        childRecipe: { name: 'AIOLI' },
        ingredientReference: null,
      },
    ],
  },
  inventoryLinks: [],
  serves: [],
}

beforeEach(() => {
  vi.clearAllMocks()
  prisma.menuItem.findMany.mockResolvedValue([ROW])
})

describe('loadMenuItemIndex', () => {
  it('maps the recipe build and size prices for each product', async () => {
    const index = await loadMenuItemIndex(['m1', 'm1', null])
    expect(prisma.menuItem.findMany).toHaveBeenCalledTimes(1)
    expect(index.get('m1')).toMatchObject({
      id: 'm1',
      name: 'BEEF BURGER',
      build: 'BEEF BURGER\n1.5 KILOGRAM BEEF MINCE\n0.25 LITRE AIOLI (house-made)',
      sizes: 'GLASS $12.00\nBOTTLE $48.00',
    })
  })

  it('selects variations and the recipe direct lines', () => {
    expect(REFERENCE_MENU_ITEM_SELECT.variations).toBe(true)
    expect(REFERENCE_MENU_ITEM_SELECT.recipe.select.lineItems.select).toMatchObject({
      qty: true,
      uom: { select: { name: true } },
      inventoryItem: { select: { name: true } },
      childRecipe: { select: { name: true } },
    })
  })

  it('reads a missing recipe or variations as blank derived cells', () => {
    const item = toReferenceMenuItem({ ...ROW, recipe: null, variations: null })
    expect(item.build).toBeNull()
    expect(item.sizes).toBeNull()
  })

  it('never queries for blank ids', async () => {
    const index = await loadMenuItemIndex([null, undefined, ''])
    expect(index.size).toBe(0)
    expect(prisma.menuItem.findMany).not.toHaveBeenCalled()
  })

  it('appends serve prices and happy-hour periods to the SERVE summary (#666)', async () => {
    prisma.menuItem.findMany.mockResolvedValue([
      {
        ...ROW,
        serves: [
          {
            method: 'WINE',
            label: 'GLASS',
            qty: 150,
            price: 12.5,
            uom: { name: 'ML' },
            recipe: null,
            inventoryItem: { name: 'SAUV BLANC' },
            pricePeriods: [
              { label: 'HAPPY HOUR', price: 9, dayOfWeek: 1, fromTime: '16:00', toTime: '18:00' },
            ],
          },
          {
            method: 'WINE',
            label: 'BOTTLE',
            qty: 750,
            price: null,
            uom: { name: 'ML' },
            recipe: null,
            inventoryItem: { name: 'SAUV BLANC' },
            pricePeriods: [],
          },
        ],
      },
    ])

    const index = await loadMenuItemIndex(['m1'])
    expect(index.get('m1')).toMatchObject({
      serveMethod: 'WINE',
      serveSummary:
        'GLASS · 150 ML — $12.50 · HAPPY HOUR MON 16:00–18:00 $9.00 / BOTTLE · 750 ML',
    })
    expect(REFERENCE_MENU_ITEM_SELECT.serves.select).toMatchObject({
      price: true,
      pricePeriods: {
        orderBy: { sortOrder: 'asc' },
        select: { label: true, price: true, dayOfWeek: true, fromTime: true, toTime: true },
      },
    })
  })
})
