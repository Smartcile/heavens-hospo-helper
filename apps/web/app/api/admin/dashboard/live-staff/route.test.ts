import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { NextRequest } from 'next/server'
import { SwiftPosHttpError } from '@/lib/swiftpos.server'
import { resetSwiftPosRouteCaches } from '@/lib/swiftpos-route-cache.server'
import { encryptSecret } from '@/lib/secret-encryption.server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  canAccessAtVenue: vi.fn(),
  canViewHiddenPay: vi.fn(),
  fetchClerkSales: vi.fn(),
  fetchLookups: vi.fn(),
  fetchTimeClock: vi.fn(),
  fetchKitchenDockets: vi.fn(),
  fetchSwiftPosProbe: vi.fn(),
  resolveSwiftPosIdentity: vi.fn(),
  prisma: {
    venue: { findUnique: vi.fn(), findMany: vi.fn() },
    timeClock: { findMany: vi.fn() },
    shift: { findMany: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
    swiftPosIgnoredClerk: { findMany: vi.fn() },
  },
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), canAccessAtVenue: mocks.canAccessAtVenue }))
vi.mock('@/lib/pay-visibility.server', () => ({ canViewHiddenPay: mocks.canViewHiddenPay }))
vi.mock('@/lib/swiftpos.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/swiftpos.server')>()
  return {
    ...actual,
    fetchClerkSales: mocks.fetchClerkSales,
    fetchLookups: mocks.fetchLookups,
    fetchTimeClock: mocks.fetchTimeClock,
    fetchKitchenDockets: mocks.fetchKitchenDockets,
    fetchSwiftPosProbe: mocks.fetchSwiftPosProbe,
  }
})
vi.mock('@/lib/swiftpos-pending-sales.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/swiftpos-pending-sales.server')>()
  return {
    ...actual,
    loadPendingSales: vi.fn(actual.loadPendingSales),
  }
})
vi.mock('@/lib/swiftpos-identity.server', () => ({
  resolveSwiftPosIdentity: mocks.resolveSwiftPosIdentity,
}))

import { GET } from './route'
import { parseTimeClockReport } from '@/lib/swiftpos-timeclock'
import { loadPendingSales } from '@/lib/swiftpos-pending-sales.server'

const ALL_KEYS = [
  'team.clocks.view',
  'team.roster.view',
  'team.payroll.view',
  'ops.inventory.view',
  'team.staff.view',
]

let allowedKeys: Set<string>

function session(role: 'ADMIN' | 'MANAGER' | 'STAFF', homeVenueId: string, availableVenueIds: string[]) {
  return {
    user: {
      id: 'staff-1',
      role,
      venueId: homeVenueId,
      availableVenueIds,
    },
  }
}

function request(path: string, cookies?: Record<string, string>): NextRequest {
  return {
    nextUrl: new URL(`http://localhost${path}`),
    cookies: {
      get: (name: string) => (cookies?.[name] ? { value: cookies[name] } : undefined),
    },
    json: async () => null,
  } as unknown as NextRequest
}

const venue = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  name: `VENUE ${id}`,
  timezone: 'UTC',
  swiftPosBaseUrl: `http://swift-${id.toLowerCase()}:5080`,
  swiftPosAuthMode: 'NONE',
  swiftPosAuthToken: null,
  ...overrides,
})

const IDENTITY_OK = {
  status: 'OK',
  service: 'SwiftDOSNet',
  apiVersion: '1',
  authMode: 'none',
  message: 'SWIFTDOSNET — API 1 — AUTH NONE',
  canProceed: true,
}

const CLOCK_ROW = {
  id: 'c1',
  staffId: 's1',
  positionId: 'p1',
  clockIn: new Date('2026-12-15T08:00:00.000Z'),
  clockOut: null,
  isActive: true,
  breaksMinutes: 30,
  staff: { id: 's1', firstName: 'JANE', lastName: 'DOE' },
  position: { name: 'BARISTA', hourlyRate: 30 },
}

const SHIFT_ROW = {
  id: 'sh1',
  staffId: 's1',
  positionId: 'p1',
  startTime: '08:00',
  endTime: '16:00',
  breakMinutes: 30,
  status: 'PUBLISHED',
  staff: { id: 's1', firstName: 'JANE', lastName: 'DOE' },
  position: { name: 'BARISTA', hourlyRate: 30 },
}

const STAFF_ROWS = [
  {
    id: 's1',
    firstName: 'JANE',
    lastName: 'DOE',
    hourlyRate: 20,
    swiftPosId: 'CL1',
    positions: [
      { positionId: 'p1', hourlyRate: 25, position: { hourlyRate: 30, name: 'BARISTA' } },
    ],
  },
  {
    id: 's2',
    firstName: 'BOB',
    lastName: 'SMITH',
    hourlyRate: 20,
    swiftPosId: null,
    positions: [],
  },
]

const STAFF_ROWS_WITH_CLERKS = [
  STAFF_ROWS[0],
  { ...STAFF_ROWS[1], swiftPosId: 'CL2' },
]

const EMPTY_TIME_CLOCK_REPORT = parseTimeClockReport({
  sources: { touch: { state: 'live', note: null } },
  live: [],
  committed: [],
})

beforeEach(() => {
  vi.clearAllMocks()
  resetSwiftPosRouteCaches()
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-15T10:00:00.000Z'))
  allowedKeys = new Set(ALL_KEYS)
  mocks.canViewHiddenPay.mockResolvedValue(true)
  mocks.canAccessAtVenue.mockImplementation((_session: unknown, _venueId: unknown, key: string) =>
    Promise.resolve(allowedKeys.has(key)),
  )
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
  mocks.prisma.venue.findUnique.mockImplementation(({ where }: { where: { id: string } }) =>
    Promise.resolve(venue(where.id)),
  )
  mocks.prisma.timeClock.findMany.mockResolvedValue([])
  mocks.prisma.shift.findMany.mockResolvedValue([])
  mocks.prisma.venue.findMany.mockResolvedValue([])
  mocks.prisma.staff.findMany.mockResolvedValue([])
  mocks.prisma.swiftPosIgnoredClerk.findMany.mockResolvedValue([])
  mocks.resolveSwiftPosIdentity.mockResolvedValue(IDENTITY_OK)
  mocks.fetchClerkSales.mockResolvedValue({ rows: [], totals: null, truncated: false })
  mocks.fetchLookups.mockResolvedValue({ clerks: [] })
  mocks.fetchTimeClock.mockResolvedValue(EMPTY_TIME_CLOCK_REPORT)
  mocks.fetchKitchenDockets.mockResolvedValue([])
  // Probe unanswered → docket freshness UNKNOWN, so predicted labour % is
  // omitted by default and legacy assertions stay unchanged (#629).
  mocks.fetchSwiftPosProbe.mockResolvedValue({ httpStatus: 200, body: null })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function allKeys(value: unknown, keys: string[] = []): string[] {
  if (!value || typeof value !== 'object') return keys
  if (Array.isArray(value)) {
    for (const item of value) allKeys(item, keys)
    return keys
  }
  for (const [key, child] of Object.entries(value)) {
    keys.push(key)
    allKeys(child, keys)
  }
  return keys
}

describe('GET /api/admin/dashboard/live-staff auth + venue scoping', () => {
  it('returns 401 without a session and 403 for a floor STAFF session', async () => {
    mocks.getServerSession.mockResolvedValueOnce(null)
    expect((await GET(request('/api/admin/dashboard/live-staff'))).status).toBe(401)

    mocks.getServerSession.mockResolvedValue(session('STAFF', 'A', []))
    expect((await GET(request('/api/admin/dashboard/live-staff'))).status).toBe(403)
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
  })

  it('uses the active-venue cookie and lets a multi-venue session name another accessible venue', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A', 'B']))

    const ok = await GET(
      request('/api/admin/dashboard/live-staff', { 'admin-active-venue': 'B' }),
    )
    expect(ok.status).toBe(200)
    expect((await ok.json()).venueId).toBe('B')
    expect(mocks.prisma.venue.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'B' } }),
    )
    // Permission stripping is resolved at the RETURNED venue (active cookie B),
    // not the manager's home venue A.
    expect(mocks.canAccessAtVenue).toHaveBeenCalledWith(expect.anything(), 'B', 'team.payroll.view')
    expect(mocks.canAccessAtVenue.mock.calls.every((call) => call[1] === 'B')).toBe(true)

    mocks.prisma.venue.findUnique.mockClear()
    const explicit = await GET(
      request('/api/admin/dashboard/live-staff?venueId=A', { 'admin-active-venue': 'B' }),
    )
    expect(explicit.status).toBe(200)
    expect((await explicit.json()).venueId).toBe('A')

    // A single-venue session stays locked to its own venue.
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A']))
    mocks.prisma.venue.findUnique.mockClear()
    const forbidden = await GET(
      request('/api/admin/dashboard/live-staff?venueId=B', { 'admin-active-venue': 'B' }),
    )
    expect(forbidden.status).toBe(403)
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
  })

  it('lets an admin name an accessible venue and refuses an inaccessible one', async () => {
    const ok = await GET(request('/api/admin/dashboard/live-staff?venueId=B'))
    expect(ok.status).toBe(200)
    expect((await ok.json()).venueId).toBe('B')

    mocks.prisma.venue.findUnique.mockClear()
    const forbidden = await GET(request('/api/admin/dashboard/live-staff?venueId=C'))
    expect(forbidden.status).toBe(403)
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
  })

  it('returns ALL_VENUES (not needsVenue) under ALL VENUES instead of falling back to the home venue', async () => {
    const res = await GET(
      request('/api/admin/dashboard/live-staff', { 'admin-active-venue': 'all' }),
    )
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(body).toMatchObject({
      state: 'ALL_VENUES',
      refreshMinutes: 5,
      appliedLocations: [],
      venues: [],
      totals: { clockedInCount: 0 },
      partial: false,
      complete: true,
      truncated: false,
    })
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
    expect(mocks.fetchClerkSales).not.toHaveBeenCalled()
  })

  it('404s when the resolved venue row is missing', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(null)
    const res = await GET(request('/api/admin/dashboard/live-staff'))
    expect(res.status).toBe(404)
  })
})

