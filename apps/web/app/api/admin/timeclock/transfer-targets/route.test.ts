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
vi.mock('@/lib/permissions', () => ({ guardAccess, canAccessAtVenue }))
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
  { id: 'p1', name: 'Barista', hourlyRate: 24 },
  { id: 'p2', name: 'Bartender', hourlyRate: 30 },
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
    async (args: { where?: { id?: { in?: string[] } } }) => {
      const ids = args.where?.id?.in ?? []
      return POSITIONS.filter((position) => ids.includes(position.id))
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
    getServerSession.mockResolvedValue(MANAGER)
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
      current: { positionId: 'p1', positionName: 'Barista', rate: 26 },
      targets: [
        // p2 has no StaffPosition row for this person → payroll pays the base
        // rate (25), not the Position default (30).
        { id: 'v2', name: 'Events', positionId: 'p2', positionName: 'Bartender', rate: 25 },
        { id: 'v3', name: 'Kitchen', positionId: null, positionName: null, rate: 25 },
      ],
    })
    expect(resolveClockPosition).toHaveBeenCalledWith('s1', 'v2', clockRow().clockIn)
    expect(resolveClockPosition).toHaveBeenCalledWith('s1', 'v3', clockRow().clockIn)
    expect(prisma.position.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['p2'] } },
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
      current: { positionId: 'p1', positionName: 'Barista', rate: 24 },
      targets: [
        // StaffPosition override 35 is stripped → the visible role default (30).
        { id: 'v2', name: 'Events', positionId: 'p2', positionName: 'Bartender', rate: 30 },
        // No StaffPosition row and the base rate is stripped → no rate.
        { id: 'v3', name: 'Kitchen', positionId: null, positionName: null, rate: null },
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
      current: { positionId: 'p1', positionName: 'Barista', rate: 26 },
      targets: [
        { id: 'v2', name: 'Events', positionId: 'p2', positionName: 'Bartender', rate: 35 },
        { id: 'v3', name: 'Kitchen', positionId: null, positionName: null, rate: 25 },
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
      targets: [{ id: 'v2', name: 'Events', positionId: null, positionName: null, rate: null }],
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
