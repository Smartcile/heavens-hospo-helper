import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getWorkerSession, workerMayManageEvents, areaVisible, guardRoomOccupancy, findSetupForVenue } =
  vi.hoisted(() => ({
    prisma: {
      event: { findFirst: vi.fn(), update: vi.fn() },
      floorPlanSetup: { findFirst: vi.fn() },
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
