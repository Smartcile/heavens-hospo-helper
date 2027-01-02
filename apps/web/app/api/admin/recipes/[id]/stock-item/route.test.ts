import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { prisma, tx, getServerSession, guardAccess, staffHasPermission, ensureMadePrepCategory, findInventoryBlockers } =
  vi.hoisted(() => {
    const tx = {
      inventoryItem: { findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
      recipe: { update: vi.fn() },
      inventoryCategory: { findFirst: vi.fn(), create: vi.fn() },
    }
    return {
      tx,
      prisma: {
        recipe: { findFirst: vi.fn(), update: vi.fn() },
        inventoryItem: { findUnique: vi.fn() },
        inventoryCategory: { findFirst: vi.fn() },
        $transaction: vi.fn(),
      },
      getServerSession: vi.fn(),
      guardAccess: vi.fn(),
      staffHasPermission: vi.fn(),
      ensureMadePrepCategory: vi.fn(),
      findInventoryBlockers: vi.fn(),
    }
  })

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess, staffHasPermission }))
vi.mock('@/lib/inventory-category-defaults.server', () => ({ ensureMadePrepCategory }))
vi.mock('@/lib/inventory-usage.server', () => ({ findInventoryBlockers }))

import { DELETE, POST } from './route'

const params = { params: { id: 'r1' } }

function postReq(body: unknown, cookie?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (cookie) headers.cookie = cookie
  return new NextRequest('http://localhost/api/admin/recipes/r1/stock-item', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })
}

function deleteReq(url = 'http://localhost/api/admin/recipes/r1/stock-item', cookie?: string) {
  const headers: Record<string, string> = {}
  if (cookie) headers.cookie = cookie
  return new NextRequest(url, { method: 'DELETE', headers })
}

function recipeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'r1',
    venueId: 'v1',
    name: 'AIOLI',
    yieldQty: 1,
    yieldUnitId: 'u-each',
    stockItemId: null,
    yieldUnit: { id: 'u-each', name: 'EACH', baseUnit: 'ea', kind: 'COUNT', conversionRatio: 1 },
    stockItem: null,
    ...overrides,
  }
}

const SESSION = { user: { id: 'st1', role: 'ADMIN', venueId: 'v1' } }

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(SESSION)
  guardAccess.mockResolvedValue(null)
  staffHasPermission.mockResolvedValue(true)
  ensureMadePrepCategory.mockResolvedValue({ id: 'cat-made', name: 'MADE / PREP' })
  findInventoryBlockers.mockResolvedValue([])
  prisma.recipe.findFirst.mockResolvedValue(recipeRow())
  prisma.recipe.update.mockImplementation(async ({ where }: { where: { id: string } }) => ({ id: where.id }))
  prisma.inventoryCategory.findFirst.mockResolvedValue({ id: 'cat-made' })
  prisma.inventoryItem.findUnique.mockResolvedValue({
    id: 'i-new',
    name: 'AIOLI',
    unit: 'EA',
    totalQty: 2,
    costPrice: 3.5,
    category: { id: 'cat-made', name: 'MADE / PREP', tab: 'FOOD' },
    stockBalance: null,
  })
  prisma.$transaction.mockImplementation(async (cb: (client: typeof tx) => unknown) => cb(tx))
  tx.inventoryItem.findMany.mockResolvedValue([])
  tx.inventoryItem.create.mockImplementation(async () => ({ id: 'i-new' }))
  tx.inventoryItem.update.mockImplementation(async ({ where }: { where: { id: string } }) => ({ id: where.id }))
  tx.recipe.update.mockImplementation(async ({ where }: { where: { id: string } }) => ({ id: where.id }))
})

