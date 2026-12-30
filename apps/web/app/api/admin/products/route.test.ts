import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { prisma, getServerSession, guardAccess, staffHasPermission } = vi.hoisted(() => ({
  prisma: {
    inventoryItem: { findMany: vi.fn() },
    recipe: { findMany: vi.fn() },
    menuItem: { findMany: vi.fn() },
    menuItemVenue: { findMany: vi.fn() },
    venue: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  staffHasPermission: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess, staffHasPermission }))

import { GET } from './route'
import type { ProductCard } from '@/lib/products'

const SESSION = { user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } }

function req(query = '', cookie?: string) {
  const headers: Record<string, string> = {}
  if (cookie) headers.cookie = cookie
  return new NextRequest(`http://localhost/api/admin/products${query ? `?${query}` : ''}`, { headers })
}

function inventoryRow(over: Record<string, unknown> = {}) {
  return {
    id: 'i-flour',
    venueId: 'v1',
    name: 'FLOUR',
    unit: 'KG',
    totalQty: 10,
    isActive: true,
    costPrice: 2.5,
    furnitureType: null,
    deletedAt: null,
    kegSizeLitres: null,
    kegBrand: null,
    category: { id: 'c1', name: 'DRY GOODS', tab: 'FOOD', showEquipmentFields: false },
    supplier: { id: 'sup1', name: 'BIDFOOD', deletedAt: null },
    collectionPartner: null,
    stockBalance: { qty: 7.5, unit: 'KG', deletedAt: null },
    recipeStock: null,
    menuLines: [{ menu: { id: 'menu1', name: 'LUNCH', venueId: 'v1', deletedAt: null } }],
    menuLinks: [],
    ...over,
  }
}

function recipeRow(over: Record<string, unknown> = {}) {
  return {
    id: 'r-burger',
    venueId: 'v1',
    name: 'BURGER BUILD',
    deletedAt: null,
    isActive: true,
    yieldQty: 1,
    yieldUnit: { id: 'u-ea', name: 'EA', kind: 'COUNT' },
    stockItem: null,
    lineItems: [
      {
        id: 'rl-bun',
        qty: 0.15,
        uom: { id: 'u-kg', name: 'KG' },
        inventoryItemId: 'i-flour',
        inventoryItem: { id: 'i-flour', name: 'FLOUR', unit: 'KG' },
        childRecipeId: null,
        childRecipe: null,
        ingredientReferenceId: null,
        ingredientReference: null,
        notes: null,
      },
      {
        id: 'rl-aioli',
        qty: 20,
        uom: { id: 'u-g', name: 'G' },
        inventoryItemId: null,
        inventoryItem: null,
        childRecipeId: 'r-aioli',
        childRecipe: { id: 'r-aioli', name: 'AIOLI', deletedAt: null },
        ingredientReferenceId: null,
        ingredientReference: null,
        notes: null,
      },
      {
        id: 'rl-salt',
        qty: 1,
        uom: { id: 'u-g', name: 'G' },
        inventoryItemId: null,
        inventoryItem: null,
        childRecipeId: null,
        childRecipe: null,
        ingredientReferenceId: 'p-salt',
        ingredientReference: { id: 'p-salt', name: 'SALT' },
        notes: null,
      },
    ],
    ...over,
  }
}

const AIOLI_STOCK = {
  id: 'i-aioli-stock',
  name: 'AIOLI',
  unit: 'G',
  totalQty: 100,
  costPrice: 0.02,
  deletedAt: null,
  category: { id: 'c-made', name: 'MADE / PREP' },
  supplier: null,
  stockBalance: { qty: 250, unit: 'G', deletedAt: null },
}

