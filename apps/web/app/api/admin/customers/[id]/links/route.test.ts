import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: {
    customer: { findFirst: vi.fn() },
    booking: { updateMany: vi.fn() },
    wooOrder: { updateMany: vi.fn() },
    event: { updateMany: vi.fn() },
    customerMembership: { updateMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma, Prisma: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))

import { PATCH } from './route'

const params = { params: { id: 'c1' } }

function request(body: unknown) {
  return new NextRequest('http://localhost/api/admin/customers/c1/links', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({
    user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'], name: 'ADMIN' },
  })
  guardAccess.mockResolvedValue(null)
  prisma.customer.findFirst.mockResolvedValue({ id: 'c1', venueId: 'v1' })
  prisma.booking.updateMany.mockResolvedValue({ count: 1 })
  prisma.wooOrder.updateMany.mockResolvedValue({ count: 1 })
  prisma.event.updateMany.mockResolvedValue({ count: 1 })
  prisma.customerMembership.updateMany.mockResolvedValue({ count: 1 })
})

describe('PATCH /api/admin/customers/[id]/links', () => {
  it('unlinks a booking from the customer (venue-scoped conditional write)', async () => {
    const res = await PATCH(request({ kind: 'BOOKING', recordId: 'b1' }), params)
    expect(res.status).toBe(200)
    expect(prisma.booking.updateMany).toHaveBeenCalledWith({
      where: { id: 'b1', customerId: 'c1', venueId: 'v1', deletedAt: null },
      data: { customerId: null },
    })
  })

  it('unlinks orders, events and memberships too (kind is case-insensitive)', async () => {
    await PATCH(request({ kind: 'order', recordId: 'o1' }), params)
    await PATCH(request({ kind: 'Event', recordId: 'e1' }), params)
    await PATCH(request({ kind: 'membership', recordId: 'm1' }), params)
    expect(prisma.wooOrder.updateMany).toHaveBeenCalled()
    expect(prisma.event.updateMany).toHaveBeenCalled()
    expect(prisma.customerMembership.updateMany).toHaveBeenCalled()
  })

  it('422s an invalid kind or missing recordId', async () => {
    expect((await PATCH(request({ kind: 'NOPE', recordId: 'b1' }), params)).status).toBe(422)
    expect((await PATCH(request({ kind: 'BOOKING' }), params)).status).toBe(422)
  })

  it('404s a record that is not linked to this customer', async () => {
    prisma.booking.updateMany.mockResolvedValue({ count: 0 })
    const res = await PATCH(request({ kind: 'BOOKING', recordId: 'other' }), params)
    expect(res.status).toBe(404)
  })

  it('locks a manager to their venue', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v2', availableVenueIds: ['v2'], name: 'M' },
    })
    prisma.customer.findFirst.mockResolvedValue(null)
    const res = await PATCH(request({ kind: 'BOOKING', recordId: 'b1' }), params)
    expect(res.status).toBe(404)
    expect(prisma.customer.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'c1', venueId: { in: ['v2'] } } }),
    )
  })

  it('requires the edit grant', async () => {
    guardAccess.mockResolvedValue(new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 }))
    const res = await PATCH(request({ kind: 'BOOKING', recordId: 'b1' }), params)
    expect(res.status).toBe(403)
  })
})
