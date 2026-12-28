import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, guardRoomOccupancy, findSetupForVenue, floorPlanSetupWhereForVenue, setupItemsUsableByVenue } = vi.hoisted(() => ({
  prisma: {
    area: { findFirst: vi.fn() },
    areaVenue: { findMany: vi.fn() },
    venue: { findMany: vi.fn() },
    service: { findFirst: vi.fn() },
    floorPlanSetup: { findFirst: vi.fn() },
    booking: { create: vi.fn(), findMany: vi.fn() },
    calendarEvent: { create: vi.fn(), update: vi.fn() },
    customer: { findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  guardRoomOccupancy: vi.fn(),
  findSetupForVenue: vi.fn(),
  floorPlanSetupWhereForVenue: vi.fn(),
  setupItemsUsableByVenue: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async (staffId: string, _venueId: string, key: string) =>
    key === 'bookings.bookings.override' ? staffId === 'u1' : true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/room-occupancy.server', () => ({ guardRoomOccupancy }))
vi.mock('@/lib/floorplan-scope.server', () => ({
  findSetupForVenue,
  floorPlanSetupWhereForVenue,
  setupItemsUsableByVenue,
}))

import { GET, POST } from '@/app/api/admin/bookings/route'
import { staffHasPermission } from '@/lib/permissions'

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
  vi.mocked(staffHasPermission).mockImplementation(async (staffId: string, _venueId: string, key: string) =>
    key === 'bookings.bookings.override' ? staffId === 'u1' : true,
  )
  guardAccess.mockResolvedValue(null)
  getServerSession.mockResolvedValue({
    user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'], name: 'MANAGER ONE' },
  })
  prisma.area.findFirst.mockResolvedValue({ id: 'a1' })
  prisma.areaVenue.findMany.mockResolvedValue([])
  prisma.venue.findMany.mockResolvedValue([])
  prisma.booking.create.mockImplementation(async ({ data }: { data: unknown }) => ({ id: 'b1', ...(data as object) }))
  prisma.booking.findMany.mockResolvedValue([])
  prisma.calendarEvent.create.mockResolvedValue({ id: 'ce1' })
  prisma.customer.findMany.mockResolvedValue([])
  prisma.customer.create.mockResolvedValue({ id: 'c-new' })
  prisma.customer.update.mockResolvedValue({})
  guardRoomOccupancy.mockResolvedValue({ ok: true, stamps: null, areaName: 'ROOM A' })
  findSetupForVenue.mockResolvedValue(null)
  floorPlanSetupWhereForVenue.mockResolvedValue({ deletedAt: null, OR: [] })
  setupItemsUsableByVenue.mockResolvedValue(true)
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
        canOverride: true,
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
      expect.objectContaining({ canOverride: false, reason: 'A perfectly long manager reason' }),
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
    findSetupForVenue.mockResolvedValue({
      id: 's1',
      name: 'LAYOUT',
      areaId: 'a2',
      floorPlanId: 'p1',
      floorPlan: { slug: 'main', name: 'MAIN' },
    })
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
      tablePlanSetupId: 's-service',
    })
    findSetupForVenue.mockResolvedValue({
      id: 's-service',
      name: 'SERVICE PLAN',
      areaId: 'a3',
      floorPlanId: 'p1',
      floorPlan: { slug: 'main', name: 'MAIN' },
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
    expect(findSetupForVenue).toHaveBeenCalledWith('s-service', 'v1', expect.anything())
    expect(guardRoomOccupancy).toHaveBeenCalledWith(expect.objectContaining({ areaId: 'a3' }))
    expect(prisma.booking.create).not.toHaveBeenCalled()
  })
})

describe('POST /api/admin/bookings — layout scope (#318)', () => {
  const SHARED_SETUP = {
    id: 's-shared',
    name: 'SHARED ROOM',
    areaId: null,
    floorPlanId: 'p-source',
    floorPlan: { slug: 'shared-room', name: 'SHARED ROOM' },
  }

  it('refuses a layout this venue does not own or share, before any write', async () => {
    const res = await POST(holdRequest(null, undefined, { setupId: 'foreign-layout' }))

    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'UNKNOWN LAYOUT' })
    expect(findSetupForVenue).toHaveBeenCalledWith('foreign-layout', 'v1', expect.anything())
    expect(guardRoomOccupancy).not.toHaveBeenCalled()
    expect(prisma.booking.create).not.toHaveBeenCalled()
  })

  it('never uses a legacy foreign service plan’s room (#318 review)', async () => {
    prisma.service.findFirst.mockResolvedValue({
      slots: [{ dayOfWeek: 4, startTime: '06:00', endTime: '23:00' }],
      exceptions: [],
      bookingIntervalMinutes: 60,
      bookableTimes: null,
      tablePlanSetupId: 's-foreign',
    })
    findSetupForVenue.mockResolvedValue(null)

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

    expect(res.status).toBe(201)
    expect(findSetupForVenue).toHaveBeenCalledWith('s-foreign', 'v1', expect.anything())
    // A foreign plan behaves like NO_PLAN: no room, no seating layout, no slug.
    expect(guardRoomOccupancy).not.toHaveBeenCalled()
    expect(prisma.calendarEvent.create).not.toHaveBeenCalled()
    const data = prisma.booking.create.mock.calls[0][0].data
    expect(data.areaId).toBeNull()
    expect(data.floorPlanSlug).toBeNull()
    expect(data).not.toHaveProperty('seatingSetupId')
  })

  it('accepts a layout on a room explicitly shared into the venue', async () => {
    findSetupForVenue.mockResolvedValue(SHARED_SETUP)
    const res = await POST(
      holdRequest(null, undefined, { setupId: 's-shared', tableIds: ['t1', 't2'] }),
    )

    expect(res.status).toBe(201)
    expect(setupItemsUsableByVenue).toHaveBeenCalledWith(['t1', 't2'], 'v1', 's-shared', expect.anything())
    expect(prisma.booking.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        seatingSetupId: 's-shared',
        tables: { create: [{ setupItemId: 't1' }, { setupItemId: 't2' }] },
      }),
      include: { tables: true },
    })
  })

  it('refuses tables that are not placements of the chosen layout', async () => {
    findSetupForVenue.mockResolvedValue(SHARED_SETUP)
    setupItemsUsableByVenue.mockResolvedValue(false)

    const res = await POST(holdRequest(null, undefined, { setupId: 's-shared', tableIds: ['foreign-table'] }))

    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'UNKNOWN TABLE' })
    expect(prisma.calendarEvent.create).not.toHaveBeenCalled()
    expect(prisma.booking.create).not.toHaveBeenCalled()
  })

  it('refuses a manual table selection with no layout named', async () => {
    const res = await POST(holdRequest(null, undefined, { tableIds: ['t1'] }))

    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'UNKNOWN LAYOUT' })
    expect(setupItemsUsableByVenue).not.toHaveBeenCalled()
    expect(prisma.booking.create).not.toHaveBeenCalled()
  })
})