function menuItemRow(over: Record<string, unknown> = {}) {
  return {
    id: 'm-burger',
    venueId: 'v1',
    name: 'BEEF BURGER',
    price: 24,
    swiftPosId: 'BURG01',
    wooCategoryId: null,
    isActive: true,
    variations: [{ name: 'SINGLE', price: 24 }],
    recipeId: 'r-burger',
    deletedAt: null,
    recipe: recipeRow(),
    serves: [
      {
        id: 'sv1',
        label: 'GLASS',
        method: 'WINE',
        qty: 150,
        swiftPosId: 'WINE-GL',
        price: 12.5,
        recipeId: null,
        inventoryItemId: 'i-bottle',
        uom: { id: 'u-ml', name: 'ML', kind: 'VOLUME' },
        recipe: null,
        inventoryItem: { id: 'i-bottle', name: 'SAUV BLANC', unit: 'EA' },
        pricePeriods: [
          { label: 'HAPPY HOUR', price: 9, dayOfWeek: 1, fromTime: '16:00', toTime: '18:00' },
        ],
      },
    ],
    optionGroups: [
      {
        id: 'og1',
        name: 'SIDE',
        minSelect: 0,
        maxSelect: 1,
        choices: [
          {
            id: 'c1',
            name: 'WITH FRIES',
            priceDelta: 6,
            action: null,
            isDefault: false,
            swiftPosCode: 'FRIES',
            menuItemId: null,
            recipeId: null,
            inventoryItemId: 'i-flour',
            menuItem: null,
            recipe: null,
            inventoryItem: { id: 'i-flour', name: 'FLOUR', unit: 'KG' },
            uom: null,
          },
          {
            id: 'c2',
            name: 'NO ONION',
            priceDelta: -1,
            action: 'REMOVE',
            isDefault: false,
            swiftPosCode: 'NOONION',
            menuItemId: null,
            recipeId: null,
            inventoryItemId: 'i-flour',
            menuItem: null,
            recipe: null,
            inventoryItem: { id: 'i-flour', name: 'FLOUR', unit: 'KG' },
            uom: null,
          },
        ],
      },
    ],
    menuLinks: [{ menu: { id: 'menu1', name: 'LUNCH', venueId: 'v1', deletedAt: null } }],
    ...over,
  }
}

