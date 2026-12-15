import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, venueFromApiKey, availabilityForDate, seatPartyOnServicePlan, guardRoomOccupancy } =
  vi.hoisted(() => ({
    prisma: {
      service: { findFirst: vi.fn() },
      floorPlanSetup: { findFirst: vi.fn() },
      calendarEvent: { create: vi.fn() },
      booking: { create: vi.fn() },
      customer: { findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
    },
    venueFromApiKey: vi.fn(),
    availabilityForDate: vi.fn(),
    seatPartyOnServicePlan: vi.fn(),
    guardRoomOccupancy: vi.fn(),
  }))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/public-api', () => ({ venueFromApiKey }))
vi.mock('@/lib/service-availability', () => ({ availabilityForDate }))
vi.mock('@/lib/service-seating.server', () => ({
  seatPartyOnServicePlan,
  seatFailureMessage: () => 'NOT SEATED',
}))
vi.mock('@/lib/room-occupancy.server', () => ({ guardRoomOccupancy }))

import { POST } from '@/app/api/public/bookings/route'

const BODY = {
  serviceId: 'svc1',
  date: '2026-12-12',
  time: '18:00',
  partySize: 4,
  name: 'SMITH',
}

function request(body: unknown = BODY): NextRequest {
  return new NextRequest('http://localhost/api/public/bookings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ho_test' },
    body: JSON.stringify(body),
  })
}

const BLOCK = {
  error: 'ROOM BLOCKED — FUNCTION ROOM',
  code: 'ROOM_BLOCKED' as const,
  canOverride: false,
  blockers: [
    {
      source: 'IVVY',
      id: 'ce1',
      roomId: 'a1',
      roomName: 'FUNCTION ROOM',
      title: 'SMITH WEDDING',
      startsAt: '2026-12-12 18:00',
      endsAt: '2026-12-12 23:00',
      allDay: false,
      href: '/admin/calendar',
    },
  ],
}

beforeEach(() => {
  vi.clearAllMocks()
  venueFromApiKey.mockResolvedValue({ id: 'v1', name: 'TEST VENUE' })
  prisma.service.findFirst.mockResolvedValue({
    id: 'svc1',
    venueId: 'v1',
    tablePlanSetupId: 's1',
    slots: [],
    exceptions: [],
  })
  availabilityForDate.mockResolvedValue([
    {
      service: { id: 'svc1' },
      resolved: { closed: false, slots: [{ startTime: '18:00', endTime: '20:00' }] },
      totals: [{ startTime: '18:00', available: true, remaining: 40 }],
    },
  ])
  seatPartyOnServicePlan.mockResolvedValue({
    ok: true,
    setupId: 's1',
    setupName: 'FUNCTION ROOM PLAN',
    floorPlanSlug: 'main',
    itemIds: ['t1', 't2'],
  })
  prisma.floorPlanSetup.findFirst.mockResolvedValue({ areaId: 'a1' })
  prisma.calendarEvent.create.mockResolvedValue({ id: 'cal1' })
  prisma.booking.create.mockResolvedValue({ id: 'b1', startTime: '18:00', endTime: '20:00', partySize: 4, status: 'CONFIRMED' })
  prisma.customer.findMany.mockResolvedValue([])
  prisma.customer.create.mockResolvedValue({ id: 'c-new' })
  prisma.customer.update.mockResolvedValue({})
  guardRoomOccupancy.mockResolvedValue({ ok: true, stamps: null, areaName: 'FUNCTION ROOM' })
})

describe('POST /api/public/bookings — room occupancy (#305)', () => {
  it('refuses a reservation into an occupied room, before any write, with no override', async () => {
    guardRoomOccupancy.mockResolvedValue({ ok: false, status: 409, body: BLOCK })

    const res = await POST(request())

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual(BLOCK)
    expect(guardRoomOccupancy).toHaveBeenCalledWith({
      areaId: 'a1',
      dateKey: '2026-12-12',
      startTime: '18:00',
      endTime: '20:00',
      role: 'PUBLIC',
      allowOverride: false,
      actingVenueId: 'v1',
    })
    expect(prisma.calendarEvent.create).not.toHaveBeenCalled()
    expect(prisma.booking.create).not.toHaveBeenCalled()
  })

  it('stamps the seated room on the calendar event and booking for a clean save', async () => {
    const res = await POST(request())

    expect(res.status).toBe(201)
    expect(prisma.calendarEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ areaId: 'a1' }),
    })
    expect(prisma.booking.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ areaId: 'a1', seatingSetupId: 's1' }),
      include: expect.anything(),
    })
  })
})

describe('POST /api/public/bookings — customer link (#119)', () => {
  it('links the booking to a matched customer', async () => {
    prisma.customer.findMany.mockResolvedValue([
      { id: 'c1', name: 'SMITH', emailKey: 'smith@example.com', phoneKey: null },
    ])
    const res = await POST(request({ ...BODY, phone: '021 555 1234', email: 'smith@example.com' }))
    expect(res.status).toBe(201)
    expect(prisma.booking.create.mock.calls[0][0].data.customerId).toBe('c1')
  })

  it('creates a customer when no match exists', async () => {
    prisma.customer.findMany.mockResolvedValue([])
    prisma.customer.create.mockResolvedValue({ id: 'c-new' })
    const res = await POST(request({ ...BODY, phone: '021 555 1234' }))
    expect(res.status).toBe(201)
    expect(prisma.customer.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ venueId: 'v1', phoneKey: '0215551234' }),
    })
    expect(prisma.booking.create.mock.calls[0][0].data.customerId).toBe('c-new')
  })

  it('never fails the booking when the resolver throws', async () => {
    prisma.customer.findMany.mockRejectedValue(new Error('DB DOWN'))
    const res = await POST(request({ ...BODY, phone: '021 555 1234' }))
    expect(res.status).toBe(201)
    expect(prisma.booking.create.mock.calls[0][0].data.customerId).toBeNull()
  })
})
