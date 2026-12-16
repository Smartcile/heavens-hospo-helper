import { describe, it, expect, vi, beforeEach } from 'vitest'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))
import { NextRequest } from 'next/server'

const { prisma, getWorkerSession, workerMayManageEvents, areaVisible, guardRoomOccupancy, findSetupForVenue } =
  vi.hoisted(() => ({
    prisma: {
      event: { findFirst: vi.fn(), update: vi.fn() },
      floorPlanSetup: { findFirst: vi.fn() },
      customer: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
    },
    getWorkerSession: vi.fn(),
    workerMayManageEvents: vi.fn(),
    areaVisible: vi.fn(),
    guardRoomOccupancy: vi.fn(),
    findSetupForVenue: vi.fn(),
  }))

vi.mock('@hospo-ops/db', () => ({ prisma, Prisma: {} }))
vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@/lib/worker-event-access', () => ({ workerMayManageEvents }))
vi.mock('@/lib/area-scope.server', () => ({ areaVisibleToVenue: areaVisible }))
vi.mock('@/lib/room-occupancy.server', () => ({ guardRoomOccupancy }))
vi.mock('@/lib/floorplan-scope.server', () => ({ findSetupForVenue }))
vi.mock('@/lib/events.server', () => ({
  buildEventData: (body: Record<string, unknown>) => ({
    data: {
      ...(body.areaId !== undefined ? { areaId: body.areaId } : {}),
      ...(body.setupId !== undefined ? { setupId: body.setupId } : {}),
      ...(body.status !== undefined ? { status: body.status } : {}),
      ...(body.startTime !== undefined ? { startTime: body.startTime } : {}),
      ...(body.endTime !== undefined ? { endTime: body.endTime } : {}),
      ...(body.eventDate !== undefined ? { eventDate: new Date(`${body.eventDate}T00:00:00Z`) } : {}),
      ...(body.contactName !== undefined ? { contactName: body.contactName } : {}),
      ...(body.contactEmail !== undefined ? { contactEmail: body.contactEmail } : {}),
      ...(body.contactPhone !== undefined ? { contactPhone: body.contactPhone } : {}),
      ...(body.customerId !== undefined ? { customerId: body.customerId } : {}),
    },
  }),
  eventInclude: {},
  logEventEvent: vi.fn(),
}))

import { PUT } from '@/app/api/worker/events/[id]/route'

const params = { params: { id: 'e1' } }

function request(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/worker/events/e1', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'v1', role: 'MANAGER' })
  workerMayManageEvents.mockResolvedValue(true)
  areaVisible.mockResolvedValue(false)
  prisma.event.findFirst.mockResolvedValue({
    id: 'e1',
    status: 'DRAFT',
    venueId: 'v1',
    areaId: null,
    setupId: null,
    eventDate: new Date('2026-12-12T00:00:00Z'),
    startTime: null,
    endTime: null,
    bookingId: null,
    setup: null,
  })
  prisma.event.update.mockResolvedValue({ id: 'e1' })
  prisma.customer.findFirst.mockResolvedValue(null)
  prisma.customer.findMany.mockResolvedValue([])
  prisma.customer.create.mockResolvedValue({ id: 'c-new' })
  prisma.customer.update.mockResolvedValue({})
  findSetupForVenue.mockResolvedValue({
    id: 's1',
    name: 'LAYOUT',
    areaId: 'a2',
    floorPlanId: 'p1',
    floorPlan: { slug: 'main', name: 'MAIN' },
  })
  guardRoomOccupancy.mockResolvedValue({ ok: true, stamps: null, areaName: 'ROOM A' })
})

