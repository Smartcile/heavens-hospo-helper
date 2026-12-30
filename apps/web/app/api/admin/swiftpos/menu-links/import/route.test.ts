import { mockStaffWithPermissionRows } from '@/test-helpers/access'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { NextRequest } from 'next/server'
import { POST } from '@/app/api/admin/swiftpos/menu-links/import/route'
import { MAX_BULK_LINKS } from '@/lib/swiftpos-link-planner'
import { BUILT_IN_INVENTORY_CATEGORY_NAMES } from '@/lib/inventory-category-defaults.server'
import { BUILT_IN_UOM_NAMES } from '@/lib/uom-builtins.server'
import { allPermissionKeys } from '@/lib/permissions/registry'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    staff: { findUnique: vi.fn() },
    staffPermission: { findUnique: vi.fn() },
    menuItem: { findMany: vi.fn(), create: vi.fn() },
    menuItemServe: { create: vi.fn() },
    recipe: { findMany: vi.fn(), create: vi.fn() },
    inventoryItem: { findMany: vi.fn(), create: vi.fn() },
    inventoryCategory: { findMany: vi.fn(), create: vi.fn() },
    unitOfMeasure: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn() },
    $transaction: vi.fn(),
  },
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))

function session(role: 'ADMIN' | 'MANAGER' | 'STAFF', homeVenueId: string, availableVenueIds: string[]) {
  return {
    user: { id: 'staff-1', role, venueId: homeVenueId, availableVenueIds },
  }
}

function request(
  opts?: { body?: unknown; cookies?: Record<string, string> },
): NextRequest {
  return {
    nextUrl: new URL('http://localhost/api/admin/swiftpos/menu-links/import'),
    cookies: {
      get: (name: string) =>
        opts?.cookies?.[name] ? { value: opts.cookies[name] } : undefined,
    },
    json: async () => opts?.body ?? null,
  } as unknown as NextRequest
}

const ROW_CATEGORIES = [
  { id: 'cat-beer', name: 'BEER', isActive: true },
  { id: 'cat-salad', name: 'SIDE SALAD', isActive: true },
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
  mocks.prisma.menuItem.findMany.mockResolvedValue([])
  mocks.prisma.recipe.findMany.mockResolvedValue([])
  mocks.prisma.inventoryItem.findMany.mockResolvedValue([])
  mocks.prisma.menuItem.create.mockImplementation(async () => ({ id: nextId('menu-item') }))
  mocks.prisma.menuItemServe.create.mockImplementation(async () => ({ id: nextId('serve') }))
  mocks.prisma.recipe.create.mockImplementation(async () => ({ id: nextId('recipe') }))
  mocks.prisma.inventoryItem.create.mockImplementation(async () => ({ id: nextId('inventory-item') }))
  mocks.prisma.inventoryCategory.create.mockResolvedValue({ id: 'new-category' })
  mocks.prisma.inventoryCategory.findMany.mockImplementation(
    async (args?: { where?: { OR?: unknown } }) => {
      if (args?.where?.OR) return ROW_CATEGORIES
      return BUILT_IN_INVENTORY_CATEGORY_NAMES.map((name) => ({ name }))
    },
  )
  mocks.prisma.unitOfMeasure.findMany.mockResolvedValue(
    BUILT_IN_UOM_NAMES.map((name) => ({ name })),
  )
  mocks.prisma.unitOfMeasure.findFirst.mockImplementation(
    async ({ where }: { where?: { venueId?: string | null } }) =>
      where?.venueId === null ? { id: 'uom-each' } : null,
  )
  mocks.prisma.unitOfMeasure.create.mockResolvedValue({ id: 'uom-created' })
  mocks.prisma.$transaction.mockImplementation(
    async (fn: (tx: typeof mocks.prisma) => unknown) => fn(mocks.prisma),
  )
})

