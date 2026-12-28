import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { getServerSession, guardAccess, canAccessAtVenue, requireScopedVenueId, prisma } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canAccessAtVenue: vi.fn(),
  requireScopedVenueId: vi.fn(),
  prisma: {
    $transaction: vi.fn(),
    supplier: { findMany: vi.fn(), create: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
    menuItem: { findMany: vi.fn() },
    recipe: { findMany: vi.fn() },
    inventoryItem: { findMany: vi.fn() },
    foodSafetyMethod: { findMany: vi.fn(), create: vi.fn() },
    supplierCertificate: { findMany: vi.fn(), create: vi.fn() },
    foodSafetyRecord: { findMany: vi.fn(), create: vi.fn() },
    hsAlert: { create: vi.fn() },
  },
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess, canAccessAtVenue }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, requireScopedVenueId }))
vi.mock('@hospo-ops/db', () => ({ prisma }))

import { GET, POST } from './route'

const getReq = (qs = '') => ({ nextUrl: { searchParams: new URLSearchParams(qs) } } as unknown as NextRequest)
const postReq = (body: unknown) =>
  ({ json: async () => body, nextUrl: { searchParams: new URLSearchParams() } } as unknown as NextRequest)

const SESSION = { user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] } }

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(SESSION)
  guardAccess.mockResolvedValue(null)
  canAccessAtVenue.mockResolvedValue(true)
  requireScopedVenueId.mockReturnValue({ venueId: 'v1' })
  prisma.$transaction.mockImplementation(async (fn: (tx: typeof prisma) => Promise<unknown>) => fn(prisma))
  prisma.supplier.findMany.mockResolvedValue([])
  prisma.supplier.create.mockImplementation(async ({ data }: { data: { name: string } }) => ({ id: 'sup-new', name: data.name }))
  prisma.staff.findMany.mockResolvedValue([{ id: 'st1', firstName: 'JANE', lastName: 'SMITH' }])
  prisma.menuItem.findMany.mockResolvedValue([{ id: 'mi1', name: 'ROAST CHICKEN' }])
  prisma.recipe.findMany.mockResolvedValue([])
  prisma.inventoryItem.findMany.mockResolvedValue([{ id: 'i1', name: 'CHICKEN BREAST' }])
  prisma.foodSafetyMethod.findMany.mockResolvedValue([])
  prisma.foodSafetyMethod.create.mockImplementation(async ({ data }: { data: { name: string } }) => ({ id: 'm-new', name: data.name }))
  prisma.supplierCertificate.findMany.mockResolvedValue([])
  prisma.supplierCertificate.create.mockResolvedValue({ id: 'c-new' })
  prisma.foodSafetyRecord.findMany.mockResolvedValue([])
  prisma.foodSafetyRecord.create.mockResolvedValue({ id: 'r-new' })
  prisma.hsAlert.create.mockResolvedValue({ id: 'a1' })
})

describe('GET /api/admin/import/food-safety', () => {
  it('requires session, records view grant and venue scope', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(getReq())).status).toBe(401)
    getServerSession.mockResolvedValue(SESSION)
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(getReq())).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'compliance.records.view')
    guardAccess.mockResolvedValue(null)
    requireScopedVenueId.mockReturnValue({ error: 'VENUE_REQUIRED' })
    expect((await GET(getReq())).status).toBe(400)
  })

  it('returns reference lists for the preview', async () => {
    prisma.supplier.findMany.mockResolvedValue([{ id: 's1', name: 'BIDFOOD' }])
    prisma.recipe.findMany.mockResolvedValue([{ id: 'rec1', name: 'ROAST CHICKEN STOCK' }])
    prisma.foodSafetyMethod.findMany.mockResolvedValue([{ id: 'm1', name: 'ROAST CHICKEN' }])
    prisma.supplierCertificate.findMany.mockResolvedValue([
      { id: 'c1', title: 'CERT', reference: 'R1', supplier: { name: 'BIDFOOD' } },
    ])
    prisma.foodSafetyRecord.findMany.mockResolvedValue([
      { id: 'r1', type: 'FRIDGE_TEMP', recordDate: new Date('2026-12-10T00:00:00.000Z'), summary: 'F1 · 3°C' },
    ])
    const res = await GET(getReq('venueId=v1'))
    expect(res.status).toBe(200)
    expect(requireScopedVenueId).toHaveBeenCalledWith(SESSION, expect.anything(), 'v1')
    const body = await res.json()
    expect(body.suppliers).toEqual([{ id: 's1', name: 'BIDFOOD' }])
    expect(body.staff).toEqual([{ id: 'st1', name: 'JANE SMITH' }])
    expect(body.menuItems).toEqual([{ id: 'mi1', name: 'ROAST CHICKEN' }])
    expect(body.recipes).toEqual([{ id: 'rec1', name: 'ROAST CHICKEN STOCK' }])
    expect(body.methods).toEqual([{ id: 'm1', name: 'ROAST CHICKEN' }])
    expect(body.certificates).toEqual([{ id: 'c1', supplierName: 'BIDFOOD', title: 'CERT', reference: 'R1' }])
    expect(body.records).toEqual([{ id: 'r1', type: 'FRIDGE_TEMP', recordDate: '2026-12-10', summary: 'F1 · 3°C' }])
    expect(body.recordTypes).toContain('FRIDGE_TEMP')
    expect(body.certificateKinds).toContain('FOOD_REGISTRATION')
    expect(body.methodTypes).toContain('SOUS_VIDE')
  })
})