function fixtureData() {
  const itemBottle = inventoryRow({
    id: 'i-bottle',
    name: 'SAUV BLANC',
    unit: 'EA',
    totalQty: 24,
    stockBalance: null,
    kegSizeLitres: 50,
    kegBrand: 'ASAHI',
    collectionPartner: { id: 'cp1', name: 'KEGSTAR', deletedAt: null },
    recipeStock: null,
    menuLines: [],
    menuLinks: [],
  })
  const itemAioliStock = inventoryRow({
    id: 'i-aioli-stock',
    name: 'AIOLI',
    unit: 'G',
    totalQty: 100,
    category: { id: 'c-made', name: 'MADE / PREP', tab: 'FOOD', showEquipmentFields: false },
    supplier: null,
    stockBalance: { qty: 250, unit: 'G', deletedAt: null },
    recipeStock: { id: 'r-aioli', name: 'AIOLI', deletedAt: null },
    menuLines: [],
    menuLinks: [],
  })
  const itemFurniture = inventoryRow({
    id: 'i-table',
    name: 'TABLE 1',
    furnitureType: 'TABLE',
    recipeStock: null,
    menuLines: [],
    menuLinks: [],
  })
  const itemEquipment = inventoryRow({
    id: 'i-glass',
    name: 'WINE GLASS',
    category: { id: 'c-eq', name: 'GLASSWARE', tab: null, showEquipmentFields: true },
    recipeStock: null,
    menuLines: [],
    menuLinks: [],
  })
  const itemDeleted = inventoryRow({
    id: 'i-deleted',
    name: 'OLD FLOUR',
    deletedAt: new Date('2026-01-01'),
    recipeStock: null,
    menuLines: [],
    menuLinks: [],
  })

  const aioliRecipe = {
    ...recipeRow({
      id: 'r-aioli',
      name: 'AIOLI',
      yieldQty: 500,
      yieldUnit: { id: 'u-g', name: 'G', kind: 'MASS' },
      stockItem: AIOLI_STOCK,
      lineItems: [],
    }),
  }
  const deletedRecipe = recipeRow({
    id: 'r-deleted',
    name: 'OLD SAUCE',
    deletedAt: new Date('2026-01-01'),
    lineItems: [],
  })

  // A second sold product using the AIOLI recipe (also tests shared-style menus).
  const aioliMenuItem = menuItemRow({
    id: 'm-aioli',
    name: 'AIOLI SIDE',
    price: 4,
    swiftPosId: null,
    variations: null,
    recipeId: 'r-aioli',
    recipe: aioliRecipe,
    serves: [],
    optionGroups: [],
    menuLinks: [{ menu: { id: 'menu2', name: 'SIDES', venueId: 'v1', deletedAt: null } }],
  })

  const giftMenuItem = menuItemRow({
    id: 'm-gift',
    name: 'GIFT CARD $50',
    wooCategoryId: 'gc-1',
    recipeId: null,
    recipe: null,
    serves: [],
    optionGroups: [],
    menuLinks: [],
  })
  const deletedMenuItem = menuItemRow({
    id: 'm-deleted',
    name: 'OLD BURGER',
    deletedAt: new Date('2026-01-01'),
  })
  const sharedMenuItem = menuItemRow({
    id: 'm-pie',
    venueId: 'v2',
    name: 'SHARED PIE',
    price: 22,
    swiftPosId: 'PIE01',
    variations: null,
    recipeId: null,
    recipe: null,
    serves: [],
    optionGroups: [],
    menuLinks: [],
  })

  return {
    inventory: [itemBottle, itemAioliStock, itemFurniture, itemEquipment, itemDeleted, inventoryRow()],
    recipes: [recipeRow(), aioliRecipe, deletedRecipe],
    localItems: [menuItemRow(), aioliMenuItem, giftMenuItem, deletedMenuItem],
    shared: [
      {
        priceOverride: 18,
        menuItem: {
          ...sharedMenuItem,
          venue: {
            id: 'v2',
            name: 'OTHER VENUE',
            isActive: true,
            deletedAt: null,
            sharingEnabled: true,
            sharingScopes: null,
          },
        },
      },
    ],
    venues: [
      { id: 'v1', giftCardWooCategoryId: 'gc-1' },
      { id: 'v2', giftCardWooCategoryId: null },
    ],
  }
}

function mockFixture() {
  const data = fixtureData()
  prisma.inventoryItem.findMany.mockResolvedValue(data.inventory)
  prisma.recipe.findMany.mockResolvedValue(data.recipes)
  prisma.menuItem.findMany.mockResolvedValue(data.localItems)
  prisma.menuItemVenue.findMany.mockResolvedValue(data.shared)
  prisma.venue.findMany.mockResolvedValue(data.venues)
  return data
}

async function fetchProducts(query = '') {
  const res = await GET(req(query))
  expect(res.status).toBe(200)
  return (await res.json()) as { venueId: string; products: ProductCard[] }
}