describe('POST /api/admin/swiftpos/menu-links/import auth + guards', () => {
  it('returns 401 without a session', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    const res = await POST(
      request({
        body: {
          venueId: 'A',
          rows: [{ inventoryCode: 'X', target: 'RECIPE' }],
        },
      }),
    )
    expect(res.status).toBe(401)
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('returns 403 when the manager lacks ops.menus.create', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A']))
    grantKeys('ops.recipes.create', 'ops.inventory.create')
    const res = await POST(
      request({
        body: { venueId: 'A', rows: [{ inventoryCode: 'X', target: 'RECIPE' }] },
      }),
    )
    expect(res.status).toBe(403)
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('returns 403 when the manager lacks ops.recipes.create for a RECIPE row', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A']))
    grantKeys('ops.menus.create', 'ops.inventory.create')
    const res = await POST(
      request({
        body: { venueId: 'A', rows: [{ inventoryCode: 'X', target: 'RECIPE' }] },
      }),
    )
    expect(res.status).toBe(403)
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('returns 403 when the manager lacks ops.inventory.create for a STOCK row', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A']))
    grantKeys('ops.menus.create', 'ops.recipes.create')
    const res = await POST(
      request({
        body: {
          venueId: 'A',
          rows: [{ inventoryCode: 'X', target: 'STOCK', categoryId: 'cat-beer' }],
        },
      }),
    )
    expect(res.status).toBe(403)
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('requires ops.menus.edit for a RETAIL row (in addition to create grants)', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A']))
    grantKeys('ops.menus.create', 'ops.inventory.create')
    const res = await POST(
      request({
        body: {
          venueId: 'A',
          rows: [{ inventoryCode: 'BAIT', target: 'RETAIL', categoryId: 'cat-beer' }],
        },
      }),
    )
    expect(res.status).toBe(403)
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()

    grantKeys('ops.menus.create', 'ops.inventory.create', 'ops.menus.edit')
    const ok = await POST(
      request({
        body: {
          venueId: 'A',
          rows: [{ inventoryCode: 'BAIT', target: 'RETAIL', categoryId: 'cat-beer' }],
        },
      }),
    )
    expect(ok.status).toBe(200)
  })

  it('returns 403 when the caller lacks the required grants', async () => {
    mocks.getServerSession.mockResolvedValue(session('STAFF', 'A', ['A']))
    grantKeys()
    const res = await POST(
      request({
        body: { venueId: 'A', rows: [{ inventoryCode: 'X', target: 'RECIPE' }] },
      }),
    )
    expect(res.status).toBe(403)
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('requires only the target-specific create grant that the batch uses', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A']))
    grantKeys('ops.menus.create', 'ops.recipes.create')
    const recipeRes = await POST(
      request({
        body: { venueId: 'A', rows: [{ inventoryCode: 'X', target: 'RECIPE' }] },
      }),
    )
    expect(recipeRes.status).toBe(200)

    grantKeys('ops.menus.create', 'ops.inventory.create')
    const stockRes = await POST(
      request({
        body: {
          venueId: 'A',
          rows: [{ inventoryCode: 'Y', target: 'STOCK', categoryId: 'cat-beer' }],
        },
      }),
    )
    expect(stockRes.status).toBe(200)
  })
})

describe('POST /api/admin/swiftpos/menu-links/import venue scoping', () => {
  it('refuses an admin venue that is not accessible', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
    const res = await POST(
      request({
        body: { venueId: 'C', rows: [{ inventoryCode: 'X', target: 'RECIPE' }] },
      }),
    )
    expect(res.status).toBe(403)
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('refuses a single-venue manager writing another venue', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'B', ['B']))
    const res = await POST(
      request({
        cookies: { 'admin-active-venue': 'B' },
        body: { venueId: 'A', rows: [{ inventoryCode: 'X', target: 'RECIPE' }] },
      }),
    )
    expect(res.status).toBe(403)
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('uses the manager active venue when the body omits venueId', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A', 'B']))
    const res = await POST(
      request({
        cookies: { 'admin-active-venue': 'B' },
        body: { rows: [{ inventoryCode: 'X', target: 'RECIPE' }] },
      }),
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.menuItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'B', deletedAt: null } }),
    )
    expect(mocks.prisma.menuItem.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ venueId: 'B' }),
      }),
    )
  })

  it('returns 400 SELECT A VENUE for an admin on ALL VENUES without a venueId', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
    const res = await POST(
      request({
        cookies: { 'admin-active-venue': 'all' },
        body: { rows: [{ inventoryCode: 'X', target: 'RECIPE' }] },
      }),
    )
    const body = await res.json()
    expect(res.status).toBe(400)
    expect(body.code).toBe('VENUE_REQUIRED')
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })
})

