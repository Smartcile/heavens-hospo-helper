import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, canAccess } = vi.hoisted(() => ({
  prisma: {
    customer: { findFirst: vi.fn(), update: vi.fn() },
    booking: { findMany: vi.fn(), count: vi.fn() },
    wooOrder: { findMany: vi.fn(), count: vi.fn() },
    event: { findMany: vi.fn(), count: vi.fn() },
    customerMembership: { findMany: vi.fn(), count: vi.fn() },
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

import { GET, PUT, DELETE } from './route'

const params = { params: { id: 'c1' } }

function request(method: string, body?: unknown, cookie?: string) {
  const headers = new Headers()
  if (body !== undefined) headers.set('Content-Type', 'application/json')
  if (cookie) headers.set('cookie', cookie)
  return new NextRequest('http://localhost/api/admin/customers/c1', {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

const CUSTOMER = {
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
  getServerSession.mockResolvedValue({
    user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'], name: 'ADMIN' },
  })
  guardAccess.mockResolvedValue(null)
  canAccess.mockResolvedValue(true)
  prisma.customer.findFirst.mockResolvedValue(CUSTOMER)
  prisma.booking.findMany.mockResolvedValue([
    {
      id: 'b1',
      date: new Date('2026-11-12T00:00:00Z'),
      startTime: '18:00',
      endTime: '20:00',
      partySize: 2,
      status: 'CONFIRMED',
      source: 'PHONE',
      notes: null,
    },
  ])
  prisma.wooOrder.findMany.mockResolvedValue([
    {
      id: 'o1',
      wooOrderId: null,
      orderNumber: 'M-0001',
      source: 'MANUAL',
      serviceDate: new Date('2026-11-20T00:00:00Z'),
      serviceTime: '18:00',
      opStatus: 'CONFIRMED',
      status: 'PROCESSING',
      totalAmount: 50,
      partySize: 2,
      fulfillmentType: 'DINE_IN',
    },
  ])
  prisma.event.findMany.mockResolvedValue([
    {
      id: 'e1',
      name: 'WEDDING',
      eventDate: new Date('2026-12-01T00:00:00Z'),
      startTime: '17:00',
      endTime: '23:00',
      status: 'DRAFT',
      guestCount: 80,
    },
  ])
  prisma.customerMembership.findMany.mockResolvedValue([
    {
      id: 'm1',
      membershipNumber: '444',
      firstName: 'Ada',
      lastName: 'Lovelace',
      isActive: true,
      source: 'MANUAL',
      group: { name: 'RAYC' },
    },
  ])
  prisma.booking.count.mockResolvedValue(1)
  prisma.wooOrder.count.mockResolvedValue(1)
  prisma.event.count.mockResolvedValue(1)
  prisma.customerMembership.count.mockResolvedValue(1)
  prisma.customer.update.mockResolvedValue({ ...CUSTOMER, name: 'ADA BYRON' })
})

describe('GET /api/admin/customers/[id]', () => {
  it('returns the customer with the unified timeline and counts', async () => {
    const res = await GET(request('GET'), params)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.canEdit).toBe(true)
    expect(body.canCelebrate).toBe(true)
    expect(body.counts).toEqual({ bookings: 1, orders: 1, events: 1, memberships: 1 })
    expect(body.timeline.bookings[0]).toMatchObject({ id: 'b1', date: '2026-11-12' })
    expect(body.timeline.orders[0]).toMatchObject({ id: 'o1', ref: 'M-0001', serviceDate: '2026-11-20' })
    expect(body.timeline.events[0]).toMatchObject({ id: 'e1', eventDate: '2026-12-01' })
    expect(body.timeline.memberships[0]).toMatchObject({
      id: 'm1',
      groupName: 'RAYC',
      membershipNumber: '444',
    })
  })

  it('exposes canCelebrate only when the venue has customers.view AND performance.giftcards.view', async () => {
    canAccess.mockImplementation(async (_s: unknown, _r: unknown, key: string) => key === 'customers.customers.edit')
    const editOnly = await GET(request('GET'), params)
    expect((await editOnly.json()).canCelebrate).toBe(false)

    canAccess.mockImplementation(
      async (_s: unknown, _r: unknown, key: string) =>
        key === 'customers.customers.view' || key === 'performance.giftcards.view',
    )
    const viewOnly = await GET(request('GET'), params)
    const viewBody = await viewOnly.json()
    expect(viewBody.canCelebrate).toBe(true)
    expect(viewBody.canEdit).toBe(false)
  })

  it('hides canCelebrate when gift-card view is absent, even for customer editors', async () => {
    canAccess.mockImplementation(async (_s: unknown, _r: unknown, key: string) =>
      key === 'customers.customers.edit' || key === 'customers.customers.view',
    )
    const res = await GET(request('GET'), params)
    const body = await res.json()
    expect(body.canEdit).toBe(true)
    expect(body.canCelebrate).toBe(false)
  })

  it('lets a multi-venue session read customers across all accessible venues', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1', 'v2'], name: 'M' },
    })
    await GET(request('GET', undefined, 'admin-active-venue=v2'), params)
    expect(prisma.customer.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'c1', venueId: { in: ['v1', 'v2'] } } }),
    )
  })

  it('404s a customer outside the accessible venues', async () => {
    prisma.customer.findFirst.mockResolvedValue(null)
    const res = await GET(request('GET'), params)
    expect(res.status).toBe(404)
  })
})