describe('POST /api/admin/import/food-safety', () => {
  it('requires the records create grant and validates the payload', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await POST(postReq({ rows: [{ values: { kind: 'SUPPLIER', supplierName: 'X' } }] }))).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'compliance.records.create')
    guardAccess.mockResolvedValue(null)
    expect((await POST({ json: async () => null } as unknown as NextRequest)).status).toBe(400)
    expect((await POST(postReq({ venueId: 'v1', rows: [] }))).status).toBe(400)
    const tooMany = Array.from({ length: 501 }, () => ({ values: { kind: 'SUPPLIER', supplierName: 'X' } }))
    expect((await POST(postReq({ venueId: 'v1', rows: tooMany }))).status).toBe(400)
    requireScopedVenueId.mockReturnValue({ error: 'VENUE_REQUIRED' })
    expect((await POST(postReq({ rows: [{ values: { kind: 'SUPPLIER', supplierName: 'X' } }] }))).status).toBe(400)
  })

  it('creates suppliers, certificates, methods and records in one transaction with no alerts', async () => {
    const res = await POST(postReq({
      venueId: 'v1',
      rows: [
        { action: 'CREATE', values: { kind: 'SUPPLIER', supplierName: 'Bidfood', contact: 'Jane', email: 'a@b.c', phone: '0800', notes: 'MON' } },
        {
          action: 'CREATE',
          values: {
            kind: 'SUPPLIER_CERTIFICATE',
            certSupplierName: 'Bidfood',
            certKind: 'FOOD_REGISTRATION',
            certTitle: 'MPI FOOD IMPORTER REGISTRATION',
            certReference: 'FIMP000345',
            certIssuedOn: null,
            certExpiresOn: '2027-08-02',
            certReminderDays: 30,
            certNotes: 'Registered',
            certSourceUrl: 'https://mpi.example',
          },
        },
        { action: 'CREATE', values: { kind: 'METHOD', methodName: 'ROAST CHICKEN', methodType: 'COOK_POULTRY_MINCE_LIVER', methodDescription: '180C', menuItemName: 'Roast Chicken' } },
        {
          action: 'CREATE',
          values: {
            kind: 'RECORD',
            recordType: 'COOK_CHECK',
            recordDate: '2026-12-10',
            recordTime: '08:00',
            recordTitle: null,
            recordSummary: null,
            recordNotes: 'MORNING',
            recordedByName: 'Jane Smith',
            staffName: 'Jane Smith',
            supplierRefName: null,
            methodRefName: 'ROAST CHICKEN',
            menuItemRefName: null,
            inventoryItemName: null,
            isProof: true,
            data: { food: 'CHICKEN', tempC: 75, holdMinutes: 1 },
          },
        },
      ],
    }))
    expect(res.status).toBe(201)
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(prisma.supplier.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ venueId: 'v1', name: 'BIDFOOD', contact: 'Jane', email: 'a@b.c', phone: '0800', notes: 'MON' }),
    }))
    expect(prisma.supplierCertificate.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        venueId: 'v1',
        supplierId: 'sup-new',
        kind: 'FOOD_REGISTRATION',
        title: 'MPI FOOD IMPORTER REGISTRATION',
        reference: 'FIMP000345',
        expiresOn: new Date('2027-08-02T00:00:00.000Z'),
        sourceUrl: 'https://mpi.example',
        verifiedById: 'u1',
      }),
    }))
    expect(prisma.foodSafetyMethod.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        venueId: 'v1',
        name: 'ROAST CHICKEN',
        methodType: 'COOK_POULTRY_MINCE_LIVER',
        menuItemId: 'mi1',
        menuItemName: 'ROAST CHICKEN',
        recipeId: null,
      }),
    }))
    expect(prisma.foodSafetyRecord.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        venueId: 'v1',
        type: 'COOK_CHECK',
        result: 'PASS',
        isProof: true,
        methodId: 'm-new',
        staffId: 'st1',
        recordedById: 'u1',
        recordedByName: 'JANE SMITH',
        temperatureC: 75,
      }),
    }))
    expect(prisma.foodSafetyRecord.create.mock.calls[0][0].data.recordDate).toEqual(new Date('2026-12-10T00:00:00.000Z'))
    expect(prisma.hsAlert.create).not.toHaveBeenCalled()
    expect(await res.json()).toEqual({ created: 4, updated: 0, revived: 0, skipped: 0, warnings: [] })
  })

  it('creates a method with recipeId resolved from the venue recipe', async () => {
    prisma.recipe.findMany.mockResolvedValue([{ id: 'rec1', name: 'ROAST CHICKEN STOCK' }])
    const res = await POST(postReq({
      venueId: 'v1',
      rows: [
        {
          action: 'CREATE',
          values: { kind: 'METHOD', methodName: 'STOCK COOK', methodType: 'CUSTOM', recipeName: 'Roast Chicken Stock' },
        },
      ],
    }))
    expect(res.status).toBe(201)
    expect(prisma.foodSafetyMethod.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        venueId: 'v1',
        name: 'STOCK COOK',
        recipeId: 'rec1',
        menuItemId: null,
      }),
    }))
    expect(await res.json()).toEqual({ created: 1, updated: 0, revived: 0, skipped: 0, warnings: [] })
  })

  it('skips a method whose recipe does not exist with a warning', async () => {
    const res = await POST(postReq({
      venueId: 'v1',
      rows: [
        {
          action: 'CREATE',
          values: { kind: 'METHOD', methodName: 'STOCK COOK', methodType: 'CUSTOM', recipeName: 'Missing Recipe' },
        },
      ],
    }))
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body.created).toBe(0)
    expect(body.skipped).toBe(1)
    expect(body.warnings.some((w: string) => w.includes('RECIPE') && w.includes('Missing Recipe'))).toBe(true)
    expect(prisma.foodSafetyMethod.create).not.toHaveBeenCalled()
  })

  it('skips supplier/certificate rows with a warning without inventory permissions', async () => {
    canAccessAtVenue.mockImplementation(async (_s: unknown, _v: unknown, key: string) =>
      key !== 'ops.inventory.create' && key !== 'ops.inventory.edit')
    const res = await POST(postReq({
      venueId: 'v1',
      rows: [
        { values: { kind: 'SUPPLIER', supplierName: 'Bidfood' } },
        { values: { kind: 'SUPPLIER_CERTIFICATE', certSupplierName: 'Bidfood', certTitle: 'CERT', certKind: 'OTHER' } },
        { values: { kind: 'RECORD', recordType: 'FRIDGE_TEMP', recordDate: '2026-12-10', data: { fridgeName: 'F1', storageKind: 'CHILLED', temperatureC: 3 } } },
      ],
    }))
    expect(res.status).toBe(201)
    expect(prisma.supplier.create).not.toHaveBeenCalled()
    expect(prisma.supplierCertificate.create).not.toHaveBeenCalled()
    expect(prisma.foodSafetyRecord.create).toHaveBeenCalledTimes(1)
    const body = await res.json()
    expect(body.created).toBe(1)
    expect(body.skipped).toBe(2)
    expect(body.warnings.some((w: string) => w.includes('PERMISSION REQUIRED'))).toBe(true)
  })

  it('skips unknown references instead of inventing them', async () => {
    const res = await POST(postReq({
      venueId: 'v1',
      rows: [
        {
          values: {
            kind: 'RECORD',
            recordType: 'COOK_CHECK',
            recordDate: '2026-12-10',
            staffName: 'Nobody Here',
            data: { food: 'CHICKEN', tempC: 75 },
          },
        },
      ],
    }))
    const body = await res.json()
    expect(body.created).toBe(0)
    expect(body.skipped).toBe(1)
    expect(body.warnings.some((w: string) => w.includes('Nobody Here'))).toBe(true)
    expect(prisma.foodSafetyRecord.create).not.toHaveBeenCalled()
  })

  it('skips duplicate records and non-CREATE actions', async () => {
    prisma.foodSafetyRecord.findMany.mockResolvedValue([
      { id: 'r1', type: 'COOK_CHECK', recordDate: new Date('2026-12-10T00:00:00.000Z'), summary: 'CHICKEN · 75°C' },
    ])
    const res = await POST(postReq({
      venueId: 'v1',
      rows: [
        { values: { kind: 'RECORD', recordType: 'COOK_CHECK', recordDate: '2026-12-10', data: { food: 'CHICKEN', tempC: 75 } } },
        { action: 'UPDATE', values: { kind: 'SUPPLIER', supplierName: 'BIDFOOD' } },
        { action: 'SKIP', values: { kind: 'SUPPLIER', supplierName: 'SKIPPED' } },
      ],
    }))
    const body = await res.json()
    expect(body.created).toBe(0)
    expect(body.skipped).toBe(3)
    expect(body.warnings.some((w: string) => w.includes('ALREADY EXISTS'))).toBe(true)
    expect(body.warnings.some((w: string) => w.includes('ONLY CREATE'))).toBe(true)
    expect(prisma.foodSafetyRecord.create).not.toHaveBeenCalled()
    expect(prisma.supplier.create).not.toHaveBeenCalled()
  })

  it('returns 500 and nothing imported when the transaction fails', async () => {
    prisma.$transaction.mockRejectedValue(new Error('boom'))
    const res = await POST(postReq({
      venueId: 'v1',
      rows: [{ values: { kind: 'SUPPLIER', supplierName: 'BIDFOOD' } }],
    }))
    expect(res.status).toBe(500)
    expect((await res.json()).error).toContain('NOTHING WAS IMPORTED')
  })
})
