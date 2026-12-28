import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, getAccessibleVenueIds, findFloorPlanBlockers } = vi.hoisted(() => ({
  prisma: {
    floorPlan: { findFirst: vi.fn(), update: vi.fn() },
    floorPlanElement: { updateMany: vi.fn() },
    floorPlanSetup: { findMany: vi.fn(), updateMany: vi.fn() },
    sectionBoundary: { updateMany: vi.fn() },
    setupItem: { updateMany: vi.fn() },
    tableGroup: { updateMany: vi.fn() },
    $transaction: vi.fn(),
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  getAccessibleVenueIds: vi.fn(),
  findFloorPlanBlockers: vi.fn(),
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
vi.mock('@/lib/floorplan-usage.server', () => ({ findFloorPlanBlockers }))

import { DELETE, GET, PUT } from './route'
import { UNDERLAY_MAX_SCALE, UNDERLAY_MIN_SCALE } from '@/lib/floorplan-underlay'

const managerSession = {
  user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
}
const adminSession = {
  user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}

const req = (body: unknown) =>
  ({
    json: async () => body,
    cookies: { get: () => undefined },
  }) as unknown as NextRequest

const params = { params: { id: 'plan-1' } }

describe('GET /api/admin/floorplan/[id] — venue scope (#318)', () => {
  const getReq = () => new NextRequest('http://localhost/api/admin/floorplan/plan-1')

  beforeEach(() => {
    vi.clearAllMocks()
    getServerSession.mockResolvedValue(adminSession)
    guardAccess.mockResolvedValue(null)
    getAccessibleVenueIds.mockReturnValue(['v1', 'v2'])
    prisma.floorPlan.findFirst.mockResolvedValue({ id: 'plan-1', venueId: 'v1', elements: [] })
  })

  it('rejects an unauthenticated request', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(getReq(), params)).status).toBe(401)
    expect(prisma.floorPlan.findFirst).not.toHaveBeenCalled()
  })

  it('honours the permission guard', async () => {
    guardAccess.mockResolvedValue(new Response('Forbidden', { status: 403 }) as never)
    expect((await GET(getReq(), params)).status).toBe(403)
    expect(prisma.floorPlan.findFirst).not.toHaveBeenCalled()
  })

  it('404s a missing or deleted plan', async () => {
    prisma.floorPlan.findFirst.mockResolvedValue(null)
    expect((await GET(getReq(), params)).status).toBe(404)
  })

  it('blocks a manager reading another venue’s plan', async () => {
    getServerSession.mockResolvedValue(managerSession)
    getAccessibleVenueIds.mockReturnValue(['v1'])
    prisma.floorPlan.findFirst.mockResolvedValue({ id: 'plan-1', venueId: 'v2', elements: [] })

    expect((await GET(getReq(), params)).status).toBe(403)
  })

  it('allows a manager reading a plan in their venue', async () => {
    getServerSession.mockResolvedValue(managerSession)
    getAccessibleVenueIds.mockReturnValue(['v1'])

    const res = await GET(getReq(), params)

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(expect.objectContaining({ id: 'plan-1', venueId: 'v1' }))
  })

  it('blocks an admin reading a plan in a venue they cannot access', async () => {
    getAccessibleVenueIds.mockReturnValue(['v1'])
    prisma.floorPlan.findFirst.mockResolvedValue({ id: 'plan-1', venueId: 'v2', elements: [] })

    expect((await GET(getReq(), params)).status).toBe(403)
  })

  it('allows an admin reading a plan in an accessible venue', async () => {
    prisma.floorPlan.findFirst.mockResolvedValue({ id: 'plan-1', venueId: 'v2', elements: [] })

    expect((await GET(getReq(), params)).status).toBe(200)
  })
})

describe('PUT /api/admin/floorplan/[id]', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getServerSession.mockResolvedValue(adminSession)
    guardAccess.mockResolvedValue(null)
    getAccessibleVenueIds.mockReturnValue(['v1', 'v2'])
    prisma.floorPlan.findFirst.mockResolvedValue({ id: 'plan-1', venueId: 'v1' })
    prisma.floorPlan.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      id: 'plan-1',
      ...data,
    }))
    findFloorPlanBlockers.mockResolvedValue([])
    prisma.floorPlanSetup.findMany.mockResolvedValue([{ id: 's1' }, { id: 's2' }])
    prisma.floorPlanElement.updateMany.mockResolvedValue({ count: 0 })
    prisma.sectionBoundary.updateMany.mockResolvedValue({ count: 0 })
    prisma.setupItem.updateMany.mockResolvedValue({ count: 0 })
    prisma.tableGroup.updateMany.mockResolvedValue({ count: 0 })
    prisma.floorPlanSetup.updateMany.mockResolvedValue({ count: 0 })
    prisma.$transaction.mockImplementation(async (cb: (tx: typeof prisma) => unknown) => cb(prisma))
  })

  it('rejects an unauthenticated request', async () => {
    getServerSession.mockResolvedValue(null)
    const res = await PUT(req({ backgroundOpacity: 0.5 }), params)
    expect(res.status).toBe(401)
    expect(prisma.floorPlan.update).not.toHaveBeenCalled()
  })

  it('honours the permission guard', async () => {
    guardAccess.mockResolvedValue(new Response('Forbidden', { status: 403 }) as never)
    const res = await PUT(req({ backgroundOpacity: 0.5 }), params)
    expect(res.status).toBe(403)
  })

  it('404s a missing or deleted plan', async () => {
    prisma.floorPlan.findFirst.mockResolvedValue(null)
    const res = await PUT(req({ backgroundOpacity: 0.5 }), params)
    expect(res.status).toBe(404)
    expect(prisma.floorPlan.update).not.toHaveBeenCalled()
  })

  it('blocks a manager editing another venue’s plan', async () => {
    getServerSession.mockResolvedValue(managerSession)
    getAccessibleVenueIds.mockReturnValue(['v1'])
    prisma.floorPlan.findFirst.mockResolvedValue({ id: 'plan-1', venueId: 'v2' })

    const res = await PUT(req({ backgroundOpacity: 0.5 }), params)

    expect(res.status).toBe(403)
    expect(prisma.floorPlan.update).not.toHaveBeenCalled()
  })

  it('allows a manager to edit a plan in their effective venue', async () => {
    getServerSession.mockResolvedValue(managerSession)
    const res = await PUT(req({
      backgroundImageUrl: '/api/upload/drawing.png',
      backgroundOpacity: 0.4,
      backgroundOffsetX: 10,
      backgroundOffsetY: -5,
      backgroundScale: 2.5,
    }), params)

    expect(res.status).toBe(200)
    expect(prisma.floorPlan.update).toHaveBeenCalledWith({
      where: { id: 'plan-1' },
      data: {
        backgroundImageUrl: '/api/upload/drawing.png',
        backgroundOpacity: 0.4,
        backgroundScale: 2.5,
        backgroundOffsetX: 10,
        backgroundOffsetY: -5,
      },
    })
  })

  it('blocks an admin from a venue they cannot access', async () => {
    getAccessibleVenueIds.mockReturnValue(['v1'])
    prisma.floorPlan.findFirst.mockResolvedValue({ id: 'plan-1', venueId: 'v2' })
    const res = await PUT(req({ backgroundOpacity: 0.5 }), params)
    expect(res.status).toBe(403)
  })

  it('clears the image URL without dropping the calibration', async () => {
    const res = await PUT(req({ backgroundImageUrl: null }), params)
    expect(res.status).toBe(200)
    expect(prisma.floorPlan.update).toHaveBeenCalledWith({
      where: { id: 'plan-1' },
      data: { backgroundImageUrl: null },
    })
  })

  it('rejects an out-of-range opacity', async () => {
    const res = await PUT(req({ backgroundOpacity: 1.5 }), params)
    expect(res.status).toBe(400)
    expect(prisma.floorPlan.update).not.toHaveBeenCalled()
  })

  it('clamps a too-large scale to the supported maximum', async () => {
    const res = await PUT(req({ backgroundScale: 500 }), params)
    expect(res.status).toBe(200)
    expect(prisma.floorPlan.update).toHaveBeenCalledWith({
      where: { id: 'plan-1' },
      data: { backgroundScale: UNDERLAY_MAX_SCALE },
    })
  })

  it('clamps a too-small scale to the supported minimum', async () => {
    const res = await PUT(req({ backgroundScale: 0.001 }), params)
    expect(res.status).toBe(200)
    expect(prisma.floorPlan.update).toHaveBeenCalledWith({
      where: { id: 'plan-1' },
      data: { backgroundScale: UNDERLAY_MIN_SCALE },
    })
  })

  it('rejects a non-numeric scale', async () => {
    const res = await PUT(req({ backgroundScale: 'huge' }), params)
    expect(res.status).toBe(400)
    expect(prisma.floorPlan.update).not.toHaveBeenCalled()
  })

  it('rejects a non-numeric offset', async () => {
    const res = await PUT(req({ backgroundOffsetX: 'left' }), params)
    expect(res.status).toBe(400)
    expect(prisma.floorPlan.update).not.toHaveBeenCalled()
  })
})

