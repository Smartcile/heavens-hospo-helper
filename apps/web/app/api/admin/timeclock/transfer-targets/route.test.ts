import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  prisma,
  getServerSession,
  guardAccess,
  canAccessAtVenue,
  liveSharedVenueIdsForStaff,
  liveSharedSwiftPosFamilyVenueIds,
  resolveClockPosition,
  canViewHiddenPay,
} = vi.hoisted(() => ({
  prisma: {
    timeClock: { findUnique: vi.fn() },
    venue: { findMany: vi.fn() },
    position: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canAccessAtVenue: vi.fn(),
  liveSharedVenueIdsForStaff: vi.fn(),
  liveSharedSwiftPosFamilyVenueIds: vi.fn(),
  resolveClockPosition: vi.fn(),
  canViewHiddenPay: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess, canAccessAtVenue }))
vi.mock('@/lib/staff-venues.server', () => ({ liveSharedVenueIdsForStaff }))
vi.mock('@/lib/clock-transfer.server', () => ({ liveSharedSwiftPosFamilyVenueIds }))
vi.mock('@/lib/clock-position.server', () => ({ resolveClockPosition }))
vi.mock('@/lib/pay-visibility.server', () => ({ canViewHiddenPay }))

import { GET } from './route'

const ADMIN = {
  user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2', 'v3', 'v4', 'v5'] },
}
const MANAGER = {
  user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1', 'v2', 'v3'] },
}

const VENUES = [
  { id: 'v2', name: 'Events', isActive: true, deletedAt: null },
  { id: 'v3', name: 'Kitchen', isActive: true, deletedAt: null },
  { id: 'v4', name: 'Rooms', isActive: true, deletedAt: null },
  { id: 'v5', name: 'Inactive', isActive: false, deletedAt: null },
]

const POSITIONS = [
  { id: 'p1', name: 'Barista', hourlyRate: 24, venueId: 'v1', isActive: true, deletedAt: null },
  { id: 'p2', name: 'Bartender', hourlyRate: 30, venueId: 'v2', isActive: true, deletedAt: null },
  { id: 'p3', name: 'Host', hourlyRate: 22, venueId: 'v2', isActive: true, deletedAt: null },
  { id: 'p4', name: 'Inactive', hourlyRate: 99, venueId: 'v2', isActive: false, deletedAt: null },
  { id: 'p5', name: 'Deleted', hourlyRate: 98, venueId: 'v2', isActive: true, deletedAt: new Date() },
]

function clockRow(over: Record<string, unknown> = {}) {
  return {
    id: 'tc1',
    venueId: 'v1',
    staffId: 's1',
    positionId: 'p1',
    source: 'WORKER',
    clockIn: new Date('2026-12-15T19:00:00.000Z'),
    clockOut: new Date('2026-12-16T03:00:00.000Z'),
    deletedAt: null,
    staff: {
      id: 's1',
      venueId: 'v1',
      deletedAt: null,
      workProfile: 'OPERATIONAL',
      isActive: true,
      hourlyRate: 25,
      payHidden: false,
      positions: [{ positionId: 'p1', hourlyRate: 26 }],
    },
    position: { id: 'p1', name: 'Barista', hourlyRate: 24 },
    ...over,
  }
}

function get(query: string, cookie?: string) {
  const headers: Record<string, string> = {}
  if (cookie) headers.cookie = cookie
  return new NextRequest(`http://localhost/api/admin/timeclock/transfer-targets?${query}`, {
    headers,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  canAccessAtVenue.mockResolvedValue(true)
  canViewHiddenPay.mockResolvedValue(true)
  liveSharedSwiftPosFamilyVenueIds.mockResolvedValue(['v1', 'v2'])
  liveSharedVenueIdsForStaff.mockResolvedValue(['v3'])
  resolveClockPosition.mockImplementation(async (_staffId: string, venueId: string) =>
    venueId === 'v2' ? 'p2' : null,
  )
  prisma.timeClock.findUnique.mockResolvedValue(clockRow())
  prisma.venue.findMany.mockImplementation(
    async (args: { where?: { id?: { in?: string[] }; isActive?: boolean } }) => {
      const ids = args.where?.id?.in ?? []
      return VENUES.filter(
        (venue) =>
          ids.includes(venue.id) &&
          venue.deletedAt === null &&
          (args.where?.isActive === undefined || venue.isActive === args.where.isActive),
      )
    },
  )
  prisma.position.findMany.mockImplementation(
    async (args: {
      where?: {
        id?: { in?: string[] }
        venueId?: { in?: string[] }
        deletedAt?: null
        isActive?: boolean
      }
    }) => {
      const ids = args.where?.id?.in
      const venueIds = args.where?.venueId?.in
      return POSITIONS.filter((position) => {
        if (ids && !ids.includes(position.id)) return false
        if (venueIds && !venueIds.includes(position.venueId)) return false
        if (args.where?.deletedAt === null && position.deletedAt !== null) return false
        if (args.where?.isActive === true && position.isActive === false) return false
        return true
      })
    },
  )
})

describe('GET /api/admin/timeclock/transfer-targets', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    const res = await GET(get('venueId=v1&clockId=tc1'))
    expect(res.status).toBe(401)
    expect(prisma.timeClock.findUnique).not.toHaveBeenCalled()
  })

  it('guards team.clocks.view', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await GET(get('venueId=v1&clockId=tc1'))
    expect(res.status).toBe(403)
    expect(guardAccess.mock.calls[0][2]).toBe('team.clocks.view')
  })

  it('enforces venue scope for managers and admins', async () => {
    getServerSession.mockResolvedValue({
      ...MANAGER,
      user: { ...MANAGER.user, availableVenueIds: ['v1'] },
    })
    const managerWrong = await GET(get('venueId=v2&clockId=tc1', 'admin-active-venue=v1'))
    expect(managerWrong.status).toBe(403)
    expect(prisma.timeClock.findUnique).not.toHaveBeenCalled()

    getServerSession.mockResolvedValue(ADMIN)
    const adminWrong = await GET(get('venueId=v9&clockId=tc1'))
    expect(adminWrong.status).toBe(403)
  })

  it('returns live linked targets with current -> destination position/rate preview', async () => {
    const res = await GET(get('venueId=v1&clockId=tc1'))
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(prisma.venue.findMany).toHaveBeenCalledWith({
      where: {
        id: { in: ['v2', 'v3', 'v4', 'v5'] },
        deletedAt: null,
        isActive: true,
      },
      select: { id: true, name: true },
    })
    expect(await res.json()).toEqual({
      current: { positionId: 'p1', positionName: 'Barista', rate: 26, held: true },
      targets: [
        // p2 has no StaffPosition row for this person → payroll pays the base
        // rate (25), not the Position default (30).
        {
          id: 'v2',
          name: 'Events',
          positionId: 'p2',
          positionName: 'Bartender',
          rate: 25,
          held: false,
          positions: [
            { id: 'p2', name: 'Bartender', rate: 25, held: false },
            { id: 'p3', name: 'Host', rate: 25, held: false },
          ],
          baseRate: 25,
        },
        {
          id: 'v3',
          name: 'Kitchen',
          positionId: null,
          positionName: null,
          rate: 25,
          held: false,
          positions: [],
          baseRate: 25,
        },
      ],
    })
    expect(resolveClockPosition).toHaveBeenCalledWith('s1', 'v2', clockRow().clockIn)
    expect(resolveClockPosition).toHaveBeenCalledWith('s1', 'v3', clockRow().clockIn)
    // Only active, non-deleted destination-venue positions are selectable.
    expect(prisma.position.findMany).toHaveBeenCalledWith({
      where: { venueId: { in: ['v2', 'v3'] }, deletedAt: null, isActive: true },
      select: { id: true, name: true, hourlyRate: true, venueId: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    })
  })

  it('previews selectable role rates with payroll precedence (override → role default → base)', async () => {
    const mixed = clockRow({
      staff: {
        ...clockRow().staff,
        positions: [
          { positionId: 'p1', hourlyRate: 26 },
          { positionId: 'p2', hourlyRate: 35 },
          { positionId: 'p3', hourlyRate: null },
        ],
      },
    })
    prisma.timeClock.findUnique.mockResolvedValue(mixed)
    const res = await GET(get('venueId=v1&clockId=tc1'))
    expect(res.status).toBe(200)
    const body = await res.json()
    const target = body.targets.find((row: { id: string }) => row.id === 'v2')
    expect(target).toMatchObject({
      positionId: 'p2',
      positionName: 'Bartender',
      rate: 35,
      held: true,
      baseRate: 25,
    })
    expect(target.positions).toEqual([
      { id: 'p2', name: 'Bartender', rate: 35, held: true },
      // Held with no per-person override → role default (22).
      { id: 'p3', name: 'Host', rate: 22, held: true },
    ])
  })

  it('loads an inactive default roster role for its name/rate preview without listing it as selectable', async () => {
    resolveClockPosition.mockImplementation(async (_staffId: string, venueId: string) =>
      venueId === 'v2' ? 'p4' : null,
    )
    const res = await GET(get('venueId=v1&clockId=tc1'))
    expect(res.status).toBe(200)
    const body = await res.json()
    const target = body.targets.find((row: { id: string }) => row.id === 'v2')
    expect(target).toMatchObject({
      positionId: 'p4',
      positionName: 'Inactive',
      rate: 25,
      held: false,
    })
    expect(target.positions.map((row: { id: string }) => row.id)).toEqual(['p2', 'p3'])
    expect(prisma.position.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['p4'] } },
      select: { id: true, name: true, hourlyRate: true },
    })
  })

  it('strips pay-hidden base and StaffPosition override rates for an unauthorised viewer, but keeps role defaults', async () => {
    const hidden = clockRow({
      staff: {
        ...clockRow().staff,
        payHidden: true,
        hourlyRate: 25,
        positions: [
          { positionId: 'p1', hourlyRate: 26 },
          { positionId: 'p2', hourlyRate: 35 },
        ],
      },
    })
    prisma.timeClock.findUnique.mockResolvedValue(hidden)
    getServerSession.mockResolvedValue(MANAGER)
    canViewHiddenPay.mockResolvedValue(false)

    const res = await GET(get('venueId=v1&clockId=tc1', 'admin-active-venue=v1'))
    expect(res.status).toBe(200)
    expect(canViewHiddenPay).toHaveBeenCalledWith(MANAGER, 'v1')
    expect(await res.json()).toEqual({
      current: { positionId: 'p1', positionName: 'Barista', rate: 24, held: true },
      targets: [
        // StaffPosition override 35 is stripped → the visible role default (30).
        {
          id: 'v2',
          name: 'Events',
          positionId: 'p2',
          positionName: 'Bartender',
          rate: 30,
          held: true,
          positions: [
            { id: 'p2', name: 'Bartender', rate: 30, held: true },
            // No StaffPosition row + base rate stripped → no visible rate.
            { id: 'p3', name: 'Host', rate: null, held: false },
          ],
          baseRate: null,
        },
        // No StaffPosition row and the base rate is stripped → no rate.
        {
          id: 'v3',
          name: 'Kitchen',
          positionId: null,
          positionName: null,
          rate: null,
          held: false,
          positions: [],
          baseRate: null,
        },
      ],
    })
  })

  it('returns pay-hidden rates to a viewer with hidden-pay access', async () => {
    const hidden = clockRow({
      staff: {
        ...clockRow().staff,
        payHidden: true,
        hourlyRate: 25,
        positions: [
          { positionId: 'p1', hourlyRate: 26 },
          { positionId: 'p2', hourlyRate: 35 },
        ],
      },
    })
    prisma.timeClock.findUnique.mockResolvedValue(hidden)
    getServerSession.mockResolvedValue(MANAGER)
    canViewHiddenPay.mockResolvedValue(true)

    const res = await GET(get('venueId=v1&clockId=tc1', 'admin-active-venue=v1'))
    expect(res.status).toBe(200)
    expect(canViewHiddenPay).toHaveBeenCalledWith(MANAGER, 'v1')
    expect(await res.json()).toEqual({
      current: { positionId: 'p1', positionName: 'Barista', rate: 26, held: true },
      targets: [
        {
          id: 'v2',
          name: 'Events',
          positionId: 'p2',
          positionName: 'Bartender',
          rate: 35,
          held: true,
          positions: [
            { id: 'p2', name: 'Bartender', rate: 35, held: true },
            { id: 'p3', name: 'Host', rate: 25, held: false },
          ],
          baseRate: 25,
        },
        {
          id: 'v3',
          name: 'Kitchen',
          positionId: null,
          positionName: null,
          rate: 25,
          held: false,
          positions: [],
          baseRate: 25,
        },
      ],
    })
  })

  it('lets a manager list linked venues for their active venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await GET(get('venueId=v1&clockId=tc1', 'admin-active-venue=v1'))
    expect(res.status).toBe(200)
    expect((await res.json()).targets.map((target: { id: string }) => target.id)).toEqual([
      'v2',
      'v3',
    ])
  })

  it('filters out destinations without the transfer grant', async () => {
    canAccessAtVenue.mockImplementation(
      async (_session: unknown, venueId: string) => venueId !== 'v3',
    )
    const res = await GET(get('venueId=v1&clockId=tc1'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.targets.map((target: { id: string }) => target.id)).toEqual(['v2'])
    expect(canAccessAtVenue).toHaveBeenCalledWith(ADMIN, 'v1', 'team.clocks.transfer')
    expect(canAccessAtVenue).toHaveBeenCalledWith(ADMIN, 'v3', 'team.clocks.transfer')
  })

  it('returns no targets or role/rate previews without the source transfer grant (#564)', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    canAccessAtVenue.mockImplementation(
      async (_session: unknown, venueId: string) => venueId !== 'v1',
    )
    const res = await GET(get('venueId=v1&clockId=tc1', 'admin-active-venue=v1'))
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual({ current: null, targets: [] })
    expect(canAccessAtVenue).toHaveBeenCalledWith(MANAGER, 'v1', 'team.clocks.transfer')
    expect(prisma.timeClock.findUnique).not.toHaveBeenCalled()
    expect(prisma.venue.findMany).not.toHaveBeenCalled()
  })

  it('offers only same live shared SwiftPOS family destinations for a SWIFTPOS source (#564)', async () => {
    prisma.timeClock.findUnique.mockResolvedValue(clockRow({ source: 'SWIFTPOS' }))
    const res = await GET(get('venueId=v1&clockId=tc1'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.targets.map((target: { id: string }) => target.id)).toEqual(['v2'])
    expect(resolveClockPosition).toHaveBeenCalledWith('s1', 'v2', clockRow().clockIn)
    expect(resolveClockPosition).not.toHaveBeenCalledWith('s1', 'v3', expect.anything())
  })

  it('without a clockId lists only same-live-SwiftPOS-family venues and no previews', async () => {
    const res = await GET(get('venueId=v1'))
    expect(res.status).toBe(200)
    expect(prisma.timeClock.findUnique).not.toHaveBeenCalled()
    expect(liveSharedVenueIdsForStaff).not.toHaveBeenCalled()
    expect(await res.json()).toEqual({
      current: null,
      targets: [
        {
          id: 'v2',
          name: 'Events',
          positionId: null,
          positionName: null,
          rate: null,
          held: false,
          positions: [],
          baseRate: null,
        },
      ],
    })
  })

  it('404s a missing, deleted or other-venue clock', async () => {
    prisma.timeClock.findUnique.mockResolvedValueOnce(null)
    expect((await GET(get('venueId=v1&clockId=missing'))).status).toBe(404)
    prisma.timeClock.findUnique.mockResolvedValueOnce(clockRow({ deletedAt: new Date() }))
    expect((await GET(get('venueId=v1&clockId=tc1'))).status).toBe(404)
    prisma.timeClock.findUnique.mockResolvedValueOnce(clockRow({ venueId: 'v2' }))
    expect((await GET(get('venueId=v1&clockId=tc1'))).status).toBe(404)
    expect(prisma.venue.findMany).not.toHaveBeenCalled()
  })
})
