import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  prisma,
  getServerSession,
  guardAccess,
  canViewHiddenPay,
  loadVenueLocationScope,
} = vi.hoisted(() => ({
  prisma: {
    staff: { findUnique: vi.fn() },
    position: { findMany: vi.fn(), findUnique: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canViewHiddenPay: vi.fn(),
  loadVenueLocationScope: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/pay-visibility.server', () => ({ canViewHiddenPay }))
vi.mock('@/lib/swiftpos-venue-locations.server', () => ({ loadVenueLocationScope }))

import { GET } from './route'

const ADMIN = {
  user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}
const MANAGER = {
  user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
}

const ACTIVE_POSITIONS = [
  { id: 'p1', name: 'Barista', hourlyRate: 24 },
  { id: 'p2', name: 'Bartender', hourlyRate: 30 },
]

const SINGLE_SCOPE = {
  mode: 'SINGLE',
  ownVenueId: 'v1',
  configured: [],
  ownership: {
    byLocation: new Map([
      ['1', { venueId: 'v1', venueName: 'Eatery' }],
      ['2', { venueId: 'v1', venueName: 'Eatery' }],
    ]),
    conflicts: [],
    venueIds: ['v1'],
  },
  lookupLocations: [
    { id: '1', name: 'MAIN BAR' },
    { id: '2', name: 'UPSTAIRS' },
  ],
  venueNames: { v1: 'Eatery' },
  view: { mode: 'SINGLE', configured: [], ownLocations: [], conflicts: [], warnings: [] },
}

const SHARED_SCOPE = {
  mode: 'SHARED',
  ownVenueId: 'v1',
  configured: ['1'],
  ownership: {
    byLocation: new Map([
      ['1', { venueId: 'v1', venueName: 'Eatery' }],
      ['2', { venueId: 'v2', venueName: 'Events' }],
    ]),
    conflicts: [],
    venueIds: ['v1', 'v2'],
  },
  lookupLocations: [
    { id: '1', name: 'MAIN BAR' },
    { id: '2', name: 'EVENTS BAR' },
  ],
  venueNames: { v1: 'Eatery', v2: 'Events' },
  view: {
    mode: 'SHARED',
    configured: ['1'],
    ownLocations: [{ id: '1', name: 'MAIN BAR' }],
    conflicts: [],
    warnings: [],
  },
}

function get(query: string, cookie?: string) {
  const headers: Record<string, string> = {}
  if (cookie) headers.cookie = cookie
  return new NextRequest(`http://localhost/api/admin/timeclock/options?${query}`, { headers })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  canViewHiddenPay.mockResolvedValue(true)
  prisma.staff.findUnique.mockResolvedValue({
    id: 's1',
    hourlyRate: 25,
    payHidden: false,
    positions: [{ positionId: 'p1', hourlyRate: 26 }],
  })
  prisma.position.findMany.mockResolvedValue(ACTIVE_POSITIONS)
  prisma.position.findUnique.mockResolvedValue(null)
  loadVenueLocationScope.mockResolvedValue(SINGLE_SCOPE)
})

describe('GET /api/admin/timeclock/options', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    const res = await GET(get('venueId=v1&staffId=s1'))
    expect(res.status).toBe(401)
    expect(prisma.staff.findUnique).not.toHaveBeenCalled()
  })

  it('guards team.clocks.view', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await GET(get('venueId=v1&staffId=s1'))
    expect(res.status).toBe(403)
    expect(guardAccess.mock.calls[0][2]).toBe('team.clocks.view')
  })

  it('enforces venue scope for managers and admins', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const managerWrong = await GET(get('venueId=v2&staffId=s1', 'admin-active-venue=v1'))
    expect(managerWrong.status).toBe(403)
    expect(prisma.staff.findUnique).not.toHaveBeenCalled()

    getServerSession.mockResolvedValue(ADMIN)
    const adminWrong = await GET(get('venueId=v9&staffId=s1'))
    expect(adminWrong.status).toBe(403)
  })

  it('400s without a staffId and 404s an unknown staff member', async () => {
    const missing = await GET(get('venueId=v1'))
    expect(missing.status).toBe(400)
    expect(prisma.staff.findUnique).not.toHaveBeenCalled()

    prisma.staff.findUnique.mockResolvedValue(null)
    const unknown = await GET(get('venueId=v1&staffId=missing'))
    expect(unknown.status).toBe(404)
  })

  it('returns active venue roles with payroll-identical previews, base rate and SwiftPOS locations', async () => {
    const res = await GET(get('venueId=v1&staffId=s1'))
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(prisma.position.findMany).toHaveBeenCalledWith({
      where: { venueId: 'v1', deletedAt: null, isActive: true },
      select: { id: true, name: true, hourlyRate: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    })
    expect(canViewHiddenPay).toHaveBeenCalledWith(ADMIN, 'v1')
    expect(await res.json()).toEqual({
      positions: [
        // p1 held with a per-person override (26).
        { id: 'p1', name: 'Barista', rate: 26, held: true },
        // p2 not held → payroll pays the base rate (25), not the role default (30).
        { id: 'p2', name: 'Bartender', rate: 25, held: false },
      ],
      baseRate: 25,
      current: null,
      swiftPosLocations: [
        { id: '1', name: 'MAIN BAR' },
        { id: '2', name: 'UPSTAIRS' },
      ],
    })
    expect(loadVenueLocationScope).toHaveBeenCalledWith('v1')
  })

  it('strips hidden pay from person rates and base rate but keeps role defaults visible', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.staff.findUnique.mockResolvedValue({
      id: 's1',
      hourlyRate: 25,
      payHidden: true,
      positions: [{ positionId: 'p1', hourlyRate: 26 }],
    })
    canViewHiddenPay.mockResolvedValue(false)
    const res = await GET(get('venueId=v1&staffId=s1', 'admin-active-venue=v1'))
    expect(res.status).toBe(200)
    expect(canViewHiddenPay).toHaveBeenCalledWith(MANAGER, 'v1')
    expect(await res.json()).toEqual({
      positions: [
        // Override stripped → role default (24).
        { id: 'p1', name: 'Barista', rate: 24, held: true },
        // Not held + base stripped → no rate.
        { id: 'p2', name: 'Bartender', rate: null, held: false },
      ],
      baseRate: null,
      current: null,
      swiftPosLocations: [
        { id: '1', name: 'MAIN BAR' },
        { id: '2', name: 'UPSTAIRS' },
      ],
    })
  })

  it('previews an active or inactive current role when positionId is supplied', async () => {
    const active = await GET(get('venueId=v1&staffId=s1&positionId=p1'))
    expect(active.status).toBe(200)
    expect((await active.json()).current).toEqual({
      positionId: 'p1',
      positionName: 'Barista',
      rate: 26,
      held: true,
    })
    expect(prisma.position.findUnique).not.toHaveBeenCalled()

    prisma.position.findUnique.mockResolvedValue({
      id: 'p-archived',
      name: 'Old Role',
      hourlyRate: 20,
    })
    const inactive = await GET(get('venueId=v1&staffId=s1&positionId=p-archived'))
    expect(inactive.status).toBe(200)
    expect(prisma.position.findUnique).toHaveBeenCalledWith({
      where: { id: 'p-archived' },
      select: { id: true, name: true, hourlyRate: true },
    })
    expect((await inactive.json()).current).toEqual({
      positionId: 'p-archived',
      positionName: 'Old Role',
      rate: 25,
      held: false,
    })
  })

  it('lists live family-owned SwiftPOS locations in shared mode', async () => {
    loadVenueLocationScope.mockResolvedValue(SHARED_SCOPE)
    const res = await GET(get('venueId=v1&staffId=s1'))
    expect(res.status).toBe(200)
    expect((await res.json()).swiftPosLocations).toEqual([
      { id: '1', name: 'MAIN BAR' },
      { id: '2', name: 'EVENTS BAR' },
    ])
  })
})