describe('PUT /api/admin/customers/[id]', () => {
  it('edits the contact fields and re-derives the match keys', async () => {
    prisma.customer.findFirst
      .mockResolvedValueOnce(CUSTOMER) // target lookup
      .mockResolvedValueOnce(null) // email conflict lookup

    const res = await PUT(
      request('PUT', { name: 'ada byron', email: 'Byron@Example.com', phone: '+64 21 999 0000' }),
      params,
    )
    expect(res.status).toBe(200)
    expect(prisma.customer.update).toHaveBeenCalledWith({
      where: { id: 'c1' },
      data: {
        name: 'ADA BYRON',
        email: 'Byron@Example.com',
        phone: '+64 21 999 0000',
        notes: null,
        emailKey: 'byron@example.com',
        phoneKey: '0219990000',
      },
      select: expect.anything(),
    })
  })

  it('409s when the emailKey belongs to another customer', async () => {
    prisma.customer.findFirst
      .mockResolvedValueOnce(CUSTOMER)
      .mockResolvedValueOnce({ id: 'other' })

    const res = await PUT(request('PUT', { email: 'taken@example.com' }), params)
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'EMAIL ALREADY IN USE' })
    expect(prisma.customer.update).not.toHaveBeenCalled()
  })

  it('422s a blank name', async () => {
    const res = await PUT(request('PUT', { name: '   ' }), params)
    expect(res.status).toBe(422)
  })

  it('422s a non-string or null name instead of storing "NULL"', async () => {
    const numeric = await PUT(request('PUT', { name: 123 }), params)
    expect(numeric.status).toBe(422)
    const nulled = await PUT(request('PUT', { name: null }), params)
    expect(nulled.status).toBe(422)
    expect(prisma.customer.update).not.toHaveBeenCalled()
  })

  it('requires edit permission', async () => {
    guardAccess.mockResolvedValue(new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 }))
    const res = await PUT(request('PUT', { name: 'ADA' }), params)
    expect(res.status).toBe(403)
  })
})

describe('DELETE /api/admin/customers/[id]', () => {
  it('soft-deletes and clears emailKey (never hard deletes)', async () => {
    const res = await DELETE(request('DELETE'), params)
    expect(res.status).toBe(200)
    expect(prisma.customer.update).toHaveBeenCalledWith({
      where: { id: 'c1' },
      data: { deletedAt: expect.any(Date), emailKey: null },
    })
  })

  it('404s an already hidden customer', async () => {
    prisma.customer.findFirst.mockResolvedValue(null)
    const res = await DELETE(request('DELETE'), params)
    expect(res.status).toBe(404)
  })
})

describe('GET /api/admin/customers/[id] — review request capability (#537)', () => {
  it('exposes canRequestReview only when feedback.requests.manage is granted', async () => {
    canAccess.mockImplementation(async (_s: unknown, _r: unknown, key: string) =>
      key === 'customers.customers.view',
    )
    const without = await GET(request('GET'), params)
    expect((await without.json()).canRequestReview).toBe(false)

    canAccess.mockImplementation(async (_s: unknown, _r: unknown, key: string) =>
      key === 'customers.customers.view' || key === 'feedback.requests.manage',
    )
    const withGrant = await GET(request('GET'), params)
    expect((await withGrant.json()).canRequestReview).toBe(true)
  })
})
