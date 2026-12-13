import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, getAccessibleVenueIds, findFloorPlanSetupBlockers } = vi.hoisted(() => ({
  prisma: {
    floorPlan: { findFirst: vi.fn() },
    floorPlanSetup: { findFirst: vi.fn(), update: vi.fn() },
    setupItem: { updateMany: vi.fn() },
    tableGroup: { updateMany: vi.fn() },
    $transaction: vi.fn(),
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  getAccessibleVenueIds: vi.fn(),
  findFloorPlanSetupBlockers: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess }))
vi.mock('@/lib/venue-scope', () => ({ getAccessibleVenueIds }))
vi.mock('@/lib/floorplan-usage.server', () => ({ findFloorPlanSetupBlockers }))

import { DELETE, GET } from './route'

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
