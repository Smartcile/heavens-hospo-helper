import { mockStaffWithPermissionRows } from '@/test-helpers/access'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { NextRequest } from 'next/server'
import { POST } from '@/app/api/admin/swiftpos/menu-links/create-recipe/route'
import { allPermissionKeys } from '@/lib/permissions/registry'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  checkRecipeLineUnits: vi.fn(),
  resolveYieldUnit: vi.fn(),
  prisma: {
    staff: { findUnique: vi.fn() },
    staffPermission: { findUnique: vi.fn() },
    menuItem: { findMany: vi.fn(), create: vi.fn() },
    menuItemServe: { create: vi.fn() },
    recipe: { findMany: vi.fn(), create: vi.fn() },
    unitOfMeasure: { findMany: vi.fn() },
    $transaction: vi.fn(),
  },
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/recipe-line-kinds.server', () => ({
  checkRecipeLineUnits: mocks.checkRecipeLineUnits,
}))
vi.mock('@/lib/uom-builtins.server', () => ({
  resolveYieldUnit: mocks.resolveYieldUnit,
}))

function session(role: 'ADMIN' | 'MANAGER' | 'STAFF', homeVenueId: string, availableVenueIds: string[]) {
  return {
    user: { id: 'staff-1', role, venueId: homeVenueId, availableVenueIds },
  }
}

function request(opts?: { body?: unknown; cookies?: Record<string, string> }): NextRequest {
  return {
    nextUrl: new URL('http://localhost/api/admin/swiftpos/menu-links/create-recipe'),
    cookies: {
      get: (name: string) =>
        opts?.cookies?.[name] ? { value: opts.cookies[name] } : undefined,
    },
    json: async () => opts?.body ?? null,
  } as unknown as NextRequest
}

const BASE_BODY = {
  venueId: 'A',
  swiftPosId: 'TAP ASAHI',
  name: 'Asahi',
  price: 12,
  yieldQty: 1,
  yieldUnitId: 'uom-each',
  prepTime: 5,
  instructions: 'Pour cold',
  shortDescription: 'Cold beer',
  lineItems: [
    { qty: 1, uomId: 'uom-each', inventoryItemId: 'inv-1' },
  ],
}

const LIVE_UOMS = [
  { id: 'uom-each', name: 'EACH', baseUnit: 'ea', conversionRatio: 1, kind: 'COUNT' },
]

function grantKeys(...keys: string[]) {
  mocks.prisma.staff.findUnique.mockResolvedValue(mockStaffWithPermissionRows(keys.map((permissionKey) => ({ permissionKey }))))
}

let idCounter = 0
function nextId(prefix: string): string {
  idCounter += 1
  return `${prefix}-${idCounter}`
}

beforeEach(() => {
  vi.clearAllMocks()
  idCounter = 0
  mocks.prisma.staff.findUnique.mockResolvedValue(mockStaffWithPermissionRows(allPermissionKeys().map((permissionKey) => ({ permissionKey }))))
  mocks.checkRecipeLineUnits.mockResolvedValue(null)
  mocks.resolveYieldUnit.mockResolvedValue({ id: 'uom-each-fallback' })
  mocks.prisma.menuItem.findMany.mockResolvedValue([])
  mocks.prisma.recipe.findMany.mockResolvedValue([])
  mocks.prisma.unitOfMeasure.findMany.mockResolvedValue(LIVE_UOMS)
  mocks.prisma.recipe.create.mockImplementation(async () => ({ id: nextId('recipe') }))
  mocks.prisma.menuItem.create.mockImplementation(async () => ({ id: nextId('menu-item') }))
  mocks.prisma.menuItemServe.create.mockImplementation(async () => ({ id: nextId('serve') }))
  mocks.prisma.$transaction.mockImplementation(
    async (fn: (tx: typeof mocks.prisma) => unknown) => fn(mocks.prisma),
  )
})

describe('POST /api/admin/swiftpos/menu-links/create-recipe auth + guards', () => {
  it('returns 401 without a session', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    const res = await POST(request({ body: BASE_BODY }))
    expect(res.status).toBe(401)
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('returns 403 when each required grant is missing', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A']))

    grantKeys('ops.recipes.create', 'ops.menus.edit')
    expect((await POST(request({ body: BASE_BODY }))).status).toBe(403)

    grantKeys('ops.menus.create', 'ops.menus.edit')
    expect((await POST(request({ body: BASE_BODY }))).status).toBe(403)

    grantKeys('ops.menus.create', 'ops.recipes.create')
    expect((await POST(request({ body: BASE_BODY }))).status).toBe(403)

    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
    expect(mocks.prisma.recipe.create).not.toHaveBeenCalled()
    expect(mocks.prisma.menuItem.create).not.toHaveBeenCalled()
  })

  it('returns 403 when the caller lacks the required grants', async () => {
    mocks.getServerSession.mockResolvedValue(session('STAFF', 'A', ['A']))
    grantKeys()
    const res = await POST(request({ body: BASE_BODY }))
    expect(res.status).toBe(403)
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })
})

