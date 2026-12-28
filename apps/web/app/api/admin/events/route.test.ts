import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, areaVisible, guardRoomOccupancy, findSetupForVenue } =
  vi.hoisted(() => ({
    prisma: {
      event: { create: vi.fn() },
      floorPlanSetup: { findFirst: vi.fn() },
      customer: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
    },
    getServerSession: vi.fn(),
    guardAccess: vi.fn(),
    areaVisible: vi.fn(),
    guardRoomOccupancy: vi.fn(),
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

import { POST } from '@/app/api/admin/events/route'
import { staffHasPermission } from '@/lib/permissions'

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
  vi.mocked(staffHasPermission).mockResolvedValue(true)
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'], name: 'ADMIN ONE' },
  })
  guardAccess.mockResolvedValue(null)
  areaVisible.mockResolvedValue(true)
  prisma.floorPlanSetup.findFirst.mockResolvedValue({ areaId: 'a2' })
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

describe('POST /api/admin/events — layout scope (#318)', () => {
  it('refuses a layout this venue does not own or share, before any write', async () => {
    findSetupForVenue.mockResolvedValue(null)

    const res = await POST(
      request({
        venueId: 'v1',
        name: 'WEDDING',
        eventDate: '2026-12-12',
        status: 'CONFIRMED',
        setupId: 'foreign-layout',
      }),
    )

    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'UNKNOWN LAYOUT' })
    expect(findSetupForVenue).toHaveBeenCalledWith('foreign-layout', 'v1')
    expect(guardRoomOccupancy).not.toHaveBeenCalled()
    expect(prisma.event.create).not.toHaveBeenCalled()
  })

  it('accepts a layout on a room shared into the venue', async () => {
    const res = await POST(
      request({
        venueId: 'v1',
        name: 'WEDDING',
        eventDate: '2026-12-12',
        status: 'DRAFT',
        setupId: 's1',
      }),
    )

    expect(res.status).toBe(201)
    expect(findSetupForVenue).toHaveBeenCalledWith('s1', 'v1')
    expect(prisma.event.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ setupId: 's1', venueId: 'v1' }),
      include: expect.anything(),
    })
  })
})

describe('POST /api/admin/events - customer link (#119)', () => {
  it('links an event to a matched/created customer from its contact fields', async () => {
    prisma.customer.findMany.mockResolvedValue([
      { id: 'c-ada', name: 'ADA', emailKey: 'ada@example.com', phoneKey: null },
    ])
    const res = await POST(
      request({
        venueId: 'v1',
        name: 'WEDDING',
        eventDate: '2026-12-12',
        status: 'DRAFT',
        contactName: 'ADA',
        contactEmail: 'ADA@example.com',
      }),
    )
    expect(res.status).toBe(201)
    expect(prisma.event.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ customerId: 'c-ada' }),
      include: expect.anything(),
    })
  })

  it('does not override an explicit customerId from the caller', async () => {
    prisma.customer.findFirst.mockResolvedValue({ id: 'c-explicit' })
    const res = await POST(
      request({
        venueId: 'v1',
        name: 'WEDDING',
        eventDate: '2026-12-12',
        status: 'DRAFT',
        contactEmail: 'ada@example.com',
        customerId: 'c-explicit',
      }),
    )
    expect(res.status).toBe(201)
    expect(prisma.customer.findFirst).toHaveBeenCalledWith({
      where: { id: 'c-explicit', venueId: 'v1', deletedAt: null },
      select: { id: true },
    })
    expect(prisma.customer.findMany).not.toHaveBeenCalled()
    expect(prisma.event.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ customerId: 'c-explicit' }),
      include: expect.anything(),
    })
  })

  it('404s an explicit customer id outside the event venue', async () => {
    prisma.customer.findFirst.mockResolvedValue(null)
    const res = await POST(
      request({
        venueId: 'v1',
        name: 'WEDDING',
        eventDate: '2026-12-12',
        status: 'DRAFT',
        customerId: 'c-other-venue',
      }),
    )
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'UNKNOWN CUSTOMER' })
    expect(prisma.event.create).not.toHaveBeenCalled()
  })
})

describe('POST /api/admin/events - room occupancy (#305)', () => {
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
        canOverride: true,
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

describe('per-venue target permission (#631)', () => {
  it('refuses event POST at a venue where the caller lacks the key', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'], name: 'ADMIN' },
    })
    vi.mocked(staffHasPermission).mockImplementation(async (_staffId, venueId) => venueId === 'v1')
    const res = await POST(request({ venueId: 'v2', name: 'WEDDING', eventDate: '2026-12-12', status: 'DRAFT' }))
    expect(res.status).toBe(403)
    expect(prisma.event.create).not.toHaveBeenCalled()
  })
})