import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, canAccess, guardAccess, areaVisible, guardRoomOccupancy, setupItemsUsableByVenue } =
  vi.hoisted(() => ({
    prisma: {
      booking: { findFirst: vi.fn(), update: vi.fn(), count: vi.fn() },
      bookingTable: { deleteMany: vi.fn(), createMany: vi.fn() },
      wooOrder: { count: vi.fn() },
      calendarEvent: { updateMany: vi.fn() },
      customer: { findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
      $transaction: vi.fn(),
    },
    getServerSession: vi.fn(),
    canAccess: vi.fn(),
    guardAccess: vi.fn(),
    areaVisible: vi.fn(),
    guardRoomOccupancy: vi.fn(),
    setupItemsUsableByVenue: vi.fn(),
  }))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), canAccess, guardAccess }))
vi.mock('@/lib/area-scope.server', () => ({ areaVisibleToVenue: areaVisible }))
vi.mock('@/lib/room-occupancy.server', () => ({ guardRoomOccupancy }))
vi.mock('@/lib/floorplan-scope.server', () => ({ setupItemsUsableByVenue }))

import { PUT, DELETE } from '@/app/api/admin/bookings/[id]/route'

const params = { params: { id: 'b1' } }

function request(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/admin/bookings/b1', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const BOOKING = {
  id: 'b1',
  venueId: 'v1',
  date: new Date('2026-11-26T00:00:00Z'),
  startTime: '18:00',
  endTime: '20:00',
  areaId: 'a1',
  status: 'CONFIRMED',
  events: [{ id: 'e1' }],
}

const BLOCK = {
  error: 'ROOM BLOCKED — ROOM A',
  code: 'ROOM_BLOCKED' as const,
  canOverride: true,
  blockers: [],
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'], name: 'ADMIN ONE' },
  })
  canAccess.mockResolvedValue(true)
  guardAccess.mockResolvedValue(null)
  areaVisible.mockResolvedValue(true)
  prisma.booking.findFirst.mockResolvedValue(BOOKING)
  prisma.booking.update.mockResolvedValue({ id: 'b1' })
  prisma.booking.count.mockResolvedValue(0)
  prisma.bookingTable.deleteMany.mockResolvedValue({ count: 0 })
  prisma.wooOrder.count.mockResolvedValue(0)
  prisma.calendarEvent.updateMany.mockResolvedValue({ count: 1 })
  prisma.customer.findMany.mockResolvedValue([])
  prisma.customer.create.mockResolvedValue({ id: 'c-new' })
  prisma.customer.update.mockResolvedValue({})
  prisma.$transaction.mockImplementation(async (cb: (tx: typeof prisma) => unknown) => cb(prisma))
  setupItemsUsableByVenue.mockResolvedValue(true)
  guardRoomOccupancy.mockResolvedValue({ ok: true, stamps: null, areaName: 'ROOM A' })
})

describe('PUT /api/admin/bookings/[id] — room occupancy (#305)', () => {
  it('re-checks a changed time and excludes the booking and its linked Event', async () => {
    guardRoomOccupancy.mockResolvedValue({ ok: false, status: 409, body: BLOCK })
    const res = await PUT(request({ startTime: '19:00' }), params)
    expect(res.status).toBe(409)
    expect(guardRoomOccupancy).toHaveBeenCalledWith(
      expect.objectContaining({
        areaId: 'a1',
        dateKey: '2026-11-26',
        startTime: '19:00',
        endTime: '20:00',
        exclude: { bookingIds: ['b1'], eventIds: ['e1'] },
      }),
    )
    expect(prisma.booking.update).not.toHaveBeenCalled()
    expect(prisma.bookingTable.deleteMany).not.toHaveBeenCalled()
  })

  it('does not re-check a notes-only edit', async () => {
    const res = await PUT(request({ notes: 'ALLERGIES' }), params)
    expect(res.status).toBe(200)
    expect(guardRoomOccupancy).not.toHaveBeenCalled()
    expect(prisma.booking.update).toHaveBeenCalled()
  })

  it('does not re-check an in-occupying status move', async () => {
    const res = await PUT(request({ status: 'SEATED' }), params)
    expect(res.status).toBe(200)
    expect(guardRoomOccupancy).not.toHaveBeenCalled()
  })

  it('checks a non-occupying → occupying status transition', async () => {
    prisma.booking.findFirst.mockResolvedValue({ ...BOOKING, status: 'CANCELLED' })
    guardRoomOccupancy.mockResolvedValue({ ok: false, status: 409, body: BLOCK })
    const res = await PUT(request({ status: 'CONFIRMED' }), params)
    expect(res.status).toBe(409)
    expect(guardRoomOccupancy).toHaveBeenCalled()
  })

  it('does not check when the next status is non-occupying', async () => {
    guardRoomOccupancy.mockResolvedValue({ ok: false, status: 409, body: BLOCK })
    const res = await PUT(request({ status: 'CANCELLED' }), params)
    expect(res.status).toBe(200)
    expect(guardRoomOccupancy).not.toHaveBeenCalled()
  })

  it('checks a room move even with the same time', async () => {
    areaVisible.mockResolvedValue(true)
    guardRoomOccupancy.mockResolvedValue({ ok: false, status: 409, body: BLOCK })
    const res = await PUT(request({ areaId: 'a2' }), params)
    expect(res.status).toBe(409)
    expect(guardRoomOccupancy).toHaveBeenCalledWith(expect.objectContaining({ areaId: 'a2' }))
  })

  it('persists a valid ADMIN override and continues the save', async () => {
    const stamps = {
      occupancyOverrideAt: new Date('2026-12-01T09:00:00Z'),
      occupancyOverrideById: 'u1',
      occupancyOverrideByName: 'ADMIN ONE',
      occupancyOverrideReason: 'APPROVED BY THE OWNER',
      occupancyOverrideBlockers: [],
    }
    guardRoomOccupancy.mockResolvedValue({ ok: true, stamps, areaName: 'ROOM A' })
    const res = await PUT(
      request({ startTime: '19:00', occupancyOverrideReason: 'APPROVED BY THE OWNER' }),
      params,
    )
    expect(res.status).toBe(200)
    expect(prisma.booking.update).toHaveBeenCalledWith({
      where: { id: 'b1' },
      data: expect.objectContaining(stamps),
      include: expect.anything(),
    })
  })

  it('returns the 400 for a too-short ADMIN reason', async () => {
    guardRoomOccupancy.mockResolvedValue({
      ok: false,
      status: 400,
      body: { error: 'OVERRIDE REASON MUST BE 10–500 CHARACTERS' },
    })
    const res = await PUT(
      request({ startTime: '19:00', occupancyOverrideReason: 'TOO SHORT' }),
      params,
    )
    expect(res.status).toBe(400)
    expect(prisma.booking.update).not.toHaveBeenCalled()
  })
})

