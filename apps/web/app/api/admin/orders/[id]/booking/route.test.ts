import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, seatPartyOnServicePlan, guardRoomOccupancy } =
  vi.hoisted(() => ({
    prisma: {
      wooOrder: { findFirst: vi.fn(), update: vi.fn() },
      service: { findFirst: vi.fn(), findMany: vi.fn(), findUnique: vi.fn() },
      floorPlanSetup: { findFirst: vi.fn() },
      calendarEvent: { create: vi.fn() },
      booking: { create: vi.fn() },
      customer: { findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
    },
    getServerSession: vi.fn(),
    guardAccess: vi.fn(),
    seatPartyOnServicePlan: vi.fn(),
    guardRoomOccupancy: vi.fn(),
  }))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/service-seating.server', () => ({ seatPartyOnServicePlan }))
vi.mock('@/lib/room-occupancy.server', () => ({ guardRoomOccupancy }))

import { POST } from '@/app/api/admin/orders/[id]/booking/route'

const params = { params: { id: 'o1' } }

function request(): NextRequest {
  return new NextRequest('http://localhost/api/admin/orders/o1/booking', { method: 'POST' })
}

const BLOCK = {
  error: 'ROOM BLOCKED — ROOM A',
  code: 'ROOM_BLOCKED' as const,
  canOverride: false,
  blockers: [],
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'], name: 'ADMIN ONE' },
  })
  guardAccess.mockResolvedValue(null)
  prisma.wooOrder.findFirst.mockResolvedValue({
    id: 'o1',
    venueId: 'v1',
    bookingId: null,
    fulfillmentType: 'DINE_IN',
    serviceDate: new Date('2026-12-12T00:00:00Z'),
    serviceTime: '18:00',
    partySize: 6,
    customerName: 'SMITH',
    customerPhone: null,
    customerEmail: null,
    source: 'MANUAL',
    serviceId: 'svc1',
  })
  prisma.service.findFirst.mockResolvedValue({ id: 'svc1' })
  prisma.service.findUnique.mockResolvedValue({ slots: [], exceptions: [] })
  prisma.service.findMany.mockResolvedValue([])
  prisma.floorPlanSetup.findFirst.mockResolvedValue({ areaId: 'a1' })
  seatPartyOnServicePlan.mockResolvedValue({
    ok: true,
    setupId: 's1',
    itemIds: ['t1'],
    floorPlanSlug: 'main',
    setupName: 'LAYOUT',
  })
  prisma.calendarEvent.create.mockResolvedValue({ id: 'cal1' })
  prisma.booking.create.mockResolvedValue({ id: 'b1', tables: [] })
  prisma.wooOrder.update.mockResolvedValue({})
  prisma.customer.findMany.mockResolvedValue([])
  prisma.customer.create.mockResolvedValue({ id: 'c-new' })
  prisma.customer.update.mockResolvedValue({})
  guardRoomOccupancy.mockResolvedValue({ ok: true, stamps: null, areaName: 'ROOM A' })
})

describe('POST /api/admin/orders/[id]/booking — room occupancy (#305)', () => {
  it('stamps the seated setup’s room and refuses a blocked room', async () => {
    guardRoomOccupancy.mockResolvedValue({ ok: false, status: 409, body: BLOCK })
    const res = await POST(request(), params)
    expect(res.status).toBe(409)
    expect(guardRoomOccupancy).toHaveBeenCalledWith(
      expect.objectContaining({ areaId: 'a1', allowOverride: false }),
    )
    expect(prisma.calendarEvent.create).not.toHaveBeenCalled()
    expect(prisma.booking.create).not.toHaveBeenCalled()
    expect(prisma.wooOrder.update).not.toHaveBeenCalled()
  })

  it('creates the booking and calendar event in the seated room when clean', async () => {
    const res = await POST(request(), params)
    expect(res.status).toBe(201)
    expect(prisma.calendarEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ areaId: 'a1' }),
    })
    expect(prisma.booking.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ areaId: 'a1', seatingSetupId: 's1' }),
      include: expect.anything(),
    })
  })

  it('carries the order customerId onto the booking (#119)', async () => {
    prisma.wooOrder.findFirst.mockResolvedValue({
      id: 'o1',
      venueId: 'v1',
      bookingId: null,
      fulfillmentType: 'DINE_IN',
      serviceDate: new Date('2026-12-12T00:00:00Z'),
      serviceTime: '18:00',
      partySize: 6,
      customerId: 'c-order',
      customerName: 'SMITH',
      customerPhone: null,
      customerEmail: null,
      source: 'MANUAL',
      serviceId: 'svc1',
    })
    const res = await POST(request(), params)
    expect(res.status).toBe(201)
    expect(prisma.customer.findMany).not.toHaveBeenCalled()
    expect(prisma.booking.create.mock.calls[0][0].data.customerId).toBe('c-order')
  })

  it('resolves a legacy order with no customerId from its contact fields', async () => {
    prisma.customer.findMany.mockResolvedValue([
      { id: 'c-legacy', name: 'SMITH', emailKey: null, phoneKey: '0215551234' },
    ])
    prisma.wooOrder.findFirst.mockResolvedValue({
      id: 'o1',
      venueId: 'v1',
      bookingId: null,
      fulfillmentType: 'DINE_IN',
      serviceDate: new Date('2026-12-12T00:00:00Z'),
      serviceTime: '18:00',
      partySize: 6,
      customerId: null,
      customerName: 'SMITH',
      customerPhone: '021 555 1234',
      customerEmail: null,
      source: 'MANUAL',
      serviceId: 'svc1',
    })
    const res = await POST(request(), params)
    expect(res.status).toBe(201)
    expect(prisma.booking.create.mock.calls[0][0].data.customerId).toBe('c-legacy')
  })
})
