import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, areaVisible, guardRoomOccupancy, logEventEvent, findSetupForVenue } =
  vi.hoisted(() => ({
    prisma: {
      event: { findFirst: vi.fn(), update: vi.fn() },
      floorPlanSetup: { findFirst: vi.fn() },
      customer: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
    },
    getServerSession: vi.fn(),
    guardAccess: vi.fn(),
    areaVisible: vi.fn(),
    guardRoomOccupancy: vi.fn(),
    logEventEvent: vi.fn(),
    findSetupForVenue: vi.fn(),
  }))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma, Prisma: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/area-scope.server', () => ({ areaVisibleToVenue: areaVisible }))
vi.mock('@/lib/room-occupancy.server', () => ({ guardRoomOccupancy }))
vi.mock('@/lib/floorplan-scope.server', () => ({ findSetupForVenue }))
vi.mock('@/lib/events.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/events.server')>()
  return { ...actual, logEventEvent }
})

import { PUT } from '@/app/api/admin/events/[id]/route'

const params = { params: { id: 'e1' } }

function request(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/admin/events/e1', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const EXISTING = {
  id: 'e1',
  status: 'CONFIRMED',
  venueId: 'v1',
  areaId: 'a1',
  setupId: null,
  eventDate: new Date('2026-12-12T00:00:00Z'),
  startTime: '18:00',
  endTime: '22:00',
  bookingId: 'b1',
  setup: null,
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
  areaVisible.mockResolvedValue(true)
  prisma.event.findFirst.mockResolvedValue(EXISTING)
  prisma.event.update.mockResolvedValue({ id: 'e1' })
  prisma.customer.findFirst.mockResolvedValue(null)
  prisma.customer.findMany.mockResolvedValue([])
  prisma.customer.create.mockResolvedValue({ id: 'c-new' })
  prisma.customer.update.mockResolvedValue({})
  prisma.floorPlanSetup.findFirst.mockResolvedValue({ areaId: 'a2' })
  findSetupForVenue.mockResolvedValue({
    id: 's1',
    name: 'LAYOUT',
    areaId: 'a2',
    floorPlanId: 'p1',
    floorPlan: { slug: 'main', name: 'MAIN' },
  })
  guardRoomOccupancy.mockResolvedValue({ ok: true, stamps: null, areaName: 'ROOM A' })
})