describe('POST /api/admin/swiftpos/menu-links/create-recipe venue scoping', () => {
  it('refuses an admin venue that is not accessible', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
    const res = await POST(request({ body: { ...BASE_BODY, venueId: 'C' } }))
    expect(res.status).toBe(403)
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('refuses a single-venue manager writing another venue', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'B', ['B']))
    const res = await POST(
      request({
        cookies: { 'admin-active-venue': 'B' },
        body: { ...BASE_BODY, venueId: 'A' },
      }),
    )
    expect(res.status).toBe(403)
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('uses the manager active venue when the body omits venueId', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A', 'B']))
    const { venueId: _ignored, ...body } = BASE_BODY
    const res = await POST(
      request({
        cookies: { 'admin-active-venue': 'B' },
        body,
      }),
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.menuItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'B', deletedAt: null } }),
    )
    expect(mocks.prisma.recipe.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ venueId: 'B' }),
      }),
    )
    expect(mocks.prisma.menuItem.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ venueId: 'B' }),
      }),
    )
  })

  it('returns 400 SELECT A VENUE for an admin on ALL VENUES without a venueId', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
    const { venueId: _ignored, ...body } = BASE_BODY
    const res = await POST(
      request({
        cookies: { 'admin-active-venue': 'all' },
        body,
      }),
    )
    const responseBody = await res.json()
    expect(res.status).toBe(400)
    expect(responseBody.code).toBe('VENUE_REQUIRED')
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })
})

describe('POST /api/admin/swiftpos/menu-links/create-recipe validation', () => {
  beforeEach(() => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A']))
  })

  it('returns 422 on malformed bodies and missing fields', async () => {
    expect((await POST(request({ body: null }))).status).toBe(422)
    expect((await POST(request({ body: [] }))).status).toBe(422)
    expect((await POST(request({ body: { ...BASE_BODY, swiftPosId: '  ' } }))).status).toBe(422)
    expect((await POST(request({ body: { ...BASE_BODY, name: '  ' } }))).status).toBe(422)
    expect((await POST(request({ body: { ...BASE_BODY, yieldQty: 0 } }))).status).toBe(422)
    expect((await POST(request({ body: { ...BASE_BODY, price: 'abc' } }))).status).toBe(422)
    expect((await POST(request({ body: { ...BASE_BODY, price: -2 } }))).status).toBe(422)
    expect((await POST(request({ body: { ...BASE_BODY, prepTime: 'abc' } }))).status).toBe(422)
    expect((await POST(request({ body: { ...BASE_BODY, lineItems: 'nope' } }))).status).toBe(422)
    expect(
      (
        await POST(
          request({
            body: {
              ...BASE_BODY,
              lineItems: [{ qty: 0, uomId: '', inventoryItemId: null }],
            },
          }),
        )
      ).status,
    ).toBe(422)
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('returns 422 with the unit-mismatch message from checkRecipeLineUnits', async () => {
    mocks.checkRecipeLineUnits.mockResolvedValue('UNIT MISMATCH — TEST')
    const res = await POST(request({ body: BASE_BODY }))
    expect(res.status).toBe(422)
    expect((await res.json()).error).toBe('UNIT MISMATCH — TEST')
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('returns 422 for an unknown yield unit without writing', async () => {
    const res = await POST(
      request({ body: { ...BASE_BODY, yieldUnitId: 'uom-nope' } }),
    )
    expect(res.status).toBe(422)
    expect((await res.json()).error).toBe('INVALID YIELD UNIT')
    expect(mocks.prisma.recipe.create).not.toHaveBeenCalled()
    expect(mocks.prisma.menuItem.create).not.toHaveBeenCalled()
  })
})

describe('POST /api/admin/swiftpos/menu-links/create-recipe creates records', () => {
  it('creates the recipe (with lines), the linked menu item and MADE serve in one transaction', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A']))
    const res = await POST(
      request({
        body: {
          ...BASE_BODY,
          name: '  tap   asahi ',
          description: 'Draft pour',
          dietaryInfo: 'GLUTEN',
          lineItems: [
            { qty: 2, uomId: 'uom-each', inventoryItemId: 'inv-1' },
            { qty: 1, uomId: 'uom-each', childRecipeId: 'rec-9' },
          ],
        },
      }),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toEqual({
      ok: true,
      recipeId: 'recipe-1',
      menuItemId: 'menu-item-2',
      serveId: 'serve-3',
    })
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.menuItem.findMany).toHaveBeenCalledWith({
      where: { venueId: 'A', deletedAt: null },
      select: { id: true, name: true, swiftPosId: true },
    })
    expect(mocks.prisma.recipe.findMany).toHaveBeenCalledWith({
      where: { venueId: 'A', deletedAt: null },
      select: { id: true, name: true },
    })
    expect(mocks.checkRecipeLineUnits).toHaveBeenCalledWith(BaseExpectLines())
    expect(mocks.resolveYieldUnit).not.toHaveBeenCalled()
    expect(mocks.prisma.recipe.create).toHaveBeenCalledWith({
      data: {
        venueId: 'A',
        name: 'TAP ASAHI',
        yieldQty: 1,
        yieldUnitId: 'uom-each',
        instructions: 'Pour cold',
        prepTime: 5,
        isActive: true,
        lineItems: {
          create: [
            {
              qty: 2,
              uomId: 'uom-each',
              inventoryItemId: 'inv-1',
              childRecipeId: null,
              ingredientReferenceId: null,
              sortOrder: 0,
            },
            {
              qty: 1,
              uomId: 'uom-each',
              inventoryItemId: null,
              childRecipeId: 'rec-9',
              ingredientReferenceId: null,
              sortOrder: 1,
            },
          ],
        },
      },
      select: { id: true },
    })
    expect(mocks.prisma.menuItem.create).toHaveBeenCalledWith({
      data: {
        venueId: 'A',
        name: 'TAP ASAHI',
        price: 12,
        recipeId: 'recipe-1',
        swiftPosId: 'TAP ASAHI',
        wooProductId: null,
        isActive: true,
        description: 'Draft pour',
        shortDescription: 'Cold beer',
        dietaryInfo: 'GLUTEN',
      },
      select: { id: true },
    })
    expect(mocks.prisma.menuItemServe.create).toHaveBeenCalledWith({
      data: {
        menuItemId: 'menu-item-2',
        venueId: 'A',
        label: null,
        method: 'MADE',
        recipeId: 'recipe-1',
        inventoryItemId: null,
        qty: 1,
        uomId: null,
        sortOrder: 0,
      },
      select: { id: true },
    })
  })

  it('falls back to the EACH yield unit when yieldUnitId is blank', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A']))
    const { yieldUnitId: _ignored, ...body } = BASE_BODY
    const res = await POST(request({ body }))

    expect(res.status).toBe(200)
    expect(mocks.resolveYieldUnit).toHaveBeenCalledWith(mocks.prisma, 'A')
    expect(mocks.prisma.recipe.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ yieldUnitId: 'uom-each-fallback' }),
      }),
    )
  })
})