describe('PUT /api/admin/bookings/[id] — table scope (#318)', () => {
  it('refuses a table from another venue and leaves the seating untouched', async () => {
    setupItemsUsableByVenue.mockResolvedValue(false)

    const res = await PUT(request({ tableIds: ['foreign-table'] }), params)

    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'UNKNOWN TABLE' })
    expect(setupItemsUsableByVenue).toHaveBeenCalledWith(['foreign-table'], 'v1')
    expect(prisma.bookingTable.deleteMany).not.toHaveBeenCalled()
    expect(prisma.bookingTable.createMany).not.toHaveBeenCalled()
    expect(prisma.booking.update).not.toHaveBeenCalled()
  })

  it('re-resolves the customer when the contact changes (#119)', async () => {
    prisma.booking.findFirst.mockResolvedValue({
      ...BOOKING,
      contactName: 'ADA',
      contactPhone: '021 555 1234',
      contactEmail: null,
      notes: null,
      customerId: 'c-old',
    })
    prisma.customer.findMany.mockResolvedValue([
      { id: 'c-new', name: 'BOB', emailKey: null, phoneKey: '0219998888' },
    ])
    const res = await PUT(request({ contactName: 'BOB', contactPhone: '021 999 8888' }), params)
    expect(res.status).toBe(200)
    expect(prisma.booking.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ customerId: 'c-new' }) }),
    )
  })

  it('does not re-link on an unchanged contact save or a hold (#119)', async () => {
    prisma.booking.findFirst.mockResolvedValue({
      ...BOOKING,
      contactName: 'ADA',
      contactPhone: '021 555 1234',
      contactEmail: null,
      notes: null,
      customerId: 'c-old',
    })
    await PUT(request({ contactName: 'ADA', contactPhone: '021 555 1234', status: 'SEATED' }), params)
    expect(prisma.customer.findMany).not.toHaveBeenCalled()
    expect(prisma.booking.update.mock.calls[0][0].data).not.toHaveProperty('customerId')

    prisma.booking.findFirst.mockResolvedValue({
      ...BOOKING,
      contactName: 'ADA',
      contactPhone: '021 555 1234',
      contactEmail: null,
      notes: 'SPACE HOLD',
      customerId: null,
    })
    await PUT(request({ contactName: 'NEW NAME' }), params)
    expect(prisma.customer.findMany).not.toHaveBeenCalled()
    expect(prisma.booking.update.mock.calls[1][0].data).not.toHaveProperty('customerId')
  })

  it('keeps the existing customer link when the resolver fails on a changed contact (#119)', async () => {
    prisma.booking.findFirst.mockResolvedValue({
      ...BOOKING,
      contactName: 'ADA',
      contactPhone: '021 555 1234',
      contactEmail: null,
      notes: null,
      customerId: 'c-old',
    })
    prisma.customer.findMany.mockRejectedValue(new Error('DB DOWN'))
    const res = await PUT(request({ contactPhone: '021 999 8888' }), params)
    expect(res.status).toBe(200)
    expect(prisma.customer.findMany).toHaveBeenCalled()
    expect(prisma.booking.update.mock.calls[0][0].data).not.toHaveProperty('customerId')
  })

  it('clears the customer link when the new contact is genuinely empty (#119)', async () => {
    prisma.booking.findFirst.mockResolvedValue({
      ...BOOKING,
      contactName: 'ADA',
      contactPhone: '021 555 1234',
      contactEmail: 'ada@example.com',
      notes: null,
      customerId: 'c-old',
    })
    const res = await PUT(request({ contactName: '', contactEmail: '', contactPhone: '' }), params)
    expect(res.status).toBe(200)
    expect(prisma.customer.findMany).not.toHaveBeenCalled()
    expect(prisma.booking.update.mock.calls[0][0].data.customerId).toBeNull()
  })

  it('replaces the seating when every table belongs to this venue', async () => {
    const res = await PUT(request({ tableIds: ['t1', 't2'] }), params)

    expect(res.status).toBe(200)
    expect(prisma.bookingTable.deleteMany).toHaveBeenCalledWith({ where: { bookingId: 'b1' } })
    expect(prisma.bookingTable.createMany).toHaveBeenCalledWith({
      data: [
        { bookingId: 'b1', setupItemId: 't1' },
        { bookingId: 'b1', setupItemId: 't2' },
      ],
    })
  })
})

