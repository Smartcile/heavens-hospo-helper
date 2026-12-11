import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, guardRoomOccupancy } = vi.hoisted(() => ({
  prisma: {
    area: { findFirst: vi.fn() },
    areaVenue: { findMany: vi.fn() },
    venue: { findMany: vi.fn() },
    service: { findFirst: vi.fn() },
    floorPlanSetup: { findFirst: vi.fn() },
    booking: { create: vi.fn() },
    calendarEvent: { update: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  guardRoomOccupancy: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess }))
vi.mock('@/lib/room-occupancy.server', () => ({ guardRoomOccupancy }))

import { POST } from '@/app/api/admin/bookings/route'

function holdRequest(
  areaId: string | null,
  overrideReason?: string,
  extra: Record<string, unknown> = {},
): NextRequest {
  return new NextRequest('http://localhost/api/admin/bookings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      hold: true,
      date: '2026-11-26',
      startTime: '18:00',
      endTime: '20:00',
      partySize: 6,
      contactName: 'JONES',
      areaId,
      ...(overrideReason !== undefined ? { occupancyOverrideReason: overrideReason } : {}),
      ...extra,
    }),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  guardAccess.mockResolvedValue(null)
  getServerSession.mockResolvedValue({
    user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'], name: 'MANAGER ONE' },
  })
  prisma.area.findFirst.mockResolvedValue({ id: 'a1' })
  prisma.areaVenue.findMany.mockResolvedValue([])
  prisma.venue.findMany.mockResolvedValue([])
  prisma.booking.create.mockImplementation(async ({ data }: { data: unknown }) => ({ id: 'b1', ...(data as object) }))
  guardRoomOccupancy.mockResolvedValue({ ok: true, stamps: null, areaName: 'ROOM A' })
})

describe('POST /api/admin/bookings — room hold (#189)', () => {
  it('creates a room hold without a service and stamps the room', async () => {
    const res = await POST(holdRequest('a1'))
    expect(res.status).toBe(201)
    expect(prisma.booking.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ areaId: 'a1', contactName: 'JONES', notes: 'SPACE HOLD', source: 'PHONE' }),
      include: { tables: true },
    })
  })

  it('stamps the hold marker server-side even if the client sends its own source/notes', async () => {
    const req = new NextRequest('http://localhost/api/admin/bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hold: true,
        date: '2026-11-26',
        startTime: '18:00',
        endTime: '20:00',
        partySize: 6,
        contactName: 'JONES',
        areaId: 'a1',
        source: 'ONLINE',
        notes: 'NOT A HOLD',
      }),
    })
    const res = await POST(req)
    expect(res.status).toBe(201)
    expect(prisma.booking.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ notes: 'SPACE HOLD', source: 'PHONE' }),
      include: { tables: true },
    })
  })

  it('rejects a room the venue does not own or share', async () => {
    prisma.area.findFirst.mockResolvedValue(null)
    const res = await POST(holdRequest('other-venue-room'))
    expect(res.status).toBe(400)
    expect(prisma.booking.create).not.toHaveBeenCalled()
  })
})

