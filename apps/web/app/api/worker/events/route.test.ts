import { describe, it, expect, vi, beforeEach } from 'vitest'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))
import { NextRequest } from 'next/server'

const { prisma, getWorkerSession, workerMayManageEvents, areaVisible, guardRoomOccupancy, findSetupForVenue } =
  vi.hoisted(() => ({
    prisma: {
      event: { create: vi.fn() },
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
      name: body.name ?? 'EVENT',
      eventDate: new Date('2026-11-26T00:00:00Z'),
      ...(body.status !== undefined ? { status: body.status } : {}),
      ...(body.startTime !== undefined ? { startTime: body.startTime } : {}),
      ...(body.endTime !== undefined ? { endTime: body.endTime } : {}),
      ...(body.areaId !== undefined ? { areaId: body.areaId } : {}),
      ...(body.setupId !== undefined ? { setupId: body.setupId } : {}),
      ...(body.contactName !== undefined ? { contactName: body.contactName } : {}),
      ...(body.contactEmail !== undefined ? { contactEmail: body.contactEmail } : {}),
      ...(body.contactPhone !== undefined ? { contactPhone: body.contactPhone } : {}),
      ...(body.customerId !== undefined ? { customerId: body.customerId } : {}),
    },
  }),
  eventInclude: {},
}))

import { POST } from '@/app/api/worker/events/route'

function request(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/worker/events', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'v1', role: 'MANAGER' })
  workerMayManageEvents.mockResolvedValue(true)
  areaVisible.mockResolvedValue(false)
  findSetupForVenue.mockResolvedValue({
    id: 's1',
    name: 'LAYOUT',
    areaId: 'a2',
    floorPlanId: 'p1',
    floorPlan: { slug: 'main', name: 'MAIN' },
  })
  prisma.event.create.mockImplementation(async ({ data }: { data: unknown }) => ({ id: 'e1', ...(data as object) }))
  prisma.customer.findFirst.mockResolvedValue(null)
  prisma.customer.findMany.mockResolvedValue([])
  prisma.customer.create.mockResolvedValue({ id: 'c-new' })
  prisma.customer.update.mockResolvedValue({})
  guardRoomOccupancy.mockResolvedValue({ ok: true, stamps: null, areaName: 'ROOM A' })
})

describe('POST /api/worker/events — room scope (#189)', () => {
  it('rejects an area that is not owned by or shared into the worker venue', async () => {
    const res = await POST(request({ name: 'WEDDING', eventDate: '2026-11-26', areaId: 'other-tenant-area' }))
    expect(res.status).toBe(400)
    expect(areaVisible).toHaveBeenCalledWith('other-tenant-area', 'v1')
    expect(prisma.event.create).not.toHaveBeenCalled()
  })

  it('links an event to a customer from its contact fields (#119)', async () => {
    prisma.customer.findMany.mockResolvedValue([
      { id: 'c-ada', name: 'ADA', emailKey: 'ada@example.com', phoneKey: null },
    ])
    const res = await POST(
      request({
        name: 'WEDDING',
        eventDate: '2026-11-26',
        contactName: 'ADA',
        contactEmail: 'ADA@example.com',
      }),
    )
    expect(res.status).toBe(201)
    expect(prisma.event.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ customerId: 'c-ada', venueId: 'v1' }),
      include: {},
    })
  })

  it('validates an explicit customerId belongs to the worker venue (#119)', async () => {
    prisma.customer.findFirst.mockResolvedValue({ id: 'c-explicit' })
    const res = await POST(
      request({ name: 'WEDDING', eventDate: '2026-11-26', contactEmail: 'changed@example.com', customerId: 'c-explicit' }),
    )
    expect(res.status).toBe(201)
    expect(prisma.customer.findFirst).toHaveBeenCalledWith({
      where: { id: 'c-explicit', venueId: 'v1', deletedAt: null },
      select: { id: true },
    })
    expect(prisma.customer.findMany).not.toHaveBeenCalled()
    expect(prisma.event.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ customerId: 'c-explicit' }),
      include: {},
    })
  })

  it('404s an explicit customer id outside the worker venue', async () => {
    prisma.customer.findFirst.mockResolvedValue(null)
    const res = await POST(
      request({ name: 'WEDDING', eventDate: '2026-11-26', customerId: 'c-other-venue' }),
    )
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'UNKNOWN CUSTOMER' })
    expect(prisma.event.create).not.toHaveBeenCalled()
  })

  it('accepts a shared room', async () => {
    areaVisible.mockResolvedValue(true)
    const res = await POST(request({ name: 'WEDDING', eventDate: '2026-11-26', areaId: 'shared-room' }))
    expect(res.status).toBe(201)
    expect(prisma.event.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ areaId: 'shared-room', venueId: 'v1' }),
      include: {},
    })
  })

  it('blocks a confirmed event in an occupied room with no override', async () => {
    areaVisible.mockResolvedValue(true)
    guardRoomOccupancy.mockResolvedValue({
      ok: false,
      status: 409,
      body: {
        error: 'ROOM BLOCKED — ROOM A',
        code: 'ROOM_BLOCKED',
        canOverride: false,
        blockers: [],
      },
    })
    const res = await POST(
      request({
        name: 'WEDDING',
        eventDate: '2026-11-26',
        status: 'CONFIRMED',
        areaId: 'a1',
        startTime: '18:00',
        endTime: '22:00',
      }),
    )
    expect(res.status).toBe(409)
    expect(guardRoomOccupancy).toHaveBeenCalledWith(
      expect.objectContaining({ areaId: 'a1', role: 'MANAGER', allowOverride: false }),
    )
    expect(prisma.event.create).not.toHaveBeenCalled()
  })

  it('resolves the room from the setup before checking', async () => {
    guardRoomOccupancy.mockResolvedValue({
      ok: false,
      status: 409,
      body: { error: 'ROOM BLOCKED — ROOM A', code: 'ROOM_BLOCKED', canOverride: false, blockers: [] },
    })
    const res = await POST(
      request({ name: 'WEDDING', eventDate: '2026-11-26', status: 'CONFIRMED', setupId: 's1' }),
    )
    expect(res.status).toBe(409)
    expect(guardRoomOccupancy).toHaveBeenCalledWith(expect.objectContaining({ areaId: 'a2' }))
  })
})

describe('POST /api/worker/events — layout scope (#318)', () => {
  it('refuses a foreign layout before any write', async () => {
    findSetupForVenue.mockResolvedValue(null)
    const res = await POST(
      request({ name: 'WEDDING', eventDate: '2026-11-26', status: 'CONFIRMED', setupId: 'foreign' }),
    )
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'UNKNOWN LAYOUT' })
    expect(findSetupForVenue).toHaveBeenCalledWith('foreign', 'v1')
    expect(guardRoomOccupancy).not.toHaveBeenCalled()
    expect(prisma.event.create).not.toHaveBeenCalled()
  })
})