describe('PUT /api/admin/events/[id] — room occupancy (#305)', () => {
  it('blocks a room/time change and writes nothing', async () => {
    guardRoomOccupancy.mockResolvedValue({ ok: false, status: 409, body: BLOCK })
    const res = await PUT(request({ startTime: '19:00' }), params)
    expect(res.status).toBe(409)
    expect(guardRoomOccupancy).toHaveBeenCalledWith(
      expect.objectContaining({
        areaId: 'a1',
        dateKey: '2026-12-12',
        startTime: '19:00',
        endTime: '22:00',
        exclude: { eventIds: ['e1'], bookingIds: ['b1'] },
      }),
    )
    expect(prisma.event.update).not.toHaveBeenCalled()
  })

  it('does not re-check a notes-only edit', async () => {
    const res = await PUT(request({ notes: 'NO NUTS' }), params)
    expect(res.status).toBe(200)
    expect(guardRoomOccupancy).not.toHaveBeenCalled()
  })

  it('passes an unchanged full-field save under an existing clash', async () => {
    // The builder always sends every field. An unchanged room/time must not be
    // treated as a change, or a sync clash would block notes/block edits.
    guardRoomOccupancy.mockResolvedValue({ ok: false, status: 409, body: BLOCK })
    const res = await PUT(
      request({
        eventDate: '2026-12-12',
        startTime: '18:00',
        endTime: '22:00',
        areaId: 'a1',
        notes: 'NO NUTS',
      }),
      params,
    )
    expect(res.status).toBe(200)
    expect(guardRoomOccupancy).not.toHaveBeenCalled()
    expect(prisma.event.update).toHaveBeenCalled()
  })

  it('blocks a room change even when the time is unchanged', async () => {
    guardRoomOccupancy.mockResolvedValue({ ok: false, status: 409, body: BLOCK })
    const res = await PUT(request({ areaId: 'a2' }), params)
    expect(res.status).toBe(409)
    expect(guardRoomOccupancy).toHaveBeenCalledWith(
      expect.objectContaining({ areaId: 'a2', startTime: '18:00', endTime: '22:00' }),
    )
    expect(prisma.event.update).not.toHaveBeenCalled()
  })

  it('checks a TENTATIVE → CONFIRMED transition', async () => {
    prisma.event.findFirst.mockResolvedValue({ ...EXISTING, status: 'TENTATIVE' })
    guardRoomOccupancy.mockResolvedValue({ ok: false, status: 409, body: BLOCK })
    const res = await PUT(request({ status: 'CONFIRMED' }), params)
    expect(res.status).toBe(409)
    expect(guardRoomOccupancy).toHaveBeenCalled()
  })

  it('does not check CONFIRMED → IN_PROGRESS (both occupying)', async () => {
    const res = await PUT(request({ status: 'IN_PROGRESS' }), params)
    expect(res.status).toBe(200)
    expect(guardRoomOccupancy).not.toHaveBeenCalled()
  })

  it('uses the setup’s room when the event has no explicit room', async () => {
    prisma.event.findFirst.mockResolvedValue({ ...EXISTING, areaId: null, setupId: 's1', setup: { areaId: 'a2' } })
    guardRoomOccupancy.mockResolvedValue({ ok: false, status: 409, body: BLOCK })
    const res = await PUT(request({ startTime: '19:00' }), params)
    expect(res.status).toBe(409)
    expect(findSetupForVenue).toHaveBeenCalledWith('s1', 'v1')
    expect(guardRoomOccupancy).toHaveBeenCalledWith(expect.objectContaining({ areaId: 'a2' }))
  })

  it('persists a valid override and logs OCCUPANCY_OVERRIDE', async () => {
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
    expect(prisma.event.update).toHaveBeenCalledWith({
      where: { id: 'e1' },
      data: expect.objectContaining(stamps),
      include: expect.anything(),
    })
    expect(logEventEvent).toHaveBeenCalledWith(
      'e1',
      'OCCUPANCY_OVERRIDE',
      expect.stringContaining('APPROVED BY THE OWNER'),
    )
  })
})

describe('PUT /api/admin/events/[id] — layout scope (#318)', () => {
  it('refuses a foreign layout and writes nothing', async () => {
    findSetupForVenue.mockResolvedValue(null)

    const res = await PUT(request({ setupId: 'foreign-layout' }), params)

    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'UNKNOWN LAYOUT' })
    expect(findSetupForVenue).toHaveBeenCalledWith('foreign-layout', 'v1')
    expect(guardRoomOccupancy).not.toHaveBeenCalled()
    expect(prisma.event.update).not.toHaveBeenCalled()
  })

  it('keeps the event’s room when the body clears the layout', async () => {
    prisma.event.findFirst.mockResolvedValue({ ...EXISTING, areaId: null, setupId: 's1', setup: { areaId: 'a2' } })

    const res = await PUT(request({ setupId: null }), params)

    expect(res.status).toBe(200)
    expect(findSetupForVenue).not.toHaveBeenCalled()
    expect(guardRoomOccupancy).not.toHaveBeenCalled()
    expect(prisma.event.update).toHaveBeenCalledWith({
      where: { id: 'e1' },
      data: expect.objectContaining({ setupId: null }),
      include: expect.anything(),
    })
  })
})

