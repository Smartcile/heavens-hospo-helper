import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, areaVisible, guardRoomOccupancy } =
  vi.hoisted(() => ({
    prisma: {
      event: { create: vi.fn() },
      floorPlanSetup: { findFirst: vi.fn() },
    },
    getServerSession: vi.fn(),
    guardAccess: vi.fn(),
    areaVisible: vi.fn(),
    guardRoomOccupancy: vi.fn(),
  }))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma, Prisma: {} }))
vi.mock('@/lib/permissions', () => ({ guardAccess }))
vi.mock('@/lib/area-scope.server', () => ({ areaVisibleToVenue: areaVisible }))
vi.mock('@/lib/room-occupancy.server', () => ({ guardRoomOccupancy }))

import { POST } from '@/app/api/admin/events/route'

function request(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/admin/events', {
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
  areaVisible.mockResolvedValue(true)
  prisma.floorPlanSetup.findFirst.mockResolvedValue({ areaId: 'a2' })
  prisma.event.create.mockImplementation(async ({ data }: { data: unknown }) => ({ id: 'e1', ...(data as object) }))
  guardRoomOccupancy.mockResolvedValue({ ok: true, stamps: null, areaName: 'ROOM A' })
})

describe('POST /api/admin/events — room occupancy (#305)', () => {
  it('skips a DRAFT event with no room', async () => {
    const res = await POST(
      request({ venueId: 'v1', name: 'WEDDING', eventDate: '2026-12-12', status: 'DRAFT' }),
    )
    expect(res.status).toBe(201)
    expect(guardRoomOccupancy).not.toHaveBeenCalled()
  })

  it('checks a CONFIRMED event with a room and writes nothing when blocked', async () => {
    guardRoomOccupancy.mockResolvedValue({ ok: false, status: 409, body: BLOCK })
    const res = await POST(
      request({
        venueId: 'v1',
        name: 'WEDDING',
        eventDate: '2026-12-12',
        status: 'CONFIRMED',
        areaId: 'a1',
        startTime: '18:00',
        endTime: '22:00',
      }),
    )
    expect(res.status).toBe(409)
    expect(guardRoomOccupancy).toHaveBeenCalledWith(
      expect.objectContaining({
        areaId: 'a1',
        dateKey: '2026-12-12',
        startTime: '18:00',
        endTime: '22:00',
        role: 'ADMIN',
      }),
    )
    expect(prisma.event.create).not.toHaveBeenCalled()
  })

  it('resolves the room from the setup and checks', async () => {
    guardRoomOccupancy.mockResolvedValue({ ok: false, status: 409, body: BLOCK })
    const res = await POST(
      request({
        venueId: 'v1',
        name: 'WEDDING',
        eventDate: '2026-12-12',
        status: 'CONFIRMED',
        setupId: 's1',
      }),
    )
    expect(res.status).toBe(409)
    expect(guardRoomOccupancy).toHaveBeenCalledWith(expect.objectContaining({ areaId: 'a2' }))
  })

  it('records the ADMIN override stamps and a HISTORY entry', async () => {
    const stamps = {
      occupancyOverrideAt: new Date('2026-12-01T09:00:00Z'),
      occupancyOverrideById: 'u1',
      occupancyOverrideByName: 'ADMIN ONE',
      occupancyOverrideReason: 'APPROVED BY THE OWNER',
      occupancyOverrideBlockers: [],
    }
    guardRoomOccupancy.mockResolvedValue({ ok: true, stamps, areaName: 'ROOM A' })
    const res = await POST(
      request({
        venueId: 'v1',
        name: 'WEDDING',
        eventDate: '2026-12-12',
        status: 'CONFIRMED',
        areaId: 'a1',
        occupancyOverrideReason: 'APPROVED BY THE OWNER',
      }),
    )
    expect(res.status).toBe(201)
    expect(prisma.event.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        ...stamps,
        history: expect.arrayContaining([
          expect.objectContaining({ type: 'OCCUPANCY_OVERRIDE' }),
        ]),
      }),
      include: expect.anything(),
    })
  })
})