describe('POST /api/admin/bookings — customer link (#119)', () => {
  function normalRequest(extra: Record<string, unknown> = {}) {
    return new NextRequest('http://localhost/api/admin/bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        date: '2026-11-26',
        startTime: '18:00',
        endTime: '20:00',
        partySize: 4,
        contactName: 'ada lovelace',
        contactPhone: '+64 21 555 1234',
        serviceId: 'svc1',
        ...extra,
      }),
    })
  }

  beforeEach(() => {
    prisma.service.findFirst.mockResolvedValue({
      slots: [{ dayOfWeek: 4, startTime: '06:00', endTime: '23:00' }],
      exceptions: [],
      bookingIntervalMinutes: 60,
      bookableTimes: null,
      tablePlanSetupId: null,
    })
  })

  it('links a normal booking to the matching customer', async () => {
    prisma.customer.findMany.mockResolvedValue([
      { id: 'c-match', name: 'ADA LOVELACE', emailKey: null, phoneKey: '0215551234' },
    ])
    const res = await POST(normalRequest())
    expect(res.status).toBe(201)
    expect(prisma.booking.create.mock.calls[0][0].data.customerId).toBe('c-match')
  })

  it('creates a customer when no match exists', async () => {
    prisma.customer.findMany.mockResolvedValue([])
    prisma.customer.create.mockResolvedValue({ id: 'c-new' })
    const res = await POST(normalRequest({ contactName: 'NEW PERSON', contactPhone: null, contactEmail: 'new@example.com' }))
    expect(res.status).toBe(201)
    expect(prisma.customer.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ venueId: 'v1', name: 'NEW PERSON', emailKey: 'new@example.com' }),
    })
    expect(prisma.booking.create.mock.calls[0][0].data.customerId).toBe('c-new')
  })

  it('skips room holds entirely (no customer match)', async () => {
    const res = await POST(holdRequest(null, undefined, { contactPhone: '021 555 1234' }))
    expect(res.status).toBe(201)
    expect(prisma.customer.findMany).not.toHaveBeenCalled()
    expect(prisma.booking.create.mock.calls[0][0].data.customerId).toBeNull()
  })

  it('still saves the booking when the customer resolver throws', async () => {
    prisma.customer.findMany.mockRejectedValue(new Error('DB DOWN'))
    const res = await POST(normalRequest())
    expect(res.status).toBe(201)
    expect(prisma.booking.create.mock.calls[0][0].data.customerId).toBeNull()
  })
})

describe('per-venue target permission (#631)', () => {
  it('refuses a booking POST when the caller lacks the key at the target venue', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    vi.mocked(staffHasPermission).mockImplementation(async (_staffId, venueId, key) =>
      key === 'bookings.bookings.override' ? true : venueId === 'v1',
    )
    const res = await POST(holdRequest(null, undefined, { venueId: 'v2' }))
    expect(res.status).toBe(403)
    expect(prisma.booking.create).not.toHaveBeenCalled()
  })

  it('refuses a list request for a venue where the caller lacks view', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    vi.mocked(staffHasPermission).mockImplementation(async (_staffId, venueId) => venueId === 'v1')
    const res = await GET(new NextRequest('http://localhost/api/admin/bookings?venueId=v2'))
    expect(res.status).toBe(403)
  })
})