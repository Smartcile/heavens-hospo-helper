import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, getAccessibleVenueIds } = vi.hoisted(() => ({
  prisma: {
    floorPlan: { findFirst: vi.fn() },
    floorPlanElement: { findFirst: vi.fn() },
    inventoryItem: { findMany: vi.fn() },
    elementInventoryItem: { findMany: vi.fn(), deleteMany: vi.fn(), update: vi.fn(), create: vi.fn() },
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

import { GET, PUT } from './route'
import { staffHasPermission } from '@/lib/permissions'

const params = { params: { id: 'plan-1', elementId: 'el-1' } }
const getReq = () => new NextRequest('http://localhost/api/admin/floorplan/plan-1/elements/el-1/inventory')
const putReq = (body: unknown) =>
  new NextRequest('http://localhost/api/admin/floorplan/plan-1/elements/el-1/inventory', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

const managerSession = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } }
const adminSession = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(staffHasPermission).mockResolvedValue(true)
  getServerSession.mockResolvedValue(managerSession)
  guardAccess.mockResolvedValue(null)
  getAccessibleVenueIds.mockReturnValue(['v1'])
  prisma.floorPlan.findFirst.mockResolvedValue({ id: 'plan-1', venueId: 'v1' })
  prisma.floorPlanElement.findFirst.mockResolvedValue({ id: 'el-1' })
  prisma.inventoryItem.findMany.mockResolvedValue([{ id: 'i1' }, { id: 'i2' }])
  prisma.elementInventoryItem.findMany.mockResolvedValue([])
  prisma.elementInventoryItem.deleteMany.mockResolvedValue({ count: 0 })
  prisma.elementInventoryItem.update.mockResolvedValue({})
  prisma.elementInventoryItem.create.mockResolvedValue({})
})

describe('GET .../elements/[elementId]/inventory — venue scope (#318)', () => {
  it('rejects an unauthenticated request', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(getReq(), params)).status).toBe(401)
    expect(prisma.floorPlan.findFirst).not.toHaveBeenCalled()
  })

  it('refuses the plan venue when the caller lacks floorplans.plans.view there', async () => {
    getServerSession.mockResolvedValue(adminSession)
    getAccessibleVenueIds.mockReturnValue(['v1', 'v2'])
    prisma.floorPlan.findFirst.mockResolvedValue({ id: 'plan-1', venueId: 'v2' })
    vi.mocked(staffHasPermission).mockImplementation(async (_staffId, venueId) => venueId === 'v1')
    const res = await GET(getReq(), params)
    expect(res.status).toBe(403)
    expect(prisma.floorPlanElement.findFirst).not.toHaveBeenCalled()
  })

  it('honours the permission guard', async () => {
    guardAccess.mockResolvedValue(new Response('Forbidden', { status: 403 }) as never)
    expect((await GET(getReq(), params)).status).toBe(403)
    expect(prisma.floorPlan.findFirst).not.toHaveBeenCalled()
  })

  it('404s a missing or deleted plan', async () => {
    prisma.floorPlan.findFirst.mockResolvedValue(null)
    expect((await GET(getReq(), params)).status).toBe(404)
    expect(prisma.elementInventoryItem.findMany).not.toHaveBeenCalled()
  })

  it('blocks a manager reading another venue’s element', async () => {
    prisma.floorPlan.findFirst.mockResolvedValue({ id: 'plan-1', venueId: 'v2' })

    expect((await GET(getReq(), params)).status).toBe(403)
    expect(prisma.floorPlanElement.findFirst).not.toHaveBeenCalled()
    expect(prisma.elementInventoryItem.findMany).not.toHaveBeenCalled()
  })

  it('404s an element that belongs to another plan', async () => {
    prisma.floorPlanElement.findFirst.mockResolvedValue(null)

    expect((await GET(getReq(), params)).status).toBe(404)
    expect(prisma.floorPlanElement.findFirst).toHaveBeenCalledWith({
      where: { id: 'el-1', floorPlanId: 'plan-1', deletedAt: null },
      select: { id: true },
    })
    expect(prisma.elementInventoryItem.findMany).not.toHaveBeenCalled()
  })

  it('returns the links for its own venue', async () => {
    prisma.elementInventoryItem.findMany.mockResolvedValue([{ id: 'link-1', quantity: 2 }])

    const res = await GET(getReq(), params)

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual([{ id: 'link-1', quantity: 2 }])
  })

  it('allows an admin in an accessible venue', async () => {
    getServerSession.mockResolvedValue(adminSession)
    getAccessibleVenueIds.mockReturnValue(['v1', 'v2'])
    prisma.floorPlan.findFirst.mockResolvedValue({ id: 'plan-1', venueId: 'v2' })

    expect((await GET(getReq(), params)).status).toBe(200)
  })
})

describe('PUT .../elements/[elementId]/inventory — venue scope (#318)', () => {
  const assignments = [{ itemId: 'i1', quantity: 2 }, { itemId: 'i2', quantity: 1 }]

  it('blocks a manager writing another venue’s element links', async () => {
    prisma.floorPlan.findFirst.mockResolvedValue({ id: 'plan-1', venueId: 'v2' })

    const res = await PUT(putReq({ assignments }), params)

    expect(res.status).toBe(403)
    expect(prisma.inventoryItem.findMany).not.toHaveBeenCalled()
    expect(prisma.elementInventoryItem.deleteMany).not.toHaveBeenCalled()
    expect(prisma.elementInventoryItem.create).not.toHaveBeenCalled()
  })

  it('refuses inventory items from another venue', async () => {
    prisma.inventoryItem.findMany.mockResolvedValue([{ id: 'i1' }])

    const res = await PUT(putReq({ assignments }), params)

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'UNKNOWN ITEM' })
    expect(prisma.inventoryItem.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['i1', 'i2'] }, venueId: 'v1', deletedAt: null },
      select: { id: true },
    })
    expect(prisma.elementInventoryItem.create).not.toHaveBeenCalled()
  })

  it('saves its own venue’s assignments', async () => {
    const res = await PUT(putReq({ assignments }), params)

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ saved: 2 })
    expect(prisma.elementInventoryItem.create).toHaveBeenCalledTimes(2)
  })
})