describe('POST /api/admin/swiftpos/menu-links/import validation', () => {
  it('returns 422 on malformed bodies, empty rows and invalid rows', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A']))
    expect((await POST(request({ body: null }))).status).toBe(422)
    expect((await POST(request({ body: { venueId: 'A' } }))).status).toBe(422)
    expect((await POST(request({ body: { venueId: 'A', rows: 'nope' } }))).status).toBe(422)
    expect((await POST(request({ body: { venueId: 'A', rows: [] } }))).status).toBe(422)
    expect((await POST(request({ body: { venueId: 'A', rows: [null] } }))).status).toBe(422)
    expect(
      (
        await POST(
          request({
            body: { venueId: 'A', rows: [{ inventoryCode: '   ', target: 'RECIPE' }] },
          }),
        )
      ).status,
    ).toBe(422)
    expect(
      (
        await POST(
          request({
            body: { venueId: 'A', rows: [{ inventoryCode: 'X', target: 'DISH' }] },
          }),
        )
      ).status,
    ).toBe(422)
    expect(
      (
        await POST(
          request({
            body: { venueId: 'A', rows: [{ inventoryCode: 'X', target: 'STOCK' }] },
          }),
        )
      ).status,
    ).toBe(422)
    expect(
      (
        await POST(
          request({
            body: { venueId: 'A', rows: [{ inventoryCode: 'X', target: 'RETAIL' }] },
          }),
        )
      ).status,
    ).toBe(422)
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
    expect(mocks.prisma.menuItem.findMany).not.toHaveBeenCalled()
  })

  it('returns 422 over the bulk cap with the cap in the message', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A']))
    const rows = Array.from({ length: MAX_BULK_LINKS + 1 }, (_, i) => ({
      inventoryCode: `CODE ${i}`,
      target: 'RECIPE',
    }))
    const res = await POST(request({ body: { venueId: 'A', rows } }))
    const body = await res.json()
    expect(res.status).toBe(422)
    expect(body.error).toContain(String(MAX_BULK_LINKS))
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })
})