describe('PUT /api/admin/events/[id] - customer link (#119)', () => {
  const CONTACT_EVENT = {
    ...EXISTING,
    contactName: 'ADA',
    contactEmail: 'ada@example.com',
    contactPhone: null,
    customerId: 'c-old',
  }

  it('unchanged full-field contact save does not resolve or write customerId', async () => {
    prisma.event.findFirst.mockResolvedValue(CONTACT_EVENT)
    const res = await PUT(
      request({ contactName: 'ADA', contactEmail: 'ada@example.com', contactPhone: null }),
      params,
    )
    expect(res.status).toBe(200)
    expect(prisma.customer.findMany).not.toHaveBeenCalled()
    expect(prisma.event.update.mock.calls[0][0].data).not.toHaveProperty('customerId')
  })

  it('post-UNLINK save (customerId null) keeps it null and does not re-resolve', async () => {
    prisma.event.findFirst.mockResolvedValue({ ...CONTACT_EVENT, customerId: null })
    const res = await PUT(
      request({ contactName: 'ADA', contactEmail: 'ada@example.com', contactPhone: null }),
      params,
    )
    expect(res.status).toBe(200)
    expect(prisma.customer.findMany).not.toHaveBeenCalled()
    expect(prisma.event.update.mock.calls[0][0].data).not.toHaveProperty('customerId')
  })

  it('contact change resolves and links', async () => {
    prisma.event.findFirst.mockResolvedValue(CONTACT_EVENT)
    prisma.customer.findMany.mockResolvedValue([
      { id: 'c-new', name: 'ADA', emailKey: 'new@example.com', phoneKey: null },
    ])
    const res = await PUT(
      request({ contactName: 'ADA', contactEmail: 'new@example.com', contactPhone: null }),
      params,
    )
    expect(res.status).toBe(200)
    expect(prisma.customer.findMany).toHaveBeenCalled()
    expect(prisma.event.update.mock.calls[0][0].data.customerId).toBe('c-new')
  })

  it('resolver failure keeps the existing link instead of wiping it', async () => {
    prisma.event.findFirst.mockResolvedValue(CONTACT_EVENT)
    prisma.customer.findMany.mockRejectedValue(new Error('DB DOWN'))
    const res = await PUT(
      request({ contactName: 'ADA', contactEmail: 'new@example.com', contactPhone: null }),
      params,
    )
    expect(res.status).toBe(200)
    expect(prisma.event.update.mock.calls[0][0].data).not.toHaveProperty('customerId')
  })

  it('clearing all contact fields clears customerId without resolving', async () => {
    prisma.event.findFirst.mockResolvedValue(CONTACT_EVENT)
    const res = await PUT(
      request({ contactName: null, contactEmail: null, contactPhone: null }),
      params,
    )
    expect(res.status).toBe(200)
    expect(prisma.customer.findMany).not.toHaveBeenCalled()
    expect(prisma.event.update.mock.calls[0][0].data.customerId).toBeNull()
  })

  it('explicit body.customerId skips resolution and validates the venue', async () => {
    prisma.event.findFirst.mockResolvedValue(CONTACT_EVENT)
    prisma.customer.findFirst.mockResolvedValue({ id: 'c-explicit' })
    const res = await PUT(
      request({ contactEmail: 'changed@example.com', customerId: 'c-explicit' }),
      params,
    )
    expect(res.status).toBe(200)
    expect(prisma.customer.findFirst).toHaveBeenCalledWith({
      where: { id: 'c-explicit', venueId: 'v1', deletedAt: null },
      select: { id: true },
    })
    expect(prisma.customer.findMany).not.toHaveBeenCalled()
    expect(prisma.event.update.mock.calls[0][0].data.customerId).toBe('c-explicit')
  })

  it('404s an explicit customer id outside the event venue and writes nothing', async () => {
    prisma.event.findFirst.mockResolvedValue(CONTACT_EVENT)
    prisma.customer.findFirst.mockResolvedValue(null)
    const res = await PUT(request({ customerId: 'c-other-venue' }), params)
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'UNKNOWN CUSTOMER' })
    expect(prisma.event.update).not.toHaveBeenCalled()
  })
})