describe('DELETE /api/admin/bookings/[id] — booking calendar event (#292)', () => {
  const deleteRequest = () =>
    new NextRequest('http://localhost/api/admin/bookings/b1', { method: 'DELETE' })

  function deletedBooking(overrides: Record<string, unknown> = {}) {
    return { id: 'b1', venueId: 'v1', calendarEventId: 'ce1', ...overrides }
  }

  it('soft-deletes the booking and its MANUAL event in one transaction', async () => {
    prisma.booking.findFirst.mockResolvedValue(deletedBooking())

    const res = await DELETE(deleteRequest(), params)

    expect(res.status).toBe(200)
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(prisma.booking.update).toHaveBeenCalledWith({
      where: { id: 'b1' },
      data: { deletedAt: expect.any(Date) },
    })
    expect(prisma.booking.count).toHaveBeenCalledWith({
      where: { id: { not: 'b1' }, calendarEventId: 'ce1', deletedAt: null },
    })
    expect(prisma.wooOrder.count).toHaveBeenCalledWith({
      where: { calendarEventId: 'ce1', deletedAt: null },
    })
    expect(prisma.calendarEvent.updateMany).toHaveBeenCalledWith({
      where: { id: 'ce1', source: 'MANUAL', deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    })
    // The delete stamp is shared, so the booking and event go together.
    const bookingStamp = prisma.booking.update.mock.calls[0][0].data.deletedAt
    const eventStamp = prisma.calendarEvent.updateMany.mock.calls[0][0].data.deletedAt
    expect(eventStamp).toEqual(bookingStamp)
  })

  it('keeps the event when another live booking still references it', async () => {
    prisma.booking.findFirst.mockResolvedValue(deletedBooking())
    prisma.booking.count.mockResolvedValue(1)

    const res = await DELETE(deleteRequest(), params)

    expect(res.status).toBe(200)
    expect(prisma.booking.update).toHaveBeenCalled()
    expect(prisma.calendarEvent.updateMany).not.toHaveBeenCalled()
  })

  it('keeps the event when a live WooOrder still references it', async () => {
    prisma.booking.findFirst.mockResolvedValue(deletedBooking())
    prisma.wooOrder.count.mockResolvedValue(1)

    const res = await DELETE(deleteRequest(), params)

    expect(res.status).toBe(200)
    expect(prisma.booking.update).toHaveBeenCalled()
    expect(prisma.calendarEvent.updateMany).not.toHaveBeenCalled()
  })

  it('uses a conditional write so an already-removed or non-MANUAL event is a no-op', async () => {
    prisma.booking.findFirst.mockResolvedValue(deletedBooking())
    prisma.calendarEvent.updateMany.mockResolvedValue({ count: 0 })

    const res = await DELETE(deleteRequest(), params)

    expect(res.status).toBe(200)
    expect(prisma.calendarEvent.updateMany).toHaveBeenCalledTimes(1)
    expect(prisma.calendarEvent.updateMany).toHaveBeenCalledWith({
      where: { id: 'ce1', source: 'MANUAL', deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    })
  })

  it('writes no event when the booking has no calendar link', async () => {
    prisma.booking.findFirst.mockResolvedValue(deletedBooking({ calendarEventId: null }))

    const res = await DELETE(deleteRequest(), params)

    expect(res.status).toBe(200)
    expect(prisma.booking.update).toHaveBeenCalled()
    expect(prisma.booking.count).not.toHaveBeenCalled()
    expect(prisma.wooOrder.count).not.toHaveBeenCalled()
    expect(prisma.calendarEvent.updateMany).not.toHaveBeenCalled()
  })

  it('refuses a manager deleting another venue’s booking and writes nothing', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v2', availableVenueIds: ['v2'] },
    })

    const res = await DELETE(deleteRequest(), params)

    expect(res.status).toBe(403)
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prisma.booking.update).not.toHaveBeenCalled()
    expect(prisma.calendarEvent.updateMany).not.toHaveBeenCalled()
  })
})