describe('POST /api/admin/swiftpos/menu-links/import creates records', () => {
  it('creates a Recipe (yield 1, EACH) plus a MenuItem and MADE serve for a RECIPE row', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A']))
    const res = await POST(
      request({
        body: {
          venueId: 'A',
          rows: [
            {
              inventoryCode: 'HEINEKEN',
              description: '  heineken  ',
              price: 12.5,
              category: 'BEER',
              active: true,
              discontinued: false,
              target: 'RECIPE',
            },
          ],
        },
      }),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toEqual({
      ok: true,
      created: { recipes: 1, inventoryItems: 0, menuItems: 1, serves: 1 },
      rows: [
        {
          inventoryCode: 'HEINEKEN',
          menuItemId: 'menu-item-2',
          recipeId: 'recipe-1',
          serveId: 'serve-3',
        },
      ],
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
    expect(mocks.prisma.inventoryItem.findMany).toHaveBeenCalledWith({
      where: { venueId: 'A', deletedAt: null },
      select: { id: true, name: true },
    })
    expect(mocks.prisma.recipe.create).toHaveBeenCalledWith({
      data: {
        venueId: 'A',
        name: 'HEINEKEN',
        yieldQty: 1,
        yieldUnitId: 'uom-each',
        instructions: null,
        prepTime: null,
        isActive: true,
      },
      select: { id: true },
    })
    expect(mocks.prisma.menuItem.create).toHaveBeenCalledWith({
      data: {
        venueId: 'A',
        name: 'HEINEKEN',
        price: 12.5,
        recipeId: 'recipe-1',
        swiftPosId: 'HEINEKEN',
        wooProductId: null,
        isActive: true,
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
    expect(mocks.prisma.inventoryItem.create).not.toHaveBeenCalled()
  })

  it('creates an InventoryItem (EA, category) plus a MenuItem and 1:1 EACH serve for a STOCK row', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A']))
    const res = await POST(
      request({
        body: {
          venueId: 'A',
          rows: [
            {
              inventoryCode: 'SALAD',
              description: 'Side salad',
              price: 8,
              target: 'STOCK',
              categoryId: 'cat-salad',
            },
          ],
        },
      }),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toEqual({
      ok: true,
      created: { recipes: 0, inventoryItems: 1, menuItems: 1, serves: 1 },
      rows: [
        {
          inventoryCode: 'SALAD',
          menuItemId: 'menu-item-2',
          inventoryItemId: 'inventory-item-1',
          serveId: 'serve-3',
        },
      ],
    })
    expect(mocks.prisma.inventoryItem.create).toHaveBeenCalledWith({
      data: {
        venueId: 'A',
        name: 'SIDE SALAD',
        categoryId: 'cat-salad',
        unit: 'EA',
        defaultParLevel: 0,
        totalQty: 0,
        isActive: true,
      },
      select: { id: true },
    })
    expect(mocks.prisma.menuItem.create).toHaveBeenCalledWith({
      data: {
        venueId: 'A',
        name: 'SIDE SALAD',
        price: 8,
        recipeId: null,
        swiftPosId: 'SALAD',
        wooProductId: null,
        isActive: true,
      },
      select: { id: true },
    })
    expect(mocks.prisma.recipe.create).not.toHaveBeenCalled()
    expect(mocks.prisma.menuItemServe.create).toHaveBeenCalledWith({
      data: {
        menuItemId: 'menu-item-2',
        venueId: 'A',
        label: null,
        method: 'OTHER',
        recipeId: null,
        inventoryItemId: 'inventory-item-1',
        qty: 1,
        uomId: 'uom-each',
        sortOrder: 0,
      },
      select: { id: true },
    })
    // STOCK now resolves the EACH yield unit too.
    expect(mocks.prisma.unitOfMeasure.findFirst).toHaveBeenCalledWith({
      where: { venueId: 'A', name: 'EACH', deletedAt: null },
      select: { id: true },
    })
  })

  it('creates a mixed batch of recipe and stock rows in one transaction', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A']))
    const res = await POST(
      request({
        body: {
          venueId: 'A',
          rows: [
            { inventoryCode: 'BEER', description: 'Beer', target: 'RECIPE' },
            {
              inventoryCode: 'SALAD',
              description: 'Salad',
              target: 'STOCK',
              categoryId: 'cat-salad',
            },
          ],
        },
      }),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.created).toEqual({ recipes: 1, inventoryItems: 1, menuItems: 2, serves: 2 })
    expect(body.rows).toHaveLength(2)
    expect(body.rows[0]).toEqual({
      inventoryCode: 'BEER',
      menuItemId: 'menu-item-2',
      recipeId: 'recipe-1',
      serveId: 'serve-3',
    })
    expect(body.rows[1]).toEqual({
      inventoryCode: 'SALAD',
      menuItemId: 'menu-item-5',
      inventoryItemId: 'inventory-item-4',
      serveId: 'serve-6',
    })
    expect(mocks.prisma.menuItemServe.create).toHaveBeenCalledTimes(2)
    expect(mocks.prisma.menuItemServe.create).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ data: expect.objectContaining({ method: 'MADE' }) }),
    )
    expect(mocks.prisma.menuItemServe.create).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        data: expect.objectContaining({
          method: 'OTHER',
          uomId: 'uom-each',
          inventoryItemId: 'inventory-item-4',
        }),
      }),
    )
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1)
  })

  it('ensures the built-in EACH UOM (and categories) inside the transaction on a fresh venue', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A']))
    let eachCreated = false
    mocks.prisma.unitOfMeasure.findMany.mockResolvedValue([])
    mocks.prisma.unitOfMeasure.findFirst.mockImplementation(
      async ({ where }: { where?: { venueId?: string | null } }) =>
        where?.venueId === null && eachCreated ? { id: 'uom-new-each' } : null,
    )
    mocks.prisma.unitOfMeasure.create.mockImplementation(
      async ({ data }: { data: { name: string } }) => {
        if (data.name === 'EACH') eachCreated = true
        return { id: data.name === 'EACH' ? 'uom-new-each' : `uom-${data.name}` }
      },
    )
    mocks.prisma.inventoryCategory.findMany.mockImplementation(
      async (args?: { where?: { OR?: unknown } }) => {
        if (args?.where?.OR) return ROW_CATEGORIES
        return []
      },
    )

    const res = await POST(
      request({
        body: { venueId: 'A', rows: [{ inventoryCode: 'X', target: 'RECIPE' }] },
      }),
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.unitOfMeasure.create).toHaveBeenCalledWith({
      data: {
        name: 'EACH',
        baseUnit: 'ea',
        conversionRatio: 1,
        kind: 'COUNT',
        isBuiltIn: true,
        venueId: null,
      },
    })
    expect(mocks.prisma.inventoryCategory.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        name: 'BEER',
        isBuiltIn: true,
        venueId: null,
      }),
    })
    expect(mocks.prisma.recipe.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ yieldUnitId: 'uom-new-each' }),
      }),
    )
  })

  it('creates an InventoryItem + MenuItem + 1:1 EACH serve for a RETAIL row, and persists edited name/price/category', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A']))
    const res = await POST(
      request({
        body: {
          venueId: 'A',
          rows: [
            {
              inventoryCode: 'BAIT',
              description: 'Bait pack',
              localName: '  live   bait ',
              price: 14.5,
              target: 'RETAIL',
              categoryId: 'cat-beer',
            },
          ],
        },
      }),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toEqual({
      ok: true,
      created: { recipes: 0, inventoryItems: 1, menuItems: 1, serves: 1 },
      rows: [
        {
          inventoryCode: 'BAIT',
          menuItemId: 'menu-item-2',
          inventoryItemId: 'inventory-item-1',
          serveId: 'serve-3',
        },
      ],
    })
    expect(mocks.prisma.inventoryItem.create).toHaveBeenCalledWith({
      data: {
        venueId: 'A',
        name: 'LIVE BAIT',
        categoryId: 'cat-beer',
        unit: 'EA',
        defaultParLevel: 0,
        totalQty: 0,
        isActive: true,
      },
      select: { id: true },
    })
    expect(mocks.prisma.menuItem.create).toHaveBeenCalledWith({
      data: {
        venueId: 'A',
        name: 'LIVE BAIT',
        price: 14.5,
        recipeId: null,
        swiftPosId: 'BAIT',
        wooProductId: null,
        isActive: true,
      },
      select: { id: true },
    })
    expect(mocks.prisma.menuItemServe.create).toHaveBeenCalledWith({
      data: {
        menuItemId: 'menu-item-2',
        venueId: 'A',
        label: null,
        method: 'OTHER',
        recipeId: null,
        inventoryItemId: 'inventory-item-1',
        qty: 1,
        uomId: 'uom-each',
        sortOrder: 0,
      },
      select: { id: true },
    })
  })

  it('never blocks discontinued or inactive products', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A']))
    const res = await POST(
      request({
        body: {
          venueId: 'A',
          rows: [
            {
              inventoryCode: 'OLD',
              description: 'Old item',
              target: 'RECIPE',
              active: false,
              discontinued: true,
            },
          ],
        },
      }),
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.recipe.create).toHaveBeenCalledTimes(1)
  })
})

