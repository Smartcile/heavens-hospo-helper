import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, guardRoomOccupancy, setupItemsUsableByVenue } = vi.hoisted(() => ({
  prisma: {
    booking: { findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    bookingTable: { findMany: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn() },
    calendarEvent: { updateMany: vi.fn() },
    customer: { findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
    $transaction: vi.fn(),
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  guardRoomOccupancy: vi.fn(),
  setupItemsUsableByVenue: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/room-occupancy.server', () => ({ guardRoomOccupancy }))
vi.mock('@/lib/floorplan-scope.server', () => ({ setupItemsUsableByVenue }))

import { POST } from '@/app/api/admin/bookings/[id]/restore/route'

const params = { params: { id: 'b1' } }

function request(body: unknown = {}): NextRequest {
  return new NextRequest('http://localhost/api/admin/bookings/b1/restore', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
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
  guardAccess.mockResolvedValue(null)
  prisma.booking.findFirst.mockResolvedValue({
    id: 'b1',
    venueId: 'v1',
    date: new Date('2026-11-26T00:00:00Z'),
    startTime: '18:00',
    endTime: '20:00',
    areaId: 'a1',
    status: 'CONFIRMED',
    deletedAt: new Date('2026-11-20T00:00:00Z'),
    calendarEventId: 'ce1',
    events: [{ id: 'e1' }],
  })
  prisma.bookingTable.findMany.mockResolvedValue([])
  prisma.booking.findMany.mockResolvedValue([])
  prisma.booking.update.mockResolvedValue({ id: 'b1' })
  prisma.calendarEvent.updateMany.mockResolvedValue({ count: 1 })
  prisma.customer.findMany.mockResolvedValue([])
  prisma.customer.create.mockResolvedValue({ id: 'c-new' })
  prisma.customer.update.mockResolvedValue({})
  prisma.$transaction.mockResolvedValue([])
  setupItemsUsableByVenue.mockResolvedValue(true)
  guardRoomOccupancy.mockResolvedValue({ ok: true, stamps: null, areaName: 'ROOM A' })
})

describe('POST /api/admin/bookings/[id]/restore — room occupancy (#305)', () => {
  it('refuses a restore into an occupied room and writes nothing', async () => {
    guardRoomOccupancy.mockResolvedValue({ ok: false, status: 409, body: BLOCK })
    const res = await POST(request(), params)
    expect(res.status).toBe(409)
    expect(guardRoomOccupancy).toHaveBeenCalledWith(
      expect.objectContaining({
        areaId: 'a1',
        exclude: { bookingIds: ['b1'], eventIds: ['e1'] },
      }),
    )
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('restores a clean booking', async () => {
    const res = await POST(request(), params)
    expect(res.status).toBe(200)
    expect(prisma.$transaction).toHaveBeenCalled()
  })

  it('stamps a valid ADMIN override on the restored booking', async () => {
    const stamps = {
      occupancyOverrideAt: new Date('2026-12-01T09:00:00Z'),
      occupancyOverrideById: 'u1',
      occupancyOverrideByName: 'ADMIN ONE',
      occupancyOverrideReason: 'APPROVED BY THE OWNER',
      occupancyOverrideBlockers: [],
    }
    guardRoomOccupancy.mockResolvedValue({ ok: true, stamps, areaName: 'ROOM A' })
    const res = await POST(request({ occupancyOverrideReason: 'APPROVED BY THE OWNER' }), params)
    expect(res.status).toBe(200)
    expect(prisma.booking.update).toHaveBeenCalledWith({
      where: { id: 'b1' },
      data: { deletedAt: null, ...stamps },
    })
  })

  it('links a legacy booking with no customer on restore (#119)', async () => {
    prisma.booking.findFirst.mockResolvedValue({
      id: 'b1',
      venueId: 'v1',
      date: new Date('2026-11-26T00:00:00Z'),
      startTime: '18:00',
      endTime: '20:00',
      areaId: 'a1',
      status: 'CANCELLED',
      deletedAt: new Date('2026-11-20T00:00:00Z'),
      contactName: 'ADA',
      contactPhone: '021 555 1234',
      contactEmail: null,
      notes: null,
      customerId: null,
      events: [],
    })
    prisma.customer.findMany.mockResolvedValue([
      { id: 'c1', name: 'ADA', emailKey: null, phoneKey: '0215551234' },
    ])
    const res = await POST(request(), params)
    expect(res.status).toBe(200)
    expect(prisma.booking.update).toHaveBeenCalledWith({
      where: { id: 'b1' },
      data: { deletedAt: null, customerId: 'c1' },
    })
  })

  it('keeps an existing customer link on restore (does not re-resolve)', async () => {
    prisma.booking.findFirst.mockResolvedValue({
      id: 'b1',
      venueId: 'v1',
      date: new Date('2026-11-26T00:00:00Z'),
      startTime: '18:00',
      endTime: '20:00',
      areaId: 'a1',
      status: 'CANCELLED',
      deletedAt: new Date('2026-11-20T00:00:00Z'),
      contactName: 'ADA',
      contactPhone: '021 555 1234',
      contactEmail: null,
      notes: null,
      customerId: 'c-existing',
      events: [],
    })
    await POST(request(), params)
    expect(prisma.customer.findMany).not.toHaveBeenCalled()
    expect(prisma.booking.update.mock.calls[0][0].data).not.toHaveProperty('customerId')
  })

  it('does not check a non-occupying booking', async () => {
    prisma.booking.findFirst.mockResolvedValue({
      id: 'b1',
      venueId: 'v1',
      date: new Date('2026-11-26T00:00:00Z'),
      startTime: '18:00',
      endTime: '20:00',
      areaId: 'a1',
      status: 'CANCELLED',
      deletedAt: new Date('2026-11-20T00:00:00Z'),
      events: [],
    })
    await POST(request(), params)
    expect(guardRoomOccupancy).not.toHaveBeenCalled()
  })
})

describe('POST /api/admin/bookings/[id]/restore — table scope (#318)', () => {
  it('refuses a re-seat onto another venue’s table and writes nothing', async () => {
    setupItemsUsableByVenue.mockResolvedValue(false)

    const res = await POST(request({ tableIds: ['foreign-table'] }), params)

    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'UNKNOWN TABLE' })
    expect(setupItemsUsableByVenue).toHaveBeenCalledWith(['foreign-table'], 'v1')
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prisma.booking.update).not.toHaveBeenCalled()
  })

  it('restores onto tables this venue may use', async () => {
    const res = await POST(request({ tableIds: ['t1'] }), params)

    expect(res.status).toBe(200)
    expect(setupItemsUsableByVenue).toHaveBeenCalledWith(['t1'], 'v1')
    expect(prisma.$transaction).toHaveBeenCalled()
  })
})

describe('POST /api/admin/bookings/[id]/restore — calendar event (#292)', () => {
  it('revives the soft-deleted linked MANUAL event', async () => {
    const res = await POST(request(), params)

    expect(res.status).toBe(200)
    expect(prisma.calendarEvent.updateMany).toHaveBeenCalledWith({
      where: { id: 'ce1', source: 'MANUAL', deletedAt: { not: null } },
      data: { deletedAt: null },
    })
    // booking update + event revive, in the same transaction.
    const txn = prisma.$transaction.mock.calls[0][0]
    expect(Array.isArray(txn)).toBe(true)
    expect(txn).toHaveLength(2)
  })

  it('leaves a live event alone (conditional revive only)', async () => {
    prisma.calendarEvent.updateMany.mockResolvedValue({ count: 0 })

    const res = await POST(request(), params)

    expect(res.status).toBe(200)
    expect(prisma.calendarEvent.updateMany).toHaveBeenCalledWith({
      where: { id: 'ce1', source: 'MANUAL', deletedAt: { not: null } },
      data: { deletedAt: null },
    })
  })

  it('writes no event when the booking has no calendar link', async () => {
    prisma.booking.findFirst.mockResolvedValue({
      id: 'b1',
      venueId: 'v1',
      date: new Date('2026-11-26T00:00:00Z'),
      startTime: '18:00',
      endTime: '20:00',
      areaId: 'a1',
      status: 'CONFIRMED',
      deletedAt: new Date('2026-11-20T00:00:00Z'),
      calendarEventId: null,
      events: [],
    })

    const res = await POST(request(), params)

    expect(res.status).toBe(200)
    expect(prisma.calendarEvent.updateMany).not.toHaveBeenCalled()
  })
})
