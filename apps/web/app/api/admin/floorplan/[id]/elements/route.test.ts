import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, getAccessibleVenueIds } = vi.hoisted(() => ({
  prisma: {
    floorPlan: { findFirst: vi.fn(), update: vi.fn() },
    floorPlanElement: { findMany: vi.fn(), update: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
    elementInventoryItem: { findMany: vi.fn(), deleteMany: vi.fn(), upsert: vi.fn() },
    inventoryItem: { findMany: vi.fn() },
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

import { PUT } from './route'

const params = { params: { id: 'plan-1' } }

function request(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/admin/floorplan/plan-1/elements', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const managerSession = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } }

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(managerSession)
  guardAccess.mockResolvedValue(null)
  getAccessibleVenueIds.mockReturnValue(['v1'])
  prisma.floorPlan.findFirst.mockResolvedValue({ id: 'plan-1', venueId: 'v1' })
  prisma.floorPlanElement.findMany.mockResolvedValue([])
  prisma.floorPlanElement.update.mockImplementation(async ({ where }: { where: { id: string } }) => ({ id: where.id }))
  prisma.floorPlanElement.create.mockResolvedValue({ id: 'el-new' })
  prisma.floorPlanElement.updateMany.mockResolvedValue({ count: 0 })
  prisma.elementInventoryItem.findMany.mockResolvedValue([])
  prisma.elementInventoryItem.deleteMany.mockResolvedValue({ count: 0 })
  prisma.elementInventoryItem.upsert.mockResolvedValue({})
  prisma.inventoryItem.findMany.mockResolvedValue([{ id: 'i1', totalQty: 10 }])
  prisma.floorPlan.update.mockResolvedValue({})
})

describe('PUT /api/admin/floorplan/[id]/elements — venue scope (#318)', () => {
  it('rejects an unauthenticated request', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await PUT(request({ elements: [] }), params)).status).toBe(401)
    expect(prisma.floorPlan.findFirst).not.toHaveBeenCalled()
  })

  it('honours the permission guard', async () => {
    guardAccess.mockResolvedValue(new Response('Forbidden', { status: 403 }) as never)
    expect((await PUT(request({ elements: [] }), params)).status).toBe(403)
    expect(prisma.floorPlan.findFirst).not.toHaveBeenCalled()
  })

  it('404s a missing plan', async () => {
    prisma.floorPlan.findFirst.mockResolvedValue(null)
    expect((await PUT(request({ elements: [] }), params)).status).toBe(404)
    expect(prisma.floorPlanElement.findMany).not.toHaveBeenCalled()
  })

  it('blocks a manager writing another venue’s plan', async () => {
    prisma.floorPlan.findFirst.mockResolvedValue({ id: 'plan-1', venueId: 'v2' })

    const res = await PUT(request({ elements: [] }), params)

    expect(res.status).toBe(403)
    expect(prisma.floorPlanElement.findMany).not.toHaveBeenCalled()
    expect(prisma.elementInventoryItem.deleteMany).not.toHaveBeenCalled()
  })
})

describe('PUT /api/admin/floorplan/[id]/elements — inventory link scope (#318)', () => {
  it('rejects an element id that is not in this plan, before any write', async () => {
    const res = await PUT(
      request({
        elements: [],
        inventoryLinks: [{ elementId: 'foreign-element', itemId: 'i1', quantity: 1 }],
      }),
      params,
    )

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'UNKNOWN ELEMENT' })
    // No element diff, no element write, no inventory write.
    expect(prisma.elementInventoryItem.deleteMany).not.toHaveBeenCalled()
    expect(prisma.floorPlanElement.updateMany).not.toHaveBeenCalled()
    expect(prisma.floorPlanElement.create).not.toHaveBeenCalled()
    expect(prisma.elementInventoryItem.upsert).not.toHaveBeenCalled()
    expect(prisma.elementInventoryItem.findMany).not.toHaveBeenCalled()
  })

  it('guards the delete path — a foreign element stops the diff delete', async () => {
    prisma.floorPlanElement.findMany.mockResolvedValue([{ id: 'el-gone' }])

    const res = await PUT(
      request({
        elements: [],
        inventoryLinks: [{ elementId: 'foreign-element', itemId: 'i1' }],
      }),
      params,
    )

    expect(res.status).toBe(400)
    expect(prisma.elementInventoryItem.deleteMany).not.toHaveBeenCalled()
    expect(prisma.floorPlanElement.updateMany).not.toHaveBeenCalled()
  })

  it('refuses an inventory item from another venue', async () => {
    prisma.floorPlanElement.findMany.mockResolvedValue([{ id: 'el-1' }])
    prisma.inventoryItem.findMany.mockResolvedValue([{ id: 'i1' }])

    const res = await PUT(
      request({
        elements: [{ id: 'el-1', type: 'TABLE' }],
        inventoryLinks: [
          { elementId: 'el-1', itemId: 'i1', quantity: 1 },
          { elementId: 'el-1', itemId: 'i-foreign', quantity: 1 },
        ],
      }),
      params,
    )

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'UNKNOWN ITEM' })
    expect(prisma.inventoryItem.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['i1', 'i-foreign'] }, venueId: 'v1', deletedAt: null },
      select: { id: true },
    })
    expect(prisma.elementInventoryItem.upsert).not.toHaveBeenCalled()
  })

  it('writes nothing when a payload mixes a valid and an invalid link', async () => {
    prisma.floorPlanElement.findMany.mockResolvedValue([{ id: 'el-1' }])

    const res = await PUT(
      request({
        elements: [{ id: 'el-1', type: 'TABLE' }],
        inventoryLinks: [
          { elementId: 'el-1', itemId: 'i1', quantity: 1 },
          { elementId: 'foreign-element', itemId: 'i1', quantity: 1 },
        ],
      }),
      params,
    )

    expect(res.status).toBe(400)
    expect(prisma.elementInventoryItem.upsert).not.toHaveBeenCalled()
    expect(prisma.floorPlanElement.update).not.toHaveBeenCalled()
  })

  it('saves an own-plan payload, mapping a just-created client id and trimming ids', async () => {
    const res = await PUT(
      request({
        elements: [{ _clientId: 'new-1', type: 'TABLE', label: 'T1' }],
        inventoryLinks: [{ elementId: ' new-1 ', itemId: ' i1 ', quantity: 2 }],
      }),
      params,
    )

    expect(res.status).toBe(200)
    expect(prisma.inventoryItem.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['i1'] }, venueId: 'v1', deletedAt: null },
      select: { id: true },
    })
    expect(prisma.elementInventoryItem.upsert).toHaveBeenCalledWith({
      where: { elementId_itemId: { elementId: 'el-new', itemId: 'i1' } },
      update: { quantity: 2 },
      create: { elementId: 'el-new', itemId: 'i1', quantity: 2 },
    })
    expect(await res.json()).toEqual({
      saved: [{ id: 'el-new', _clientId: 'new-1' }],
      deleted: 0,
      zonesSaved: false,
    })
  })

  it('links a live element of the plan and scopes the stock check to the venue', async () => {
    prisma.floorPlanElement.findMany.mockResolvedValue([{ id: 'el-1' }])
    prisma.elementInventoryItem.findMany.mockResolvedValue([{ itemId: 'i1' }])

    const res = await PUT(
      request({
        elements: [{ id: 'el-1', type: 'TABLE' }],
        inventoryLinks: [{ elementId: 'el-1', itemId: 'i1', quantity: 1 }],
      }),
      params,
    )

    expect(res.status).toBe(200)
    expect(prisma.elementInventoryItem.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { elementId_itemId: { elementId: 'el-1', itemId: 'i1' } },
      }),
    )
    // The stock-limit check reads only this venue's items (legacy foreign links
    // can never echo another venue's totalQty).
    expect(prisma.inventoryItem.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['i1'] }, deletedAt: null, venueId: 'v1' },
      select: { id: true, totalQty: true },
    })
  })

  it('removes a link for an element of this plan', async () => {
    prisma.floorPlanElement.findMany.mockResolvedValue([{ id: 'el-1' }])

    const res = await PUT(
      request({
        elements: [{ id: 'el-1', type: 'TABLE' }],
        inventoryLinks: [{ elementId: 'el-1', itemId: 'i1', remove: true }],
      }),
      params,
    )

    expect(res.status).toBe(200)
    expect(prisma.elementInventoryItem.deleteMany).toHaveBeenCalledWith({
      where: { elementId: 'el-1', itemId: 'i1' },
    })
    expect(prisma.elementInventoryItem.upsert).not.toHaveBeenCalled()
  })
})