describe('POST /api/admin/swiftpos/menu-links/import conflicts (zero writes)', () => {
  it('409s CODE_TAKEN with zero writes and reports the holder', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A']))
    mocks.prisma.menuItem.findMany.mockResolvedValue([
      { id: 'm1', name: 'EXISTING', swiftPosId: 'HEINEKEN' },
    ])
    const res = await POST(
      request({
        body: {
          venueId: 'A',
          rows: [
            { inventoryCode: 'heineken', description: 'New', target: 'RECIPE' },
            { inventoryCode: 'OTHER', description: 'Other', target: 'RECIPE' },
          ],
        },
      }),
    )
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(body.error).toBe('IMPORT CONFLICTS')
    expect(body.conflicts).toEqual([
      expect.objectContaining({
        index: 0,
        inventoryCode: 'heineken',
        code: 'CODE_TAKEN',
        holder: { id: 'm1', name: 'EXISTING' },
      }),
    ])
    expect(mocks.prisma.recipe.create).not.toHaveBeenCalled()
    expect(mocks.prisma.inventoryItem.create).not.toHaveBeenCalled()
    expect(mocks.prisma.menuItem.create).not.toHaveBeenCalled()
    expect(mocks.prisma.menuItemServe.create).not.toHaveBeenCalled()
  })

  it('409s same-name recipe / inventory / menu-item conflicts with zero writes', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A']))

    mocks.prisma.recipe.findMany.mockResolvedValue([{ id: 'r1', name: 'HEINEKEN' }])
    const recipeRes = await POST(
      request({
        body: {
          venueId: 'A',
          rows: [{ inventoryCode: 'X', description: 'Heineken', target: 'RECIPE' }],
        },
      }),
    )
    const recipeBody = await recipeRes.json()
    expect(recipeRes.status).toBe(409)
    expect(recipeBody.conflicts[0]).toMatchObject({
      code: 'RECIPE_NAME_EXISTS',
      message: 'A RECIPE WITH THIS NAME ALREADY EXISTS',
    })
    expect(mocks.prisma.menuItem.create).not.toHaveBeenCalled()

    mocks.prisma.recipe.findMany.mockResolvedValue([])
    mocks.prisma.inventoryItem.findMany.mockResolvedValue([{ id: 'i1', name: 'SIDE SALAD' }])
    const inventoryRes = await POST(
      request({
        body: {
          venueId: 'A',
          rows: [
            {
              inventoryCode: 'SALAD',
              description: 'side salad',
              target: 'STOCK',
              categoryId: 'cat-salad',
            },
          ],
        },
      }),
    )
    const inventoryBody = await inventoryRes.json()
    expect(inventoryRes.status).toBe(409)
    expect(inventoryBody.conflicts[0]).toMatchObject({ code: 'INVENTORY_NAME_EXISTS' })
    expect(mocks.prisma.inventoryItem.create).not.toHaveBeenCalled()

    mocks.prisma.inventoryItem.findMany.mockResolvedValue([])
    mocks.prisma.menuItem.findMany.mockResolvedValue([
      { id: 'm1', name: 'SIDE SALAD', swiftPosId: null },
    ])
    const menuRes = await POST(
      request({
        body: {
          venueId: 'A',
          rows: [{ inventoryCode: 'SALAD', description: 'Side salad', target: 'RECIPE' }],
        },
      }),
    )
    const menuBody = await menuRes.json()
    expect(menuRes.status).toBe(409)
    expect(menuBody.conflicts[0]).toMatchObject({
      code: 'MENU_ITEM_NAME_EXISTS',
      message: 'A LOCAL PRODUCT WITH THIS NAME ALREADY EXISTS — LINK IT INSTEAD',
    })
    expect(mocks.prisma.recipe.create).not.toHaveBeenCalled()
    expect(mocks.prisma.menuItem.create).not.toHaveBeenCalled()
    expect(mocks.prisma.menuItemServe.create).not.toHaveBeenCalled()
  })

  it('409s UNKNOWN_CATEGORY when the category is not a live venue or built-in category', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A']))
    const res = await POST(
      request({
        body: {
          venueId: 'A',
          rows: [
            { inventoryCode: 'SALAD', target: 'STOCK', categoryId: 'other-venue-category' },
          ],
        },
      }),
    )
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(body.error).toBe('IMPORT CONFLICTS')
    expect(body.conflicts[0]).toMatchObject({
      code: 'UNKNOWN_CATEGORY',
      inventoryCode: 'SALAD',
    })
    expect(mocks.prisma.inventoryCategory.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          deletedAt: null,
          isActive: true,
          OR: [{ venueId: null, isBuiltIn: true }, { venueId: 'A' }],
        },
      }),
    )
    expect(mocks.prisma.inventoryItem.create).not.toHaveBeenCalled()
    expect(mocks.prisma.menuItem.create).not.toHaveBeenCalled()
  })

  it('is idempotent — replaying the same import hits CODE_TAKEN and adds no records', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A']))
    const bodyPayload = {
      venueId: 'A',
      rows: [{ inventoryCode: 'HEINEKEN', description: 'Heineken', target: 'RECIPE' }],
    }
    const first = await POST(request({ body: bodyPayload }))
    expect(first.status).toBe(200)
    expect(mocks.prisma.menuItem.create).toHaveBeenCalledTimes(1)

    mocks.prisma.menuItem.create.mockClear()
    mocks.prisma.recipe.create.mockClear()
    mocks.prisma.menuItemServe.create.mockClear()
    mocks.prisma.menuItem.findMany.mockResolvedValue([
      { id: 'menu-item-2', name: 'HEINEKEN', swiftPosId: 'HEINEKEN' },
    ])

    const second = await POST(request({ body: bodyPayload }))
    const secondBody = await second.json()
    expect(second.status).toBe(409)
    expect(secondBody.conflicts[0]).toMatchObject({ code: 'CODE_TAKEN' })
    expect(mocks.prisma.menuItem.create).not.toHaveBeenCalled()
    expect(mocks.prisma.recipe.create).not.toHaveBeenCalled()
    expect(mocks.prisma.menuItemServe.create).not.toHaveBeenCalled()
  })
})
