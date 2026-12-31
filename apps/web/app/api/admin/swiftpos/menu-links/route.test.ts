import { mockStaffWithAccess, mockStaffWithPermissionRows } from '@/test-helpers/access'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { NextRequest } from 'next/server'
import { GET, PUT } from '@/app/api/admin/swiftpos/menu-links/route'
import { SwiftPosHttpError } from '@/lib/swiftpos.server'
import { encryptSecret } from '@/lib/secret-encryption.server'
import { allPermissionKeys } from '@/lib/permissions/registry'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  fetchProducts: vi.fn(),
  resolveSwiftPosIdentity: vi.fn(),
  prisma: {
    venue: { findUnique: vi.fn() },
    menuItem: { findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    recipe: { findMany: vi.fn() },
    inventoryItem: { findMany: vi.fn() },
    inventoryCategory: { findMany: vi.fn(), create: vi.fn() },
    unitOfMeasure: { findMany: vi.fn(), create: vi.fn() },
    ingredientReference: { findMany: vi.fn() },
    staff: { findUnique: vi.fn() },
    staffPermission: { findUnique: vi.fn() },
  },
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/uom-builtins.server', () => ({
  ensureBuiltInUoms: vi.fn().mockResolvedValue(undefined),
  resolveYieldUnit: vi.fn(),
}))
vi.mock('@/lib/swiftpos.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/swiftpos.server')>()
  return { ...actual, fetchProducts: mocks.fetchProducts }
})
vi.mock('@/lib/swiftpos-identity.server', () => ({
  resolveSwiftPosIdentity: mocks.resolveSwiftPosIdentity,
}))

function session(role: 'ADMIN' | 'MANAGER', homeVenueId: string, availableVenueIds: string[]) {
  return {
    user: {
      id: 'staff-1',
      role,
      venueId: homeVenueId,
      availableVenueIds,
    },
  }
}

function request(
  path: string,
  opts?: { method?: string; body?: unknown; cookies?: Record<string, string> },
): NextRequest {
  return {
    nextUrl: new URL(`http://localhost${path}`),
    cookies: {
      get: (name: string) =>
        opts?.cookies?.[name] ? { value: opts.cookies[name] } : undefined,
    },
    json: async () => opts?.body ?? null,
  } as unknown as NextRequest
}

const venue = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  name: `VENUE ${id}`,
  swiftPosBaseUrl: `http://swift-${id.toLowerCase()}:5080`,
  swiftPosAuthMode: 'NONE',
  swiftPosAuthToken: null,
  ...overrides,
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.fetchProducts.mockResolvedValue({ rows: [], total: 0, truncated: false })
  mocks.resolveSwiftPosIdentity.mockResolvedValue({
    status: 'OK',
    service: 'SwiftDOSNet',
    apiVersion: '1',
    authMode: 'none',
    message: 'SWIFTDOSNET — API 1 — AUTH NONE',
    canProceed: true,
  })
  mocks.prisma.staff.findUnique.mockResolvedValue(mockStaffWithPermissionRows(allPermissionKeys().map((permissionKey) => ({ permissionKey }))))
  mocks.prisma.menuItem.findMany.mockResolvedValue([])
  mocks.prisma.recipe.findMany.mockResolvedValue([])
  mocks.prisma.inventoryItem.findMany.mockResolvedValue([])
  mocks.prisma.inventoryCategory.findMany.mockResolvedValue([])
  mocks.prisma.inventoryCategory.create.mockResolvedValue({ id: 'new-category' })
  mocks.prisma.unitOfMeasure.findMany.mockResolvedValue([])
  mocks.prisma.unitOfMeasure.create.mockResolvedValue({ id: 'new-uom' })
  mocks.prisma.ingredientReference.findMany.mockResolvedValue([])
  mocks.prisma.venue.findUnique.mockImplementation(({ where }: { where: { id: string } }) =>
    Promise.resolve(venue(where.id)),
  )
})