describe('DELETE /api/admin/floorplan/[id]', () => {
  const deleteReq = () => new NextRequest('http://localhost/api/admin/floorplan/plan-1', { method: 'DELETE' })

  beforeEach(() => {
    vi.clearAllMocks()
    getServerSession.mockResolvedValue(adminSession)
    guardAccess.mockResolvedValue(null)
    getAccessibleVenueIds.mockReturnValue(['v1', 'v2'])
    findFloorPlanBlockers.mockResolvedValue([])
    prisma.floorPlan.findFirst.mockResolvedValue({ id: 'plan-1', venueId: 'v1' })
    prisma.floorPlan.update.mockResolvedValue({ id: 'plan-1', deletedAt: new Date() })
    prisma.floorPlanSetup.findMany.mockResolvedValue([{ id: 's1' }, { id: 's2' }])
    prisma.floorPlanElement.updateMany.mockResolvedValue({ count: 0 })
    prisma.sectionBoundary.updateMany.mockResolvedValue({ count: 0 })
    prisma.setupItem.updateMany.mockResolvedValue({ count: 0 })
    prisma.tableGroup.updateMany.mockResolvedValue({ count: 0 })
    prisma.floorPlanSetup.updateMany.mockResolvedValue({ count: 0 })
    prisma.$transaction.mockImplementation(async (cb: (tx: typeof prisma) => unknown) => cb(prisma))
  })

  it('rejects an unauthenticated request', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await DELETE(deleteReq(), params)).status).toBe(401)
    expect(prisma.floorPlan.findFirst).not.toHaveBeenCalled()
  })

  it('honours the permission guard', async () => {
    guardAccess.mockResolvedValue(new Response('Forbidden', { status: 403 }) as never)
    expect((await DELETE(deleteReq(), params)).status).toBe(403)
    expect(prisma.floorPlan.findFirst).not.toHaveBeenCalled()
  })

  it('404s a missing or deleted plan instead of throwing P2025', async () => {
    prisma.floorPlan.findFirst.mockResolvedValue(null)

    const res = await DELETE(deleteReq(), params)

    expect(res.status).toBe(404)
    expect(findFloorPlanBlockers).not.toHaveBeenCalled()
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('blocks deleting another venue’s plan', async () => {
    getAccessibleVenueIds.mockReturnValue(['v1'])
    prisma.floorPlan.findFirst.mockResolvedValue({ id: 'plan-1', venueId: 'v2' })

    const res = await DELETE(deleteReq(), params)

    expect(res.status).toBe(403)
    expect(findFloorPlanBlockers).not.toHaveBeenCalled()
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('returns 409 with the blockers and writes nothing when the plan is in use', async () => {
    findFloorPlanBlockers.mockResolvedValue([
      { kind: 'EVENT', count: 3, label: 'Used by 3 events', href: '/admin/events?tab=events' },
      { kind: 'ROOM', count: 1, label: 'Used by a room', href: '/admin/settings?tab=rooms' },
    ])

    const res = await DELETE(deleteReq(), params)
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(body).toEqual({
      error: 'IN USE',
      blockers: [
        { kind: 'EVENT', count: 3, label: 'Used by 3 events', href: '/admin/events?tab=events' },
        { kind: 'ROOM', count: 1, label: 'Used by a room', href: '/admin/settings?tab=rooms' },
      ],
    })
    expect(findFloorPlanBlockers).toHaveBeenCalledWith('plan-1')
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prisma.floorPlan.update).not.toHaveBeenCalled()
    expect(prisma.floorPlanElement.updateMany).not.toHaveBeenCalled()
    expect(prisma.setupItem.updateMany).not.toHaveBeenCalled()
  })

  it('soft-deletes the plan, its elements, boundaries, layouts, items and groups in one transaction', async () => {
    const res = await DELETE(deleteReq(), params)

    expect(res.status).toBe(200)
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(prisma.floorPlanElement.updateMany).toHaveBeenCalledWith({
      where: { floorPlanId: 'plan-1', deletedAt: null },
      data: { deletedAt: expect.any(Date), isActive: false },
    })
    expect(prisma.sectionBoundary.updateMany).toHaveBeenCalledWith({
      where: { floorPlanId: 'plan-1', deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    })
    expect(prisma.floorPlanSetup.findMany).toHaveBeenCalledWith({
      where: { floorPlanId: 'plan-1', deletedAt: null },
      select: { id: true },
    })
    expect(prisma.setupItem.updateMany).toHaveBeenCalledWith({
      where: { setupId: { in: ['s1', 's2'] }, deletedAt: null },
      data: { deletedAt: expect.any(Date), isActive: false },
    })
    expect(prisma.tableGroup.updateMany).toHaveBeenCalledWith({
      where: { setupId: { in: ['s1', 's2'] }, deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    })
    expect(prisma.floorPlanSetup.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['s1', 's2'] } },
      data: { deletedAt: expect.any(Date), isActive: false },
    })
    expect(prisma.floorPlan.update).toHaveBeenCalledWith({
      where: { id: 'plan-1' },
      data: { deletedAt: expect.any(Date), isActive: false },
    })
  })

  it('skips the layout cascade when the plan has no live layouts', async () => {
    prisma.floorPlanSetup.findMany.mockResolvedValue([])

    const res = await DELETE(deleteReq(), params)

    expect(res.status).toBe(200)
    expect(prisma.setupItem.updateMany).not.toHaveBeenCalled()
    expect(prisma.tableGroup.updateMany).not.toHaveBeenCalled()
    expect(prisma.floorPlanSetup.updateMany).not.toHaveBeenCalled()
    expect(prisma.floorPlan.update).toHaveBeenCalled()
  })
})