describe('POST /api/admin/recipes/[id]/stock-item', () => {
  it('creates a backing item in the default MADE / PREP category and links the recipe', async () => {
    const res = await POST(postReq({ totalQty: 2, costPrice: 3.5 }), params)

    expect(res.status).toBe(201)
    expect(guardAccess).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'ops.recipes.edit',
    )
    expect(prisma.recipe.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'r1', deletedAt: null } }),
    )
    expect(ensureMadePrepCategory).toHaveBeenCalledWith(tx)
    expect(tx.inventoryItem.create).toHaveBeenCalledWith({
      data: {
        venueId: 'v1',
        name: 'AIOLI',
        categoryId: 'cat-made',
        unit: 'EA',
        countingUnitId: 'u-each',
        totalQty: 2,
        costPrice: 3.5,
      },
      select: { id: true },
    })
    expect(tx.recipe.update).toHaveBeenCalledWith({
      where: { id: 'r1' },
      data: { stockItemId: 'i-new' },
    })
    const body = await res.json()
    expect(body).toMatchObject({ recipeId: 'r1', created: true, stockItem: { id: 'i-new' } })
  })

  it('uses an explicit venue/built-in category when supplied', async () => {
    prisma.inventoryCategory.findFirst.mockResolvedValue({ id: 'cat-venue' })

    const res = await POST(postReq({ categoryId: 'cat-venue', totalQty: 0 }), params)

    expect(res.status).toBe(201)
    expect(prisma.inventoryCategory.findFirst).toHaveBeenCalledWith({
      where: {
        id: 'cat-venue',
        deletedAt: null,
        OR: [{ venueId: 'v1' }, { venueId: null, isBuiltIn: true }],
      },
      select: { id: true },
    })
    expect(ensureMadePrepCategory).not.toHaveBeenCalled()
    expect(tx.inventoryItem.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ categoryId: 'cat-venue', costPrice: null }),
      select: { id: true },
    })
  })

  it('rejects an unknown category with 400 and writes nothing', async () => {
    prisma.inventoryCategory.findFirst.mockResolvedValue(null)

    const res = await POST(postReq({ categoryId: 'nope' }), params)

    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('CATEGORY NOT FOUND')
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('rejects an already-stocked recipe with 409', async () => {
    prisma.recipe.findFirst.mockResolvedValue(
      recipeRow({ stockItemId: 'i-live', stockItem: { id: 'i-live', deletedAt: null } }),
    )

    const res = await POST(postReq({ totalQty: 1 }), params)

    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe('THIS RECIPE IS ALREADY STOCKED')
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('revives a soft-deleted backing item still linked to the recipe (@unique lifecycle)', async () => {
    prisma.recipe.findFirst.mockResolvedValue(
      recipeRow({
        stockItemId: 'i-dead',
        stockItem: { id: 'i-dead', deletedAt: new Date('2026-12-01T00:00:00Z') },
      }),
    )

    const res = await POST(postReq({ totalQty: 4, costPrice: 1 }), params)

    expect(res.status).toBe(200)
    expect(tx.inventoryItem.update).toHaveBeenCalledWith({
      where: { id: 'i-dead' },
      data: {
        name: 'AIOLI',
        unit: 'EA',
        countingUnitId: 'u-each',
        totalQty: 4,
        costPrice: 1,
        categoryId: 'cat-made',
        deletedAt: null,
      },
    })
    expect(tx.inventoryItem.create).not.toHaveBeenCalled()
    expect((await res.json()).created).toBe(false)
  })

  it('reuses an unlinked same-name live item instead of creating a duplicate', async () => {
    tx.inventoryItem.findMany.mockResolvedValue([
      {
        id: 'i-existing',
        name: 'AIOLI',
        unit: 'EA',
        deletedAt: null,
        countingUnitId: 'u-each',
        countingUnit: { kind: 'COUNT' },
        recipeStock: null,
      },
    ])

    const res = await POST(postReq({ totalQty: 2 }), params)

    expect(res.status).toBe(200)
    expect(tx.inventoryItem.create).not.toHaveBeenCalled()
    expect(tx.recipe.update).toHaveBeenCalledWith({
      where: { id: 'r1' },
      data: { stockItemId: 'i-existing' },
    })
  })

  it('clears a stale soft-deleted recipe link before re-linking its item (@unique)', async () => {
    tx.inventoryItem.findMany.mockResolvedValue([
      {
        id: 'i-existing',
        name: 'AIOLI',
        unit: 'EACH',
        deletedAt: null,
        countingUnitId: null,
        countingUnit: null,
        recipeStock: { id: 'r-old', deletedAt: new Date('2026-11-01T00:00:00Z') },
      },
    ])

    const res = await POST(postReq({ totalQty: 2 }), params)

    expect(res.status).toBe(200)
    expect(tx.recipe.update).toHaveBeenNthCalledWith(1, {
      where: { id: 'r-old' },
      data: { stockItemId: null },
    })
    expect(tx.recipe.update).toHaveBeenNthCalledWith(2, {
      where: { id: 'r1' },
      data: { stockItemId: 'i-existing' },
    })
  })

  it('revives a soft-deleted same-name item and clears its stale recipe link', async () => {
    tx.inventoryItem.findMany.mockResolvedValue([
      {
        id: 'i-dead',
        name: 'AIOLI',
        unit: 'EA',
        deletedAt: new Date('2026-11-01T00:00:00Z'),
        countingUnitId: null,
        countingUnit: null,
        recipeStock: { id: 'r-old', deletedAt: new Date('2026-11-02T00:00:00Z') },
      },
    ])

    const res = await POST(postReq({ totalQty: 3, costPrice: 2 }), params)

    expect(res.status).toBe(200)
    expect(tx.recipe.update).toHaveBeenNthCalledWith(1, {
      where: { id: 'r-old' },
      data: { stockItemId: null },
    })
    expect(tx.inventoryItem.update).toHaveBeenCalledWith({
      where: { id: 'i-dead' },
      data: {
        name: 'AIOLI',
        unit: 'EA',
        countingUnitId: 'u-each',
        totalQty: 3,
        costPrice: 2,
        categoryId: 'cat-made',
        deletedAt: null,
      },
    })
    expect(tx.recipe.update).toHaveBeenNthCalledWith(2, {
      where: { id: 'r1' },
      data: { stockItemId: 'i-dead' },
    })
  })

  it('refuses to reuse a same-name item counted in a non-COUNT unit', async () => {
    tx.inventoryItem.findMany.mockResolvedValue([
      {
        id: 'i-weird',
        name: 'AIOLI',
        unit: 'KILOGRAM',
        deletedAt: null,
        countingUnitId: 'u-kg',
        countingUnit: { kind: 'MASS' },
        recipeStock: null,
      },
    ])

    const res = await POST(postReq({ totalQty: 1 }), params)

    expect(res.status).toBe(409)
    expect((await res.json()).error).toContain('IS NOT COUNTED IN EACH')
    expect(tx.recipe.update).not.toHaveBeenCalled()
  })

  it('refuses to reuse a legacy non-COUNT same-name item (no counting UOM, unit KILOGRAM)', async () => {
    tx.inventoryItem.findMany.mockResolvedValue([
      {
        id: 'i-kg',
        name: 'AIOLI',
        unit: 'KILOGRAM',
        deletedAt: null,
        countingUnitId: null,
        countingUnit: null,
        recipeStock: null,
      },
    ])

    const res = await POST(postReq({ totalQty: 1 }), params)

    expect(res.status).toBe(409)
    expect((await res.json()).error).toContain('IS NOT COUNTED IN EACH')
    expect(tx.inventoryItem.create).not.toHaveBeenCalled()
    expect(tx.recipe.update).not.toHaveBeenCalled()
  })

  it('skips a same-name item still backing another LIVE recipe and creates a new one', async () => {
    tx.inventoryItem.findMany.mockResolvedValue([
      {
        id: 'i-other',
        name: 'AIOLI',
        unit: 'EA',
        deletedAt: null,
        countingUnitId: null,
        countingUnit: null,
        recipeStock: { id: 'r-other', deletedAt: null },
      },
    ])

    const res = await POST(postReq({ totalQty: 1 }), params)

    expect(res.status).toBe(201)
    expect(tx.inventoryItem.create).toHaveBeenCalled()
    expect(tx.recipe.update).toHaveBeenCalledWith({
      where: { id: 'r1' },
      data: { stockItemId: 'i-new' },
    })
  })

  it('rejects non-COUNT yield units in v1 with 400', async () => {
    prisma.recipe.findFirst.mockResolvedValue(
      recipeRow({
        yieldUnit: { id: 'u-kg', name: 'KILOGRAM', baseUnit: 'g', kind: 'MASS', conversionRatio: 1000 },
      }),
    )

    const res = await POST(postReq({ totalQty: 1 }), params)

    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('ONLY COUNT (EA) YIELD UNITS CAN BE STOCKED IN V1')
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('validates opening quantity and cost price', async () => {
    for (const bad of [-1, 1.5, 'abc']) {
      const res = await POST(postReq({ totalQty: bad }), params)
      expect(res.status, String(bad)).toBe(400)
      expect((await res.json()).error).toBe('OPENING QUANTITY MUST BE A WHOLE NUMBER ZERO OR MORE')
    }
    expect(prisma.$transaction).not.toHaveBeenCalled()

    const badCost = await POST(postReq({ totalQty: 0, costPrice: -2 }), params)
    expect(badCost.status).toBe(400)
    expect((await badCost.json()).error).toBe('COST PRICE MUST BE A FINITE NUMBER ZERO OR MORE')
  })

  it('requires session, grant, recipe venue and both permissions', async () => {
    getServerSession.mockResolvedValueOnce(null)
    expect((await POST(postReq({}), params)).status).toBe(401)

    guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await POST(postReq({}), params)).status).toBe(403)

    prisma.recipe.findFirst.mockResolvedValueOnce(null)
    expect((await POST(postReq({}), params)).status).toBe(404)

    const res = await POST(postReq({ venueId: 'v2' }), params)
    expect(res.status).toBe(403)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('requires both ops.recipes.edit and ops.inventory.create for this venue', async () => {
    staffHasPermission.mockImplementation(async (_uid: string, _vid: string, key: string) => key !== 'ops.inventory.create')

    const res = await POST(postReq({ totalQty: 1 }), params)

    expect(res.status).toBe(403)
    expect(staffHasPermission).toHaveBeenCalledWith('st1', 'v1', 'ops.recipes.edit')
    expect(staffHasPermission).toHaveBeenCalledWith('st1', 'v1', 'ops.inventory.create')
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('refuses an ALL VENUES write without a venueId (VENUE_REQUIRED 400)', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'st1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })

    const res = await POST(postReq({}, 'admin-active-venue=all'), params)

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({
      error: 'SELECT A VENUE IN THE LEFT PANEL',
      code: 'VENUE_REQUIRED',
    })
    expect(prisma.recipe.findFirst).not.toHaveBeenCalled()
  })
})

describe('DELETE /api/admin/recipes/[id]/stock-item', () => {
  it('unlinks an unreferenced backing item', async () => {
    prisma.recipe.findFirst.mockResolvedValue(
      recipeRow({ stockItemId: 'i-live', stockItem: { id: 'i-live', deletedAt: null } }),
    )

    const res = await DELETE(deleteReq(), params)

    expect(res.status).toBe(200)
    expect(findInventoryBlockers).toHaveBeenCalledWith('i-live')
    expect(prisma.recipe.update).toHaveBeenCalledWith({
      where: { id: 'r1' },
      data: { stockItemId: null },
    })
  })

  it('blocks unlinking while the backing item is referenced elsewhere (ignores its own link)', async () => {
    prisma.recipe.findFirst.mockResolvedValue(
      recipeRow({ stockItemId: 'i-live', stockItem: { id: 'i-live', deletedAt: null } }),
    )
    findInventoryBlockers.mockResolvedValue([
      { kind: 'RECIPE_STOCK', count: 1, label: 'Backs a stocked recipe', href: '/admin/ops?tab=inventory&sub=recipes' },
      { kind: 'SERVE', count: 1, label: 'Used as a serve on a menu product', href: '/admin/ops?tab=inventory&sub=menu-items' },
    ])

    const res = await DELETE(deleteReq(), params)

    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.error).toBe('IN USE')
    expect(body.blockers).toEqual([
      { kind: 'SERVE', count: 1, label: 'Used as a serve on a menu product', href: '/admin/ops?tab=inventory&sub=menu-items' },
    ])
    expect(prisma.recipe.update).not.toHaveBeenCalled()
  })

  it('unlinks after a stocktake / history rows exist (historical blockers never block unstock)', async () => {
    prisma.recipe.findFirst.mockResolvedValue(
      recipeRow({ stockItemId: 'i-live', stockItem: { id: 'i-live', deletedAt: null } }),
    )
    findInventoryBlockers.mockResolvedValue([
      { kind: 'STOCKTAKE', count: 3, label: 'Counted in 3 stocktakes', href: '/admin/ops?tab=inventory&sub=stocktake' },
      { kind: 'PURCHASE_ORDER', count: 1, label: 'On a purchase order', href: '/admin/ops?tab=inventory&sub=purchasing' },
      { kind: 'INVOICE', count: 1, label: 'On a supplier invoice', href: '/admin/ops?tab=inventory&sub=invoices' },
      { kind: 'DELIVERY', count: 1, label: 'On a delivery record', href: '/admin/compliance?tab=deliveries' },
      { kind: 'PRICE_MOVEMENT', count: 2, label: 'Has 2 price history entries', href: '/admin/ops?tab=inventory&sub=invoices' },
      { kind: 'SUPPLIER_ALIAS', count: 1, label: 'Remembered as a supplier item name', href: '/admin/ops?tab=inventory&sub=suppliers' },
      { kind: 'COLLECTION_PICKUP', count: 1, label: 'On a collection pickup', href: '/admin/ops?tab=inventory' },
      { kind: 'TASK', count: 1, label: 'Linked to a task', href: '/admin/execution?tab=tasks' },
      { kind: 'RECIPE_STOCK', count: 1, label: 'Backs a stocked recipe', href: '/admin/ops?tab=inventory&sub=recipes' },
    ])

    const res = await DELETE(deleteReq(), params)

    expect(res.status).toBe(200)
    expect(prisma.recipe.update).toHaveBeenCalledWith({
      where: { id: 'r1' },
      data: { stockItemId: null },
    })
  })

  it('blocks unstock on a live ingredient reference (RECIPE / MENU_OPTION)', async () => {
    prisma.recipe.findFirst.mockResolvedValue(
      recipeRow({ stockItemId: 'i-live', stockItem: { id: 'i-live', deletedAt: null } }),
    )
    findInventoryBlockers.mockResolvedValue([
      { kind: 'RECIPE', count: 2, label: 'Used in 2 recipes', href: '/admin/ops?tab=inventory&sub=recipes' },
      { kind: 'STOCKTAKE', count: 1, label: 'Counted in a stocktake', href: '/admin/ops?tab=inventory&sub=stocktake' },
    ])

    const res = await DELETE(deleteReq(), params)

    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.error).toBe('IN USE')
    expect(body.blockers).toEqual([
      { kind: 'RECIPE', count: 2, label: 'Used in 2 recipes', href: '/admin/ops?tab=inventory&sub=recipes' },
    ])
    expect(prisma.recipe.update).not.toHaveBeenCalled()
  })

  it('returns 409 when the recipe is not stocked', async () => {
    const res = await DELETE(deleteReq(), params)
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe('THIS RECIPE IS NOT STOCKED')
  })

  it('requires the edit grant and recipe venue', async () => {
    staffHasPermission.mockResolvedValue(false)
    expect((await DELETE(deleteReq(), params)).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.recipes.edit')

    staffHasPermission.mockResolvedValue(true)
    prisma.recipe.findFirst.mockResolvedValue(
      recipeRow({ venueId: 'v2', stockItemId: 'i-live', stockItem: { id: 'i-live', deletedAt: null } }),
    )
    expect((await DELETE(deleteReq(), params)).status).toBe(403)

    prisma.recipe.findFirst.mockResolvedValue(
      recipeRow({ stockItemId: 'i-live', stockItem: { id: 'i-live', deletedAt: null } }),
    )
    expect((await DELETE(deleteReq('http://localhost/api/admin/recipes/r1/stock-item?venueId=v2'), params)).status).toBe(403)
    expect(prisma.recipe.update).not.toHaveBeenCalled()
  })
})