describe('GET /api/admin/swiftpos/menu-links venue scoping', () => {
  it('uses the active venue for a restricted manager, not the requested home venue', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A', 'B']))
    mocks.prisma.menuItem.findMany.mockResolvedValue([
      { id: 'mb', name: 'B ITEM', swiftPosId: null },
    ])

    const res = await GET(
      request('/api/admin/swiftpos/menu-links', {
        cookies: { 'admin-active-venue': 'B' },
      }),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.venueId).toBe('B')
    expect(mocks.prisma.venue.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'B' } }),
    )
    expect(mocks.prisma.menuItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'B', deletedAt: null } }),
    )
    expect(mocks.fetchProducts).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-b:5080' }),
    )
  })

  it('lets an admin read an accessible venue from the query string', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))

    const res = await GET(request('/api/admin/swiftpos/menu-links?venueId=B'))

    expect(res.status).toBe(200)
    expect((await res.json()).venueId).toBe('B')
  })

  it('refuses an admin venue that is not accessible', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))

    const res = await GET(request('/api/admin/swiftpos/menu-links?venueId=C'))

    expect(res.status).toBe(403)
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
  })

  it('blocks the product list on a MISMATCH before calling SwiftDOSnet', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
    mocks.resolveSwiftPosIdentity.mockResolvedValue({
      status: 'MISMATCH',
      service: 'OtherPOS',
      apiVersion: '1',
      authMode: 'none',
      message: 'NOT A SWIFTDOSNET ENDPOINT',
      canProceed: false,
    })

    const res = await GET(request('/api/admin/swiftpos/menu-links'))

    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe('NOT A SWIFTDOSNET ENDPOINT')
    expect(mocks.fetchProducts).not.toHaveBeenCalled()
  })

  it('returns a clear AUTH FAILED body on a 401 product fetch', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
    mocks.fetchProducts.mockRejectedValue(
      new SwiftPosHttpError(401, 'SwiftDOSnet returned 401 Unauthorized', 'AUTH_REQUIRED'),
    )

    const res = await GET(request('/api/admin/swiftpos/menu-links'))
    const body = await res.json()

    expect(res.status).toBe(502)
    expect(body.error).toBe('AUTH FAILED — CHECK THE SWIFTPOS TOKEN')
    expect(body.authFailed).toBe(true)
    expect(body.vendorCode).toBe('AUTH_REQUIRED')
  })

  it('returns the same clear message on a 403 scope denial', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
    mocks.fetchProducts.mockRejectedValue(
      new SwiftPosHttpError(403, 'SwiftDOSnet returned 403 Forbidden', 'SCOPE_DENIED'),
    )

    const res = await GET(request('/api/admin/swiftpos/menu-links'))
    const body = await res.json()

    expect(res.status).toBe(502)
    expect(body.error).toBe('AUTH FAILED — CHECK THE SWIFTPOS TOKEN')
    expect(body.authFailed).toBe(true)
    expect(body.vendorCode).toBe('SCOPE_DENIED')
  })

  it('passes the stored Bearer token to the product call on a TOKEN-mode venue', async () => {
    const token = 'sdos_MenuLinksToken1234'
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', { swiftPosAuthMode: 'TOKEN', swiftPosAuthToken: encryptSecret(token) }),
    )

    const res = await GET(request('/api/admin/swiftpos/menu-links'))

    expect(res.status).toBe(200)
    expect(mocks.fetchProducts).toHaveBeenCalledWith(
      expect.objectContaining({ authMode: 'TOKEN', authToken: token }),
    )
  })

  it('returns additive import context for an admin', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A']))
    mocks.prisma.recipe.findMany.mockResolvedValue([
      { id: 'r1', name: 'HOUSE SAUCE', yieldUnit: { kind: 'VOLUME' } },
    ])
    mocks.prisma.inventoryItem.findMany.mockResolvedValue([
      {
        id: 'i1',
        name: 'NAPKINS',
        unit: 'EA',
        densityGramsPerMl: null,
        weightPerUnitGrams: null,
        allergyInfo: null,
      },
    ])
    mocks.prisma.inventoryCategory.findMany.mockResolvedValue([
      { id: 'cat-beer', name: 'BEER', isActive: true },
    ])
    mocks.prisma.unitOfMeasure.findMany.mockResolvedValue([
      { id: 'uom-each-global', name: 'EACH', baseUnit: 'ea', conversionRatio: 1, kind: 'COUNT', venueId: null },
      { id: 'uom-each-venue', name: 'EACH', baseUnit: 'ea', conversionRatio: 1, kind: 'COUNT', venueId: 'A' },
      { id: 'uom-lit', name: 'LITRE', baseUnit: 'mL', conversionRatio: 1000, kind: 'VOLUME', venueId: null },
    ])
    mocks.prisma.ingredientReference.findMany.mockResolvedValue([
      {
        id: 'p1',
        name: 'FLOUR',
        densityGramsPerMl: 0.53,
        weightPerUnitGrams: null,
        notes: '1 CUP ≈ 132G',
        venueId: null,
      },
    ])

    const res = await GET(request('/api/admin/swiftpos/menu-links'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.canLink).toBe(true)
    expect(body.import).toEqual({
      canCreateRecipe: true,
      canCreateStock: true,
      canCreateRetail: true,
      canCreateProduct: true,
      recipes: [{ id: 'r1', name: 'HOUSE SAUCE', yieldUnit: { kind: 'VOLUME' } }],
      inventoryItems: [
        {
          id: 'i1',
          name: 'NAPKINS',
          unit: 'EA',
          densityGramsPerMl: null,
          weightPerUnitGrams: null,
          allergyInfo: null,
        },
      ],
      categories: [{ id: 'cat-beer', name: 'BEER', isActive: true }],
      uoms: [
        { id: 'uom-each-venue', name: 'EACH', baseUnit: 'ea', conversionRatio: 1, kind: 'COUNT' },
        { id: 'uom-lit', name: 'LITRE', baseUnit: 'mL', conversionRatio: 1000, kind: 'VOLUME' },
      ],
      ingredientReferences: [
        {
          id: 'p1',
          name: 'FLOUR',
          densityGramsPerMl: 0.53,
          weightPerUnitGrams: null,
          notes: '1 CUP ≈ 132G',
        },
      ],
    })
    expect(mocks.prisma.recipe.findMany).toHaveBeenCalledWith({
      where: { venueId: 'A', deletedAt: null },
      select: { id: true, name: true, yieldUnit: { select: { kind: true } } },
      orderBy: { name: 'asc' },
    })
    expect(mocks.prisma.inventoryItem.findMany).toHaveBeenCalledWith({
      where: { venueId: 'A', deletedAt: null },
      select: {
        id: true,
        name: true,
        unit: true,
        densityGramsPerMl: true,
        weightPerUnitGrams: true,
        allergyInfo: true,
      },
      orderBy: { name: 'asc' },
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
    expect(mocks.prisma.unitOfMeasure.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          deletedAt: null,
          isActive: true,
          OR: [{ venueId: null, isBuiltIn: true }, { venueId: 'A' }],
        },
      }),
    )
    expect(mocks.prisma.ingredientReference.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { deletedAt: null, OR: [{ venueId: 'A' }, { venueId: null }] },
      }),
    )
  })

  it('includes serve codes in links, duplicates and orphans (#666)', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A']))
    mocks.fetchProducts.mockResolvedValue({
      rows: [
        {
          inventoryCode: 'WINE GLASS',
          description: 'Fickle glass',
          category: 'WINE',
          printGroupName: 'BAR',
          masterGroupName: 'BEV',
          active: true,
          discontinued: false,
          price: 15,
        },
      ],
      total: 1,
      truncated: false,
    })
    mocks.prisma.menuItem.findMany.mockResolvedValue([
      {
        id: 'w1',
        name: 'FICKLE MISTRESS',
        swiftPosId: null,
        ledgerCategory: null,
        serves: [
          { id: 's-glass', label: 'GLASS', swiftPosId: 'WINE GLASS' },
          { id: 's-old', label: 'CARAFE', swiftPosId: 'OLD SERVE' },
        ],
      },
      { id: 'w2', name: 'HOUSE WHITE', swiftPosId: 'wine glass', ledgerCategory: null, serves: [] },
    ])

    const res = await GET(request('/api/admin/swiftpos/menu-links'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(mocks.prisma.menuItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          serves: expect.objectContaining({
            where: { deletedAt: null },
            select: { id: true, label: true, swiftPosId: true },
          }),
        }),
      }),
    )
    expect(body.linkedCount).toBe(1)
    expect(body.rows[0].linked).toEqual([
      { id: 'w1', name: 'FICKLE MISTRESS', serveId: 's-glass', serveLabel: 'GLASS' },
      { id: 'w2', name: 'HOUSE WHITE' },
    ])
    expect(body.duplicates).toEqual([
      {
        code: 'WINE GLASS',
        items: [
          { id: 'w1', name: 'FICKLE MISTRESS', serveId: 's-glass', serveLabel: 'GLASS' },
          { id: 'w2', name: 'HOUSE WHITE' },
        ],
      },
    ])
    expect(body.orphans).toEqual([
      {
        code: 'OLD SERVE',
        items: [
          { id: 'w1', name: 'FICKLE MISTRESS', serveId: 's-old', serveLabel: 'CARAFE' },
        ],
      },
    ])
  })

  it('gates the import flags and canLink per venue grant for a restricted manager', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A', 'B']))
    const granted = new Set([
      'ops.menus.view',
      'ops.menus.create',
      'ops.menus.edit',
      'ops.recipes.create',
    ])
    mocks.prisma.staff.findUnique.mockImplementation(
      async ({ select }: { select: { accessRoles?: { where?: { venueId?: string } } } }) => {
        const venueId = select.accessRoles?.where?.venueId
        return mockStaffWithAccess(venueId === 'B' ? [...granted] : [])
      },
    )

    const res = await GET(
      request('/api/admin/swiftpos/menu-links', {
        cookies: { 'admin-active-venue': 'B' },
      }),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.venueId).toBe('B')
    expect(body.canLink).toBe(true)
    expect(body.import.canCreateRecipe).toBe(true)
    expect(body.import.canCreateStock).toBe(false)
    expect(body.import.canCreateRetail).toBe(false)
    expect(body.import.canCreateProduct).toBe(true)
  })

  it('hides linking and product creation when the grants are missing', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A']))
    const granted = new Set(['ops.menus.view'])
    mocks.prisma.staff.findUnique.mockImplementation(
      async ({ select }: { select: { accessRoles?: { where?: { venueId?: string } } } }) => {
        const venueId = select.accessRoles?.where?.venueId
        return mockStaffWithAccess(venueId === 'A' ? [...granted] : [])
      },
    )

    const res = await GET(request('/api/admin/swiftpos/menu-links?venueId=A'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.canLink).toBe(false)
    expect(body.import.canCreateProduct).toBe(false)
    expect(body.import.canCreateRecipe).toBe(false)
    expect(body.import.canCreateStock).toBe(false)
    expect(body.import.canCreateRetail).toBe(false)
  })
})

