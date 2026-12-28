import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: {
    customer: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
    booking: { findMany: vi.fn(), updateMany: vi.fn() },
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

import { POST } from './route'

function request(body: unknown) {
  return new NextRequest('http://localhost/api/admin/customers/link-bookings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const BOOKING = {
  id: 'b1',
  venueId: 'v1',
  contactName: 'ADA',
  contactPhone: '021 555 1234',
  contactEmail: null,
  notes: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({
    user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'], name: 'ADMIN' },
  })
  guardAccess.mockResolvedValue(null)
  prisma.customer.findFirst.mockResolvedValue({ id: 'c1', venueId: 'v1' })
  prisma.customer.findMany.mockResolvedValue([])
  prisma.customer.create.mockResolvedValue({ id: 'c-new' })
  prisma.customer.update.mockResolvedValue({})
  prisma.booking.findMany.mockResolvedValue([BOOKING])
  prisma.booking.updateMany.mockResolvedValue({ count: 1 })
})

describe('POST /api/admin/customers/link-bookings', () => {
  it('links bookings to an explicit customer, skipping already-linked/foreign rows', async () => {
    const res = await POST(request({ bookingIds: ['b1', 'b2'], customerId: 'c1' }))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, linked: 1, skipped: 1, customerId: 'c1' })
    expect(prisma.customer.findFirst).toHaveBeenCalledWith({
      where: { id: 'c1', venueId: { in: ['v1'] }, deletedAt: null },
      select: { id: true, venueId: true },
    })
    expect(prisma.booking.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['b1'] }, venueId: 'v1', deletedAt: null, customerId: null },
      data: { customerId: 'c1' },
    })
  })

  it('resolves or creates a customer per booking when no customerId is given', async () => {
    const res = await POST(request({ bookingIds: ['b1'] }))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, linked: 1, skipped: 0 })
    expect(prisma.customer.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ venueId: 'v1', name: 'ADA', phoneKey: '0215551234' }),
    })
    expect(prisma.booking.updateMany).toHaveBeenCalledWith({
      where: { id: 'b1', deletedAt: null, customerId: null },
      data: { customerId: 'c-new' },
    })
  })

  it('reuses an existing customer match instead of creating a duplicate', async () => {
    prisma.customer.findMany.mockResolvedValue([
      { id: 'c-existing', name: 'ADA', emailKey: null, phoneKey: '0215551234' },
    ])
    const res = await POST(request({ bookingIds: ['b1'] }))
    expect(res.status).toBe(200)
    expect(prisma.customer.create).not.toHaveBeenCalled()
    expect(prisma.booking.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { customerId: 'c-existing' } }),
    )
  })

  it('createNew forces one fresh customer per contact group', async () => {
    prisma.booking.findMany.mockResolvedValue([
      BOOKING,
      { ...BOOKING, id: 'b2', contactPhone: '+64 21 555 1234' },
      { ...BOOKING, id: 'b3', contactName: 'BOB', contactPhone: '021 999 8888' },
    ])
    prisma.booking.updateMany
      .mockResolvedValueOnce({ count: 2 })
      .mockResolvedValueOnce({ count: 1 })

    const res = await POST(request({ bookingIds: ['b1', 'b2', 'b3'], createNew: true }))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, linked: 3, skipped: 0, created: 2 })
    expect(prisma.customer.create).toHaveBeenCalledTimes(2)
  })

  it('skips SPACE HOLD bookings', async () => {
    prisma.booking.findMany.mockResolvedValue([{ ...BOOKING, notes: 'SPACE HOLD' }])
    const res = await POST(request({ bookingIds: ['b1'] }))
    expect(await res.json()).toMatchObject({ ok: true, linked: 0, skipped: 1 })
    expect(prisma.customer.create).not.toHaveBeenCalled()
    expect(prisma.booking.updateMany).not.toHaveBeenCalled()
  })

  it('422s over the 200-booking cap and empty ids', async () => {
    const ids = Array.from({ length: 201 }, (_, i) => `b${i}`)
    const tooMany = await POST(request({ bookingIds: ids }))
    expect(tooMany.status).toBe(422)
    expect(prisma.booking.findMany).not.toHaveBeenCalled()

    expect((await POST(request({ bookingIds: [] }))).status).toBe(422)
    expect((await POST(request({}))).status).toBe(422)
  })

  it('404s an explicit customer outside the accessible venues and locks managers', async () => {
    prisma.customer.findFirst.mockResolvedValue(null)
    const res = await POST(request({ bookingIds: ['b1'], customerId: 'c-other' }))
    expect(res.status).toBe(404)

    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v2', availableVenueIds: ['v2'], name: 'M' },
    })
    await POST(request({ bookingIds: ['b1'] }))
    expect(prisma.booking.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ venueId: { in: ['v2'] } }),
      }),
    )
  })

  it('requires the edit grant', async () => {
    guardAccess.mockResolvedValue(new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 }))
    const res = await POST(request({ bookingIds: ['b1'] }))
    expect(res.status).toBe(403)
  })
})
