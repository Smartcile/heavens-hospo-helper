import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, canAccess, guardAccess, areaVisible, guardRoomOccupancy } =
  vi.hoisted(() => ({
    prisma: {
      booking: { findFirst: vi.fn(), update: vi.fn() },
      bookingTable: { deleteMany: vi.fn(), createMany: vi.fn() },
    },
    getServerSession: vi.fn(),
    canAccess: vi.fn(),
    guardAccess: vi.fn(),
    areaVisible: vi.fn(),
    guardRoomOccupancy: vi.fn(),
  }))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ canAccess, guardAccess }))
vi.mock('@/lib/area-scope.server', () => ({ areaVisibleToVenue: areaVisible }))
vi.mock('@/lib/room-occupancy.server', () => ({ guardRoomOccupancy }))

import { PUT } from '@/app/api/admin/bookings/[id]/route'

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
  prisma.bookingTable.deleteMany.mockResolvedValue({ count: 0 })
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
      body: { error: 'OVERRIDE REASON MUST BE AT LEAST 10 CHARACTERS' },
    })
    const res = await PUT(
      request({ startTime: '19:00', occupancyOverrideReason: 'TOO SHORT' }),
      params,
    )
    expect(res.status).toBe(400)
    expect(prisma.booking.update).not.toHaveBeenCalled()
  })
})
