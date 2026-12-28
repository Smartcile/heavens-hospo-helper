import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, getAccessibleVenueIds } = vi.hoisted(() => ({
  prisma: {
    floorPlan: {
      findFirst: vi.fn(),
      count: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    floorPlanElement: { updateMany: vi.fn() },
    sectionBoundary: { updateMany: vi.fn() },
    floorPlanSetup: { findMany: vi.fn(), updateMany: vi.fn() },
    setupItem: { updateMany: vi.fn() },
    tableGroup: { updateMany: vi.fn() },
    $transaction: vi.fn(),
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  getAccessibleVenueIds: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, getAccessibleVenueIds }))

import { POST } from './route'

const STAMP = new Date('2026-11-01T09:30:00Z')

const adminSession = {
  user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}
const managerSession = {
  user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
}

const BODY = {
  venueId: 'v1',
  name: 'Main Dining',
  slug: 'main-dining',
  roomWidth: 2500,
  roomDepth: 1800,
  gridUnit: 25,
}

function request(body: unknown = BODY): NextRequest {
  return new NextRequest('http://localhost/api/admin/floorplan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(adminSession)
  guardAccess.mockResolvedValue(null)
  getAccessibleVenueIds.mockReturnValue(['v1', 'v2'])

  prisma.floorPlan.findFirst.mockResolvedValue(null)
  prisma.floorPlan.count.mockResolvedValue(0)
  prisma.floorPlan.create.mockResolvedValue({ id: 'p-new', venueId: 'v1' })
  prisma.floorPlan.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: 'p1',
    ...data,
  }))
  prisma.floorPlanSetup.findMany.mockResolvedValue([{ id: 's1' }, { id: 's2' }])
  prisma.floorPlanElement.updateMany.mockResolvedValue({ count: 0 })
  prisma.sectionBoundary.updateMany.mockResolvedValue({ count: 0 })
  prisma.floorPlanSetup.updateMany.mockResolvedValue({ count: 0 })
  prisma.setupItem.updateMany.mockResolvedValue({ count: 0 })
  prisma.tableGroup.updateMany.mockResolvedValue({ count: 0 })
  prisma.$transaction.mockImplementation(async (cb: (tx: typeof prisma) => unknown) => cb(prisma))
})

function mockDeletedPlan(overrides: Record<string, unknown> = {}) {
  prisma.floorPlan.findFirst.mockResolvedValue({
    id: 'p1',
    deletedAt: STAMP,
    isDefault: false,
    ...overrides,
  })
}

