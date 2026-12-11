import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: { orderView: { findFirst: vi.fn(), update: vi.fn() } },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess }))

import { PUT, DELETE } from './route'

const params = { params: { id: 'ov1' } }

const MANAGER = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }
const ADMIN = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }

function request(method: string, body?: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/admin/order-views/ov1', {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

function view(venueId: string) {
  return { id: 'ov1', venueId, name: 'DINNER', deletedAt: null }
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  prisma.orderView.findFirst.mockResolvedValue(view('v1'))
  prisma.orderView.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ ...view('v1'), ...data }))
})

describe('PUT /api/admin/order-views/[id]', () => {
  it('404s a missing view', async () => {
    prisma.orderView.findFirst.mockResolvedValue(null)
    const res = await PUT(request('PUT', { name: 'X' }), params)
    expect(res.status).toBe(404)
  })

  it("refuses a manager editing another venue's view", async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })
    prisma.orderView.findFirst.mockResolvedValue(view('v9'))
    const res = await PUT(request('PUT', { name: 'X' }), params)
    expect(res.status).toBe(403)
    expect(prisma.orderView.update).not.toHaveBeenCalled()
  })

  it('lets a manager edit a view in a venue they can access', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.orderView.findFirst.mockResolvedValue(view('v2'))
    const res = await PUT(request('PUT', { name: 'X' }), params)
    expect(res.status).toBe(200)
    expect(prisma.orderView.update).toHaveBeenCalled()
  })

  it('lets an admin edit an accessible venue view', async () => {
    prisma.orderView.findFirst.mockResolvedValue(view('v2'))
    const res = await PUT(request('PUT', { name: 'X' }), params)
    expect(res.status).toBe(200)
  })
})

describe('DELETE /api/admin/order-views/[id]', () => {
  it("refuses a manager deleting another venue's view", async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })
    prisma.orderView.findFirst.mockResolvedValue(view('v9'))
    const res = await DELETE(request('DELETE'), params)
    expect(res.status).toBe(403)
    expect(prisma.orderView.update).not.toHaveBeenCalled()
  })

  it('soft-deletes a view in the manager venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await DELETE(request('DELETE'), params)
    expect(res.status).toBe(200)
    expect(prisma.orderView.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'ov1' }, data: expect.objectContaining({ deletedAt: expect.any(Date) }) }),
    )
  })
})