describe('POST /api/admin/bookings — room occupancy (#305)', () => {
  const BLOCK_BODY = {
    error: 'ROOM BLOCKED — ROOM A',
    code: 'ROOM_BLOCKED' as const,
    canOverride: false,
    blockers: [
      {
        source: 'IVVY' as const,
        id: 'ce1',
        roomId: 'a1',
        roomName: 'ROOM A',
        title: 'SMITH WEDDING',
        startsAt: '2026-11-26 18:00',
        endsAt: '2026-11-26 20:00',
        allDay: false,
        href: '/admin/calendar',
      },
      {
        source: 'BOOKING' as const,
        id: 'b1',
        roomId: 'a1',
        roomName: 'ROOM A',
        title: 'JONES',
        startsAt: '2026-11-26 19:00',
        endsAt: '2026-11-26 21:00',
        allDay: false,
        href: '/admin/ops?tab=bookings',
      },
      {
        source: 'EVENT' as const,
        id: 'e1',
        roomId: 'a1',
        roomName: 'ROOM A',
        title: 'WEDDING',
        startsAt: '2026-11-26 17:00',
        endsAt: '2026-11-26 22:00',
        allDay: false,
        href: '/admin/events?tab=events',
      },
    ],
  }

  function adminSession() {
    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'], name: 'ADMIN ONE' },
    })
  }

  it('returns the 409 contract and writes nothing when the room is blocked', async () => {
    guardRoomOccupancy.mockResolvedValue({ ok: false, status: 409, body: BLOCK_BODY })
    const res = await POST(holdRequest('a1'))
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual(BLOCK_BODY)
    expect(prisma.booking.create).not.toHaveBeenCalled()
    expect(prisma.calendarEvent.update).not.toHaveBeenCalled()
  })

  it('lets an ADMIN override and stamps the booking', async () => {
    adminSession()
    const stamps = {
      occupancyOverrideAt: new Date('2026-12-01T09:00:00Z'),
      occupancyOverrideById: 'u1',
      occupancyOverrideByName: 'ADMIN ONE',
      occupancyOverrideReason: 'APPROVED BY THE OWNER',
      occupancyOverrideBlockers: BLOCK_BODY.blockers,
    }
    guardRoomOccupancy.mockResolvedValue({ ok: true, stamps, areaName: 'ROOM A' })
    const res = await POST(holdRequest('a1', 'APPROVED BY THE OWNER', { venueId: 'v1' }))
    expect(res.status).toBe(201)
    expect(guardRoomOccupancy).toHaveBeenCalledWith(
      expect.objectContaining({
        areaId: 'a1',
        role: 'ADMIN',
        reason: 'APPROVED BY THE OWNER',
      }),
    )
    expect(prisma.booking.create).toHaveBeenCalledWith({
      data: expect.objectContaining(stamps),
      include: { tables: true },
    })
  })

  it('a manager’s reason is ignored and the save stays blocked', async () => {
    guardRoomOccupancy.mockResolvedValue({
      ok: false,
      status: 409,
      body: { ...BLOCK_BODY, canOverride: false },
    })
    const res = await POST(holdRequest('a1', 'A perfectly long manager reason'))
    expect(res.status).toBe(409)
    expect(guardRoomOccupancy).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'MANAGER', reason: 'A perfectly long manager reason' }),
    )
    expect(prisma.booking.create).not.toHaveBeenCalled()
  })

  it('a too-short ADMIN reason returns 400 and writes nothing', async () => {
    adminSession()
    guardRoomOccupancy.mockResolvedValue({
      ok: false,
      status: 400,
      body: { error: 'OVERRIDE REASON MUST BE 10–500 CHARACTERS' },
    })
    const res = await POST(holdRequest('a1', 'TOO SHORT', { venueId: 'v1' }))
    expect(res.status).toBe(400)
    expect(prisma.booking.create).not.toHaveBeenCalled()
  })

  it('does not check when the booking resolves no room', async () => {
    const res = await POST(holdRequest(null))
    expect(res.status).toBe(201)
    expect(guardRoomOccupancy).not.toHaveBeenCalled()
  })

  it('resolves the room from the chosen setup before checking', async () => {
    prisma.floorPlanSetup.findFirst.mockResolvedValue({ areaId: 'a2' })
    guardRoomOccupancy.mockResolvedValue({ ok: false, status: 409, body: BLOCK_BODY })
    const res = await POST(holdRequest(null, undefined, { setupId: 's1' }))
    expect(res.status).toBe(409)
    expect(guardRoomOccupancy).toHaveBeenCalledWith(expect.objectContaining({ areaId: 'a2' }))
  })

  it('resolves the room from the service table plan before checking', async () => {
    prisma.service.findFirst.mockResolvedValue({
      slots: [{ dayOfWeek: 4, startTime: '06:00', endTime: '23:00' }],
      exceptions: [],
      bookingIntervalMinutes: 60,
      bookableTimes: null,
      tablePlanSetup: { areaId: 'a3' },
    })
    guardRoomOccupancy.mockResolvedValue({ ok: false, status: 409, body: BLOCK_BODY })
    const req = new NextRequest('http://localhost/api/admin/bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        date: '2026-11-26',
        startTime: '18:00',
        endTime: '20:00',
        partySize: 6,
        contactName: 'JONES',
        serviceId: 'svc1',
      }),
    })
    const res = await POST(req)
    expect(res.status).toBe(409)
    expect(guardRoomOccupancy).toHaveBeenCalledWith(expect.objectContaining({ areaId: 'a3' }))
    expect(prisma.booking.create).not.toHaveBeenCalled()
  })
})
