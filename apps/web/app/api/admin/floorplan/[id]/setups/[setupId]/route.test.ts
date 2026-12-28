import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, getAccessibleVenueIds, resolveScopedVenueId, findFloorPlanSetupBlockers } = vi.hoisted(() => ({
  prisma: {
    floorPlan: { findFirst: vi.fn() },
    floorPlanSetup: { findFirst: vi.fn(), update: vi.fn() },
    area: { findFirst: vi.fn() },
    setupItem: { updateMany: vi.fn() },
    tableGroup: { updateMany: vi.fn() },
    $transaction: vi.fn(),
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  getAccessibleVenueIds: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  findFloorPlanSetupBlockers: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/venue-scope')>()
  return { ...actual,
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, getAccessibleVenueIds, resolveScopedVenueId  }
})
vi.mock('@/lib/floorplan-usage.server', () => ({ findFloorPlanSetupBlockers }))

import { DELETE, GET, PUT } from './route'

const adminSession = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1' } }
const managerSession = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1' } }

const params = { params: { id: 'plan-1', setupId: 's-event' } }
const deleteReq = () =>
  new NextRequest('http://localhost/api/admin/floorplan/plan-1/setups/s-event', { method: 'DELETE' })

describe('DELETE /api/admin/floorplan/[id]/setups/[setupId]', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getServerSession.mockResolvedValue(adminSession)
    guardAccess.mockResolvedValue(null)
    getAccessibleVenueIds.mockReturnValue(['v1'])
    findFloorPlanSetupBlockers.mockResolvedValue([])
    prisma.floorPlanSetup.findFirst.mockResolvedValue({
      id: 's-event',
      isDefault: false,
      floorPlan: { venueId: 'v1' },
    })
    prisma.floorPlanSetup.update.mockResolvedValue({ id: 's-event', deletedAt: new Date() })
    prisma.setupItem.updateMany.mockResolvedValue({ count: 2 })
    prisma.tableGroup.updateMany.mockResolvedValue({ count: 1 })
    prisma.$transaction.mockImplementation(async (cb: (tx: typeof prisma) => unknown) => cb(prisma))
  })

  it('rejects an unauthenticated request', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await DELETE(deleteReq(), params)).status).toBe(401)
    expect(prisma.floorPlanSetup.findFirst).not.toHaveBeenCalled()
  })

  it('honours the permission guard', async () => {
    guardAccess.mockResolvedValue(new Response('Forbidden', { status: 403 }) as never)
    expect((await DELETE(deleteReq(), params)).status).toBe(403)
    expect(prisma.floorPlanSetup.findFirst).not.toHaveBeenCalled()
  })

  it('404s a missing or deleted layout', async () => {
    prisma.floorPlanSetup.findFirst.mockResolvedValue(null)

    expect((await DELETE(deleteReq(), params)).status).toBe(404)
    expect(prisma.floorPlanSetup.findFirst).toHaveBeenCalledWith({
      where: { id: 's-event', floorPlanId: 'plan-1', deletedAt: null },
      include: { floorPlan: { select: { venueId: true } } },
    })
    expect(findFloorPlanSetupBlockers).not.toHaveBeenCalled()
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('404s a setup that belongs to another plan and writes nothing', async () => {
    // The scoped lookup (id + floorPlanId) finds nothing for this plan.
    prisma.floorPlanSetup.findFirst.mockResolvedValue(null)

    const res = await DELETE(deleteReq(), { params: { id: 'plan-A', setupId: 'setup-of-plan-B' } })

    expect(res.status).toBe(404)
    expect(prisma.floorPlanSetup.findFirst).toHaveBeenCalledWith({
      where: { id: 'setup-of-plan-B', floorPlanId: 'plan-A', deletedAt: null },
      include: { floorPlan: { select: { venueId: true } } },
    })
    expect(findFloorPlanSetupBlockers).not.toHaveBeenCalled()
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prisma.setupItem.updateMany).not.toHaveBeenCalled()
    expect(prisma.tableGroup.updateMany).not.toHaveBeenCalled()
    expect(prisma.floorPlanSetup.update).not.toHaveBeenCalled()
  })

  it('blocks a manager deleting a layout from a venue they cannot access', async () => {
    getServerSession.mockResolvedValue(managerSession)
    getAccessibleVenueIds.mockReturnValue(['v1'])
    prisma.floorPlanSetup.findFirst.mockResolvedValue({
      id: 's-event',
      isDefault: false,
      floorPlan: { venueId: 'v2' },
    })

    expect((await DELETE(deleteReq(), params)).status).toBe(403)
    expect(findFloorPlanSetupBlockers).not.toHaveBeenCalled()
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('keeps the default-layout 409 ahead of the usage check', async () => {
    prisma.floorPlanSetup.findFirst.mockResolvedValue({
      id: 's-event',
      isDefault: true,
      floorPlan: { venueId: 'v1' },
    })

    const res = await DELETE(deleteReq(), params)
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(body.error).toContain('DEFAULT LAYOUT CANNOT BE DELETED')
    expect(findFloorPlanSetupBlockers).not.toHaveBeenCalled()
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('returns 409 with the blockers and writes nothing when the layout is in use', async () => {
    findFloorPlanSetupBlockers.mockResolvedValue([
      { kind: 'BOOKING', count: 2, label: 'Used by 2 bookings', href: '/admin/ops?tab=bookings' },
      { kind: 'EVENT', count: 1, label: 'Used by an event', href: '/admin/events?tab=events' },
    ])

    const res = await DELETE(deleteReq(), params)
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(body).toEqual({
      error: 'IN USE',
      blockers: [
        { kind: 'BOOKING', count: 2, label: 'Used by 2 bookings', href: '/admin/ops?tab=bookings' },
        { kind: 'EVENT', count: 1, label: 'Used by an event', href: '/admin/events?tab=events' },
      ],
    })
    expect(findFloorPlanSetupBlockers).toHaveBeenCalledWith('s-event')
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prisma.setupItem.updateMany).not.toHaveBeenCalled()
    expect(prisma.floorPlanSetup.update).not.toHaveBeenCalled()
  })

  it('soft-deletes the layout, its items and its table groups in one transaction', async () => {
    const res = await DELETE(deleteReq(), params)

    expect(res.status).toBe(200)
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(prisma.setupItem.updateMany).toHaveBeenCalledWith({
      where: { setupId: 's-event', deletedAt: null },
      data: { deletedAt: expect.any(Date), isActive: false },
    })
    expect(prisma.tableGroup.updateMany).toHaveBeenCalledWith({
      where: { setupId: 's-event', deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    })
    expect(prisma.floorPlanSetup.update).toHaveBeenCalledWith({
      where: { id: 's-event' },
      data: { deletedAt: expect.any(Date), isActive: false },
    })
  })
})

describe('PUT /api/admin/floorplan/[id]/setups/[setupId] — presentation guard (#353)', () => {
  const putReq = (body: unknown) =>
    new NextRequest('http://localhost/api/admin/floorplan/plan-1/setups/s-event', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })

  beforeEach(() => {
    vi.clearAllMocks()
    getServerSession.mockResolvedValue(adminSession)
    guardAccess.mockResolvedValue(null)
    getAccessibleVenueIds.mockReturnValue(['v1', 'v2'])
    resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
    prisma.area.findFirst.mockResolvedValue(null)
    prisma.floorPlanSetup.findFirst.mockResolvedValue({
      id: 's-event',
      floorPlanId: 'plan-1',
      isDefault: false,
      imageUrls: ['/uploads/owner.jpg'],
      floorPlan: { venueId: 'v1' },
    })
    prisma.floorPlanSetup.update.mockResolvedValue({
      id: 's-event',
      imageUrls: ['/uploads/owner.jpg'],
      roomName: 'BALLROOM',
    })
  })

  it('writes and returns the photos when the acting venue owns the plan', async () => {
    const res = await PUT(putReq({ imageUrls: ['/uploads/new.jpg'], venueId: 'v1' }), params)
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(resolveScopedVenueId).toHaveBeenCalledWith(adminSession, expect.anything(), 'v1')
    expect(prisma.floorPlanSetup.findFirst).toHaveBeenCalledWith({
      where: { id: 's-event', floorPlanId: 'plan-1', deletedAt: null },
      include: { floorPlan: { select: { venueId: true } } },
    })
    expect(prisma.floorPlanSetup.update).toHaveBeenCalledWith({
      where: { id: 's-event' },
      data: { imageUrls: ['/uploads/new.jpg'] },
    })
    expect(body.imageUrls).toEqual(['/uploads/owner.jpg'])
  })

  it('never lets an ADMIN acting for another venue wipe the owner photos', async () => {
    resolveScopedVenueId.mockReturnValue({ venueId: 'v2' })

    const res = await PUT(
      putReq({ imageUrls: [], roomName: 'RENAMED BY RECEIVER', venueId: 'v2' }),
      params,
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    // The non-photo save is allowed; the photo list is never written.
    expect(prisma.floorPlanSetup.update).toHaveBeenCalledWith({
      where: { id: 's-event' },
      data: { roomName: 'RENAMED BY RECEIVER' },
    })
    expect(prisma.floorPlanSetup.update.mock.calls[0][0].data).not.toHaveProperty('imageUrls')
    // The response never carries the owner's photos either.
    expect(body.imageUrls).toEqual([])
  })

  it('lets a multi-venue manager edit home-venue photos while active on another venue', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    // The active-venue cookie names the manager's other venue; the plan is on
    // their home venue, so the photo write must still apply.
    resolveScopedVenueId.mockReturnValue({ venueId: 'v2' })

    const res = await PUT(putReq({ imageUrls: ['/uploads/new.jpg'] }), params)
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(prisma.floorPlanSetup.update).toHaveBeenCalledWith({
      where: { id: 's-event' },
      data: { imageUrls: ['/uploads/new.jpg'] },
    })
    expect(body.imageUrls).toEqual(['/uploads/owner.jpg'])
  })

  it('404s a setup that belongs to another plan and writes nothing', async () => {
    prisma.floorPlanSetup.findFirst.mockResolvedValue(null)

    const res = await PUT(
      putReq({ imageUrls: ['/uploads/new.jpg'] }),
      { params: { id: 'plan-A', setupId: 'setup-of-plan-B' } },
    )

    expect(res.status).toBe(404)
    expect(prisma.floorPlanSetup.findFirst).toHaveBeenCalledWith({
      where: { id: 'setup-of-plan-B', floorPlanId: 'plan-A', deletedAt: null },
      include: { floorPlan: { select: { venueId: true } } },
    })
    expect(prisma.floorPlanSetup.update).not.toHaveBeenCalled()
  })

  it('refuses a manager from another home venue', async () => {
    getServerSession.mockResolvedValue(managerSession)
    prisma.floorPlanSetup.findFirst.mockResolvedValue({
      id: 's-event',
      floorPlanId: 'plan-1',
      isDefault: false,
      imageUrls: [],
      floorPlan: { venueId: 'v2' },
    })

    const res = await PUT(putReq({ imageUrls: ['/uploads/new.jpg'] }), params)
    expect(res.status).toBe(403)
    expect(prisma.floorPlanSetup.update).not.toHaveBeenCalled()
  })
})

describe('GET /api/admin/floorplan/[id]/setups/[setupId] — venue scope (#318)', () => {
  const getReq = () =>
    new NextRequest('http://localhost/api/admin/floorplan/plan-1/setups/s-event')

  beforeEach(() => {
    vi.clearAllMocks()
    getServerSession.mockResolvedValue(adminSession)
    guardAccess.mockResolvedValue(null)
    getAccessibleVenueIds.mockReturnValue(['v1'])
    prisma.floorPlan.findFirst.mockResolvedValue({ venueId: 'v1' })
    prisma.floorPlanSetup.findFirst.mockResolvedValue({ id: 's-event', items: [], groups: [] })
  })

  it('rejects an unauthenticated request', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(getReq(), params)).status).toBe(401)
    expect(prisma.floorPlan.findFirst).not.toHaveBeenCalled()
  })

  it('404s a missing plan', async () => {
    prisma.floorPlan.findFirst.mockResolvedValue(null)

    expect((await GET(getReq(), params)).status).toBe(404)
    expect(prisma.floorPlanSetup.findFirst).not.toHaveBeenCalled()
  })

  it('blocks a layout on a plan from a venue the session cannot access', async () => {
    getServerSession.mockResolvedValue(managerSession)
    prisma.floorPlan.findFirst.mockResolvedValue({ venueId: 'v2' })

    expect((await GET(getReq(), params)).status).toBe(403)
    expect(prisma.floorPlanSetup.findFirst).not.toHaveBeenCalled()
  })

  it('404s a setup that belongs to another plan', async () => {
    prisma.floorPlanSetup.findFirst.mockResolvedValue(null)

    expect((await GET(getReq(), params)).status).toBe(404)
    expect(prisma.floorPlanSetup.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 's-event', floorPlanId: 'plan-1', deletedAt: null },
      }),
    )
  })

  it('returns the layout for its venue', async () => {
    const res = await GET(getReq(), params)
    expect(res.status).toBe(200)
  })
})