describe('PUT /api/worker/events/[id] — room scope (#189)', () => {
  it('rejects an area that is not owned by or shared into the worker venue', async () => {
    const res = await PUT(request({ areaId: 'other-tenant-area' }), params)
    expect(res.status).toBe(400)
    expect(areaVisible).toHaveBeenCalledWith('other-tenant-area', 'v1')
    expect(prisma.event.update).not.toHaveBeenCalled()
  })

  it('accepts a shared room', async () => {
    areaVisible.mockResolvedValue(true)
    const res = await PUT(request({ areaId: 'shared-room' }), params)
    expect(res.status).toBe(200)
    expect(prisma.event.update).toHaveBeenCalledWith({
      where: { id: 'e1' },
      data: expect.objectContaining({ areaId: 'shared-room' }),
      include: {},
    })
  })

  it('blocks TENTATIVE → CONFIRMED in an occupied room, with no override for workers', async () => {
    areaVisible.mockResolvedValue(true)
    prisma.event.findFirst.mockResolvedValue({
      id: 'e1',
      status: 'TENTATIVE',
      venueId: 'v1',
      areaId: 'a1',
      setupId: null,
      eventDate: new Date('2026-12-12T00:00:00Z'),
      startTime: '18:00',
      endTime: '22:00',
      bookingId: null,
      setup: null,
    })
    guardRoomOccupancy.mockResolvedValue({
      ok: false,
      status: 409,
      body: { error: 'ROOM BLOCKED — ROOM A', code: 'ROOM_BLOCKED', canOverride: false, blockers: [] },
    })
    const res = await PUT(request({ status: 'CONFIRMED' }), params)
    expect(res.status).toBe(409)
    expect(guardRoomOccupancy).toHaveBeenCalledWith(
      expect.objectContaining({ areaId: 'a1', role: 'MANAGER', allowOverride: false }),
    )
    expect(prisma.event.update).not.toHaveBeenCalled()
  })

  it('does not re-check a notes-only edit', async () => {
    const res = await PUT(request({ notes: 'NO NUTS' }), params)
    expect(res.status).toBe(200)
    expect(guardRoomOccupancy).not.toHaveBeenCalled()
  })

  it('passes an unchanged full-field save under an existing clash', async () => {
    prisma.event.findFirst.mockResolvedValue({
      id: 'e1',
      status: 'CONFIRMED',
      venueId: 'v1',
      areaId: 'a1',
      setupId: null,
      eventDate: new Date('2026-12-12T00:00:00Z'),
      startTime: '18:00',
      endTime: '22:00',
      bookingId: null,
      setup: null,
    })
    areaVisible.mockResolvedValue(true)
    guardRoomOccupancy.mockResolvedValue({
      ok: false,
      status: 409,
      body: { error: 'ROOM BLOCKED — ROOM A', code: 'ROOM_BLOCKED', canOverride: false, blockers: [] },
    })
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
})

describe('PUT /api/worker/events/[id] — layout scope (#318)', () => {
  it('refuses a foreign layout and writes nothing', async () => {
    findSetupForVenue.mockResolvedValue(null)

    const res = await PUT(request({ setupId: 'foreign-layout' }), params)

    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'UNKNOWN LAYOUT' })
    expect(findSetupForVenue).toHaveBeenCalledWith('foreign-layout', 'v1')
    expect(prisma.event.update).not.toHaveBeenCalled()
  })
})

describe('PUT /api/worker/events/[id] - customer link (#119)', () => {
  const CONTACT_EVENT = {
    id: 'e1',
    status: 'DRAFT',
    venueId: 'v1',
    areaId: null,
    setupId: null,
    eventDate: new Date('2026-12-12T00:00:00Z'),
    startTime: null,
    endTime: null,
    bookingId: null,
    contactName: 'ADA',
    contactEmail: 'ada@example.com',
    contactPhone: null,
    customerId: 'c-old',
    setup: null,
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

  it('404s an explicit customer id outside the worker venue and writes nothing', async () => {
    prisma.event.findFirst.mockResolvedValue(CONTACT_EVENT)
    prisma.customer.findFirst.mockResolvedValue(null)
    const res = await PUT(request({ customerId: 'c-other-venue' }), params)
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'UNKNOWN CUSTOMER' })
    expect(prisma.event.update).not.toHaveBeenCalled()
  })
})