function BaseExpectLines() {
  return [
    { qty: 2, uomId: 'uom-each', inventoryItemId: 'inv-1', childRecipeId: null, ingredientReferenceId: null },
    { qty: 1, uomId: 'uom-each', inventoryItemId: null, childRecipeId: 'rec-9', ingredientReferenceId: null },
  ]
}

describe('POST /api/admin/swiftpos/menu-links/create-recipe conflicts (zero writes)', () => {
  beforeEach(() => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A']))
  })

  it('409s CODE_TAKEN with the holder message and zero writes', async () => {
    mocks.prisma.menuItem.findMany.mockResolvedValue([
      { id: 'm1', name: 'EXISTING ASAHI', swiftPosId: 'tap asahi' },
    ])
    const res = await POST(request({ body: BASE_BODY }))
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe(
      'EXISTING ASAHI IS ALREADY LINKED TO SWIFTPOS CODE TAP ASAHI',
    )
    expect(mocks.prisma.recipe.create).not.toHaveBeenCalled()
    expect(mocks.prisma.menuItem.create).not.toHaveBeenCalled()
    expect(mocks.prisma.menuItemServe.create).not.toHaveBeenCalled()
  })

  it('409s duplicate menu-item and recipe names with zero writes', async () => {
    mocks.prisma.menuItem.findMany.mockResolvedValue([
      { id: 'm1', name: '  asahi  ', swiftPosId: null },
    ])
    const menuRes = await POST(request({ body: BASE_BODY }))
    expect(menuRes.status).toBe(409)
    expect((await menuRes.json()).error).toBe(
      'A LOCAL PRODUCT WITH THIS NAME ALREADY EXISTS — LINK IT INSTEAD',
    )
    expect(mocks.prisma.recipe.create).not.toHaveBeenCalled()
    expect(mocks.prisma.menuItem.create).not.toHaveBeenCalled()
    expect(mocks.prisma.menuItemServe.create).not.toHaveBeenCalled()

    mocks.prisma.menuItem.findMany.mockResolvedValue([])
    mocks.prisma.recipe.findMany.mockResolvedValue([{ id: 'r1', name: ' asahi ' }])
    const recipeRes = await POST(request({ body: BASE_BODY }))
    expect(recipeRes.status).toBe(409)
    expect((await recipeRes.json()).error).toBe(
      'A RECIPE WITH THIS NAME ALREADY EXISTS',
    )
    expect(mocks.prisma.recipe.create).not.toHaveBeenCalled()
    expect(mocks.prisma.menuItem.create).not.toHaveBeenCalled()
    expect(mocks.prisma.menuItemServe.create).not.toHaveBeenCalled()
  })
})