describe('POST /api/admin/floorplan — restore a deleted plan (#291)', () => {
  it('rejects an unauthenticated request', async () => {
    getServerSession.mockResolvedValue(null)

    const res = await POST(request())

    expect(res.status).toBe(401)
    expect(prisma.floorPlan.findFirst).not.toHaveBeenCalled()
  })

  it('honours the permission guard', async () => {
    guardAccess.mockResolvedValue(new Response('Forbidden', { status: 403 }) as never)

    const res = await POST(request())

    expect(res.status).toBe(403)
    expect(prisma.floorPlan.findFirst).not.toHaveBeenCalled()
  })

  it('restores the plan and its saved cascade, returning restored: true and the layout count', async () => {
    mockDeletedPlan()

    const res = await POST(request())
    const body = await res.json()

    expect(res.status).toBe(201)
    expect(body).toEqual(
      expect.objectContaining({
        id: 'p1',
        isActive: true,
        deletedAt: null,
        restored: true,
        restoredLayouts: 2,
      }),
    )
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(prisma.floorPlanElement.updateMany).toHaveBeenCalledWith({
      where: { floorPlanId: 'p1', deletedAt: STAMP },
      data: { deletedAt: null, isActive: true },
    })
    expect(prisma.sectionBoundary.updateMany).toHaveBeenCalledWith({
      where: { floorPlanId: 'p1', deletedAt: STAMP },
      data: { deletedAt: null },
    })
    expect(prisma.floorPlanSetup.findMany).toHaveBeenCalledWith({
      where: { floorPlanId: 'p1', deletedAt: STAMP },
      select: { id: true },
    })
    expect(prisma.setupItem.updateMany).toHaveBeenCalledWith({
      where: { setupId: { in: ['s1', 's2'] }, deletedAt: STAMP },
      data: { deletedAt: null, isActive: true },
    })
    expect(prisma.tableGroup.updateMany).toHaveBeenCalledWith({
      where: { setupId: { in: ['s1', 's2'] }, deletedAt: STAMP },
      data: { deletedAt: null },
    })
    expect(prisma.floorPlanSetup.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['s1', 's2'] }, deletedAt: STAMP },
      data: { deletedAt: null, isActive: true },
    })
    expect(prisma.floorPlan.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: expect.objectContaining({
        name: 'MAIN DINING',
        isActive: true,
        deletedAt: null,
      }),
    })
  })

  it('leaves children deleted before the plan delete alone (exact shared stamp)', async () => {
    mockDeletedPlan()
    prisma.floorPlanSetup.findMany.mockResolvedValue([])

    const res = await POST(request())
    const body = await res.json()

    expect(res.status).toBe(201)
    expect(body.restoredLayouts).toBe(0)
    expect(prisma.setupItem.updateMany).not.toHaveBeenCalled()
    expect(prisma.tableGroup.updateMany).not.toHaveBeenCalled()
    expect(prisma.floorPlanSetup.updateMany).not.toHaveBeenCalled()
    expect(prisma.floorPlan.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ deletedAt: null, isActive: true }),
      }),
    )
  })

  it('keeps the stored default flag when no other live default exists', async () => {
    mockDeletedPlan({ isDefault: true })
    prisma.floorPlan.count.mockResolvedValue(0)

    const res = await POST(request())

    expect(res.status).toBe(201)
    expect(prisma.floorPlan.count).toHaveBeenCalledWith({
      where: { venueId: 'v1', isDefault: true, deletedAt: null, id: { not: 'p1' } },
    })
    expect(prisma.floorPlan.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: expect.objectContaining({ isDefault: true }),
    })
  })

  it('restores as non-default when another live default exists', async () => {
    mockDeletedPlan({ isDefault: true })
    prisma.floorPlan.count.mockResolvedValue(1)

    const res = await POST(request())

    expect(res.status).toBe(201)
    expect(prisma.floorPlan.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: expect.objectContaining({ isDefault: false }),
    })
  })

  it('409s a live plan with the same slug and writes nothing', async () => {
    prisma.floorPlan.findFirst.mockResolvedValue({ id: 'p1', deletedAt: null, isDefault: false })

    const res = await POST(request())

    expect(res.status).toBe(409)
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prisma.floorPlan.update).not.toHaveBeenCalled()
    expect(prisma.floorPlan.create).not.toHaveBeenCalled()
  })
})

describe('POST /api/admin/floorplan — venue scope (#291)', () => {
  it('refuses a manager creating in another venue', async () => {
    getServerSession.mockResolvedValue(managerSession)
    getAccessibleVenueIds.mockReturnValue(['v1'])

    const res = await POST(request({ ...BODY, venueId: 'v2' }))

    expect(res.status).toBe(403)
    expect(prisma.floorPlan.findFirst).not.toHaveBeenCalled()
  })

  it('refuses an admin creating in a venue they cannot access', async () => {
    getAccessibleVenueIds.mockReturnValue(['v1'])

    const res = await POST(request({ ...BODY, venueId: 'v2' }))

    expect(res.status).toBe(403)
    expect(prisma.floorPlan.findFirst).not.toHaveBeenCalled()
  })
})

describe('POST /api/admin/floorplan — brand-new plan', () => {
  it('creates a plan unchanged when no deleted row holds the slug', async () => {
    const res = await POST(request())
    const body = await res.json()

    expect(res.status).toBe(201)
    expect(body.restored).toBeUndefined()
    expect(prisma.floorPlan.create).toHaveBeenCalledWith({
      data: {
        venueId: 'v1',
        name: 'MAIN DINING',
        slug: 'main-dining',
        isDefault: true,
        roomWidth: 2500,
        roomDepth: 1800,
        gridUnit: 25,
      },
    })
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })
})