describe('GET /api/admin/products (#666 Phase 4)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getServerSession.mockResolvedValue(SESSION)
    guardAccess.mockResolvedValue(null)
    staffHasPermission.mockResolvedValue(true)
    mockFixture()
  })

  it('requires a session, ops.inventory.view and venue permission', async () => {
    getServerSession.mockResolvedValueOnce(null)
    expect((await GET(req())).status).toBe(401)

    guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(req())).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.inventory.view')

    guardAccess.mockResolvedValue(null)
    staffHasPermission.mockResolvedValueOnce(false)
    const denied = await GET(req())
    expect(denied.status).toBe(403)
    expect(prisma.inventoryItem.findMany).not.toHaveBeenCalled()
  })

  it('venue-scopes every query with resolveScopedVenueId', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    await fetchProducts('venueId=v2')

    expect(prisma.inventoryItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v2', deletedAt: null, furnitureType: null },
      }),
    )
    expect(prisma.recipe.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'v2', deletedAt: null } }),
    )
    expect(prisma.menuItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'v2', deletedAt: null } }),
    )
    expect(prisma.menuItemVenue.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ venueId: 'v2', isActive: true, deletedAt: null }),
      }),
    )
    expect(prisma.venue.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ['v2'] } } }),
    )
  })

  it('returns 403 for a venue the session cannot access', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    const res = await GET(req('venueId=v3'))
    expect(res.status).toBe(403)
    expect(prisma.inventoryItem.findMany).not.toHaveBeenCalled()
  })

  it('aggregates purchased stock, made recipes and sold products with stock fallback', async () => {
    const body = await fetchProducts()
    expect(body.venueId).toBe('v1')

    // Excludes furniture, equipment, soft-deleted rows, gift-card products and
    // the made recipe's backing stock item (it appears on the MADE card).
    const ids = body.products.map((p) => `${String(p.kind)}:${String(p.id)}`)
    expect(ids).not.toContain('PURCHASED:i-table')
    expect(ids).not.toContain('PURCHASED:i-glass')
    expect(ids).not.toContain('PURCHASED:i-deleted')
    expect(ids).not.toContain('PURCHASED:i-aioli-stock')
    expect(ids).not.toContain('MADE:r-deleted')
    expect(ids).not.toContain('SOLD:m-gift')
    expect(ids).not.toContain('SOLD:m-deleted')

    const flour = body.products.find((p) => p.kind === 'PURCHASED' && p.id === 'i-flour')!
    expect(flour).toMatchObject({
      name: 'FLOUR',
      unit: 'KG',
      categoryName: 'DRY GOODS',
      supplier: { id: 'sup1', name: 'BIDFOOD' },
      stockOnHand: { qty: 7.5, unit: 'KG', source: 'LEDGER' },
      keg: null,
    })

    // No StockBalance row → totalQty fallback; keg + collection partner carried.
    const bottle = body.products.find((p) => p.kind === 'PURCHASED' && p.id === 'i-bottle')!
    expect(bottle).toMatchObject({
      stockOnHand: { qty: 24, unit: 'EA', source: 'TOTAL' },
      keg: { sizeLitres: 50, brand: 'ASAHI' },
      collectionPartner: 'KEGSTAR',
    })

    // MADE — recipe build lines (one level + sub-recipe link), yield + backing stock.
    const burgerBuild = body.products.find((p) => p.kind === 'MADE' && p.id === 'r-burger')!
    expect(burgerBuild).toMatchObject({
      name: 'BURGER BUILD',
      yieldQty: 1,
      yieldUnit: 'EA',
      stockedRecipe: null,
      stockOnHand: null,
    })
    expect(burgerBuild.build).toMatchObject({
      recipeId: 'r-burger',
      recipeName: 'BURGER BUILD',
      lines: [
        { kind: 'STOCK', targetId: 'i-flour', name: 'FLOUR', qty: 0.15, uomName: 'KG' },
        { kind: 'RECIPE', targetId: 'r-aioli', name: 'AIOLI', qty: 20, uomName: 'G' },
        { kind: 'PANTRY', targetId: 'p-salt', name: 'SALT', qty: 1, uomName: 'G' },
      ],
    })

    const aioli = body.products.find((p) => p.kind === 'MADE' && p.id === 'r-aioli')!
    expect(aioli).toMatchObject({
      name: 'AIOLI',
      yieldQty: 500,
      yieldUnit: 'G',
      categoryName: 'MADE / PREP',
      stockedRecipe: { itemId: 'i-aioli-stock', itemName: 'AIOLI' },
      stockOnHand: { qty: 250, unit: 'G', source: 'LEDGER' },
    })
    expect(aioli.usageCounts).toMatchObject({ recipeLines: 1, products: 1, menus: 1 })

    // SOLD — prices, serves/periods, options, POS codes, build + used-in menus.
    const burger = body.products.find((p) => p.kind === 'SOLD' && p.id === 'm-burger')!
    expect(burger).toMatchObject({
      name: 'BEEF BURGER',
      price: 24,
      swiftPosId: 'BURG01',
      variations: [{ label: 'SINGLE', price: 24 }],
      isShared: false,
      stockOnHand: { qty: 24, unit: 'EA', source: 'TOTAL' },
      supplier: { id: 'sup1', name: 'BIDFOOD' },
    })
    expect(burger.serves).toEqual([
      {
        id: 'sv1',
        label: 'GLASS',
        method: 'WINE',
        qty: 150,
        uomName: 'ML',
        targetKind: 'STOCK',
        targetId: 'i-bottle',
        targetName: 'SAUV BLANC',
        swiftPosId: 'WINE-GL',
        price: 12.5,
        pricePeriods: [
          { label: 'HAPPY HOUR', price: 9, dayOfWeek: 1, fromTime: '16:00', toTime: '18:00' },
        ],
      },
    ])
    expect(burger.optionGroups).toMatchObject([
      {
        id: 'og1',
        name: 'SIDE',
        choices: [
          { id: 'c1', name: 'WITH FRIES', action: 'ADD', priceDelta: 6, swiftPosCode: 'FRIES' },
          { id: 'c2', name: 'NO ONION', action: 'REMOVE', priceDelta: -1, swiftPosCode: 'NOONION' },
        ],
      },
    ])
    expect(burger.posCodes).toEqual(
      expect.arrayContaining([
        { code: 'BURG01', source: 'PRODUCT', label: 'PRODUCT' },
        expect.objectContaining({ code: 'WINE-GL', source: 'SERVE' }),
        expect.objectContaining({ code: 'FRIES', source: 'OPTION' }),
        expect.objectContaining({ code: 'NOONION', source: 'OPTION' }),
      ]),
    )
    expect(burger.usedIn).toMatchObject({
      menus: [{ menuId: 'menu1', menuName: 'LUNCH', lineName: 'BEEF BURGER', legacyStockLine: false }],
    })
    expect(burger.usageCounts).toEqual({ recipeLines: 0, serves: 1, optionChoices: 2, menus: 1, products: 0 })
    expect(burger.build).toMatchObject({ recipeName: 'BURGER BUILD' })

    // SOLD — shared-in product uses the receiving venue's price override.
    const pie = body.products.find((p) => p.kind === 'SOLD' && p.id === 'm-pie')!
    expect(pie).toMatchObject({
      name: 'SHARED PIE',
      price: 18,
      swiftPosId: 'PIE01',
      isShared: true,
      sharedFromVenueId: 'v2',
      sharedFromVenueName: 'OTHER VENUE',
    })

    // SOLD — stocked recipe backing item drives on-hand + build.
    const aioliSide = body.products.find((p) => p.kind === 'SOLD' && p.id === 'm-aioli')!
    expect(aioliSide).toMatchObject({
      stockOnHand: { qty: 250, unit: 'G', source: 'LEDGER' },
      build: { recipeId: 'r-aioli', recipeName: 'AIOLI' },
    })
  })

  it('computes used-in links and usage counts for stock items and recipes', async () => {
    const body = await fetchProducts()

    const flour = body.products.find((p) => p.kind === 'PURCHASED' && p.id === 'i-flour')!
    expect(flour.usedIn).toMatchObject({
      recipeLines: [{ recipeId: 'r-burger', recipeName: 'BURGER BUILD', qty: 0.15, uomName: 'KG' }],
      menus: [{ menuId: 'menu1', menuName: 'LUNCH', legacyStockLine: true }],
    })
    expect(flour.usedIn.serves).toEqual([])
    expect(flour.usedIn.optionChoices.map((c) => [c.choiceName, c.action])).toEqual([
      ['WITH FRIES', 'ADD'],
      ['NO ONION', 'REMOVE'],
    ])
    expect(flour.usageCounts).toEqual({ recipeLines: 1, serves: 0, optionChoices: 2, menus: 1, products: 0 })
    expect(flour.posCodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'FRIES', source: 'OPTION' }),
        expect.objectContaining({ code: 'NOONION', source: 'OPTION' }),
      ]),
    )

    const bottle = body.products.find((p) => p.kind === 'PURCHASED' && p.id === 'i-bottle')!
    expect(bottle.usedIn).toMatchObject({
      serves: [{ menuItemId: 'm-burger', menuItemName: 'BEEF BURGER', label: 'GLASS', swiftPosId: 'WINE-GL' }],
    })
    expect(bottle.usageCounts).toEqual({ recipeLines: 0, serves: 1, optionChoices: 0, menus: 0, products: 0 })
    expect(bottle.posCodes).toEqual([
      { code: 'WINE-GL', source: 'SERVE', label: 'BEEF BURGER · GLASS' },
    ])

    const aioli = body.products.find((p) => p.kind === 'MADE' && p.id === 'r-aioli')!
    expect(aioli.usedIn).toMatchObject({
      recipeLines: [{ recipeId: 'r-burger', recipeName: 'BURGER BUILD', qty: 20, uomName: 'G' }],
      products: [{ id: 'm-aioli', name: 'AIOLI SIDE', swiftPosId: null }],
      menus: [{ menuId: 'menu2', menuName: 'SIDES', lineName: 'AIOLI SIDE', legacyStockLine: false }],
    })
  })

  it('filters by kind and falls back to ALL for an unknown kind', async () => {
    const made = await fetchProducts('kind=MADE')
    expect(made.products.map((p) => p.kind)).toEqual(['MADE', 'MADE'])
    expect(made.products.map((p) => p.name)).toEqual(['AIOLI', 'BURGER BUILD'])

    const purchased = await fetchProducts('kind=purchased')
    expect(purchased.products.every((p) => p.kind === 'PURCHASED')).toBe(true)

    const sold = await fetchProducts('kind=SOLD')
    expect(sold.products.every((p) => p.kind === 'SOLD')).toBe(true)

    const bogus = await fetchProducts('kind=BOGUS')
    expect(bogus.products.length).toBeGreaterThan(sold.products.length)
  })

  it('reads the sold stock fallback from the first serve target when the recipe is not stocked', async () => {
    // Shared product (no recipe) with a serve pointing at the venue's stock item.
    const data = fixtureData()
    const sharedRow = data.shared[0]
    prisma.menuItemVenue.findMany.mockResolvedValue([
      {
        priceOverride: sharedRow.priceOverride,
        menuItem: {
          ...sharedRow.menuItem,
          serves: [
            {
              id: 'sv-pie',
              label: 'SLICE',
              method: 'OTHER',
              qty: 1,
              inventoryItemId: 'i-flour',
              recipeId: null,
              inventoryItem: { id: 'i-flour', name: 'FLOUR', unit: 'KG' },
              recipe: null,
              uom: { id: 'u-ea', name: 'EA', kind: 'COUNT' },
              swiftPosId: null,
              price: null,
              pricePeriods: [],
            },
          ] as unknown as typeof sharedRow.menuItem.serves,
        },
      },
    ])

    const body = await fetchProducts()
    const pie = body.products.find((p) => p.kind === 'SOLD' && p.id === 'm-pie')!
    expect(pie.stockOnHand).toEqual({ qty: 7.5, unit: 'KG', source: 'LEDGER' })
    expect(pie.supplier).toEqual({ id: 'sup1', name: 'BIDFOOD' })
  })
})