describe('GET /api/admin/dashboard/live-staff data + permissions', () => {
  function loadFullData() {
    mocks.prisma.timeClock.findMany.mockResolvedValue([CLOCK_ROW])
    mocks.prisma.shift.findMany.mockResolvedValue([SHIFT_ROW])
    mocks.prisma.staff.findMany.mockResolvedValue(STAFF_ROWS)
    mocks.fetchClerkSales.mockResolvedValue({
      rows: [
        { clerkId: 'cl1', label: 'Jane', gross: 100, net: 86.96, receipts: 3 },
        { clerkId: '99', label: 'Unlinked', gross: 20, net: 17.39, receipts: 1 },
      ],
      totals: { gross: 120, net: 104.35, receipts: 4 },
      truncated: false,
    })
    mocks.fetchLookups.mockResolvedValue({
      clerks: [
        { value: 'CL1', text: 'Jane Doe' },
        { value: '99', text: 'Unlinked' },
      ],
    })
  }

  it('returns clocked-in, roster, totals, clerk sales/SPLH and unlinked count without secrets', async () => {
    loadFullData()
    const res = await GET(request('/api/admin/dashboard/live-staff'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(body).toMatchObject({
      venueId: 'A',
      date: '2026-12-15',
      timezone: 'UTC',
      generatedAt: '2026-12-15T10:00:00.000Z',
      fetchedAt: '2026-12-15T10:00:00.000Z',
      posStatus: 'OK',
      access: { clocks: true, roster: true, wages: true, pos: true, staff: true },
      unlinkedClerks: 1,
    })
    expect(body.clockedIn[0]).toMatchObject({
      name: 'JANE DOE',
      role: 'BARISTA',
      clockInLocal: '08:00',
      elapsedHours: 2,
      paidHours: 1.5,
      hourlyRate: 25,
      estimatedCost: 37.5,
      flags: [],
    })
    expect(body.roster[0]).toMatchObject({
      paidHours: 7.5,
      hourlyRate: 25,
      plannedCost: 187.5,
      flags: [],
    })
    expect(body.totals).toMatchObject({
      rosteredHours: 7.5,
      actualHours: 1.5,
      actualCost: 37.5,
      varianceHours: -6,
      varianceCost: -150,
      // 37.5 / 120 total sales × 100
      labourPercent: 31.25,
    })
    expect(body.sales).toMatchObject({
      gross: 120,
      attributedGross: 100,
      splh: 66.67,
      truncated: false,
    })
    expect(body.sales.rows).toHaveLength(1)
    expect(body.sales.rows[0]).toMatchObject({ clerkId: 'cl1', staffName: 'JANE DOE', splh: 66.67 })

    expect(mocks.fetchClerkSales).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-a:5080' }),
      '2026-12-15',
      '2026-12-15',
    )
    expect(mocks.fetchLookups).toHaveBeenCalledTimes(1)
    const serialised = JSON.stringify(body)
    expect(serialised).not.toContain('swift-a')
    expect(serialised).not.toContain('http://')
  })

  it('excludes ignored clerks from the unlinked count immediately after the cached vendor lookup (#444)', async () => {
    loadFullData()
    const first = await GET(request('/api/admin/dashboard/live-staff'))
    expect((await first.json()).unlinkedClerks).toBe(1)
    expect(mocks.fetchLookups).toHaveBeenCalledTimes(1)

    // Same 60 s vendor cache hit — the ignore still applies on the next request.
    mocks.prisma.swiftPosIgnoredClerk.findMany.mockResolvedValue([{ clerkId: '99' }])
    const second = await GET(request('/api/admin/dashboard/live-staff'))
    expect((await second.json()).unlinkedClerks).toBe(0)
    expect(mocks.fetchLookups).toHaveBeenCalledTimes(1)
  })

  it('strips all wage fields, sales and lookups for a viewer without payroll/POS/staff grants', async () => {
    loadFullData()
    allowedKeys = new Set(['team.clocks.view', 'team.roster.view'])
    const res = await GET(request('/api/admin/dashboard/live-staff'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.access).toEqual({
      clocks: true,
      roster: true,
      wages: false,
      pos: false,
      staff: false,
    })
    const keys = allKeys(body)
    for (const forbidden of [
      'hourlyRate',
      'estimatedCost',
      'plannedCost',
      'rosteredCost',
      'actualCost',
      'varianceCost',
      'labourPercent',
      'labourPercentIncludingUnconfirmed',
      'unconfirmedSalesGross',
    ]) {
      expect(keys).not.toContain(forbidden)
    }
    expect(body.clockedIn[0]).toMatchObject({ name: 'JANE DOE', elapsedHours: 2 })
    expect(body.roster[0]).toMatchObject({ paidHours: 7.5 })
    expect(body.totals).toMatchObject({ rosteredHours: 7.5, actualHours: 1.5, varianceHours: -6 })
    expect(body.sales).toBeNull()
    expect(body.posStatus).toBe('NO_ACCESS')
    expect('unlinkedClerks' in body).toBe(false)
    expect(mocks.fetchClerkSales).not.toHaveBeenCalled()
    expect(mocks.fetchLookups).not.toHaveBeenCalled()
    // team.clocks.view now loads staff rows for SwiftPOS clerk matching + rates,
    // and fetches the read-only SwiftPOS timeclock (#419).
    expect(mocks.prisma.staff.findMany).toHaveBeenCalledTimes(1)
    expect(mocks.fetchTimeClock).toHaveBeenCalledTimes(1)
    expect(body.timeClock).toMatchObject({ status: 'OK' })
    expect(mocks.prisma.timeClock.findMany).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.shift.findMany).toHaveBeenCalledTimes(1)
  })

  it('skips clock/roster queries entirely when the viewer has no grants', async () => {
    loadFullData()
    allowedKeys = new Set()
    const res = await GET(request('/api/admin/dashboard/live-staff'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.access).toEqual({
      clocks: false,
      roster: false,
      wages: false,
      pos: false,
      staff: false,
    })
    expect(body.clockedIn).toEqual([])
    expect(body.roster).toEqual([])
    expect(body.totals).toEqual({})
    expect(body.sales).toBeNull()
    expect(mocks.prisma.timeClock.findMany).not.toHaveBeenCalled()
    expect(mocks.prisma.shift.findMany).not.toHaveBeenCalled()
    expect(mocks.prisma.staff.findMany).not.toHaveBeenCalled()
    expect(mocks.fetchClerkSales).not.toHaveBeenCalled()
    expect(mocks.fetchLookups).not.toHaveBeenCalled()
    expect(mocks.fetchTimeClock).not.toHaveBeenCalled()
    expect('timeClock' in body).toBe(false)
  })

  it('does not fetch lookups without team.staff.view but still returns POS sales/SPLH', async () => {
    loadFullData()
    allowedKeys = new Set(['ops.inventory.view', 'team.clocks.view'])
    const res = await GET(request('/api/admin/dashboard/live-staff'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.sales).toMatchObject({ gross: 120, attributedGross: 100, splh: 66.67 })
    expect(body.posStatus).toBe('OK')
    expect('unlinkedClerks' in body).toBe(false)
    expect(mocks.fetchClerkSales).toHaveBeenCalledTimes(1)
    expect(mocks.fetchLookups).not.toHaveBeenCalled()
    // No roster permission → roster query skipped.
    expect(mocks.prisma.shift.findMany).not.toHaveBeenCalled()
  })

  it('fetches unlinked-clerk lookups for team.staff.view even without ops.inventory.view', async () => {
    loadFullData()
    allowedKeys = new Set(['team.staff.view'])
    const res = await GET(request('/api/admin/dashboard/live-staff'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.access).toEqual({
      clocks: false,
      roster: false,
      wages: false,
      pos: false,
      staff: true,
    })
    expect(body.sales).toBeNull()
    expect(body.posStatus).toBe('NO_ACCESS')
    expect(body.fetchedAt).toBeNull()
    expect(body.unlinkedClerks).toBe(1)
    expect(mocks.fetchLookups).toHaveBeenCalledTimes(1)
    expect(mocks.fetchClerkSales).not.toHaveBeenCalled()
    // Staff-only viewer skips clock/roster queries.
    expect(mocks.prisma.timeClock.findMany).not.toHaveBeenCalled()
    expect(mocks.prisma.shift.findMany).not.toHaveBeenCalled()
  })

  it('passes the decrypted Bearer token server-side and never returns it or the base URL', async () => {
    loadFullData()
    const token = 'sdos_LiveStaffSecretToken1234'
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', { swiftPosAuthMode: 'TOKEN', swiftPosAuthToken: encryptSecret(token) }),
    )
    const res = await GET(request('/api/admin/dashboard/live-staff'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(mocks.fetchClerkSales).toHaveBeenCalledWith(
      expect.objectContaining({ authMode: 'TOKEN', authToken: token }),
      '2026-12-15',
      '2026-12-15',
    )
    expect(mocks.fetchTimeClock).toHaveBeenCalledWith(
      expect.objectContaining({ authMode: 'TOKEN', authToken: token }),
      '2026-12-15',
      '2026-12-16',
    )
    const serialised = JSON.stringify(body)
    expect(serialised).not.toContain(token)
    expect(serialised).not.toContain('swift-a')
    expect(serialised).not.toContain('http://')
    expect(serialised).not.toContain('authToken')
  })
})

describe('GET /api/admin/dashboard/live-staff SwiftPOS states + cache', () => {
  function withData() {
    mocks.prisma.timeClock.findMany.mockResolvedValue([CLOCK_ROW])
    mocks.prisma.shift.findMany.mockResolvedValue([SHIFT_ROW])
    mocks.prisma.staff.findMany.mockResolvedValue(STAFF_ROWS)
  }

  it('reports NOT_CONNECTED with no URL without calling the vendor', async () => {
    withData()
    mocks.prisma.venue.findUnique.mockResolvedValue(venue('A', { swiftPosBaseUrl: null }))
    const res = await GET(request('/api/admin/dashboard/live-staff'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.posStatus).toBe('NOT_CONNECTED')
    expect(body.timeClock).toMatchObject({ status: 'NOT_CONNECTED' })
    expect(mocks.fetchClerkSales).not.toHaveBeenCalled()
    expect(mocks.fetchLookups).not.toHaveBeenCalled()
    expect(mocks.fetchTimeClock).not.toHaveBeenCalled()
    // Local clock/roster data still renders.
    expect(body.clockedIn).toHaveLength(1)
  })

  it('reports IDENTITY_BLOCKED / AUTH_FAILED from the identity guard without calling the vendor', async () => {
    withData()
    mocks.resolveSwiftPosIdentity.mockResolvedValue({
      status: 'MISMATCH',
      service: 'OtherPOS',
      apiVersion: '1',
      authMode: 'none',
      message: 'NOT A SWIFTDOSNET ENDPOINT',
      canProceed: false,
    })
    let res = await GET(request('/api/admin/dashboard/live-staff'))
    let body = await res.json()
    expect(res.status).toBe(200)
    expect(body.posStatus).toBe('IDENTITY_BLOCKED')
    expect(body.posMessage).toBe('NOT A SWIFTDOSNET ENDPOINT')
    expect(body.timeClock).toMatchObject({
      status: 'IDENTITY_BLOCKED',
      message: 'NOT A SWIFTDOSNET ENDPOINT',
    })
    expect(mocks.fetchClerkSales).not.toHaveBeenCalled()
    expect(mocks.fetchTimeClock).not.toHaveBeenCalled()

    mocks.resolveSwiftPosIdentity.mockResolvedValue({
      status: 'AUTH_REQUIRED',
      service: 'SwiftDOSNet',
      apiVersion: '1',
      authMode: 'token',
      message: 'AUTH REQUIRED — TOKEN NOT CONFIGURED',
      canProceed: false,
    })
    res = await GET(request('/api/admin/dashboard/live-staff'))
    body = await res.json()
    expect(res.status).toBe(200)
    expect(body.posStatus).toBe('AUTH_FAILED')
    expect(body.posMessage).toBe('AUTH REQUIRED — TOKEN NOT CONFIGURED')
    expect(body.timeClock).toMatchObject({
      status: 'AUTH_FAILED',
      message: 'AUTH REQUIRED — TOKEN NOT CONFIGURED',
    })
    expect(mocks.fetchClerkSales).not.toHaveBeenCalled()
    expect(mocks.fetchTimeClock).not.toHaveBeenCalled()
    mocks.resolveSwiftPosIdentity.mockResolvedValue(IDENTITY_OK)
  })

  it('maps a vendor 401 to AUTH_FAILED without leaking vendor text and retries next poll', async () => {
    withData()
    mocks.fetchClerkSales.mockRejectedValueOnce(
      new SwiftPosHttpError(401, 'SwiftDOSnet returned 401 Unauthorized', 'AUTH_INVALID'),
    )
    let res = await GET(request('/api/admin/dashboard/live-staff'))
    let body = await res.json()
    expect(res.status).toBe(200)
    expect(body.posStatus).toBe('AUTH_FAILED')
    expect(body.posMessage).toBe('AUTH FAILED — CHECK THE SWIFTPOS TOKEN')
    expect(body.sales).toBeNull()
    expect(JSON.stringify(body)).not.toContain('Unauthorized')
    expect(body.clockedIn).toHaveLength(1)

    // Auth failures are not cached: the next poll calls the vendor again.
    mocks.fetchClerkSales.mockResolvedValueOnce({ rows: [], totals: null, truncated: false })
    mocks.fetchLookups.mockResolvedValueOnce({ clerks: [] })
    res = await GET(request('/api/admin/dashboard/live-staff'))
    body = await res.json()
    expect(body.posStatus).toBe('OK')
    expect(mocks.fetchClerkSales).toHaveBeenCalledTimes(2)
  })

  it('maps a vendor outage to UNAVAILABLE and keeps the rest of the widget', async () => {
    withData()
    mocks.fetchClerkSales.mockRejectedValueOnce(new Error('connection refused'))
    const res = await GET(request('/api/admin/dashboard/live-staff'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.posStatus).toBe('UNAVAILABLE')
    expect(body.posMessage).toContain('COULD NOT REACH SWIFTDOSNET')
    expect(body.sales).toBeNull()
    expect(body.roster[0].paidHours).toBe(7.5)
  })

  it('keeps sales when the lookups call fails (unlinked count omitted)', async () => {
    withData()
    mocks.fetchClerkSales.mockResolvedValueOnce({
      rows: [{ clerkId: 'CL1', label: 'Jane', gross: 50, net: 43.48, receipts: 1 }],
      totals: { gross: 50, net: 43.48, receipts: 1 },
      truncated: false,
    })
    mocks.fetchLookups.mockRejectedValueOnce(new Error('lookups down'))
    const res = await GET(request('/api/admin/dashboard/live-staff'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.posStatus).toBe('OK')
    expect(body.sales.rows).toHaveLength(1)
    expect('unlinkedClerks' in body).toBe(false)
  })

  it('serves a repeated read from the ~60 s cache with the original fetchedAt, and refresh=1 bypasses it', async () => {
    withData()
    const url = '/api/admin/dashboard/live-staff'
    const first = await GET(request(url))
    const firstBody = await first.json()
    expect(firstBody.fetchedAt).toBe('2026-12-15T10:00:00.000Z')

    vi.setSystemTime(new Date('2026-12-15T10:00:10.000Z'))
    const second = await GET(request(url))
    const secondBody = await second.json()
    expect(mocks.fetchClerkSales).toHaveBeenCalledTimes(1)
    expect(mocks.fetchLookups).toHaveBeenCalledTimes(1)
    expect(secondBody.fetchedAt).toBe('2026-12-15T10:00:00.000Z')
    expect(secondBody.generatedAt).toBe('2026-12-15T10:00:10.000Z')

    vi.setSystemTime(new Date('2026-12-15T10:00:20.000Z'))
    const forced = await GET(request(`${url}?refresh=1`))
    const forcedBody = await forced.json()
    expect(mocks.fetchClerkSales).toHaveBeenCalledTimes(2)
    expect(forcedBody.fetchedAt).toBe('2026-12-15T10:00:20.000Z')

    // TTL is ~60 s: after 61 s the cache misses again.
    vi.setSystemTime(new Date('2026-12-15T10:01:21.000Z'))
    await GET(request(url))
    expect(mocks.fetchClerkSales).toHaveBeenCalledTimes(3)
  })

  it('misses the cache for another venue, another credential fingerprint or another day', async () => {
    withData()
    await GET(request('/api/admin/dashboard/live-staff?venueId=A'))
    await GET(request('/api/admin/dashboard/live-staff?venueId=B'))
    expect(mocks.fetchClerkSales).toHaveBeenCalledTimes(2)

    // Same venue/day, changed token → fingerprint changes and misses.
    const tokenA = 'sdos_LiveStaffCacheAAAA'
    const tokenB = 'sdos_LiveStaffCacheBBBB'
    mocks.prisma.venue.findUnique.mockResolvedValueOnce(
      venue('A', { swiftPosAuthMode: 'TOKEN', swiftPosAuthToken: encryptSecret(tokenA) }),
    )
    await GET(request('/api/admin/dashboard/live-staff?venueId=A'))
    mocks.prisma.venue.findUnique.mockResolvedValueOnce(
      venue('A', { swiftPosAuthMode: 'TOKEN', swiftPosAuthToken: encryptSecret(tokenB) }),
    )
    await GET(request('/api/admin/dashboard/live-staff?venueId=A'))
    expect(mocks.fetchClerkSales).toHaveBeenCalledTimes(4)

    // Another trading day misses (clock jumps past the 06:00 UTC boundary).
    vi.setSystemTime(new Date('2026-12-16T06:00:01.000Z'))
    await GET(request('/api/admin/dashboard/live-staff?venueId=A'))
    expect(mocks.fetchClerkSales).toHaveBeenCalledTimes(5)
    expect(mocks.fetchClerkSales).toHaveBeenLastCalledWith(
      expect.anything(),
      '2026-12-16',
      '2026-12-16',
    )
  })

  it('does not cache a vendor failure', async () => {
    withData()
    mocks.fetchClerkSales.mockRejectedValueOnce(new Error('connection refused'))
    const first = await GET(request('/api/admin/dashboard/live-staff'))
    expect((await first.json()).posStatus).toBe('UNAVAILABLE')

    mocks.fetchClerkSales.mockResolvedValueOnce({ rows: [], totals: null, truncated: false })
    mocks.fetchLookups.mockResolvedValueOnce({ clerks: [] })
    const second = await GET(request('/api/admin/dashboard/live-staff'))
    expect((await second.json()).posStatus).toBe('OK')
    expect(mocks.fetchClerkSales).toHaveBeenCalledTimes(2)
  })
})

describe('GET /api/admin/dashboard/live-staff SwiftPOS clocks (#419)', () => {
  const SWIFT_REPORT = parseTimeClockReport({
    sources: { touch: { state: 'live', note: null } },
    live: [
      {
        id: 12,
        clockingGuid: 'GUID-LIVE',
        source: 'live',
        clerk: 'CL1',
        clerkName: 'Jane Doe',
        clockOn: '2026-12-15 08:30:00',
        clockOff: null,
        breaks: [{ start: '2026-12-15 10:00:00', end: null }],
        locationName: 'MAIN BAR',
        role: 'BARISTA',
        payRate: 24.5,
      },
      { id: 13, clerk: '55', clerkName: 'NEW PERSON', clockOn: '2026-12-15 08:00:00' },
    ],
    committed: [
      {
        id: 9002,
        clockingGuid: 'GUID-OPEN',
        clerk: 'CL2',
        clerkName: 'Bob Smith',
        clockOn: '2026-12-15 09:00:00',
        clockOff: null,
        breaks: [],
        role: 'FLOOR',
      },
      {
        id: 9001,
        clockingGuid: 'GUID-CLOSED',
        clerk: 'CL1',
        clockOn: '2026-12-15 07:00:00',
        clockOff: '2026-12-15 08:00:00',
        breaks: [],
      },
    ],
  })

  function withClocks() {
    mocks.prisma.timeClock.findMany.mockResolvedValue([])
    mocks.prisma.shift.findMany.mockResolvedValue([])
    mocks.prisma.staff.findMany.mockResolvedValue(STAFF_ROWS_WITH_CLERKS)
    mocks.fetchTimeClock.mockResolvedValue(SWIFT_REPORT)
  }

  it('surfaces matched live Touch clocks + open committed rows with SWIFTPOS source, break state, location and unmatched clerks', async () => {
    withClocks()
    const res = await GET(request('/api/admin/dashboard/live-staff'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(mocks.fetchTimeClock).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-a:5080' }),
      '2026-12-15',
      '2026-12-16',
    )
    // The closed committed row is now a completed session alongside the two
    // active rows (sorted by clock-in).
    expect(body.clockedIn).toHaveLength(3)
    const closed = body.clockedIn.find(
      (row: { id: string }) => row.id === 'swiftpos:committed:guid-closed',
    )
    expect(closed).toMatchObject({
      staffId: 's1',
      name: 'JANE DOE',
      source: 'SWIFTPOS',
      posSource: 'COMMITTED',
      status: 'COMPLETED',
      clockInLocal: '07:00',
      clockOutAt: '2026-12-15T08:00:00.000Z',
      clockOutLocal: '08:00',
      elapsedHours: 1,
      paidHours: 1,
      hourlyRate: 20,
      estimatedCost: 20,
      flags: ['OUTSIDE_ROSTER'],
    })
    const live = body.clockedIn.find(
      (row: { id: string }) => row.id === 'swiftpos:live:guid-live',
    )
    expect(live).toMatchObject({
      staffId: 's1',
      name: 'JANE DOE',
      source: 'SWIFTPOS',
      posSource: 'LIVE',
      status: 'ACTIVE',
      breakState: 'ON_BREAK',
      breakSinceLocal: '10:00',
      locationName: 'MAIN BAR',
      role: 'BARISTA',
      clockInLocal: '08:30',
      elapsedHours: 1.5,
      paidHours: 1.5,
      // Vendor role BARISTA matches HOSPO position p1 → StaffPosition override 25.
      hourlyRate: 25,
      estimatedCost: 37.5,
      flags: ['OUTSIDE_ROSTER'],
    })
    const open = body.clockedIn.find(
      (row: { id: string }) => row.id === 'swiftpos:committed:guid-open',
    )
    expect(open).toMatchObject({
      staffId: 's2',
      name: 'BOB SMITH',
      source: 'SWIFTPOS',
      posSource: 'COMMITTED',
      status: 'ACTIVE',
      breakState: 'WORKING',
      role: 'FLOOR',
      clockInLocal: '09:00',
      elapsedHours: 1,
      paidHours: 1,
      hourlyRate: 20,
      estimatedCost: 20,
    })
    expect(body.clockedIn.map((row: { id: string }) => row.id)).toEqual([
      'swiftpos:committed:guid-closed',
      'swiftpos:live:guid-live',
      'swiftpos:committed:guid-open',
    ])
    expect(body.totals).toMatchObject({ actualHours: 3.5, actualCost: 77.5 })
    expect(body.timeClock).toMatchObject({
      status: 'OK',
      touchState: 'live',
      liveCount: 1,
      committedOpenCount: 1,
      committedClosedCount: 1,
      finishedCount: 0,
      matchedCount: 3,
      truncatedLive: false,
    })
    expect(body.timeClock.unmatchedClerks).toEqual([
      {
        clerk: '55',
        clerkName: 'NEW PERSON',
        sources: ['live'],
        reason: 'UNMATCHED',
        candidateCount: 0,
      },
    ])
    const serialised = JSON.stringify(body)
    expect(serialised).not.toContain('swift-a')
    expect(serialised).not.toContain('http://')
  })

  it('dedupes a SwiftPOS clock against an existing local active HOSPO clock (local wins)', async () => {
    mocks.prisma.timeClock.findMany.mockResolvedValue([CLOCK_ROW])
    mocks.prisma.shift.findMany.mockResolvedValue([SHIFT_ROW])
    mocks.prisma.staff.findMany.mockResolvedValue(STAFF_ROWS_WITH_CLERKS)
    mocks.fetchTimeClock.mockResolvedValue(
      parseTimeClockReport({
        sources: { touch: { state: 'live' } },
        live: [
          {
            id: 12,
            clockingGuid: 'GUID-LIVE',
            source: 'live',
            clerk: 'CL1',
            clerkName: 'Jane Doe',
            clockOn: '2026-12-15 08:30:00',
            clockOff: null,
            breaks: [],
          },
        ],
      }),
    )
    const res = await GET(request('/api/admin/dashboard/live-staff'))
    const body = await res.json()
    expect(body.clockedIn).toHaveLength(1)
    expect(body.clockedIn[0]).toMatchObject({ id: 'c1', source: 'HOSPO' })
    expect(body.totals).toMatchObject({ actualHours: 1.5, actualCost: 37.5 })
  })

  it('surfaces a snapshot touch source on rows and timeClock', async () => {
    withClocks()
    mocks.fetchTimeClock.mockResolvedValue(
      parseTimeClockReport({
        sources: { touch: { state: 'snapshot', note: 'live unavailable' } },
        live: [
          {
            id: 21,
            clockingGuid: 'GUID-SNAP',
            source: 'snapshot',
            clerk: 'CL1',
            clockOn: '2026-12-15 09:00:00',
            clockOff: null,
            breaks: [],
          },
        ],
      }),
    )
    const res = await GET(request('/api/admin/dashboard/live-staff'))
    const body = await res.json()
    expect(body.clockedIn[0]).toMatchObject({
      source: 'SWIFTPOS',
      posSource: 'SNAPSHOT',
      id: 'swiftpos:live:guid-snap',
    })
    expect(body.timeClock).toMatchObject({
      status: 'OK',
      touchState: 'snapshot',
      touchNote: 'live unavailable',
    })
  })

  it('keeps local clocks + sales when the timeclock read fails (404 / auth / outage)', async () => {
    mocks.prisma.timeClock.findMany.mockResolvedValue([CLOCK_ROW])
    mocks.prisma.shift.findMany.mockResolvedValue([SHIFT_ROW])
    mocks.prisma.staff.findMany.mockResolvedValue(STAFF_ROWS_WITH_CLERKS)
    mocks.fetchClerkSales.mockResolvedValue({
      rows: [{ clerkId: 'CL1', label: 'Jane', gross: 100, net: 86.96, receipts: 3 }],
      totals: { gross: 100, net: 86.96, receipts: 3 },
      truncated: false,
    })

    mocks.fetchTimeClock.mockRejectedValueOnce(
      new SwiftPosHttpError(404, 'SwiftDOSnet returned 404 Not Found'),
    )
    let res = await GET(request('/api/admin/dashboard/live-staff'))
    let body = await res.json()
    expect(res.status).toBe(200)
    expect(body.posStatus).toBe('OK')
    expect(body.sales).toMatchObject({ gross: 100 })
    expect(body.clockedIn).toHaveLength(1)
    expect(body.clockedIn[0]).toMatchObject({ id: 'c1', source: 'HOSPO' })
    expect(body.timeClock).toMatchObject({
      status: 'NOT_AVAILABLE',
      message:
        'SWIFTPOS TIME CLOCK IS NOT AVAILABLE ON THIS SWIFTDOSNET BUILD — SWIFTDOSNET BUILD UNKNOWN (CHECK v2.2.1 OR NEWER)',
    })

    resetSwiftPosRouteCaches()
    mocks.fetchTimeClock.mockRejectedValueOnce(
      new SwiftPosHttpError(401, 'SwiftDOSnet returned 401 Unauthorized', 'AUTH_INVALID'),
    )
    res = await GET(request('/api/admin/dashboard/live-staff'))
    body = await res.json()
    expect(body.posStatus).toBe('OK')
    expect(body.clockedIn).toHaveLength(1)
    expect(body.timeClock).toMatchObject({
      status: 'AUTH_FAILED',
      vendorCode: 'AUTH_INVALID',
      message: 'TIME CLOCK REJECTED THE SWIFTPOS TOKEN — CHECK OR ROTATE IT (AUTH_INVALID)',
    })
    expect(JSON.stringify(body)).not.toContain('Unauthorized')

    resetSwiftPosRouteCaches()
    mocks.fetchTimeClock.mockRejectedValueOnce(new Error('connection refused'))
    res = await GET(request('/api/admin/dashboard/live-staff'))
    body = await res.json()
    expect(body.posStatus).toBe('OK')
    expect(body.sales).toMatchObject({ gross: 100 })
    expect(body.clockedIn).toHaveLength(1)
    expect(body.timeClock).toMatchObject({
      status: 'UNAVAILABLE',
      message: 'COULD NOT REACH SWIFTDOSNET',
    })
  })

  it('surfaces a time-clock SCOPE_DENIED while sales keep working and local clocks stay (#427)', async () => {
    mocks.prisma.timeClock.findMany.mockResolvedValue([CLOCK_ROW])
    mocks.prisma.shift.findMany.mockResolvedValue([SHIFT_ROW])
    mocks.prisma.staff.findMany.mockResolvedValue(STAFF_ROWS_WITH_CLERKS)
    mocks.fetchClerkSales.mockResolvedValue({
      rows: [{ clerkId: 'CL1', label: 'Jane', gross: 100, net: 86.96, receipts: 3 }],
      totals: { gross: 100, net: 86.96, receipts: 3 },
      truncated: false,
    })
    mocks.fetchTimeClock.mockRejectedValueOnce(
      new SwiftPosHttpError(403, 'SwiftDOSnet returned 403 Forbidden', 'SCOPE_DENIED'),
    )
    const res = await GET(request('/api/admin/dashboard/live-staff'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.posStatus).toBe('OK')
    expect(body.sales).toMatchObject({ gross: 100 })
    expect(body.clockedIn).toHaveLength(1)
    expect(body.clockedIn[0]).toMatchObject({ id: 'c1', source: 'HOSPO' })
    expect(body.timeClock).toEqual({
      status: 'AUTH_FAILED',
      vendorCode: 'SCOPE_DENIED',
      message:
        'TOKEN NOT ALLOWED FOR TIME CLOCK — CHECK ITS SCOPE (SCOPE_DENIED) — SWIFTDOSNET BUILD UNKNOWN (CHECK v2.2.1 OR NEWER)',
    })
    expect(JSON.stringify(body)).not.toContain('Forbidden')
  })

  it('names the running vendor build on timeclock 404 / SCOPE_DENIED without breaking local clocks (#435)', async () => {
    withClocks()
    mocks.resolveSwiftPosIdentity.mockResolvedValue({ ...IDENTITY_OK, build: 'V2.2.1' })
    mocks.fetchClerkSales.mockResolvedValue({
      rows: [],
      totals: { gross: 0, net: 0, receipts: 0 },
      truncated: false,
    })

    mocks.fetchTimeClock.mockRejectedValueOnce(
      new SwiftPosHttpError(403, 'SwiftDOSnet returned 403 Forbidden', 'SCOPE_DENIED'),
    )
    let res = await GET(request('/api/admin/dashboard/live-staff'))
    let body = await res.json()
    expect(res.status).toBe(200)
    expect(body.posStatus).toBe('OK')
    expect(body.timeClock).toEqual({
      status: 'AUTH_FAILED',
      vendorCode: 'SCOPE_DENIED',
      message:
        'TOKEN NOT ALLOWED FOR TIME CLOCK — CHECK ITS SCOPE (SCOPE_DENIED) — BUILD V2.2.1',
    })

    resetSwiftPosRouteCaches()
    mocks.fetchTimeClock.mockRejectedValueOnce(
      new SwiftPosHttpError(404, 'SwiftDOSnet returned 404 Not Found'),
    )
    res = await GET(request('/api/admin/dashboard/live-staff'))
    body = await res.json()
    expect(res.status).toBe(200)
    expect(body.timeClock).toEqual({
      status: 'NOT_AVAILABLE',
      message: 'SWIFTPOS TIME CLOCK IS NOT AVAILABLE ON THIS SWIFTDOSNET BUILD — BUILD V2.2.1',
    })
  })

  it('keeps the timeclock read when sales fail', async () => {
    withClocks()
    mocks.fetchClerkSales.mockRejectedValueOnce(new Error('connection refused'))
    const res = await GET(request('/api/admin/dashboard/live-staff'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.posStatus).toBe('UNAVAILABLE')
    expect(body.sales).toBeNull()
    expect(body.timeClock).toMatchObject({ status: 'OK', matchedCount: 3 })
    expect(body.clockedIn.filter((row: { source: string }) => row.source === 'SWIFTPOS')).toHaveLength(3)
  })

  it('omits timeClock and skips the timeclock fetch without team.clocks.view', async () => {
    withClocks()
    allowedKeys = new Set(['team.roster.view', 'team.payroll.view', 'ops.inventory.view', 'team.staff.view'])
    const res = await GET(request('/api/admin/dashboard/live-staff'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.access).toMatchObject({ clocks: false, roster: true, wages: true, pos: true, staff: true })
    expect('timeClock' in body).toBe(false)
    expect(body.clockedIn).toEqual([])
    expect(mocks.fetchTimeClock).not.toHaveBeenCalled()
  })

  it('shares the 15 s timeclock cache, misses after it, and ?refresh=1 bypasses it', async () => {
    withClocks()
    const url = '/api/admin/dashboard/live-staff'
    await GET(request(url))
    expect(mocks.fetchTimeClock).toHaveBeenCalledTimes(1)

    vi.setSystemTime(new Date('2026-12-15T10:00:10.000Z'))
    await GET(request(url))
    expect(mocks.fetchTimeClock).toHaveBeenCalledTimes(1)

    vi.setSystemTime(new Date('2026-12-15T10:00:11.000Z'))
    await GET(request(`${url}?refresh=1`))
    expect(mocks.fetchTimeClock).toHaveBeenCalledTimes(2)

    vi.setSystemTime(new Date('2026-12-15T10:00:31.000Z'))
    await GET(request(url))
    expect(mocks.fetchTimeClock).toHaveBeenCalledTimes(3)
  })
})

describe('GET /api/admin/dashboard/live-staff trading day + completed sessions (#627)', () => {
  const LOC_OPTIONS = {
    swiftPosLastCheck: {
      options: {
        locations: [
          { id: '1', name: 'EATERY' },
          { id: '2', name: 'EVENTS' },
        ],
        terminals: [],
      },
    },
  }

  it('uses the trading-day window for sales, clock bounds, roster date and the timeclock range', async () => {
    const response = await GET(request('/api/admin/dashboard/live-staff'))
    const body = await response.json()

    expect(body.date).toBe('2026-12-15')
    expect(body.tradingDay).toEqual({
      date: '2026-12-15',
      start: '06:00',
      label: 'TRADING DAY 2026-12-15 · 06:00–06:00',
    })
    expect(mocks.fetchClerkSales).toHaveBeenLastCalledWith(
      expect.anything(),
      '2026-12-15',
      '2026-12-15',
    )
    expect(mocks.fetchTimeClock).toHaveBeenLastCalledWith(
      expect.anything(),
      '2026-12-15',
      '2026-12-16',
    )
    const clockWhere = mocks.prisma.timeClock.findMany.mock.calls.at(-1)?.[0]?.where
    expect(clockWhere).toEqual(
      expect.objectContaining({
        clockIn: { lt: new Date('2026-12-16T06:00:00.000Z') },
        OR: [{ clockOut: null }, { clockOut: { gt: new Date('2026-12-15T06:00:00.000Z') } }],
      }),
    )
    const shiftWhere = mocks.prisma.shift.findMany.mock.calls.at(-1)?.[0]?.where
    expect(shiftWhere?.date).toEqual(new Date('2026-12-15T00:00:00.000Z'))
  })

  it('resolves the previous trading day before 06:00 (pre-boundary dashboard)', async () => {
    mocks.fetchTimeClock.mockResolvedValue(EMPTY_TIME_CLOCK_REPORT)
    vi.setSystemTime(new Date('2026-12-16T03:00:00.000Z'))
    const res = await GET(request('/api/admin/dashboard/live-staff'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.date).toBe('2026-12-15')
    expect(body.tradingDay).toEqual({
      date: '2026-12-15',
      start: '06:00',
      label: 'TRADING DAY 2026-12-15 · 06:00–06:00',
    })
    expect(mocks.fetchClerkSales).toHaveBeenLastCalledWith(
      expect.anything(),
      '2026-12-15',
      '2026-12-15',
    )
    expect(mocks.fetchTimeClock).toHaveBeenLastCalledWith(
      expect.anything(),
      '2026-12-15',
      '2026-12-16',
    )
    const clockWhere = mocks.prisma.timeClock.findMany.mock.calls.at(-1)?.[0]?.where
    expect(clockWhere).toEqual(
      expect.objectContaining({
        clockIn: { lt: new Date('2026-12-16T06:00:00.000Z') },
        OR: [{ clockOut: null }, { clockOut: { gt: new Date('2026-12-15T06:00:00.000Z') } }],
      }),
    )
    expect(mocks.prisma.shift.findMany.mock.calls.at(-1)?.[0]?.where?.date).toEqual(
      new Date('2026-12-15T00:00:00.000Z'),
    )
  })

  it('prefers the shared source venue tradingDayStart over the receiver, falling back to the venue setting', async () => {
    const SOURCE = {
      id: 'SRC',
      name: 'SOURCE VENUE',
      isActive: true,
      deletedAt: null,
      sharingEnabled: true,
      sharingScopes: { swiftpos: true },
      sharedSwiftPosVenueId: null,
      swiftPosBaseUrl: 'http://swift-source:5080',
      swiftPosAuthMode: 'NONE',
      swiftPosAuthToken: null,
      swiftPosTokenUpdatedAt: null,
      swiftPosTradingDayStart: '04:00',
      swiftPosSalesPullTime: '06:05',
      swiftPosSalesRefreshMinutes: 5,
      swiftPosDocketRefreshSeconds: 5,
    }
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', {
        swiftPosBaseUrl: null,
        sharingEnabled: true,
        sharingScopes: { swiftpos: true },
        sharedSwiftPosVenueId: 'SRC',
        sharedSwiftPosVenue: SOURCE,
        swiftPosTradingDayStart: '09:00',
      }),
    )
    vi.setSystemTime(new Date('2026-12-15T05:00:00.000Z'))
    let res = await GET(request('/api/admin/dashboard/live-staff'))
    let body = await res.json()
    expect(body.tradingDay).toEqual({
      date: '2026-12-15',
      start: '04:00',
      label: 'TRADING DAY 2026-12-15 · 04:00–04:00',
    })
    expect(mocks.fetchClerkSales).toHaveBeenLastCalledWith(
      expect.anything(),
      '2026-12-15',
      '2026-12-15',
    )

    // Source link fails closed → the receiver's own stored trading-day start.
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', {
        swiftPosBaseUrl: null,
        sharingEnabled: true,
        sharedSwiftPosVenueId: 'SRC',
        sharedSwiftPosVenue: { ...SOURCE, sharingScopes: null },
        swiftPosTradingDayStart: '07:00',
      }),
    )
    vi.setSystemTime(new Date('2026-12-15T06:30:00.000Z'))
    res = await GET(request('/api/admin/dashboard/live-staff'))
    body = await res.json()
    expect(res.status).toBe(200)
    expect(body.posStatus).toBe('UNAVAILABLE')
    expect(body.tradingDay).toEqual({
      date: '2026-12-14',
      start: '07:00',
      label: 'TRADING DAY 2026-12-14 · 07:00–07:00',
    })
  })

  it('lists finished Touch + unimported closed committed sessions as COMPLETED, dedupes local keys, and keeps end-of-day cost/labour %', async () => {
    vi.setSystemTime(new Date('2026-12-15T17:00:00.000Z'))
    const localImported = {
      id: 'local-closed',
      staffId: 's1',
      positionId: 'p1',
      clockIn: new Date('2026-12-15T06:00:00.000Z'),
      clockOut: new Date('2026-12-15T08:00:00.000Z'),
      isActive: false,
      breaksMinutes: 0,
      swiftPosClockId: 'guid-closed',
      staff: { id: 's1', firstName: 'JANE', lastName: 'DOE' },
      position: { name: 'BARISTA', hourlyRate: 30 },
    }
    mocks.prisma.timeClock.findMany.mockResolvedValue([localImported])
    mocks.prisma.shift.findMany.mockResolvedValue([SHIFT_ROW])
    mocks.prisma.staff.findMany.mockResolvedValue(STAFF_ROWS_WITH_CLERKS)
    mocks.fetchClerkSales.mockResolvedValue({
      rows: [],
      totals: { gross: 1000, net: 869.57, receipts: 20 },
      truncated: false,
    })
    mocks.fetchTimeClock.mockResolvedValue(
      parseTimeClockReport({
        sources: { touch: { state: 'live' } },
        committed: [
          {
            id: 9101,
            clockingGuid: 'GUID-CLOSED',
            clerk: 'CL1',
            clockOn: '2026-12-15 06:00:00',
            clockOff: '2026-12-15 08:00:00',
            breaks: [],
          },
          {
            id: 9102,
            clockingGuid: 'GUID-UNIMPORTED',
            clerk: 'CL1',
            clockOn: '2026-12-15 09:00:00',
            clockOff: '2026-12-15 12:00:00',
            breaks: [],
            role: 'BARISTA',
          },
        ],
        finished: [
          {
            id: 9201,
            clockingGuid: 'GUID-FINISHED',
            clerk: 'CL2',
            clockOn: '2026-12-15 10:00:00',
            clockOff: '2026-12-15 14:00:00',
            breaks: [{ start: '2026-12-15 12:00:00', end: '2026-12-15 12:30:00' }],
            role: 'FLOOR',
          },
        ],
      }),
    )

    const res = await GET(request('/api/admin/dashboard/live-staff'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.clockedIn).toHaveLength(3)
    const ids = body.clockedIn.map((row: { id: string }) => row.id)
    expect(ids).toEqual(['local-closed', 'swiftpos:committed:guid-unimported', 'swiftpos:live:guid-finished'])
    expect(body.clockedIn[0]).toMatchObject({
      source: 'HOSPO',
      status: 'COMPLETED',
      clockOutLocal: '08:00',
      paidHours: 2,
      estimatedCost: 50,
    })
    expect(body.clockedIn[1]).toMatchObject({
      source: 'SWIFTPOS',
      posSource: 'COMMITTED',
      status: 'COMPLETED',
      clockInLocal: '09:00',
      clockOutAt: '2026-12-15T12:00:00.000Z',
      clockOutLocal: '12:00',
      elapsedHours: 3,
      paidHours: 3,
      hourlyRate: 25,
      estimatedCost: 75,
    })
    expect(body.clockedIn[2]).toMatchObject({
      source: 'SWIFTPOS',
      posSource: 'LIVE',
      status: 'COMPLETED',
      awaitingCommit: true,
      clockInLocal: '10:00',
      clockOutLocal: '14:00',
      elapsedHours: 4,
      paidHours: 3.5,
      hourlyRate: 20,
      estimatedCost: 70,
    })
    // The vendor GUID-CLOSED row is suppressed — only the imported local row counts.
    expect(ids).not.toContain('swiftpos:committed:guid-closed')
    expect(body.totals).toMatchObject({
      actualHours: 8.5,
      actualCost: 195,
      labourPercent: 19.5,
    })
    expect(body.timeClock).toMatchObject({
      status: 'OK',
      liveCount: 0,
      committedOpenCount: 0,
      committedClosedCount: 1,
      finishedCount: 1,
      matchedCount: 2,
    })
    const localKeyLookup = mocks.prisma.timeClock.findMany.mock.calls.find(
      (call: unknown[]) =>
        (call[0] as { where?: { swiftPosClockId?: unknown } })?.where?.swiftPosClockId !== undefined,
    )
    expect(localKeyLookup?.[0]?.where).toEqual(
      expect.objectContaining({
        venueId: { in: ['A'] },
        swiftPosClockId: { in: ['guid-closed', 'guid-unimported', 'guid-finished'] },
      }),
    )
    expect(localKeyLookup?.[0]?.where).not.toHaveProperty('deletedAt')
  })

  it('applies the location filter to completed committed and finished Touch rows', async () => {
    vi.setSystemTime(new Date('2026-12-15T17:00:00.000Z'))
    mocks.prisma.venue.findUnique.mockResolvedValue(venue('A', LOC_OPTIONS))
    mocks.prisma.timeClock.findMany.mockResolvedValue([])
    mocks.prisma.staff.findMany.mockResolvedValue(STAFF_ROWS_WITH_CLERKS)
    mocks.fetchTimeClock.mockResolvedValue(
      parseTimeClockReport({
        sources: { touch: { state: 'live' } },
        committed: [
          {
            id: 9301,
            clockingGuid: 'GUID-LOC1',
            clerk: 'CL1',
            clockOn: '2026-12-15 08:00:00',
            clockOff: '2026-12-15 10:00:00',
            location: 1,
            locationName: 'EATERY',
          },
          {
            id: 9302,
            clockingGuid: 'GUID-LOC2',
            clerk: 'CL1',
            clockOn: '2026-12-15 10:00:00',
            clockOff: '2026-12-15 12:00:00',
            location: 2,
            locationName: 'EVENTS',
          },
        ],
        finished: [
          {
            id: 9303,
            clockingGuid: 'GUID-FIN1',
            clerk: 'CL2',
            clockOn: '2026-12-15 09:00:00',
            clockOff: '2026-12-15 11:00:00',
            location: 1,
            locationName: 'EATERY',
          },
          {
            id: 9304,
            clockingGuid: 'GUID-FIN2',
            clerk: 'CL2',
            clockOn: '2026-12-15 11:00:00',
            clockOff: '2026-12-15 13:00:00',
            location: 2,
            locationName: 'EVENTS',
          },
        ],
      }),
    )

    const res = await GET(request('/api/admin/dashboard/live-staff?location=1'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.appliedLocations).toEqual([1])
    expect(body.clockedIn.map((row: { id: string }) => row.id)).toEqual([
      'swiftpos:committed:guid-loc1',
      'swiftpos:live:guid-fin1',
    ])
    expect(body.clockedIn).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ locationName: 'EATERY', status: 'COMPLETED' }),
      ]),
    )
    expect(body.timeClock).toMatchObject({
      committedClosedCount: 2,
      finishedCount: 2,
      matchedCount: 2,
    })
  })
})

describe('GET /api/admin/dashboard/live-staff — shared source + shared staff (#423)', () => {
  const SOURCE = {
    id: 'SRC',
    name: 'SOURCE VENUE',
    isActive: true,
    deletedAt: null,
    sharingEnabled: true,
    sharingScopes: { swiftpos: true },
    sharedSwiftPosVenueId: null,
    swiftPosBaseUrl: 'http://swift-source:5080',
    swiftPosAuthMode: 'NONE',
    swiftPosAuthToken: null,
    swiftPosTokenUpdatedAt: null,
    swiftPosTradingDayStart: '06:00',
    swiftPosSalesPullTime: '06:05',
    swiftPosSalesRefreshMinutes: 5,
    swiftPosDocketRefreshSeconds: 5,
  }

  it('reads POS sales + clocks through the shared source and fails closed when its scope is off', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', {
        swiftPosBaseUrl: null,
        sharingEnabled: true,
        sharingScopes: { swiftpos: true },
        sharedSwiftPosVenueId: 'SRC',
        sharedSwiftPosVenue: SOURCE,
      }),
    )
    mocks.prisma.staff.findMany.mockResolvedValue(STAFF_ROWS_WITH_CLERKS)
    const ok = await GET(request('/api/admin/dashboard/live-staff'))
    expect(ok.status).toBe(200)
    expect(mocks.fetchClerkSales).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-source:5080' }),
      expect.any(String),
      expect.any(String),
    )

    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', {
        swiftPosBaseUrl: null,
        sharingEnabled: true,
        sharedSwiftPosVenueId: 'SRC',
        sharedSwiftPosVenue: { ...SOURCE, sharingScopes: null },
      }),
    )
    const blocked = await GET(request('/api/admin/dashboard/live-staff'))
    const body = await blocked.json()
    expect(blocked.status).toBe(200)
    expect(body.posStatus).toBe('UNAVAILABLE')
    expect(body.posMessage).toContain('NOT SHARING SWIFTPOS')
  })

  it('includes shared staff in the clerk / clock matching query', async () => {
    mocks.prisma.venue.findMany.mockResolvedValue([
      { id: 'HOME', isActive: true, deletedAt: null, sharingEnabled: true, sharingScopes: { staff: true } },
    ])
    mocks.prisma.staff.findMany.mockResolvedValue(STAFF_ROWS_WITH_CLERKS)
    const res = await GET(request('/api/admin/dashboard/live-staff'))
    expect(res.status).toBe(200)
    const where = mocks.prisma.staff.findMany.mock.calls.at(-1)?.[0]?.where
    expect(JSON.stringify(where)).toContain('staffVenues')
    expect(JSON.stringify(where)).toContain('HOME')
  })
})

