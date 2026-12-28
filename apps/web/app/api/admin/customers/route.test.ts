import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, canAccess } = vi.hoisted(() => ({
  prisma: {
    customer: { findMany: vi.fn() },
    booking: { groupBy: vi.fn(), findMany: vi.fn() },
    wooOrder: { groupBy: vi.fn() },
    event: { groupBy: vi.fn() },
    customerMembership: { groupBy: vi.fn(), findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canAccess: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma, Prisma: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess, canAccess }))

import { GET } from './route'

function request(url = 'http://localhost/api/admin/customers', cookie?: string) {
  const headers = new Headers()
  if (cookie) headers.set('cookie', cookie)
  return new NextRequest(url, { headers })
}

const ADMIN = {
  user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'], name: 'ADMIN' },
}
const MANAGER = {
  user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'], name: 'MANAGER' },
}

const CUSTOMER_ROW = {
  id: 'c1',
  venueId: 'v1',
  name: 'ADA LOVELACE',
  email: 'ada@example.com',
  phone: '021 555 1234',
  emailKey: 'ada@example.com',
  phoneKey: '0215551234',
  notes: null,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-02T00:00:00Z'),
  deletedAt: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  canAccess.mockResolvedValue(true)
  prisma.customer.findMany.mockResolvedValue([CUSTOMER_ROW])
  prisma.booking.groupBy.mockResolvedValue([
    { customerId: 'c1', _count: { id: 2 }, _max: { date: new Date('2026-11-12T00:00:00Z') } },
  ])
  prisma.wooOrder.groupBy.mockResolvedValue([
    { customerId: 'c1', _count: { id: 1 }, _max: { serviceDate: new Date('2026-11-20T00:00:00Z'), createdAt: null } },
  ])
  prisma.event.groupBy.mockResolvedValue([
    { customerId: 'c1', _count: { id: 1 }, _max: { eventDate: new Date('2026-12-01T00:00:00Z') } },
  ])
  prisma.customerMembership.groupBy.mockResolvedValue([])
  prisma.customerMembership.findMany.mockResolvedValue([])
  prisma.booking.findMany.mockResolvedValue([])
})

describe('GET /api/admin/customers', () => {
  it('returns 401 without a session', async () => {
    getServerSession.mockResolvedValue(null)
    const res = await GET(request())
    expect(res.status).toBe(401)
  })

  it('returns the permission guard response unchanged', async () => {
    guardAccess.mockResolvedValue(new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 }))
    const res = await GET(request())
    expect(res.status).toBe(403)
    expect(prisma.customer.findMany).not.toHaveBeenCalled()
  })

  it('lists real customers with batched counts, membership names and last activity', async () => {
    prisma.customerMembership.groupBy.mockResolvedValue([
      { customerId: 'c1', _count: { id: 1 }, _max: { createdAt: new Date('2026-11-01T00:00:00Z') } },
    ])
    prisma.customerMembership.findMany.mockResolvedValue([
      {
        customerId: 'c1',
        firstName: 'Ada',
        lastName: 'Lovelace',
        membershipNumber: '444',
        group: { name: 'RAYC' },
      },
    ])

    const res = await GET(request('http://localhost/api/admin/customers?venueId=v1'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toMatchObject({
      venueId: 'v1',
      canEdit: true,
      truncated: false,
      unlinkedTruncated: false,
      unlinked: [],
    })
    expect(body.customers).toHaveLength(1)
    expect(body.customers[0]).toMatchObject({
      id: 'c1',
      name: 'ADA LOVELACE',
      hidden: false,
      counts: { bookings: 2, orders: 1, events: 1, memberships: 1 },
      membershipNames: ['RAYC · ADA LOVELACE'],
      lastActivity: '2026-12-01T00:00:00.000Z',
    })
    // Four batched groupBy calls (never one per row) + membership names query.
    expect(prisma.booking.groupBy).toHaveBeenCalledTimes(1)
    expect(prisma.wooOrder.groupBy).toHaveBeenCalledTimes(1)
    expect(prisma.event.groupBy).toHaveBeenCalledTimes(1)
    expect(prisma.customerMembership.groupBy).toHaveBeenCalledTimes(1)
  })

  it('refuses an admin reading a venue they cannot access (venue hole fixed)', async () => {
    getServerSession.mockResolvedValue({ user: { ...ADMIN.user, availableVenueIds: ['v1', 'v3'] } })
    const res = await GET(request('http://localhost/api/admin/customers?venueId=v2'))
    expect(res.status).toBe(403)
    expect(prisma.customer.findMany).not.toHaveBeenCalled()
  })

  it('limits ALL VENUES to the accessible venues', async () => {
    const res = await GET(request('http://localhost/api/admin/customers', 'admin-active-venue=all'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.venueId).toBeNull()
    expect(prisma.customer.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ venueId: { in: ['v1', 'v2'] } }),
      }),
    )
    expect(prisma.booking.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ venueId: { in: ['v1', 'v2'] } }),
      }),
    )
  })

  it('locks a manager to their effective venue even when they pass another venueId', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await GET(request('http://localhost/api/admin/customers?venueId=v2'))
    expect(res.status).toBe(200)
    expect((await res.json()).venueId).toBe('v1')
    expect(prisma.customer.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ venueId: 'v1' }) }),
    )
  })

  it('searches raw fields plus normalised email/phone keys', async () => {
    await GET(request('http://localhost/api/admin/customers?venueId=v1&search=%2B64%2021%20555%201234'))
    const where = prisma.customer.findMany.mock.calls[0][0].where
    expect(where.OR).toEqual(
      expect.arrayContaining([
        { name: { contains: '+64 21 555 1234', mode: 'insensitive' } },
        { phoneKey: '0215551234' },
      ]),
    )
  })

  it('returns unlinked bookings grouped by normalised phone, skipping holds', async () => {
    prisma.customer.findMany.mockResolvedValue([])
    prisma.booking.findMany.mockResolvedValue([
      {
        id: 'b1',
        venueId: 'v1',
        date: new Date('2026-11-12T00:00:00Z'),
        startTime: '18:00',
        endTime: '20:00',
        partySize: 2,
        contactName: 'ADA',
        contactPhone: '021 555 1234',
        contactEmail: null,
        status: 'CONFIRMED',
        notes: null,
      },
      {
        id: 'b2',
        venueId: 'v1',
        date: new Date('2026-11-13T00:00:00Z'),
        startTime: '18:00',
        endTime: '20:00',
        partySize: 2,
        contactName: 'ADA',
        contactPhone: '+64 21 555 1234',
        contactEmail: null,
        status: 'CONFIRMED',
        notes: null,
      },
      {
        id: 'b-hold',
        venueId: 'v1',
        date: new Date('2026-11-14T00:00:00Z'),
        startTime: '18:00',
        endTime: '20:00',
        partySize: 50,
        contactName: 'JONES',
        contactPhone: '021 000 0000',
        contactEmail: null,
        status: 'CONFIRMED',
        notes: 'SPACE HOLD',
      },
    ])

    const res = await GET(request('http://localhost/api/admin/customers?venueId=v1'))
    const body = await res.json()
    expect(body.customers).toEqual([])
    expect(body.unlinked).toHaveLength(1)
    expect(body.unlinked[0]).toMatchObject({
      name: 'ADA',
      count: 2,
      bookingIds: ['b2', 'b1'],
      lastDate: '2026-11-13',
    })
  })

  it('caps the customer list at 500 and reports truncation', async () => {
    const rows = Array.from({ length: 501 }, (_, i) => ({
      ...CUSTOMER_ROW,
      id: `c${i}`,
      name: `CUSTOMER ${i}`,
      emailKey: `c${i}@example.com`,
    }))
    prisma.customer.findMany.mockResolvedValue(rows)
    prisma.booking.groupBy.mockResolvedValue([])
    prisma.wooOrder.groupBy.mockResolvedValue([])
    prisma.event.groupBy.mockResolvedValue([])
    prisma.customerMembership.groupBy.mockResolvedValue([])

    const res = await GET(request('http://localhost/api/admin/customers?venueId=v1'))
    const body = await res.json()
    expect(body.truncated).toBe(true)
    expect(body.customers).toHaveLength(500)
  })

  it('returns showHidden=1 rows including hidden customers', async () => {
    prisma.customer.findMany.mockResolvedValue([
      { ...CUSTOMER_ROW, id: 'hidden', name: 'HIDDEN PERSON', deletedAt: new Date('2026-10-01T00:00:00Z'), emailKey: null },
    ])
    prisma.booking.groupBy.mockResolvedValue([])
    prisma.wooOrder.groupBy.mockResolvedValue([])
    prisma.event.groupBy.mockResolvedValue([])
    prisma.customerMembership.findMany.mockResolvedValue([])

    const res = await GET(request('http://localhost/api/admin/customers?venueId=v1&showHidden=1'))
    const body = await res.json()
    expect(body.customers[0]).toMatchObject({ id: 'hidden', hidden: true })
    expect(prisma.customer.findMany.mock.calls[0][0].where).not.toHaveProperty('deletedAt')
  })
})