describe('PUT /api/admin/swiftpos/menu-links venue scoping', () => {
  it('writes a product in the active venue when no body venue is named', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A', 'B']))
    mocks.prisma.menuItem.findFirst.mockResolvedValue({ id: 'mb', name: 'B ITEM', venueId: 'B' })
    mocks.prisma.menuItem.update.mockResolvedValue({ id: 'mb', name: 'B ITEM', swiftPosId: 'NEW' })

    const res = await PUT(
      request('/api/admin/swiftpos/menu-links', {
        method: 'PUT',
        cookies: { 'admin-active-venue': 'B' },
        body: { menuItemId: 'mb', swiftPosId: 'NEW' },
      }),
    )

    expect(res.status).toBe(200)
    expect(mocks.prisma.menuItem.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'mb' }, data: { swiftPosId: 'NEW' } }),
    )
  })

  it('refuses a manager writing a product in the home venue while active elsewhere', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A', 'B']))
    mocks.prisma.menuItem.findFirst.mockResolvedValue({ id: 'ma', name: 'A ITEM', venueId: 'A' })

    const res = await PUT(
      request('/api/admin/swiftpos/menu-links', {
        method: 'PUT',
        cookies: { 'admin-active-venue': 'B' },
        body: { venueId: 'B', menuItemId: 'ma', swiftPosId: 'NEW' },
      }),
    )

    expect(res.status).toBe(403)
    expect(mocks.prisma.menuItem.update).not.toHaveBeenCalled()
  })

  it('refuses an admin cross-venue write', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
    mocks.prisma.menuItem.findFirst.mockResolvedValue({ id: 'ma', name: 'A ITEM', venueId: 'A' })

    const res = await PUT(
      request('/api/admin/swiftpos/menu-links', {
        method: 'PUT',
        body: { venueId: 'B', menuItemId: 'ma', swiftPosId: 'NEW' },
      }),
    )

    expect(res.status).toBe(403)
    expect(mocks.prisma.menuItem.update).not.toHaveBeenCalled()
  })

  it('refuses an admin venue that is not accessible', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
    mocks.prisma.menuItem.findFirst.mockResolvedValue({ id: 'mc', name: 'C ITEM', venueId: 'C' })

    const res = await PUT(
      request('/api/admin/swiftpos/menu-links', {
        method: 'PUT',
        body: { venueId: 'C', menuItemId: 'mc', swiftPosId: 'NEW' },
      }),
    )

    expect(res.status).toBe(403)
    expect(mocks.prisma.menuItem.update).not.toHaveBeenCalled()
  })
})