describe('GET /api/admin/dashboard/live-staff location filter (#443)', () => {
  const LOC_VENUE_OVERRIDES = {
    swiftPosLastCheck: {
      options: {
        locations: [
          { id: '1', name: 'EATERY' },
          { id: '2', name: 'EVENTS' },
        ],
        terminals: [],
      },
    },
    swiftPosClerkGroupMap: { '1': 'G1', '2': 'G2' },
  }

  const LOC_STAFF = [
    { id: 's1', firstName: 'JANE', lastName: 'DOE', hourlyRate: 20, swiftPosId: 'CL1', positions: [] },
    { id: 's2', firstName: 'BOB', lastName: 'SMITH', hourlyRate: 20, swiftPosId: 'CL2', positions: [] },
    { id: 's3', firstName: 'CAT', lastName: 'JONES', hourlyRate: 20, swiftPosId: 'CL3', positions: [] },
    { id: 's4', firstName: 'DAN', lastName: 'BROWN', hourlyRate: 20, swiftPosId: 'CL4', positions: [] },
  ]

  const LOC_REPORT = parseTimeClockReport({
    sources: { touch: { state: 'live', note: null } },
    live: [
      {
        id: 31,
        clockingGuid: 'GUID-S2',
        source: 'live',
        clerk: 'CL2',
        clerkName: 'Bob Smith',
        clockOn: '2026-12-15 08:00:00',
        clockOff: null,
        breaks: [],
        location: 1,
        locationName: 'EATERY',
      },
      {
        id: 32,
        clockingGuid: 'GUID-S3',
        source: 'live',
        clerk: 'CL3',
        clerkName: 'Cat Jones',
        clockOn: '2026-12-15 08:10:00',
        clockOff: null,
        breaks: [],
        location: 2,
        locationName: 'EVENTS',
      },
      {
        id: 33,
        clockingGuid: 'GUID-S4',
        source: 'live',
        clerk: 'CL4',
        clerkName: 'Dan Brown',
        clockOn: '2026-12-15 08:20:00',
        clockOff: null,
        breaks: [],
      },
    ],
  })

  function withLocationData() {
    mocks.prisma.venue.findUnique.mockImplementation(({ where }: { where: { id: string } }) =>
      Promise.resolve(venue(where.id, LOC_VENUE_OVERRIDES)),
    )
    mocks.prisma.timeClock.findMany.mockResolvedValue([CLOCK_ROW])
    mocks.prisma.shift.findMany.mockResolvedValue([SHIFT_ROW])
    mocks.prisma.staff.findMany.mockResolvedValue(LOC_STAFF)
    mocks.fetchTimeClock.mockResolvedValue(LOC_REPORT)
    mocks.fetchLookups.mockResolvedValue({
      clerks: [
        { value: 'CL1', text: 'Jane Doe', groupId: 'G1' },
        { value: 'CL2', text: 'Bob Smith', groupId: 'G2' },
        { value: '55', text: 'Unlinked Two', groupId: 'G2' },
        { value: '56', text: 'Unlinked One', groupId: 'G1' },
      ],
    })
    mocks.fetchClerkSales.mockResolvedValue({
      rows: [{ clerkId: 'CL1', label: 'Jane', gross: 100, net: 87, receipts: 2 }],
      totals: { gross: 100, net: 87, receipts: 2 },
      truncated: false,
    })
  }

  it('rejects an invalid location with 422 before any venue or vendor read', async () => {
    const res = await GET(request('/api/admin/dashboard/live-staff?location=abc'))
    expect(res.status).toBe(422)
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
    expect(mocks.fetchClerkSales).not.toHaveBeenCalled()
  })

  it('scopes SwiftPOS clocks, clerk sales and unlinked clerks to the selected location while local clocks/roster stay venue-wide', async () => {
    withLocationData()
    const res = await GET(request('/api/admin/dashboard/live-staff?location=1'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.appliedLocations).toEqual([1])
    expect(body.untaggedSwiftPosClocks).toBe(1)
    // Local HOSPO clock + roster stay venue-wide; SwiftPOS clocks are filtered:
    // s2 (location 1) kept, s3 (location 2) dropped, s4 (untagged) kept with note.
    expect(body.roster).toHaveLength(1)
    const clockedByStaff = Object.fromEntries(
      (body.clockedIn as { staffId: string; source: string; locationName?: string | null }[]).map(
        (row) => [row.staffId, row],
      ),
    )
    expect(Object.keys(clockedByStaff).sort()).toEqual(['s1', 's2', 's4'])
    expect(clockedByStaff.s1.source).toBe('HOSPO')
    expect(clockedByStaff.s2).toMatchObject({ source: 'SWIFTPOS', locationName: 'EATERY' })
    expect(clockedByStaff.s4.source).toBe('SWIFTPOS')
    expect(clockedByStaff.s3).toBeUndefined()

    // Clerk sales fan-out uses the vendor location filter.
    expect(mocks.fetchClerkSales).toHaveBeenCalledTimes(1)
    expect(mocks.fetchClerkSales).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-a:5080' }),
      '2026-12-15',
      '2026-12-15',
      { location: 1 },
    )
    expect(body.sales).toMatchObject({ gross: 100, attributedGross: 100 })
    // Unlinked clerks follow the location -> security-group map: only group G1
    // (location 1) remains, so the G2 unlinked clerk (55) is excluded.
    expect(body.unlinkedClerks).toBe(1)
  })

  it('filters timeclock unmatched clerks by the location group mapping', async () => {
    withLocationData()
    mocks.fetchTimeClock.mockResolvedValue(
      parseTimeClockReport({
        sources: { touch: { state: 'live', note: null } },
        live: [
          {
            id: 41,
            clockingGuid: 'GUID-UNMATCHED-1',
            source: 'live',
            clerk: '55',
            clerkName: 'Unlinked Two',
            clockOn: '2026-12-15 08:00:00',
            clockOff: null,
            breaks: [],
          },
          {
            id: 42,
            clockingGuid: 'GUID-UNMATCHED-2',
            source: 'live',
            clerk: '56',
            clerkName: 'Unlinked One',
            clockOn: '2026-12-15 08:05:00',
            clockOff: null,
            breaks: [],
          },
        ],
      }),
    )
    const res = await GET(request('/api/admin/dashboard/live-staff?location=1'))
    const body = await res.json()
    expect(body.timeClock.unmatchedClerks.map((clerk: { clerk: string }) => clerk.clerk)).toEqual([
      '56',
    ])
  })

  it('filters timeclock unmatched clerks by location for clocks-only viewers without team.staff.view', async () => {
    withLocationData()
    allowedKeys = new Set(['team.clocks.view'])
    mocks.fetchTimeClock.mockResolvedValue(
      parseTimeClockReport({
        sources: { touch: { state: 'live', note: null } },
        live: [
          {
            id: 51,
            clockingGuid: 'GUID-UNMATCHED-3',
            source: 'live',
            clerk: '55',
            clerkName: 'Unlinked Two',
            clockOn: '2026-12-15 08:00:00',
            clockOff: null,
            breaks: [],
          },
          {
            id: 52,
            clockingGuid: 'GUID-UNMATCHED-4',
            source: 'live',
            clerk: '56',
            clerkName: 'Unlinked One',
            clockOn: '2026-12-15 08:05:00',
            clockOff: null,
            breaks: [],
          },
        ],
      }),
    )
    const res = await GET(request('/api/admin/dashboard/live-staff?location=1'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(mocks.fetchLookups).toHaveBeenCalledTimes(1)
    expect(body.timeClock.unmatchedClerks.map((clerk: { clerk: string }) => clerk.clerk)).toEqual([
      '56',
    ])
    expect('unlinkedClerks' in body).toBe(false)
  })

  it('returns a partial clerk-sales result when one selected location fails, never a complete total', async () => {
    withLocationData()
    mocks.fetchClerkSales.mockImplementation(
      (_connection: unknown, _from: string, _to: string, filter?: { location?: number }) => {
        if (filter?.location === 2) return Promise.reject(new Error('connection refused'))
        return Promise.resolve({
          rows: [{ clerkId: 'CL1', label: 'Jane', gross: 100, net: 87, receipts: 2 }],
          totals: { gross: 100, net: 87, receipts: 2 },
          truncated: false,
        })
      },
    )
    const res = await GET(request('/api/admin/dashboard/live-staff?location=1&location=2'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.posStatus).toBe('OK')
    expect(body.appliedLocations).toEqual([1, 2])
    expect(body.sales).toMatchObject({ gross: 100, partial: true })
    expect(mocks.fetchClerkSales).toHaveBeenCalledTimes(2)
  })

  it('caches per location selection and misses for another selection', async () => {
    withLocationData()
    await GET(request('/api/admin/dashboard/live-staff?location=1'))
    expect(mocks.fetchClerkSales).toHaveBeenCalledTimes(1)
    await GET(request('/api/admin/dashboard/live-staff?location=1'))
    expect(mocks.fetchClerkSales).toHaveBeenCalledTimes(1)

    await GET(request('/api/admin/dashboard/live-staff?location=2'))
    expect(mocks.fetchClerkSales).toHaveBeenCalledTimes(2)
    expect(mocks.fetchClerkSales).toHaveBeenLastCalledWith(
      expect.anything(),
      '2026-12-15',
      '2026-12-15',
      { location: 2 },
    )
  })

  it('keeps unlinked clerks from ANY mapped group and shows all for an unmapped location (#484)', async () => {
    withLocationData()
    mocks.fetchLookups.mockResolvedValue({
      clerks: [
        { value: 'CL1', text: 'Jane Doe', groupId: 'G1' },
        { value: 'CL2', text: 'Bob Smith', groupId: 'G2' },
        { value: '55', text: 'Unlinked Two', groupId: 'G2' },
        { value: '56', text: 'Unlinked One', groupId: 'G1' },
        { value: '57', text: 'Unlinked Three', groupId: 'G3' },
      ],
    })
    mocks.prisma.venue.findUnique.mockImplementation(({ where }: { where: { id: string } }) =>
      Promise.resolve(
        venue(where.id, {
          ...LOC_VENUE_OVERRIDES,
          swiftPosClerkGroupMap: { '1': ['G1', 'G2'], '2': ['G2'] },
        }),
      ),
    )

    // Location 1 maps to G1 + G2: keeps 55 (G2) and 56 (G1), drops 57 (G3).
    let res = await GET(request('/api/admin/dashboard/live-staff?location=1'))
    let body = await res.json()
    expect(res.status).toBe(200)
    expect(body.unlinkedClerks).toBe(2)

    // Location 2 maps to G2 only.
    res = await GET(request('/api/admin/dashboard/live-staff?location=2'))
    body = await res.json()
    expect(body.unlinkedClerks).toBe(1)

    // Locations 1 + 2 → union of both mapped group sets.
    res = await GET(request('/api/admin/dashboard/live-staff?location=1&location=2'))
    body = await res.json()
    expect(body.unlinkedClerks).toBe(2)

    // Unmapped location 3 → show all groups.
    res = await GET(request('/api/admin/dashboard/live-staff?location=3'))
    body = await res.json()
    expect(body.unlinkedClerks).toBe(3)
  })
})

describe('GET /api/admin/dashboard/live-staff hidden pay (#453)', () => {
  it('strips per-row wages for a hidden person while totals keep the real rate', async () => {
    mocks.canViewHiddenPay.mockResolvedValue(false)
    mocks.prisma.timeClock.findMany.mockResolvedValue([CLOCK_ROW])
    mocks.prisma.shift.findMany.mockResolvedValue([SHIFT_ROW])
    mocks.prisma.staff.findMany.mockResolvedValue([
      { ...STAFF_ROWS[0], payHidden: true },
      STAFF_ROWS[1],
    ])
    mocks.fetchClerkSales.mockResolvedValue({
      rows: [{ clerkId: 'cl1', label: 'Jane', gross: 100, net: 86.96, receipts: 3 }],
      totals: { gross: 100, net: 86.96, receipts: 3 },
      truncated: false,
    })
    mocks.fetchLookups.mockResolvedValue({ clerks: [{ value: 'CL1', text: 'Jane Doe' }] })

    const res = await GET(request('/api/admin/dashboard/live-staff'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.clockedIn[0]).toMatchObject({ name: 'JANE DOE', payHidden: true })
    expect(body.clockedIn[0].hourlyRate).toBeUndefined()
    expect(body.clockedIn[0].estimatedCost).toBeUndefined()
    expect(body.roster[0]).toMatchObject({ paidHours: 7.5, payHidden: true })
    expect(body.roster[0].hourlyRate).toBeUndefined()
    expect(body.roster[0].plannedCost).toBeUndefined()
    expect(body.totals).toMatchObject({
      rosteredCost: 187.5,
      actualCost: 37.5,
      varianceCost: -150,
      labourPercent: 37.5,
    })
  })
})

describe('GET /api/admin/dashboard/live-staff shared-family location + role attribution (#483)', () => {
  it('filters SwiftPOS clocks to the venue-owned location with no chip selected and uses the venue-owned role rate', async () => {
    const VENUE_A = {
      id: 'A',
      name: 'VENUE A',
      timezone: 'UTC',
      isActive: true,
      deletedAt: null,
      sharingEnabled: true,
      sharingScopes: { swiftpos: true, staff: true },
      sharedSwiftPosVenueId: null,
      swiftPosBaseUrl: 'http://swift-a:5080',
      swiftPosAuthMode: 'NONE',
      swiftPosAuthToken: null,
      swiftPosLocationIds: ['1'],
      swiftPosLastCheck: null,
    }
    const VENUE_B = {
      id: 'B',
      name: 'VENUE B',
      timezone: 'UTC',
      isActive: true,
      deletedAt: null,
      sharingEnabled: true,
      sharingScopes: { swiftpos: true, staff: true },
      sharedSwiftPosVenueId: 'A',
      swiftPosBaseUrl: null,
      swiftPosAuthMode: 'NONE',
      swiftPosAuthToken: null,
      swiftPosLocationIds: ['2'],
      swiftPosLastCheck: null,
    }
    mocks.prisma.venue.findUnique.mockImplementation(({ where }: { where: { id: string } }) =>
      Promise.resolve(venue(where.id, VENUE_A)),
    )
    mocks.prisma.venue.findMany.mockImplementation(
      async (args: { where?: Record<string, unknown>; take?: number }) => {
        if (args?.take === 1 && args?.where?.id === 'A') return [VENUE_A]
        if (args?.where?.OR) return [VENUE_A, VENUE_B]
        return []
      },
    )
    mocks.prisma.staff.findMany.mockResolvedValue([
      {
        id: 's1',
        firstName: 'JANE',
        lastName: 'DOE',
        hourlyRate: 20,
        payHidden: false,
        swiftPosId: 'CL1',
        positions: [
          {
            positionId: 'p-other',
            hourlyRate: null,
            position: { hourlyRate: 40, name: 'BARISTA', venueId: 'OTHER' },
          },
          {
            positionId: 'p-a',
            hourlyRate: null,
            position: { hourlyRate: 26, name: 'BARISTA', venueId: 'A' },
          },
        ],
      },
    ])
    mocks.fetchTimeClock.mockResolvedValue(
      parseTimeClockReport({
        sources: { touch: { state: 'live' } },
        live: [
          { id: 1, clockingGuid: 'GUID-A', clerk: 'CL1', clockOn: '2026-12-15 08:00:00', location: 1, role: 'BARISTA' },
          { id: 2, clockingGuid: 'GUID-B', clerk: 'CL1', clockOn: '2026-12-15 08:00:00', location: 2, role: 'BARISTA' },
        ],
      }),
    )

    const res = await GET(request('/api/admin/dashboard/live-staff'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.appliedLocations).toEqual([])
    expect(body.clockedIn).toHaveLength(1)
    expect(body.clockedIn[0]).toMatchObject({
      staffId: 's1',
      source: 'SWIFTPOS',
      hourlyRate: 26,
      // 2 elapsed hours * 26
      estimatedCost: 52,
    })
    expect(body.timeClock).toMatchObject({
      status: 'OK',
      matchedCount: 1,
      outOfLocationCount: 1,
      unmappedLocationCount: 0,
      unmatchedClerks: [],
    })
  })
})

const PENDING_FRESH_HEALTH = {
  checkedAt: '2026-12-15T09:59:00Z',
  ok: true,
  sources: [
    {
      name: 'tabletracking',
      state: 'fresh',
      lastSuccess: { finishedAt: '2026-12-15T09:58:00Z' },
    },
  ],
}

const PENDING_STALE_HEALTH = {
  checkedAt: '2026-12-15T09:59:00Z',
  ok: false,
  sources: [{ name: 'tabletracking', state: 'stale' }],
}

function pendingDocket(
  tableNumber: number,
  value: number,
  options: { locationNumber?: number; addedAt?: string } = {},
) {
  const locationNumber = options.locationNumber ?? 1
  const addedAt = options.addedAt ?? '2026-12-15 09:00:00'
  return {
    transactionId: 9000 + tableNumber,
    transactionKey: String(9000 + tableNumber),
    source: 'OPEN_TABLE' as const,
    tableNumber,
    tableName: `TABLE ${tableNumber}`,
    booking: '',
    covers: 2,
    clerk: 'CL1',
    terminal: 'BAR',
    opened: addedAt,
    saleTotal: value,
    locationNumber,
    locationName: locationNumber === 1 ? 'MAIN' : 'UPSTAIRS',
    lines: [
      {
        detailId: 1,
        addedAt,
        inventoryCode: 'ITEM',
        description: 'Item',
        quantity: 1,
        value,
        seat: null,
        clerk: null,
        printGroup: 'BAR',
        pluText: '',
        system: false,
        instruction: false,
      },
    ],
  }
}

describe('GET /api/admin/dashboard/live-staff unconfirmed sales in labour % (#629)', () => {
  function pendingSetup(venueOverrides: Record<string, unknown> = {}) {
    mocks.prisma.timeClock.findMany.mockResolvedValue([CLOCK_ROW])
    mocks.prisma.shift.findMany.mockResolvedValue([SHIFT_ROW])
    mocks.prisma.staff.findMany.mockResolvedValue(STAFF_ROWS)
    mocks.fetchClerkSales.mockResolvedValue({
      rows: [{ clerkId: 'cl1', label: 'Jane', gross: 100, net: 86.96, receipts: 3 }],
      totals: { gross: 120, net: 104.35, receipts: 4 },
      truncated: false,
    })
    mocks.fetchLookups.mockResolvedValue({
      clerks: [
        { value: 'CL1', text: 'Jane Doe' },
        { value: '99', text: 'Unlinked' },
      ],
    })
    if (Object.keys(venueOverrides).length > 0) {
      mocks.prisma.venue.findUnique.mockImplementation(({ where }: { where: { id: string } }) =>
        Promise.resolve(venue(where.id, venueOverrides)),
      )
    }
  }

  it("shows both confirmed and predicted labour % from today's pending sales and passes the shared trading-day args", async () => {
    pendingSetup()
    mocks.fetchSwiftPosProbe.mockResolvedValue({ httpStatus: 200, body: PENDING_FRESH_HEALTH })
    mocks.fetchKitchenDockets.mockResolvedValue([pendingDocket(1, 80)])

    const res = await GET(request('/api/admin/dashboard/live-staff'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.posStatus).toBe('OK')
    expect(body.totals).toMatchObject({
      actualCost: 37.5,
      labourPercent: 31.25,
      unconfirmedSalesGross: 80,
      // 37.5 / (120 + 80) × 100
      labourPercentIncludingUnconfirmed: 18.75,
    })
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-a:5080' }),
      null,
      '',
    )
    const pendingCall = vi.mocked(loadPendingSales).mock.calls.at(-1)?.[0]
    expect(pendingCall).toMatchObject({
      venueId: 'A',
      locationScope: { source: 'ALL', locations: [] },
      excludedTableNumbers: [],
      timezone: 'UTC',
      tradingDayStart: '06:00',
      force: false,
    })
    expect(pendingCall?.now?.()).toBe(new Date('2026-12-15T10:00:00.000Z').getTime())
    // The single-venue loader selects the venue's excluded table numbers.
    expect(mocks.prisma.venue.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ swiftPosExcludedTableNumbers: true }),
      }),
    )
  })

  it('uses the venue trading-day start, excluded table numbers and explicit location scope for pending sales (#629, #627)', async () => {
    pendingSetup({
      swiftPosTradingDayStart: '04:00',
      swiftPosExcludedTableNumbers: ['12'],
    })
    mocks.fetchSwiftPosProbe.mockResolvedValue({ httpStatus: 200, body: PENDING_FRESH_HEALTH })
    mocks.fetchKitchenDockets.mockResolvedValue([
      pendingDocket(12, 40),
      pendingDocket(5, 30),
      pendingDocket(6, 25, { addedAt: '2026-12-15 03:00:00' }),
      pendingDocket(7, 15, { addedAt: '2026-12-15 05:00:00' }),
    ])

    const res = await GET(request('/api/admin/dashboard/live-staff?location=1'))
    const body = await res.json()

    expect(res.status).toBe(200)
    // Excluded table 12 + pre-04:00 line dropped; custom 04:00 window keeps 05:00.
    expect(body.totals).toMatchObject({
      actualCost: 37.5,
      labourPercent: 31.25,
      unconfirmedSalesGross: 45,
      // 37.5 / (120 + 45) × 100 = 22.727... → 22.73
      labourPercentIncludingUnconfirmed: 22.73,
    })
    const pendingCall = vi.mocked(loadPendingSales).mock.calls.at(-1)?.[0]
    expect(pendingCall).toMatchObject({
      tradingDayStart: '04:00',
      excludedTableNumbers: ['12'],
      locationScope: { source: 'EXPLICIT', locations: [1] },
    })
  })

  it('keeps confirmed-only labour % when pending sales fail or are stale (#629)', async () => {
    pendingSetup()
    mocks.fetchKitchenDockets.mockRejectedValueOnce(new Error('table tracking down'))

    let res = await GET(request('/api/admin/dashboard/live-staff'))
    let body = await res.json()
    expect(res.status).toBe(200)
    expect(body.posStatus).toBe('OK')
    expect(body.totals).toMatchObject({ actualCost: 37.5, labourPercent: 31.25 })
    expect(body.totals).not.toHaveProperty('labourPercentIncludingUnconfirmed')
    expect(body.totals).not.toHaveProperty('unconfirmedSalesGross')

    resetSwiftPosRouteCaches()
    mocks.fetchSwiftPosProbe.mockResolvedValue({ httpStatus: 200, body: PENDING_STALE_HEALTH })
    mocks.fetchKitchenDockets.mockResolvedValue([pendingDocket(1, 80)])
    res = await GET(request('/api/admin/dashboard/live-staff'))
    body = await res.json()
    expect(res.status).toBe(200)
    expect(body.posStatus).toBe('OK')
    expect(body.totals).toMatchObject({ actualCost: 37.5, labourPercent: 31.25 })
    expect(body.totals).not.toHaveProperty('labourPercentIncludingUnconfirmed')
    expect(body.totals).not.toHaveProperty('unconfirmedSalesGross')
  })

  it('strips the predicted labour % fields with the existing payroll/POS/clock grants (#629)', async () => {
    pendingSetup()
    mocks.fetchSwiftPosProbe.mockResolvedValue({ httpStatus: 200, body: PENDING_FRESH_HEALTH })
    mocks.fetchKitchenDockets.mockResolvedValue([pendingDocket(1, 80)])
    allowedKeys = new Set(['team.clocks.view', 'team.roster.view'])

    const res = await GET(request('/api/admin/dashboard/live-staff'))
    const body = await res.json()
    expect(res.status).toBe(200)
    const keys = allKeys(body)
    expect(keys).not.toContain('labourPercent')
    expect(keys).not.toContain('labourPercentIncludingUnconfirmed')
    expect(keys).not.toContain('unconfirmedSalesGross')
    expect(mocks.fetchKitchenDockets).not.toHaveBeenCalled()
  })

  it('shares the cached POS snapshot for both halves and ?refresh=1 bypasses both (#629)', async () => {
    pendingSetup()
    mocks.fetchSwiftPosProbe.mockResolvedValue({ httpStatus: 200, body: PENDING_FRESH_HEALTH })
    mocks.fetchKitchenDockets.mockResolvedValue([pendingDocket(1, 80)])

    await GET(request('/api/admin/dashboard/live-staff'))
    expect(mocks.fetchClerkSales).toHaveBeenCalledTimes(1)
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(1)

    await GET(request('/api/admin/dashboard/live-staff'))
    expect(mocks.fetchClerkSales).toHaveBeenCalledTimes(1)
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(1)

    await GET(request('/api/admin/dashboard/live-staff?refresh=1'))
    expect(mocks.fetchClerkSales).toHaveBeenCalledTimes(2)
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(2)
  })
})

describe('GET /api/admin/dashboard/live-staff ALL VENUES (#494)', () => {
  const url = '/api/admin/dashboard/live-staff'
  const ALL = { 'admin-active-venue': 'all' }

  function mockVenues(rows = [venue('A'), venue('B')]) {
    mocks.prisma.venue.findMany.mockImplementation(
      ({ where }: { where?: { id?: { in?: string[] } } }) => {
        const ids = where?.id?.in
        if (!Array.isArray(ids)) return Promise.resolve([])
        return Promise.resolve(rows.filter((row) => ids.includes(row.id)))
      },
    )
  }

  function twoVenueData() {
    mocks.prisma.timeClock.findMany.mockImplementation(
      ({ where }: { where: { venueId: string } }) =>
        Promise.resolve(where.venueId === 'A' ? [CLOCK_ROW] : []),
    )
    mocks.prisma.shift.findMany.mockImplementation(
      ({ where }: { where: { venueId: string } }) =>
        Promise.resolve(where.venueId === 'A' ? [SHIFT_ROW] : []),
    )
    mocks.prisma.staff.findMany.mockResolvedValue(STAFF_ROWS)
    mocks.fetchClerkSales.mockImplementation((connection: { baseUrl?: string }) => {
      if (connection.baseUrl?.includes('swift-a')) {
        return Promise.resolve({
          rows: [{ clerkId: 'cl1', label: 'Jane', gross: 100, net: 86.96, receipts: 3 }],
          totals: { gross: 120, net: 104.35, receipts: 4 },
          truncated: false,
        })
      }
      return Promise.resolve({
        rows: [],
        totals: { gross: 50, net: 43.48, receipts: 2 },
        truncated: false,
      })
    })
    mocks.fetchLookups.mockResolvedValue({
      clerks: [
        { value: 'CL1', text: 'Jane Doe' },
        { value: '99', text: 'Unlinked' },
      ],
    })
  }

  it('returns compact per-venue rows and combined totals without N full views', async () => {
    mockVenues()
    twoVenueData()

    const res = await GET(request(url, ALL))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('ALL_VENUES')
    expect(body.generatedAt).toBe('2026-12-15T10:00:00.000Z')
    expect(body.refreshMinutes).toBe(5)
    expect(body.appliedLocations).toEqual([])
    expect(body.partial).toBe(false)
    expect(body.complete).toBe(true)
    expect(body.truncated).toBe(false)
    expect(body.venues).toHaveLength(2)
    const [a, b] = body.venues
    expect(a).toMatchObject({
      state: 'OK',
      venueId: 'A',
      venueName: 'VENUE A',
      sharedFrom: null,
      date: '2026-12-15',
      timezone: 'UTC',
      posStatus: 'OK',
      access: { clocks: true, roster: true, wages: true, pos: true, staff: true },
      clockedInCount: 1,
      rosterCount: 1,
      salesGross: 120,
      unlinkedClerks: 1,
      complete: true,
      partial: false,
      truncated: false,
    })
    expect(b).toMatchObject({
      state: 'OK',
      venueId: 'B',
      venueName: 'VENUE B',
      sharedFrom: null,
      clockedInCount: 0,
      rosterCount: 0,
      salesGross: 50,
      unlinkedClerks: 1,
      complete: true,
    })
    // Compact projection: no full clockedIn/roster/sales rows in the payload.
    expect(a.clockedIn).toBeUndefined()
    expect(a.roster).toBeUndefined()
    expect(a.sales).toBeUndefined()
    expect(a.timeClock).toBeUndefined()
    expect(body.totals).toEqual({
      clockedInCount: 1,
      rosteredHours: 7.5,
      rosteredCost: 187.5,
      actualHours: 1.5,
      actualCost: 37.5,
      varianceHours: -6,
      varianceCost: -150,
      salesGross: 170,
      labourPercent: 22.06,
    })
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
    expect(mocks.fetchClerkSales).toHaveBeenCalledTimes(2)
  })

  it('isolates one venue POS vendor failure as UNAVAILABLE on that row and partial totals', async () => {
    mockVenues()
    twoVenueData()
    mocks.fetchClerkSales.mockImplementation((connection: { baseUrl?: string }) => {
      if (connection.baseUrl?.includes('swift-b')) {
        return Promise.reject(new Error('connection refused'))
      }
      return Promise.resolve({
        rows: [],
        totals: { gross: 120, net: 104.35, receipts: 4 },
        truncated: false,
      })
    })

    const res = await GET(request(url, ALL))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('ALL_VENUES')
    expect(body.venues[0]).toMatchObject({ state: 'OK', venueId: 'A', posStatus: 'OK' })
    expect(body.venues[1]).toMatchObject({
      state: 'OK',
      venueId: 'B',
      posStatus: 'UNAVAILABLE',
      partial: true,
      complete: false,
    })
    expect(body.venues[1].posMessage).toContain('COULD NOT REACH SWIFTDOSNET')
    expect(body.partial).toBe(true)
    expect(body.complete).toBe(false)
    // Combined sales/labour need the sales side from every contributing venue.
    expect('salesGross' in body.totals).toBe(false)
    expect('labourPercent' in body.totals).toBe(false)
  })

  it('isolates an unexpected per-venue throw into an ERROR row — HTTP 200', async () => {
    mockVenues()
    mocks.prisma.timeClock.findMany.mockImplementation(
      ({ where }: { where: { venueId: string } }) =>
        where.venueId === 'B'
          ? Promise.reject(new Error('db down'))
          : Promise.resolve([]),
    )

    const res = await GET(request(url, ALL))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('ALL_VENUES')
    expect(body.venues[0]).toMatchObject({ state: 'OK', venueId: 'A' })
    expect(body.venues[1]).toMatchObject({
      state: 'ERROR',
      venueId: 'B',
      error: 'db down',
    })
    expect(body.partial).toBe(true)
    expect(body.complete).toBe(false)
  })

  it('maps AUTH_FAILED at one venue to that row only', async () => {
    mockVenues()
    twoVenueData()
    mocks.resolveSwiftPosIdentity.mockImplementation((connection: { baseUrl?: string }) => {
      if (connection.baseUrl?.includes('swift-b')) {
        return Promise.resolve({
          status: 'AUTH_REQUIRED',
          service: 'SwiftDOSNet',
          apiVersion: '1',
          authMode: 'token',
          message: 'AUTH REQUIRED — TOKEN NOT CONFIGURED',
          canProceed: false,
        })
      }
      return Promise.resolve(IDENTITY_OK)
    })

    const res = await GET(request(url, ALL))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('ALL_VENUES')
    expect(body.venues[0]).toMatchObject({ state: 'OK', venueId: 'A', posStatus: 'OK' })
    expect(body.venues[1]).toMatchObject({
      state: 'OK',
      venueId: 'B',
      posStatus: 'AUTH_FAILED',
      posMessage: 'AUTH REQUIRED — TOKEN NOT CONFIGURED',
      partial: true,
      complete: false,
    })
    expect(body.partial).toBe(true)
  })

  it('omits combined wage fields when a venue lacks team.payroll.view', async () => {
    mockVenues()
    twoVenueData()
    mocks.canAccessAtVenue.mockImplementation((_session: unknown, venueId: string, key: string) =>
      Promise.resolve(
        venueId === 'A'
          ? ALL_KEYS.includes(key)
          : ['team.clocks.view', 'team.roster.view', 'ops.inventory.view', 'team.staff.view'].includes(key),
      ),
    )

    const res = await GET(request(url, ALL))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('ALL_VENUES')
    expect(body.venues[0].access.wages).toBe(true)
    expect(body.venues[0].totals.actualCost).toBe(37.5)
    expect(body.venues[1].access.wages).toBe(false)
    expect('actualCost' in body.venues[1].totals).toBe(false)
    expect('rosteredCost' in body.venues[1].totals).toBe(false)
    expect(body.totals).toMatchObject({
      clockedInCount: 1,
      rosteredHours: 7.5,
      actualHours: 1.5,
      varianceHours: -6,
      salesGross: 170,
    })
    for (const key of [
      'rosteredCost',
      'actualCost',
      'varianceCost',
      'labourPercent',
      'labourPercentIncludingUnconfirmed',
      'unconfirmedSalesGross',
    ]) {
      expect(key in body.totals).toBe(false)
    }
  })

  it('labels and excludes a shared-SwiftPOS receiver row from the combined totals', async () => {
    const ORIGIN = {
      id: 'A',
      name: 'VENUE A',
      isActive: true,
      deletedAt: null,
      sharingEnabled: true,
      sharingScopes: { swiftpos: true },
      sharedSwiftPosVenueId: null,
      swiftPosBaseUrl: 'http://swift-a:5080',
      swiftPosAuthMode: 'NONE',
      swiftPosAuthToken: null,
      swiftPosTokenUpdatedAt: null,
      swiftPosTradingDayStart: '06:00',
      swiftPosSalesPullTime: '06:05',
      swiftPosSalesRefreshMinutes: 5,
      swiftPosDocketRefreshSeconds: 5,
    }
    mockVenues([
      venue('A', {
        sharingEnabled: true,
        sharingScopes: { swiftpos: true },
        sharedSwiftPosVenueId: null,
        sharedSwiftPosVenue: null,
      }),
      venue('B', {
        swiftPosBaseUrl: null,
        sharingEnabled: true,
        sharingScopes: { swiftpos: true },
        sharedSwiftPosVenueId: 'A',
        sharedSwiftPosVenue: ORIGIN,
      }),
    ])
    mocks.prisma.timeClock.findMany.mockResolvedValue([CLOCK_ROW])
    mocks.prisma.shift.findMany.mockResolvedValue([SHIFT_ROW])
    mocks.prisma.staff.findMany.mockResolvedValue(STAFF_ROWS)
    mocks.fetchClerkSales.mockResolvedValue({
      rows: [],
      totals: { gross: 120, net: 104.35, receipts: 4 },
      truncated: false,
    })

    const res = await GET(request(url, ALL))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.venues[0]).toMatchObject({ state: 'OK', venueId: 'A', sharedFrom: null })
    expect(body.venues[1]).toMatchObject({
      state: 'OK',
      venueId: 'B',
      sharedFrom: 'VENUE A',
    })
    // Only venue A's clock, roster and sales count towards the combined totals.
    expect(body.totals.clockedInCount).toBe(1)
    expect(body.totals.actualHours).toBe(1.5)
    expect(body.totals.salesGross).toBe(120)
  })

  it('returns a named NO_ACCESS row per venue when the viewer has no grants', async () => {
    mockVenues()
    allowedKeys = new Set()
    mocks.canAccessAtVenue.mockResolvedValue(false)

    const res = await GET(request(url, ALL))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('ALL_VENUES')
    expect(body.venues).toEqual([
      {
        state: 'NO_ACCESS',
        venueId: 'A',
        venueName: 'VENUE A',
        sharedFrom: null,
        error: 'NO ACCESS',
      },
      {
        state: 'NO_ACCESS',
        venueId: 'B',
        venueName: 'VENUE B',
        sharedFrom: null,
        error: 'NO ACCESS',
      },
    ])
    expect(body.partial).toBe(true)
    expect(body.complete).toBe(false)
    expect(body.totals).toEqual({ clockedInCount: 0 })
    expect(mocks.fetchClerkSales).not.toHaveBeenCalled()
    expect(mocks.fetchLookups).not.toHaveBeenCalled()
  })

  it('applies the location filter per venue', async () => {
    mockVenues()
    twoVenueData()
    mocks.fetchClerkSales.mockResolvedValue({
      rows: [],
      totals: { gross: 100, net: 86.96, receipts: 2 },
      truncated: false,
    })

    const res = await GET(request(`${url}?location=1`, ALL))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('ALL_VENUES')
    expect(body.appliedLocations).toEqual([1])
    expect(mocks.fetchClerkSales).toHaveBeenCalledTimes(2)
    for (const call of mocks.fetchClerkSales.mock.calls) {
      expect(call[3]).toEqual({ location: 1 })
    }
  })

  it('keeps the single-venue path for an explicit venueId under the ALL cookie', async () => {
    const res = await GET(request(`${url}?venueId=B`, ALL))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBeUndefined()
    expect(body.venueId).toBe('B')
    expect(mocks.prisma.venue.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'B' } }),
    )
  })


  it('keeps a single-venue manager on their home venue under the ALL cookie', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A']))
    const res = await GET(request(url, ALL))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBeUndefined()
    expect(body.venueId).toBe('A')
    expect(mocks.prisma.venue.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'A' } }),
    )
  })


  it("adds combined unconfirmed sales and predicted labour % from each venue's pending sales (#629)", async () => {
    mockVenues()
    twoVenueData()
    mocks.fetchSwiftPosProbe.mockResolvedValue({
      httpStatus: 200,
      body: {
        checkedAt: '2026-12-15T09:59:00Z',
        ok: true,
        sources: [
          {
            name: 'tabletracking',
            state: 'fresh',
            lastSuccess: { finishedAt: '2026-12-15T09:58:00Z' },
          },
        ],
      },
    })
    mocks.fetchKitchenDockets.mockImplementation((connection: { baseUrl?: string }) =>
      Promise.resolve(
        connection.baseUrl?.includes('swift-a')
          ? [pendingDocket(1, 80)]
          : [pendingDocket(2, 20)],
      ),
    )

    const res = await GET(request(url, ALL))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('ALL_VENUES')
    expect(body.venues[0].totals).toMatchObject({
      actualCost: 37.5,
      labourPercent: 31.25,
      labourPercentIncludingUnconfirmed: 18.75,
      unconfirmedSalesGross: 80,
    })
    expect(body.venues[1].totals).toMatchObject({
      labourPercent: 0,
      labourPercentIncludingUnconfirmed: 0,
      unconfirmedSalesGross: 20,
    })
    expect(body.totals).toMatchObject({
      salesGross: 170,
      actualCost: 37.5,
      labourPercent: 22.06,
      unconfirmedSalesGross: 100,
      // 37.5 / (170 + 100) × 100
      labourPercentIncludingUnconfirmed: 13.89,
    })
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(2)
  })

  it('omits the ALL VENUES predicted % when one venue pending feed is stale, keeping its per-venue confirmed % (#629)', async () => {
    mockVenues()
    twoVenueData()
    mocks.fetchSwiftPosProbe.mockImplementation((connection: { baseUrl?: string }) =>
      Promise.resolve({
        httpStatus: 200,
        body: connection.baseUrl?.includes('swift-a')
          ? {
              checkedAt: '2026-12-15T09:59:00Z',
              ok: true,
              sources: [
                {
                  name: 'tabletracking',
                  state: 'fresh',
                  lastSuccess: { finishedAt: '2026-12-15T09:58:00Z' },
                },
              ],
            }
          : {
              checkedAt: '2026-12-15T09:59:00Z',
              ok: false,
              sources: [{ name: 'tabletracking', state: 'stale' }],
            },
      }),
    )
    mocks.fetchKitchenDockets.mockResolvedValue([pendingDocket(1, 30)])

    const res = await GET(request(url, ALL))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.venues[0].totals).toMatchObject({
      labourPercent: 31.25,
      unconfirmedSalesGross: 30,
    })
    expect(body.venues[0].totals).toHaveProperty('labourPercentIncludingUnconfirmed')
    expect(body.venues[1].totals).not.toHaveProperty('labourPercentIncludingUnconfirmed')
    expect(body.venues[1].totals).not.toHaveProperty('unconfirmedSalesGross')
    expect(body.totals.labourPercent).toBe(22.06)
    expect(body.totals).not.toHaveProperty('labourPercentIncludingUnconfirmed')
    expect(body.totals).not.toHaveProperty('unconfirmedSalesGross')
  })

  it('lets a two-venue manager use ALL VENUES now that access roles decide venues (#631)', async () => {
    mockVenues()
    twoVenueData()
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A', 'B']))
    const res = await GET(request(url, ALL))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('ALL_VENUES')
  })
})
