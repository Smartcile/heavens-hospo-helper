import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: {
    menuItem: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn() },
    menuItemServe: { create: vi.fn() },
    menuItemInventoryItem: { findMany: vi.fn() },
    menuItemVenue: { findMany: vi.fn(), createMany: vi.fn(), upsert: vi.fn() },
    venue: { findMany: vi.fn(), findFirst: vi.fn() },
    venueShareEvent: { create: vi.fn() },
    recipe: { count: vi.fn() },
    foodSafetyMethod: { findMany: vi.fn() },
    foodSafetyRecord: { findMany: vi.fn() },
    $transaction: vi.fn(),
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/menu-lines.server', () => ({ optionGroupInclude: {} }))
vi.mock('@/lib/gift-cards-woo', () => ({ isGiftCardCategorized: () => false }))

import { GET, POST } from './route'

const req = (body: unknown = {}) =>
  ({
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body,
  }) as unknown as NextRequest

const SESSION = { user: { id: 'st1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2', 'v3'] } }

describe('/api/admin/menu-items POST', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getServerSession.mockResolvedValue(SESSION)
    guardAccess.mockResolvedValue(null)
    prisma.menuItem.findFirst.mockResolvedValue(null)
    prisma.menuItem.findMany.mockResolvedValue([])
    prisma.menuItemInventoryItem.findMany.mockResolvedValue([])
    prisma.menuItemVenue.findMany.mockResolvedValue([])
    prisma.menuItemVenue.upsert.mockResolvedValue({})
    prisma.venue.findMany.mockResolvedValue([])
    prisma.venue.findFirst.mockResolvedValue({
      id: 'v1',
      name: 'ONE',
      isActive: true,
      deletedAt: null,
      sharingEnabled: true,
      sharingScopes: null,
    })
    prisma.venueShareEvent.create.mockResolvedValue({})
    prisma.menuItem.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'm1', ...data }))
    prisma.menuItemServe.create.mockResolvedValue({ id: 'serve-1' })
    prisma.recipe.count.mockResolvedValue(1)
    prisma.foodSafetyMethod.findMany.mockResolvedValue([])
    prisma.foodSafetyRecord.findMany.mockResolvedValue([])
    prisma.$transaction.mockImplementation(
      async (fn: (tx: typeof prisma) => unknown) => fn(prisma),
    )
  })

  it('GET derives locked allergens from the attached recipe', async () => {
    prisma.menuItem.findMany.mockResolvedValue([
      {
        id: 'm1', name: 'FISH & CHIPS', venueId: 'v1', wooCategoryId: null, recipeId: 'r1',
        price: 18, recipe: {
          id: 'r1', name: 'BATTER',
          lineItems: [
            { inventoryItem: { id: 'i1', name: 'WHEAT FLOUR', allergyInfo: 'GLUTEN' }, childRecipe: null },
          ],
        },
      },
    ])
    prisma.venue.findMany.mockResolvedValue([{ id: 'v1', giftCardWooCategoryId: null }])

    const res = await GET(new NextRequest('http://localhost/api/admin/menu-items?venueId=v1'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body[0].recipeAllergens).toEqual([
      { allergen: 'GLUTEN', source: 'WHEAT FLOUR', inherited: true },
    ])
  })

  it('attaches local product equipment links for the BEO builder (#463)', async () => {
    prisma.menuItem.findMany.mockResolvedValue([
      { id: 'm1', name: 'ROAST LAMB', venueId: 'v1', wooCategoryId: null, recipeId: null, price: 40, recipe: null },
    ])
    prisma.venue.findMany.mockResolvedValue([{ id: 'v1', giftCardWooCategoryId: null }])
    prisma.menuItemInventoryItem.findMany.mockResolvedValue([
      {
        menuItemId: 'm1',
        inventoryItemId: 'i1',
        qty: 1,
        note: 'PER GUEST',
        qtyBasis: 'FIXED',
        inventoryItem: { name: 'SERVING BOARD', unit: 'EA' },
      },
    ])

    const res = await GET(new NextRequest('http://localhost/api/admin/menu-items?venueId=v1'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body[0].equipment).toEqual([
      {
        inventoryItemId: 'i1',
        name: 'SERVING BOARD',
        unit: 'EA',
        qty: 1,
        note: 'PER GUEST',
        qtyBasis: 'FIXED',
      },
    ])
    // One batched query, constrained to the venue's own products + stock.
    expect(prisma.menuItemInventoryItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          menuItemId: { in: ['m1'] },
          deletedAt: null,
          menuItem: { venueId: 'v1', deletedAt: null },
          inventoryItem: { venueId: 'v1', deletedAt: null },
        }),
      }),
    )
  })

  it('returns sharedToVenueIds for local items only (#351)', async () => {
    prisma.menuItem.findMany.mockResolvedValue([
      { id: 'm1', name: 'LOCAL', venueId: 'v1', wooCategoryId: null, recipeId: null, price: 10, recipe: null },
    ])
    prisma.menuItemVenue.findMany
      .mockResolvedValueOnce([
        { menuItemId: 'm1', venueId: 'v2' },
        { menuItemId: 'm1', venueId: 'v3' },
      ])
      .mockResolvedValueOnce([
        {
          id: 'mv1',
          priceOverride: null,
          menuItem: {
            id: 'm9',
            venueId: 'v2',
            name: 'SHARED DISH',
            recipe: null,
            wooCategoryId: null,
            optionGroups: [],
            venue: {
              id: 'v2',
              name: 'TWO',
              isActive: true,
              deletedAt: null,
              sharingEnabled: true,
              sharingScopes: null,
            },
          },
        },
      ])
    prisma.venue.findMany.mockResolvedValue([
      { id: 'v1', giftCardWooCategoryId: null },
      { id: 'v2', giftCardWooCategoryId: null },
    ])

    const res = await GET(new NextRequest('http://localhost/api/admin/menu-items?venueId=v1'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.find((row: { id: string }) => row.id === 'm1').sharedToVenueIds).toEqual(['v2', 'v3'])
    // A shared-INCOMING item must never advertise outgoing targets.
    expect(body.find((row: { id: string }) => row.id === 'm9')).not.toHaveProperty('sharedToVenueIds')
    // One batched query for every local item, revoked rows excluded.
    expect(prisma.menuItemVenue.findMany).toHaveBeenNthCalledWith(1, {
      where: { menuItemId: { in: ['m1'] }, venueId: { not: 'v1' }, deletedAt: null },
      select: { menuItemId: true, venueId: true },
    })
  })

  it('creates a menu item without a recipe', async () => {
    const res = await POST(req({ name: 'FISH & CHIPS', recipeId: null, price: 18 }))

    expect(res.status).toBe(201)
    expect(prisma.recipe.count).not.toHaveBeenCalled()
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prisma.menuItem.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          name: 'FISH & CHIPS',
          recipeId: null,
          price: 18,
          dietaryInfo: null,
        }),
      }),
    )
    expect(prisma.menuItem.create.mock.calls[0][0].data).not.toHaveProperty('swiftPosId')
  })

  it('normalises ledgerCategory on create and clears a blank value (#465)', async () => {
    const res = await POST(
      req({ name: 'BAIT PACK', recipeId: null, price: 12, ledgerCategory: '  bait   shop ' }),
    )
    expect(res.status).toBe(201)
    expect(prisma.menuItem.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ ledgerCategory: 'BAIT SHOP' }),
      }),
    )

    prisma.menuItem.create.mockClear()
    const blank = await POST(req({ name: 'BAIT PACK', recipeId: null, price: 12, ledgerCategory: '   ' }))
    expect(blank.status).toBe(201)
    expect(prisma.menuItem.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ ledgerCategory: null }),
      }),
    )
  })

  it('includes the source-owned ledgerCategory on shared items (#465)', async () => {
    prisma.menuItem.findMany.mockResolvedValue([])
    prisma.menuItemVenue.findMany.mockResolvedValue([
      {
        id: 'mv1',
        priceOverride: null,
        menuItem: {
          id: 'm2',
          venueId: 'v2',
          name: 'SHARED DISH',
          recipe: null,
          wooCategoryId: null,
          ledgerCategory: 'RETAIL',
          optionGroups: [],
          venue: {
            id: 'v2',
            name: 'TWO',
            isActive: true,
            deletedAt: null,
            sharingEnabled: true,
            sharingScopes: null,
          },
        },
      },
    ])
    prisma.venue.findMany.mockResolvedValue([
      { id: 'v1', giftCardWooCategoryId: null },
      { id: 'v2', giftCardWooCategoryId: null },
    ])

    const res = await GET(new NextRequest('http://localhost/api/admin/menu-items?venueId=v1'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.find((row: { id: string }) => row.id === 'm2').ledgerCategory).toBe('RETAIL')
  })

  it('writes swiftPosId and links it in the same transaction when provided (#420)', async () => {
    const res = await POST(
      req({ name: 'Heineken', price: 12, swiftPosId: '  BTL HEINEKEN  ' }),
    )
    const body = await res.json()

    expect(res.status).toBe(201)
    expect(body.swiftPosId).toBe('BTL HEINEKEN')
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(prisma.menuItem.findMany).toHaveBeenCalledWith({
      where: { venueId: 'v1', deletedAt: null },
      select: { id: true, name: true, swiftPosId: true },
    })
    expect(prisma.menuItem.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          name: 'HEINEKEN',
          swiftPosId: 'BTL HEINEKEN',
          recipeId: null,
          price: 12,
        }),
      }),
    )
    expect(prisma.menuItemServe.create).not.toHaveBeenCalled()
  })

  it('creates a MADE serve in the same transaction when swiftPosId and recipeId are supplied (#667)', async () => {
    const res = await POST(
      req({
        name: 'Heineken',
        price: 12,
        swiftPosId: 'BTL HEINEKEN',
        recipeId: 'r1',
      }),
    )

    expect(res.status).toBe(201)
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(prisma.recipe.count).toHaveBeenCalledWith({
      where: { id: 'r1', venueId: 'v1', deletedAt: null },
    })
    expect(prisma.menuItemServe.create).toHaveBeenCalledWith({
      data: {
        menuItemId: 'm1',
        venueId: 'v1',
        label: null,
        method: 'MADE',
        recipeId: 'r1',
        inventoryItemId: null,
        qty: 1,
        uomId: null,
        sortOrder: 0,
      },
    })
  })

  it('does not create a serve for a generic recipe product without swiftPosId (#667)', async () => {
    const res = await POST(req({ name: 'FISH & CHIPS', recipeId: 'r1', price: 18 }))

    expect(res.status).toBe(201)
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prisma.menuItemServe.create).not.toHaveBeenCalled()
  })

  it('treats a blank swiftPosId as absent (no link requirement, no column)', async () => {
    const res = await POST(req({ name: 'Heineken', price: 12, swiftPosId: '   ' }))

    expect(res.status).toBe(201)
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prisma.menuItem.create.mock.calls[0][0].data).not.toHaveProperty('swiftPosId')
  })

  it('requires ops.menus.edit to create with a swiftPosId (#420)', async () => {
    guardAccess.mockImplementation(async (_session: unknown, _req: unknown, key: string) =>
      key === 'ops.menus.edit'
        ? NextResponse.json({ error: 'Forbidden' }, { status: 403 })
        : null,
    )

    const res = await POST(req({ name: 'Heineken', price: 12, swiftPosId: 'BTL HEINEKEN' }))

    expect(res.status).toBe(403)
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prisma.menuItem.create).not.toHaveBeenCalled()
  })

  it('409s with zero writes when another local product holds the SwiftPOS code (#420)', async () => {
    prisma.menuItem.findMany.mockResolvedValue([
      { id: 'm9', name: 'OTHER HEINEKEN', swiftPosId: 'btl heineken' },
    ])

    const res = await POST(req({ name: 'Heineken', price: 12, swiftPosId: 'BTL HEINEKEN' }))
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(body).toEqual({
      error: 'OTHER HEINEKEN IS ALREADY LINKED TO SWIFTPOS CODE BTL HEINEKEN',
    })
    expect(prisma.menuItem.create).not.toHaveBeenCalled()
    expect(prisma.menuItemServe.create).not.toHaveBeenCalled()
  })

  it('409s with the link-it-instead hint when a local product has the same name (#420)', async () => {
    prisma.menuItem.findMany.mockResolvedValue([
      { id: 'm9', name: 'BTL  HEINEKEN', swiftPosId: null },
    ])

    const res = await POST(req({ name: 'Btl Heineken', price: 12, swiftPosId: 'BTL HEINEKEN' }))
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(body).toEqual({
      error: 'A LOCAL PRODUCT WITH THIS NAME ALREADY EXISTS — LINK IT INSTEAD',
    })
    expect(prisma.menuItem.create).not.toHaveBeenCalled()
  })

  it('rejects a recipe from another venue', async () => {
    prisma.recipe.count.mockResolvedValue(0)

    const res = await POST(req({ name: 'FISH & CHIPS', recipeId: 'other-recipe', price: 18 }))

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'RECIPE IS NOT IN THIS VENUE' })
    expect(prisma.menuItem.create).not.toHaveBeenCalled()
  })

  it('rejects a negative minQty instead of coercing it to null', async () => {
    const res = await POST(req({ name: 'CANAPE', price: 4, minQty: -5 }))

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'PRICING VALUES CANNOT BE NEGATIVE' })
    expect(prisma.menuItem.create).not.toHaveBeenCalled()
  })

  it('rejects a negative leadTimeDays instead of coercing it to null', async () => {
    const res = await POST(req({ name: 'CANAPE', price: 4, leadTimeDays: -1 }))

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'PRICING VALUES CANNOT BE NEGATIVE' })
    expect(prisma.menuItem.create).not.toHaveBeenCalled()
  })

  it('refuses an unknown target venue instead of writing shares (#319)', async () => {
    prisma.venue.findMany.mockResolvedValue([{ id: 'v2' }])

    const res = await POST(req({ name: 'CANAPE', price: 4, sharedVenueIds: ['v2', 'v3'] }))

    expect(res.status).toBe(422)
    expect(await res.json()).toEqual({ error: 'ONE OR MORE VENUES ARE UNKNOWN OR INACTIVE' })
    expect(prisma.menuItem.create).not.toHaveBeenCalled()
    expect(prisma.menuItemVenue.upsert).not.toHaveBeenCalled()
  })

  it('refuses a target the session cannot access (#319)', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })

    const res = await POST(req({ name: 'CANAPE', price: 4, sharedVenueIds: ['v2'] }))
    expect(res.status).toBe(403)
    expect(prisma.menuItem.create).not.toHaveBeenCalled()
  })

  it('fails closed when the source venue does not share products (#319)', async () => {
    prisma.venue.findFirst.mockResolvedValue({
      id: 'v1',
      name: 'ONE',
      isActive: true,
      deletedAt: null,
      sharingEnabled: false,
    })
    const res = await POST(req({ name: 'CANAPE', price: 4, sharedVenueIds: ['v2'] }))
    expect(res.status).toBe(422)
    expect(await res.json()).toEqual({
      error: 'VENUE SHARING IS DISABLED FOR ONE — ENABLE IT IN SETTINGS → SHARING',
    })
    expect(prisma.menuItem.create).not.toHaveBeenCalled()
  })

  it('grants each valid target with a soft-revivable upsert and audits it (#319)', async () => {
    prisma.venue.findMany.mockResolvedValue([{ id: 'v2' }])

    const res = await POST(req({ name: 'CANAPE', price: 4, sharedVenueIds: ['v2'] }))
    expect(res.status).toBe(201)
    expect(prisma.menuItemVenue.upsert).toHaveBeenCalledWith({
      where: { menuItemId_venueId: { menuItemId: 'm1', venueId: 'v2' } },
      update: { isActive: true, deletedAt: null },
      create: { menuItemId: 'm1', venueId: 'v2' },
    })
    expect(prisma.venueShareEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        sourceVenueId: 'v1',
        targetVenueId: 'v2',
        scope: 'PRODUCTS',
        action: 'GRANT',
        itemCount: 1,
      }),
    })
  })

  it('charges the receiving venue price override on the shared list (#320)', async () => {
    prisma.menuItemVenue.findMany.mockResolvedValue([
      {
        id: 'mv1',
        priceOverride: 15,
        menuItem: {
          id: 'm2',
          venueId: 'v2',
          name: 'SHARED DISH',
          recipeId: null,
          price: 12,
          wooProductId: null,
          wooCategoryId: null,
          imageUrl: null,
          shortDescription: null,
          description: null,
          dietaryInfo: null,
          swiftPosId: null,
          tastingNotes: null,
          vintage: null,
          howToServe: null,
          pricingMode: null,
          servesMin: null,
          servesMax: null,
          minQty: null,
          leadTimeDays: null,
          optionGroups: [],
          isActive: true,
          recipe: null,
          venue: {
            id: 'v2',
            name: 'TWO',
            isActive: true,
            deletedAt: null,
            sharingEnabled: true,
            sharingScopes: null,
          },
        },
      },
    ])
    prisma.venue.findMany.mockResolvedValue([
      { id: 'v1', giftCardWooCategoryId: null },
      { id: 'v2', giftCardWooCategoryId: null },
    ])

    const res = await GET(new NextRequest('http://localhost/api/admin/menu-items?venueId=v1'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body[0]).toMatchObject({ id: 'm2', price: 15, sourcePrice: 12, sharedPriceOverride: 15 })
  })

  it('hides a shared product whose source turned the PRODUCTS scope off (#319)', async () => {
    prisma.menuItemVenue.findMany.mockResolvedValue([
      {
        id: 'mv1',
        priceOverride: null,
        menuItem: {
          id: 'm2',
          venueId: 'v2',
          name: 'SHARED DISH',
          recipe: null,
          wooCategoryId: null,
          optionGroups: [],
          venue: {
            id: 'v2',
            name: 'TWO',
            isActive: true,
            deletedAt: null,
            sharingEnabled: true,
            sharingScopes: { products: false },
          },
        },
      },
    ])

    const res = await GET(new NextRequest('http://localhost/api/admin/menu-items?venueId=v1'))
    expect(await res.json()).toEqual([])
  })
})