describe('PUT /api/admin/swiftpos/menu-links conflicts', () => {
  it('409s when another local product already holds the code (case-insensitive)', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
    mocks.prisma.menuItem.findFirst.mockResolvedValue({ id: 'm1', name: 'ASAHI', venueId: 'A' })
    mocks.prisma.menuItem.findMany.mockResolvedValue([
      { id: 'm1', name: 'ASAHI', swiftPosId: null },
      { id: 'm2', name: 'OTHER ASAHI', swiftPosId: 'tap asahi' },
    ])

    const res = await PUT(
      request('/api/admin/swiftpos/menu-links', {
        method: 'PUT',
        body: { venueId: 'A', menuItemId: 'm1', swiftPosId: 'TAP ASAHI' },
      }),
    )

    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe(
      'OTHER ASAHI IS ALREADY LINKED TO SWIFTPOS CODE TAP ASAHI',
    )
    expect(mocks.prisma.menuItem.update).not.toHaveBeenCalled()
  })

  it('re-saves the same code on the same item without a self-conflict', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
    mocks.prisma.menuItem.findFirst.mockResolvedValue({ id: 'm1', name: 'ASAHI', venueId: 'A' })
    mocks.prisma.menuItem.findMany.mockResolvedValue([
      { id: 'm1', name: 'ASAHI', swiftPosId: 'tap asahi' },
    ])
    mocks.prisma.menuItem.update.mockResolvedValue({
      id: 'm1',
      name: 'ASAHI',
      swiftPosId: 'TAP ASAHI',
    })

    const res = await PUT(
      request('/api/admin/swiftpos/menu-links', {
        method: 'PUT',
        body: { venueId: 'A', menuItemId: 'm1', swiftPosId: 'TAP ASAHI' },
      }),
    )

    expect(res.status).toBe(200)
    expect(mocks.prisma.menuItem.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'm1' }, data: { swiftPosId: 'TAP ASAHI' } }),
    )
  })
})

