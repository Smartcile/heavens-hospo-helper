import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

type MockFn = ReturnType<typeof vi.fn>

interface MergeTestPrisma {
  customer: { findMany: MockFn; update: MockFn }
  booking: { updateMany: MockFn }
  wooOrder: { updateMany: MockFn }
  event: { updateMany: MockFn }
  customerMembership: { updateMany: MockFn }
  reviewRequest: { updateMany: MockFn }
  reviewRequestOptOut: { updateMany: MockFn }
  customerVenue: { deleteMany: MockFn }
  customerMergeEvent: { create: MockFn }
  $transaction: MockFn
}

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => {
  const prisma: MergeTestPrisma = {
    customer: { findMany: vi.fn(), update: vi.fn() },
    booking: { updateMany: vi.fn() },
    wooOrder: { updateMany: vi.fn() },
    event: { updateMany: vi.fn() },
    customerMembership: { updateMany: vi.fn() },
    reviewRequest: { updateMany: vi.fn() },
    reviewRequestOptOut: { updateMany: vi.fn() },
    customerVenue: { deleteMany: vi.fn() },
    customerMergeEvent: { create: vi.fn() },
    $transaction: vi.fn(),
  }
  return { prisma, getServerSession: vi.fn(), guardAccess: vi.fn() }
})

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma, Prisma: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))

import { POST } from './route'

function request(body: unknown) {
  return new NextRequest('http://localhost/api/admin/customers/merge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const WINNER = {
  id: 'w1',
  venueId: 'v1',
  name: 'ADA LOVELACE',
  email: null,
  phone: null,
  emailKey: null,
  phoneKey: null,
  notes: null,
  deletedAt: null,
}
const LOSER = {
  id: 'l1',
  venueId: 'v1',
  name: 'A LOVELACE',
  email: 'ada@example.com',
  phone: '021 555 1234',
  emailKey: 'ada@example.com',
  phoneKey: '0215551234',
  notes: 'VIP',
  deletedAt: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({
    user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'], name: 'ADMIN ONE' },
  })
  guardAccess.mockResolvedValue(null)
  prisma.customer.findMany.mockResolvedValue([WINNER, LOSER])
  prisma.booking.updateMany.mockResolvedValue({ count: 2 })
  prisma.wooOrder.updateMany.mockResolvedValue({ count: 1 })
  prisma.event.updateMany.mockResolvedValue({ count: 1 })
  prisma.customerMembership.updateMany.mockResolvedValue({ count: 3 })
  prisma.reviewRequest.updateMany.mockResolvedValue({ count: 2 })
  prisma.reviewRequestOptOut.updateMany.mockResolvedValue({ count: 1 })
  prisma.customerVenue.deleteMany.mockResolvedValue({ count: 0 })
  prisma.customer.update.mockResolvedValue({})
  prisma.customerMergeEvent.create.mockResolvedValue({ id: 'merge-1' })
  prisma.$transaction.mockImplementation(async (cb: (tx: typeof prisma) => unknown) => cb(prisma))
})

describe('POST /api/admin/customers/merge', () => {
  it('re-points every relation, fills the winner, hides the loser and writes the audit row', async () => {
    const res = await POST(request({ winnerId: 'w1', loserId: 'l1' }))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toMatchObject({
      ok: true,
      winnerId: 'w1',
      loserId: 'l1',
      moved: { bookings: 2, orders: 1, events: 1, memberships: 3, reviewRequests: 2 },
      eventId: 'merge-1',
    })

    for (const model of ['booking', 'wooOrder', 'event', 'customerMembership', 'reviewRequest', 'reviewRequestOptOut'] as const) {
      expect(prisma[model].updateMany).toHaveBeenCalledWith({
        where: { customerId: 'l1' },
        data: { customerId: 'w1' },
      })
    }
    expect(prisma.customerVenue.deleteMany).toHaveBeenCalledWith({ where: { customerId: 'l1' } })

    // Loser keys are cleared BEFORE the winner's fill update.
    const loserCall = prisma.customer.update.mock.calls.find((c: unknown[]) => (c[0] as { where: { id: string } }).where.id === 'l1')
    expect(loserCall?.[0]).toEqual({
      where: { id: 'l1' },
      data: { deletedAt: expect.any(Date), emailKey: null, phoneKey: null },
    })
    const winnerCall = prisma.customer.update.mock.calls.find((c: unknown[]) => (c[0] as { where: { id: string } }).where.id === 'w1')
    expect(winnerCall?.[0]).toEqual({
      where: { id: 'w1' },
      data: {
        email: 'ada@example.com',
        emailKey: 'ada@example.com',
        phone: '021 555 1234',
        phoneKey: '0215551234',
        notes: 'VIP',
      },
    })
    const loserIndex = prisma.customer.update.mock.invocationCallOrder[0]
    const winnerIndex = prisma.customer.update.mock.invocationCallOrder[1]
    expect(loserIndex).toBeLessThan(winnerIndex)

    expect(prisma.customerMergeEvent.create).toHaveBeenCalledWith({
      data: {
        venueId: 'v1',
        winnerId: 'w1',
        loserId: 'l1',
        actorId: 'a1',
        actorName: 'ADMIN ONE',
        loserSnapshot: {
          id: 'l1',
          name: 'A LOVELACE',
          email: 'ada@example.com',
          phone: '021 555 1234',
          emailKey: 'ada@example.com',
          phoneKey: '0215551234',
          notes: 'VIP',
        },
        bookingsMoved: 2,
        ordersMoved: 1,
        eventsMoved: 1,
        membershipsMoved: 3,
      },
      select: { id: true },
    })
  })

  it('422s a self merge', async () => {
    const res = await POST(request({ winnerId: 'w1', loserId: 'w1' }))
    expect(res.status).toBe(422)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('403s a cross-venue merge', async () => {
    prisma.customer.findMany.mockResolvedValue([WINNER, { ...LOSER, venueId: 'v2' }])
    const res = await POST(request({ winnerId: 'w1', loserId: 'l1' }))
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'CUSTOMERS ARE AT DIFFERENT VENUES' })
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('403s a manager merging a customer in another venue', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'], name: 'M' },
    })
    prisma.customer.findMany.mockResolvedValue([WINNER, { ...LOSER, venueId: 'v2' }])
    const res = await POST(request({ winnerId: 'w1', loserId: 'l1' }))
    expect(res.status).toBe(403)
  })

  it('404s a missing customer', async () => {
    prisma.customer.findMany.mockResolvedValue([WINNER])
    const res = await POST(request({ winnerId: 'w1', loserId: 'missing' }))
    expect(res.status).toBe(404)
  })

  it('409s a hidden customer', async () => {
    prisma.customer.findMany.mockResolvedValue([WINNER, { ...LOSER, deletedAt: new Date() }])
    const res = await POST(request({ winnerId: 'w1', loserId: 'l1' }))
    expect(res.status).toBe(409)
  })

  it('requires the edit grant', async () => {
    guardAccess.mockResolvedValue(new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 }))
    const res = await POST(request({ winnerId: 'w1', loserId: 'l1' }))
    expect(res.status).toBe(403)
  })
})