describe('GET /api/admin/swiftpos/menu-links — shared SwiftPOS source (#423)', () => {
  const SOURCE = {
    id: 'SRC',
    name: 'SOURCE VENUE',
    isActive: true,
    deletedAt: null,
    sharingEnabled: true,
    sharingScopes: { swiftpos: true },
    sharedSwiftPosVenueId: null,
    swiftPosBaseUrl: 'http://swift-source:5080',
    swiftPosAuthMode: 'NONE',
    swiftPosAuthToken: null,
    swiftPosTokenUpdatedAt: null,
    swiftPosTradingDayStart: '06:00',
    swiftPosSalesPullTime: '06:05',
    swiftPosSalesRefreshMinutes: 5,
    swiftPosDocketRefreshSeconds: 5,
  }
  it('fetches the product master from the shared source and fails closed when scope is off', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', {
        swiftPosBaseUrl: null,
        sharingEnabled: true,
        sharingScopes: { swiftpos: true },
        sharedSwiftPosVenueId: 'SRC',
        sharedSwiftPosVenue: SOURCE,
      }),
    )
    const res = await GET(request('/api/admin/swiftpos/menu-links'))
    expect(res.status).toBe(200)
    expect(mocks.fetchProducts).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-source:5080' }),
    )

    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', {
        swiftPosBaseUrl: null,
        sharingEnabled: true,
        sharedSwiftPosVenueId: 'SRC',
        sharedSwiftPosVenue: { ...SOURCE, sharingScopes: null },
      }),
    )
    const blocked = await GET(request('/api/admin/swiftpos/menu-links'))
    expect(blocked.status).toBe(409)
    expect(mocks.fetchProducts).toHaveBeenCalledTimes(1)
  })
})
