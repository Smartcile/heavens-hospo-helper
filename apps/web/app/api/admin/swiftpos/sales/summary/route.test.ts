import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canAccessAtVenue: vi.fn(),
  fetchGroupedSales: vi.fn(),
  fetchKitchenDockets: vi.fn(),
  fetchSwiftPosProbe: vi.fn(),
  resolveSwiftPosIdentity: vi.fn(),
  prisma: {
    venue: { findUnique: vi.fn(), findMany: vi.fn() },
    budgetDay: { findFirst: vi.fn(), findMany: vi.fn() },
    budgetPeriod: { findFirst: vi.fn() },
    service: { findMany: vi.fn() },
  },
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }),
  guardAccess: mocks.guardAccess,
  canAccessAtVenue: mocks.canAccessAtVenue,
}))
vi.mock('@/lib/swiftpos.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/swiftpos.server')>()
  return {
    ...actual,
    fetchGroupedSales: mocks.fetchGroupedSales,
    fetchKitchenDockets: mocks.fetchKitchenDockets,
    fetchSwiftPosProbe: mocks.fetchSwiftPosProbe,
  }
})
vi.mock('@/lib/swiftpos-identity.server', () => ({
  resolveSwiftPosIdentity: mocks.resolveSwiftPosIdentity,
}))

import { GET } from './route'
import { SwiftPosHttpError } from '@/lib/swiftpos.server'
import { encryptSecret } from '@/lib/secret-encryption.server'
import { resetSwiftPosRouteCaches } from '@/lib/swiftpos-route-cache.server'

function session(role: 'ADMIN' | 'MANAGER' | 'STAFF', homeVenueId: string, availableVenueIds: string[]) {
  return {
    user: { id: 'staff-1', role, venueId: homeVenueId, availableVenueIds },
  }
}

function request(path: string, cookies?: Record<string, string>): NextRequest {
  return {
    nextUrl: new URL(`http://localhost${path}`),
    cookies: {
      get: (name: string) => (cookies?.[name] ? { value: cookies[name] } : undefined),
    },
  } as unknown as NextRequest
}

const venue = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  name: `VENUE ${id}`,
  swiftPosBaseUrl: `http://swift-${id.toLowerCase()}:5080`,
  swiftPosAuthMode: 'NONE',
  swiftPosAuthToken: null,
  timezone: 'Pacific/Auckland',
  swiftPosTradingDayStart: '06:00',
  swiftPosSalesRefreshMinutes: 5,
  swiftPosLastCheck: null,
  ...overrides,
})

const OK_IDENTITY = {
  status: 'OK',
  service: 'SwiftDOSNet',
  apiVersion: '1',
  authMode: 'none',
  message: 'SWIFTDOSNET — API 1 — AUTH NONE',
  canProceed: true,
}

const FRESH_HEALTH = {
  checkedAt: '2026-12-15T01:00:00Z',
  ok: true,
  sources: [
    {
      name: 'tabletracking',
      state: 'fresh',
      lastSuccess: { finishedAt: '2026-12-15T01:00:00Z' },
    },
  ],
}

const MISMATCH_IDENTITY = {
  status: 'MISMATCH',
  service: 'OtherPOS',
  apiVersion: '1',
  authMode: 'none',
  message: 'NOT A SWIFTDOSNET ENDPOINT',
  canProceed: false,
}

const ROWS = [
  {
    key: '1',
    label: 'MAIN BAR',
    gross: 1000,
    net: 869.57,
    gst: 130.43,
    receipts: 40,
    qty: 80,
    avg: 25,
  },
  {
    key: '2',
    label: 'UPSTAIRS',
    gross: 400,
    net: 347.83,
    gst: 52.17,
    receipts: 10,
    qty: 20,
    avg: 40,
  },
]

const REPORT = {
  groupBy: 'location',
  rows: ROWS,
  totals: {
    gross: 1400,
    net: 1217.4,
    gst: 182.6,
    receipts: 50,
    qty: 100,
    avg: 28,
  },
  truncated: false,
  groupByMismatch: false,
}

const LOOKUP_CHECK = {
  options: {
    locations: [
      { id: '1', name: 'MAIN BAR' },
      { id: '2', name: 'UPSTAIRS' },
    ],
    terminals: [],
  },
}

const HOUR_ROWS = [
  {
    key: '9',
    label: '09:00',
    gross: 600,
    net: 521.74,
    gst: 78.26,
    receipts: 20,
    qty: 40,
    avg: 30,
  },
  {
    key: '14',
    label: '14:00',
    gross: 800,
    net: 695.65,
    gst: 104.35,
    receipts: 30,
    qty: 60,
    avg: 26.67,
  },
]

const HOUR_REPORT = {
  groupBy: 'hour',
  rows: HOUR_ROWS,
  totals: {
    gross: 1400,
    net: 1217.39,
    gst: 182.61,
    receipts: 50,
    qty: 100,
    avg: 28,
  },
  truncated: false,
  groupByMismatch: false,
}

const DAY_REPORT = {
  groupBy: 'day',
  rows: [
    {
      key: '2026-12-01',
      label: '2026-12-01',
      gross: 6000,
      net: 5217.39,
      gst: 782.61,
      receipts: 100,
      qty: 200,
      avg: 60,
    },
    {
      key: '2026-12-15',
      label: '2026-12-15',
      gross: 12000,
      net: 10434.78,
      gst: 1565.22,
      receipts: 200,
      qty: 400,
      avg: 60,
    },
  ],
  totals: {
    gross: 18000,
    net: 15652.17,
    gst: 2347.83,
    receipts: 300,
    qty: 600,
    avg: 60,
  },
  truncated: false,
  groupByMismatch: false,
}

const BUDGET_DAY = {
  id: 'bd-1',
  date: new Date('2026-12-15T00:00:00.000Z'),
  isWorkingDay: true,
  allocations: [
    { amount: 900, category: { name: 'REVENUE' } },
    { amount: 100, category: { name: 'revenue' } },
    { amount: 400, category: { name: 'BEVERAGE' } },
  ],
}

const MONTH_BUDGET_DAYS = [
  {
    id: 'bd-1',
    date: new Date('2026-12-01T00:00:00.000Z'),
    isWorkingDay: true,
    allocations: [
      { amount: 500, category: { name: 'REVENUE' } },
      { amount: 200, category: { name: 'BEVERAGE' } },
    ],
  },
  {
    id: 'bd-2',
    date: new Date('2026-12-05T00:00:00.000Z'),
    isWorkingDay: false,
    allocations: [{ amount: 100, category: { name: 'REVENUE' } }],
  },
  {
    id: 'bd-3',
    date: new Date('2026-12-15T00:00:00.000Z'),
    isWorkingDay: true,
    allocations: [{ amount: 300, category: { name: 'revenue' } }],
  },
  // After today but still inside the budget month (#624): included in the
  // whole-month allocated total, never in the to-date budget.
  {
    id: 'bd-4',
    date: new Date('2026-12-20T00:00:00.000Z'),
    isWorkingDay: true,
    allocations: [
      { amount: 700, category: { name: 'REVENUE' } },
      { amount: 150, category: { name: 'BEVERAGE' } },
    ],
  },
  {
    id: 'bd-5',
    date: new Date('2026-12-22T00:00:00.000Z'),
    isWorkingDay: false,
    allocations: [{ amount: 250, category: { name: 'REVENUE' } }],
  },
]

beforeEach(() => {
  vi.clearAllMocks()
  resetSwiftPosRouteCaches()
  vi.useFakeTimers()
  // 14:00 on 15 Dec in Pacific/Auckland (NZDT) — trading day 2026-12-15.
  vi.setSystemTime(new Date('2026-12-15T01:00:00Z'))
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.canAccessAtVenue.mockResolvedValue(true)
  mocks.resolveSwiftPosIdentity.mockResolvedValue(OK_IDENTITY)
  mocks.fetchGroupedSales.mockResolvedValue(REPORT)
  mocks.fetchKitchenDockets.mockResolvedValue([])
  mocks.fetchSwiftPosProbe.mockResolvedValue({ httpStatus: 200, body: FRESH_HEALTH })
  mocks.prisma.budgetDay.findFirst.mockResolvedValue(null)
  mocks.prisma.budgetDay.findMany.mockResolvedValue([])
  mocks.prisma.budgetPeriod.findFirst.mockResolvedValue(null)
  mocks.prisma.service.findMany.mockResolvedValue([])
  mocks.prisma.venue.findUnique.mockImplementation(({ where }: { where: { id: string } }) =>
    Promise.resolve(venue(where.id, { swiftPosLastCheck: LOOKUP_CHECK })),
  )
  mocks.prisma.venue.findMany.mockImplementation(
    ({ where }: { where: { id: { in: string[] } } }) =>
      Promise.resolve(
        where.id.in.map((id) => venue(id, { swiftPosLastCheck: LOOKUP_CHECK })),
      ),
  )
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('GET /api/admin/swiftpos/sales/summary guards and venue scope', () => {
  it('requires a session', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect((await GET(request('/api/admin/swiftpos/sales/summary'))).status).toBe(401)
  })

  it('returns the guardAccess denial with no venue or vendor call', async () => {
    mocks.guardAccess.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 }),
    )
    const res = await GET(request('/api/admin/swiftpos/sales/summary'))
    expect(res.status).toBe(403)
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
    expect(mocks.fetchGroupedSales).not.toHaveBeenCalled()
  })

  it('checks ops.inventory.view at the resolved venue before any vendor call', async () => {
    mocks.canAccessAtVenue.mockResolvedValueOnce(false)
    const res = await GET(request('/api/admin/swiftpos/sales/summary?venueId=B'))
    expect(res.status).toBe(403)
    expect(mocks.canAccessAtVenue).toHaveBeenCalledWith(expect.anything(), 'B', 'ops.inventory.view')
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
    expect(mocks.fetchGroupedSales).not.toHaveBeenCalled()
  })

  it('uses the manager active venue and refuses an explicit other venue', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'B', ['B']))

    const res = await GET(
      request('/api/admin/swiftpos/sales/summary', {
        'admin-active-venue': 'B',
      }),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.venueId).toBe('B')
    expect(body.venueName).toBe('VENUE B')
    expect(mocks.prisma.venue.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'B' } }),
    )
    expect(mocks.fetchGroupedSales).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-b:5080' }),
      { groupBy: 'location', from: '2026-12-15', to: '2026-12-15' },
    )

    const refused = await GET(
      request('/api/admin/swiftpos/sales/summary?venueId=A', {
        'admin-active-venue': 'B',
      }),
    )
    expect(refused.status).toBe(403)
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(1)
  })

  it('lets an admin read an accessible venue and refuses an inaccessible one', async () => {
    const ok = await GET(request('/api/admin/swiftpos/sales/summary?venueId=B'))
    expect(ok.status).toBe(200)
    expect((await ok.json()).venueId).toBe('B')

    const refused = await GET(request('/api/admin/swiftpos/sales/summary?venueId=C'))
    expect(refused.status).toBe(403)
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(1)
  })

  it('keeps a single-venue session on its home venue under an ALL cookie', async () => {
    mocks.getServerSession.mockResolvedValue(session('STAFF', 'A', ['A']))
    const res = await GET(
      request('/api/admin/swiftpos/sales/summary', { 'admin-active-venue': 'all' }),
    )
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.venueId).toBe('A')
    expect(mocks.prisma.venue.findMany).not.toHaveBeenCalled()
    expect(mocks.prisma.venue.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'A' } }),
    )
  })

  it('keeps the single-venue path for an explicit venueId under the ALL cookie', async () => {
    const res = await GET(
      request('/api/admin/swiftpos/sales/summary?venueId=B', {
        'admin-active-venue': 'all',
      }),
    )
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.venueId).toBe('B')
    expect(mocks.prisma.venue.findMany).not.toHaveBeenCalled()
    expect(mocks.prisma.venue.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'B' } }),
    )
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(1)
    expect(mocks.fetchGroupedSales).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-b:5080' }),
      { groupBy: 'location', from: '2026-12-15', to: '2026-12-15' },
    )
  })

  it('lets a multi-venue manager use ALL VENUES', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A', 'B']))
    const res = await GET(
      request('/api/admin/swiftpos/sales/summary', { 'admin-active-venue': 'all' }),
    )
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('ALL_VENUES')
    expect(mocks.prisma.venue.findMany).toHaveBeenCalled()
  })

  it('returns 404 when the venue does not exist', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(null)
    const res = await GET(request('/api/admin/swiftpos/sales/summary'))
    expect(res.status).toBe(404)
    expect(mocks.fetchGroupedSales).not.toHaveBeenCalled()
  })

  it('returns NOT_CONFIGURED (200) when the venue has no SwiftDOSnet URL', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(venue('A', { swiftPosBaseUrl: null }))
    const res = await GET(request('/api/admin/swiftpos/sales/summary'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('NOT_CONFIGURED')
    expect(body.error).toContain('SWIFT POS NOT CONNECTED')
    expect(mocks.resolveSwiftPosIdentity).not.toHaveBeenCalled()
    expect(mocks.fetchGroupedSales).not.toHaveBeenCalled()
  })

  it('returns AUTH_FAILED on identity mismatch before the cache or vendor call', async () => {
    mocks.resolveSwiftPosIdentity.mockResolvedValue(MISMATCH_IDENTITY)
    const res = await GET(request('/api/admin/swiftpos/sales/summary'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('AUTH_FAILED')
    expect(body.error).toBe('NOT A SWIFTDOSNET ENDPOINT')
    expect(mocks.fetchGroupedSales).not.toHaveBeenCalled()
  })

  it('re-checks identity before a cached hit: a later MISMATCH returns AUTH_FAILED with no vendor call', async () => {
    const first = await GET(request('/api/admin/swiftpos/sales/summary'))
    expect(first.status).toBe(200)
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(1)

    mocks.resolveSwiftPosIdentity.mockResolvedValue(MISMATCH_IDENTITY)
    const second = await GET(request('/api/admin/swiftpos/sales/summary'))
    const body = await second.json()
    expect(second.status).toBe(200)
    expect(body.state).toBe('AUTH_FAILED')
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(1)
  })
})

describe('GET /api/admin/swiftpos/sales/summary trading day + payload', () => {
  it('uses the venue trading day (before 06:00 is the previous day), timezone and label', async () => {
    // 05:30 on 16 Dec local (NZDT) → still the 15 Dec trading day.
    vi.setSystemTime(new Date('2026-12-15T16:30:00Z'))

    const res = await GET(request('/api/admin/swiftpos/sales/summary'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.date).toBe('2026-12-15')
    expect(body.timezone).toBe('Pacific/Auckland')
    expect(body.tradingDay).toEqual({
      date: '2026-12-15',
      start: '06:00',
      label: 'TRADING DAY 2026-12-15 · 06:00–06:00',
    })
    expect(mocks.fetchGroupedSales).toHaveBeenCalledWith(
      expect.any(Object),
      { groupBy: 'location', from: '2026-12-15', to: '2026-12-15' },
    )
  })

  it('honours the venue trading-day start and returns the OK payload shape', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', {
        swiftPosTradingDayStart: '08:00',
        swiftPosSalesRefreshMinutes: 15,
        swiftPosLastCheck: LOOKUP_CHECK,
      }),
    )
    // 07:00 local on 16 Dec → still the 15 Dec trading day with an 08:00 start.
    vi.setSystemTime(new Date('2026-12-15T18:00:00Z'))

    const res = await GET(request('/api/admin/swiftpos/sales/summary'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(body).toMatchObject({
      state: 'OK',
      venueId: 'A',
      venueName: 'VENUE A',
      date: '2026-12-15',
      timezone: 'Pacific/Auckland',
      refreshMinutes: 15,
      rows: ROWS,
      totals: REPORT.totals,
      locationOptions: LOOKUP_CHECK.options.locations,
      truncated: false,
      partial: false,
      complete: true,
      cached: false,
    })
    expect(body.tradingDay).toEqual({
      date: '2026-12-15',
      start: '08:00',
      label: 'TRADING DAY 2026-12-15 · 08:00–08:00',
    })
    expect(typeof body.fetchedAt).toBe('string')
    expect(Number.isNaN(new Date(body.fetchedAt).getTime())).toBe(false)
    expect(body).not.toHaveProperty('durationMs')
  })

  it('clamps a hand-edited refresh value and defaults null to 5', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValueOnce(
      venue('A', { swiftPosSalesRefreshMinutes: 999 }),
    )
    const clamped = await GET(request('/api/admin/swiftpos/sales/summary'))
    expect((await clamped.json()).refreshMinutes).toBe(60)

    resetSwiftPosRouteCaches()
    mocks.prisma.venue.findUnique.mockResolvedValueOnce(
      venue('A', { swiftPosSalesRefreshMinutes: null }),
    )
    const fallback = await GET(request('/api/admin/swiftpos/sales/summary'))
    expect((await fallback.json()).refreshMinutes).toBe(5)
  })

  it('keeps vendor totals when rows are truncated — never sums the capped page', async () => {
    mocks.fetchGroupedSales.mockResolvedValue({
      ...REPORT,
      rows: [ROWS[0]],
      totals: { ...REPORT.totals, gross: 9999 },
      truncated: true,
    })

    const res = await GET(request('/api/admin/swiftpos/sales/summary'))
    const body = await res.json()

    expect(body.state).toBe('OK')
    expect(body.rows).toHaveLength(1)
    expect(body.totals.gross).toBe(9999)
    expect(body.truncated).toBe(true)
    expect(body.partial).toBe(false)
    expect(body.complete).toBe(false)
  })

  it('flags partial + incomplete when a truncated response has no vendor totals', async () => {
    mocks.fetchGroupedSales.mockResolvedValue({
      ...REPORT,
      rows: [ROWS[0]],
      totals: null,
      truncated: true,
    })

    const res = await GET(request('/api/admin/swiftpos/sales/summary'))
    const body = await res.json()

    expect(body.state).toBe('OK')
    expect(body.totals.gross).toBe(1000)
    expect(body.truncated).toBe(true)
    expect(body.partial).toBe(true)
    expect(body.complete).toBe(false)
  })
})

describe('GET /api/admin/swiftpos/sales/summary errors + contract drift', () => {
  const url = '/api/admin/swiftpos/sales/summary'

  it('maps a vendor auth failure to 200 AUTH_FAILED with the vendor code and no vendor body', async () => {
    mocks.fetchGroupedSales.mockRejectedValue(
      new SwiftPosHttpError(401, 'SwiftDOSnet returned 401 Unauthorized', 'AUTH_INVALID'),
    )
    const res = await GET(request(url))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('AUTH_FAILED')
    expect(body.authFailed).toBe(true)
    expect(body.vendorCode).toBe('AUTH_INVALID')
    expect(body.error).toBe('AUTH FAILED — CHECK THE SWIFTPOS TOKEN')
    expect(body).not.toHaveProperty('rows')
  })

  it('maps a vendor 5xx to 502 unavailable and never an empty OK report', async () => {
    mocks.fetchGroupedSales.mockRejectedValue(
      new SwiftPosHttpError(503, 'SwiftDOSnet returned 503 Service Unavailable — SQL is down'),
    )
    const res = await GET(request(url))
    const body = await res.json()

    expect(res.status).toBe(502)
    expect(body.state).toBe('ERROR')
    expect(body.error).toContain('COULD NOT REACH SWIFTDOSNET')
    expect(body.error).toContain('SQL is down')
    expect(body).not.toHaveProperty('rows')
  })

  it('does not cache a failed vendor read', async () => {
    mocks.fetchGroupedSales.mockRejectedValueOnce(new Error('connection refused'))
    const failed = await GET(request(url))
    expect(failed.status).toBe(502)

    mocks.fetchGroupedSales.mockResolvedValue(REPORT)
    const second = await GET(request(url))
    expect(second.status).toBe(200)
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(2)
  })

  it('flags groupBy contract drift instead of rendering day rows as locations', async () => {
    mocks.fetchGroupedSales.mockResolvedValue({
      ...REPORT,
      groupBy: 'day',
      groupByMismatch: true,
    })
    const res = await GET(request(url))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('ERROR')
    expect(body.error).toContain('GROUPBY DAY INSTEAD OF LOCATION')
    expect(body).not.toHaveProperty('rows')
  })
})

describe('GET /api/admin/swiftpos/sales/summary cache (#374)', () => {
  const url = '/api/admin/swiftpos/sales/summary'

  it('serves a repeated summary from cache and keeps fetchedAt + guards', async () => {
    const first = await GET(request(url))
    const firstBody = await first.json()
    const second = await GET(request(url))
    const secondBody = await second.json()

    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(1)
    expect(mocks.getServerSession).toHaveBeenCalledTimes(2)
    expect(mocks.guardAccess).toHaveBeenCalledTimes(2)
    expect(mocks.resolveSwiftPosIdentity).toHaveBeenCalledTimes(2)
    expect(secondBody.fetchedAt).toBe(firstBody.fetchedAt)
    expect(firstBody.cached).toBe(false)
    expect(secondBody.cached).toBe(true)
    expect(secondBody.totals).toEqual(firstBody.totals)
  })

  it('?refresh=1 bypasses the cache and updates the stored entry', async () => {
    await GET(request(url))
    await GET(request(url))
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(1)

    await GET(request(`${url}?refresh=1`))
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(2)

    await GET(request(url))
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(2)
  })

  it('misses for a different venue or trading day', async () => {
    await GET(request(url))
    await GET(request(`${url}?venueId=B`))
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(2)

    // Next NZ day (after 06:00 local on 16 Dec).
    vi.setSystemTime(new Date('2026-12-15T18:30:00Z'))
    await GET(request(url))
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(3)
    expect(mocks.fetchGroupedSales).toHaveBeenLastCalledWith(
      expect.any(Object),
      { groupBy: 'location', from: '2026-12-16', to: '2026-12-16' },
    )
  })

  it('misses when the stored credential changes and never echoes the token or base URL', async () => {
    const tokenA = 'sdos_SummaryTokenAAAA'
    const tokenB = 'sdos_SummaryTokenBBBB'
    mocks.prisma.venue.findUnique.mockResolvedValueOnce(
      venue('A', { swiftPosAuthMode: 'TOKEN', swiftPosAuthToken: encryptSecret(tokenA) }),
    )
    const first = await GET(request(url))
    const firstText = JSON.stringify(await first.json())

    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', { swiftPosAuthMode: 'TOKEN', swiftPosAuthToken: encryptSecret(tokenB) }),
    )
    const second = await GET(request(url))
    const secondText = JSON.stringify(await second.json())

    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(2)
    expect(mocks.fetchGroupedSales).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ authToken: tokenA }),
      expect.any(Object),
    )
    expect(mocks.fetchGroupedSales).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ authToken: tokenB }),
      expect.any(Object),
    )
    for (const text of [firstText, secondText]) {
      expect(text).not.toContain(tokenA)
      expect(text).not.toContain(tokenB)
      expect(text).not.toContain('http://swift-')
    }
  })
})

describe('GET /api/admin/swiftpos/sales/summary?pace=1 (#370)', () => {
  const url = '/api/admin/swiftpos/sales/summary'

  beforeEach(() => {
    mocks.fetchGroupedSales.mockImplementation(
      (_conn: unknown, query: { groupBy: string }) =>
        Promise.resolve(
          query.groupBy === 'hour' ? HOUR_REPORT : query.groupBy === 'day' ? DAY_REPORT : REPORT,
        ),
    )
  })

  it('adds hourly rows, venue clock/elapsed fraction and the venue-scoped budget', async () => {
    mocks.prisma.budgetDay.findFirst.mockResolvedValue(BUDGET_DAY)

    const res = await GET(request(`${url}?pace=1`))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.date).toBe('2026-12-15')
    expect(body.rows).toEqual(ROWS)
    expect(body.totals).toEqual(REPORT.totals)
    expect(body.truncated).toBe(false)
    expect(body.partial).toBe(false)
    expect(body.complete).toBe(true)

    expect(body.pace).toMatchObject({
      hourly: HOUR_ROWS,
      hourTruncated: false,
      hourPartial: false,
      hourOk: true,
      locationPartial: false,
      currentHour: 14,
      nowClock: '14:00',
      tradingDayStart: '06:00',
      budgetAccess: true,
      budget: { date: '2026-12-15', amount: 1000 },
      monthToDate: {
        from: '2026-12-01',
        to: '2026-12-15',
        monthEnd: '2026-12-31',
        budgetAmount: null,
        monthTarget: null,
        monthAllocated: null,
        actualGross: null,
        salesOk: false,
      },
    })
    expect(body.pace.elapsedFraction).toBeCloseTo(1 / 3, 10)

    expect(mocks.fetchGroupedSales).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-a:5080' }),
      { groupBy: 'location', from: '2026-12-15', to: '2026-12-15' },
    )
    expect(mocks.fetchGroupedSales).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-a:5080' }),
      { groupBy: 'hour', from: '2026-12-15', to: '2026-12-15' },
    )
    // No month budget days → no extra groupBy=day vendor call.
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(2)
    expect(mocks.prisma.budgetDay.findMany).toHaveBeenCalledWith({
      where: {
        date: {
          gte: new Date('2026-12-01T00:00:00.000Z'),
          lte: new Date('2026-12-31T00:00:00.000Z'),
        },
        period: { venueId: 'A', deletedAt: null },
      },
      include: {
        allocations: {
          where: { category: { deletedAt: null } },
          include: { category: { select: { name: true } } },
        },
      },
    })
    expect(mocks.prisma.budgetPeriod.findFirst).toHaveBeenCalledWith({
      where: { venueId: 'A', year: 2026, month: 12, deletedAt: null },
      select: { totalBudget: true },
    })
    expect(mocks.canAccessAtVenue).toHaveBeenCalledWith(
      expect.anything(),
      'A',
      'performance.budget.view',
    )
    expect(mocks.prisma.budgetDay.findFirst).toHaveBeenCalledWith({
      where: {
        date: new Date('2026-12-15T00:00:00.000Z'),
        period: { venueId: 'A', deletedAt: null },
      },
      include: {
        allocations: {
          where: { category: { deletedAt: null } },
          include: { category: { select: { name: true } } },
        },
      },
    })
  })

  it('omits the budget block without performance.budget.view but still returns sales + hourly', async () => {
    mocks.canAccessAtVenue.mockImplementation((_session: unknown, _venueId: string, key: string) =>
      Promise.resolve(key === 'ops.inventory.view'),
    )

    const res = await GET(request(`${url}?pace=1`))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.totals).toEqual(REPORT.totals)
    expect(body.pace.hourly).toEqual(HOUR_ROWS)
    expect(body.pace.budgetAccess).toBe(false)
    expect(body.pace.budget).toBeNull()
    expect(body.pace.monthToDate).toBeNull()
    expect(mocks.prisma.budgetDay.findFirst).not.toHaveBeenCalled()
    expect(mocks.prisma.budgetDay.findMany).not.toHaveBeenCalled()
    expect(mocks.prisma.budgetPeriod.findFirst).not.toHaveBeenCalled()
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(2)
  })

  it('returns a null budget when the venue has no budget day for today', async () => {
    mocks.prisma.budgetDay.findFirst.mockResolvedValue(null)
    const res = await GET(request(`${url}?pace=1`))
    const body = await res.json()
    expect(body.state).toBe('OK')
    expect(body.pace.budgetAccess).toBe(true)
    expect(body.pace.budget).toBeNull()
    expect(body.pace.monthToDate).toEqual({
      from: '2026-12-01',
      to: '2026-12-15',
      monthEnd: '2026-12-31',
      budgetAmount: null,
      monthTarget: null,
      monthAllocated: null,
      actualGross: null,
      salesOk: false,
    })
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(2)
  })

  it('degrades a budget read failure to null without failing the sales route', async () => {
    mocks.prisma.budgetDay.findFirst.mockRejectedValue(new Error('db down'))
    const res = await GET(request(`${url}?pace=1`))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.totals).toEqual(REPORT.totals)
    expect(body.pace.budgetAccess).toBe(true)
    expect(body.pace.budget).toBeNull()
  })

  it('degrades a budget permission-check rejection to a null budget without failing the route', async () => {
    const original = mocks.canAccessAtVenue.getMockImplementation()
    mocks.canAccessAtVenue.mockImplementation((_session: unknown, _venueId: string, key: string) => {
      if (key === 'performance.budget.view') return Promise.reject(new Error('permission lookup failed'))
      return Promise.resolve(true)
    })
    const res = await GET(request(`${url}?pace=1`))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.totals).toEqual(REPORT.totals)
    expect(body.pace.budgetAccess).toBe(false)
    expect(body.pace.budget).toBeNull()
    expect(mocks.prisma.budgetDay.findFirst).not.toHaveBeenCalled()
    if (original) mocks.canAccessAtVenue.mockImplementation(original)
  })

  it('folds hourly truncation into the top-level truncated + incomplete flags', async () => {
    mocks.fetchGroupedSales.mockImplementation(
      (_conn: unknown, query: { groupBy: string }) =>
        Promise.resolve(
          query.groupBy === 'hour'
            ? { ...HOUR_REPORT, truncated: true }
            : REPORT,
        ),
    )
    const res = await GET(request(`${url}?pace=1`))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.pace.hourTruncated).toBe(true)
    expect(body.truncated).toBe(true)
    expect(body.complete).toBe(false)
    // Vendor totals still win and the hourly half is not "partial".
    expect(body.totals).toEqual(REPORT.totals)
    expect(body.partial).toBe(false)
  })

  it('scopes budget + permission checks to the manager active venue', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A', 'B']))
    mocks.prisma.budgetDay.findFirst.mockResolvedValue(BUDGET_DAY)

    const res = await GET(
      request(`${url}?pace=1`, { 'admin-active-venue': 'B' }),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.venueId).toBe('B')
    expect(mocks.canAccessAtVenue).toHaveBeenCalledWith(
      expect.anything(),
      'B',
      'ops.inventory.view',
    )
    expect(mocks.canAccessAtVenue).toHaveBeenCalledWith(
      expect.anything(),
      'B',
      'performance.budget.view',
    )
    expect(mocks.prisma.budgetDay.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          date: new Date('2026-12-15T00:00:00.000Z'),
          period: { venueId: 'B', deletedAt: null },
        },
      }),
    )
  })

  it('ALL VENUES returns per-venue pace rows with hourly and budget reads per venue', async () => {
    const res = await GET(
      request(`${url}?pace=1`, { 'admin-active-venue': 'all' }),
    )
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('ALL_VENUES')
    expect(body.venues).toHaveLength(2)
    expect(body.venues.every((venue: { state: string }) => venue.state === 'OK')).toBe(true)
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(4)
    expect(mocks.prisma.budgetDay.findFirst).toHaveBeenCalledTimes(2)
  })

  it('caches location and hour separately, reuses both and refetches both on refresh=1', async () => {
    mocks.prisma.budgetDay.findFirst.mockResolvedValue(BUDGET_DAY)

    const first = await GET(request(`${url}?pace=1`))
    const firstBody = await first.json()
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(2)
    expect(firstBody.cached).toBe(false)

    const second = await GET(request(`${url}?pace=1`))
    const secondBody = await second.json()
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(2)
    expect(secondBody.cached).toBe(true)
    expect(secondBody.fetchedAt).toBe(firstBody.fetchedAt)
    expect(secondBody.pace.hourly).toEqual(firstBody.pace.hourly)

    const refreshed = await GET(request(`${url}?pace=1&refresh=1`))
    const refreshedBody = await refreshed.json()
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(4)
    expect(refreshedBody.cached).toBe(false)
    expect(refreshedBody.state).toBe('OK')

    await GET(request(`${url}?pace=1`))
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(4)
  })

  it('reuses a location cache entry from a plain summary request', async () => {
    await GET(request(url))
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.budgetDay.findFirst).not.toHaveBeenCalled()

    await GET(request(`${url}?pace=1`))
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(2)
    expect(mocks.fetchGroupedSales).toHaveBeenLastCalledWith(
      expect.any(Object),
      { groupBy: 'hour', from: '2026-12-15', to: '2026-12-15' },
    )
    expect(mocks.prisma.budgetDay.findFirst).toHaveBeenCalledTimes(1)
  })

  it('handles a failed hourly read as PARTIAL with the location totals intact', async () => {
    mocks.fetchGroupedSales.mockImplementation(
      (_conn: unknown, query: { groupBy: string }) =>
        query.groupBy === 'hour'
          ? Promise.reject(new SwiftPosHttpError(503, 'SwiftDOSnet returned 503'))
          : Promise.resolve(REPORT),
    )
    mocks.prisma.budgetDay.findFirst.mockResolvedValue(BUDGET_DAY)

    const res = await GET(request(`${url}?pace=1`))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.totals).toEqual(REPORT.totals)
    expect(body.rows).toEqual(ROWS)
    expect(body.partial).toBe(true)
    expect(body.complete).toBe(false)
    expect(body.pace).toMatchObject({
      hourly: [],
      hourOk: false,
      hourPartial: true,
      locationPartial: false,
      budgetAccess: true,
      budget: { date: '2026-12-15', amount: 1000 },
    })
  })

  it('handles a failed location read as PARTIAL using the hourly totals', async () => {
    mocks.fetchGroupedSales.mockImplementation(
      (_conn: unknown, query: { groupBy: string }) =>
        query.groupBy === 'hour'
          ? Promise.resolve(HOUR_REPORT)
          : Promise.reject(new SwiftPosHttpError(503, 'SwiftDOSnet returned 503')),
    )

    const res = await GET(request(`${url}?pace=1`))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.rows).toEqual([])
    expect(body.totals).toEqual(HOUR_REPORT.totals)
    expect(body.partial).toBe(true)
    expect(body.complete).toBe(false)
    expect(body.pace).toMatchObject({
      hourly: HOUR_ROWS,
      hourOk: true,
      hourPartial: false,
      locationPartial: true,
      budgetAccess: true,
      budget: null,
    })
  })

  it('errors only when both reads fail, preferring an AUTH_FAILED mapping', async () => {
    mocks.fetchGroupedSales.mockRejectedValue(
      new SwiftPosHttpError(503, 'SwiftDOSnet returned 503 Service Unavailable'),
    )
    const outage = await GET(request(`${url}?pace=1`))
    const outageBody = await outage.json()
    expect(outage.status).toBe(502)
    expect(outageBody.state).toBe('ERROR')
    expect(outageBody.error).toContain('COULD NOT REACH SWIFTDOSNET')
    expect(outageBody).not.toHaveProperty('pace')

    mocks.fetchGroupedSales.mockImplementation(
      (_conn: unknown, query: { groupBy: string }) =>
        query.groupBy === 'location'
          ? Promise.reject(new SwiftPosHttpError(401, 'SwiftDOSnet returned 401', 'AUTH_INVALID'))
          : Promise.reject(new SwiftPosHttpError(503, 'SwiftDOSnet returned 503')),
    )
    resetSwiftPosRouteCaches()
    const auth = await GET(request(`${url}?pace=1`))
    const authBody = await auth.json()
    expect(auth.status).toBe(200)
    expect(authBody.state).toBe('AUTH_FAILED')
    expect(authBody.authFailed).toBe(true)
    expect(authBody.vendorCode).toBe('AUTH_INVALID')
  })

  it('keeps NOT_CONFIGURED and identity-blocked AUTH_FAILED ahead of hourly + budget reads', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValueOnce(venue('A', { swiftPosBaseUrl: null }))
    const notConfigured = await GET(request(`${url}?pace=1`))
    const notConfiguredBody = await notConfigured.json()
    expect(notConfiguredBody.state).toBe('NOT_CONFIGURED')
    expect(mocks.fetchGroupedSales).not.toHaveBeenCalled()
    expect(mocks.prisma.budgetDay.findFirst).not.toHaveBeenCalled()

    mocks.resolveSwiftPosIdentity.mockResolvedValueOnce(MISMATCH_IDENTITY)
    const blocked = await GET(request(`${url}?pace=1`))
    const blockedBody = await blocked.json()
    expect(blockedBody.state).toBe('AUTH_FAILED')
    expect(blockedBody.error).toBe('NOT A SWIFTDOSNET ENDPOINT')
    expect(mocks.fetchGroupedSales).not.toHaveBeenCalled()
    expect(mocks.prisma.budgetDay.findFirst).not.toHaveBeenCalled()
  })

  it('marks the hourly half partial on groupBy contract drift instead of charting wrong rows', async () => {
    mocks.fetchGroupedSales.mockImplementation(
      (_conn: unknown, query: { groupBy: string }) =>
        Promise.resolve(
          query.groupBy === 'hour'
            ? { ...HOUR_REPORT, groupBy: 'day', groupByMismatch: true }
            : REPORT,
        ),
    )
    const res = await GET(request(`${url}?pace=1`))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.partial).toBe(true)
    expect(body.pace.hourOk).toBe(false)
    expect(body.pace.hourly).toEqual([])
    expect(body.totals).toEqual(REPORT.totals)
  })

  describe('month-to-date budget achievement (#442)', () => {
    it('issues one groupBy=day read for the month and sums live REVENUE on open days', async () => {
      mocks.prisma.budgetDay.findFirst.mockResolvedValue(BUDGET_DAY)
      mocks.prisma.budgetDay.findMany.mockResolvedValue(MONTH_BUDGET_DAYS)
      mocks.prisma.budgetPeriod.findFirst.mockResolvedValue({ totalBudget: 1800 })

      const res = await GET(request(`${url}?pace=1`))
      const body = await res.json()

      expect(res.status).toBe(200)
      expect(body.state).toBe('OK')
      expect(body.partial).toBe(false)
      expect(body.complete).toBe(true)
      expect(body.pace.monthToDate).toEqual({
        from: '2026-12-01',
        to: '2026-12-15',
        monthEnd: '2026-12-31',
        budgetAmount: 800,
        monthTarget: 1800,
        monthAllocated: 1500,
        actualGross: 18000,
        salesOk: true,
      })
      expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(3)
      expect(mocks.fetchGroupedSales).toHaveBeenCalledWith(
        expect.objectContaining({ baseUrl: 'http://swift-a:5080' }),
        { groupBy: 'day', from: '2026-12-01', to: '2026-12-15' },
      )
      expect(mocks.prisma.budgetDay.findMany).toHaveBeenCalledWith({
        where: {
          date: {
            gte: new Date('2026-12-01T00:00:00.000Z'),
            lte: new Date('2026-12-31T00:00:00.000Z'),
          },
          period: { venueId: 'A', deletedAt: null },
        },
        include: {
          allocations: {
            where: { category: { deletedAt: null } },
            include: { category: { select: { name: true } } },
          },
        },
      })
      expect(mocks.prisma.budgetPeriod.findFirst).toHaveBeenCalledWith({
        where: { venueId: 'A', year: 2026, month: 12, deletedAt: null },
        select: { totalBudget: true },
      })
    })

    it('treats an all-closed month budget as a real zero budget, not missing', async () => {
      mocks.prisma.budgetDay.findFirst.mockResolvedValue(BUDGET_DAY)
      mocks.prisma.budgetDay.findMany.mockResolvedValue([
        {
          id: 'bd-closed',
          date: new Date('2026-12-01T00:00:00.000Z'),
          isWorkingDay: false,
          allocations: [{ amount: 500, category: { name: 'REVENUE' } }],
        },
      ])

      const res = await GET(request(`${url}?pace=1`))
      const body = await res.json()

      expect(body.state).toBe('OK')
      expect(body.pace.monthToDate).toEqual({
        from: '2026-12-01',
        to: '2026-12-15',
        monthEnd: '2026-12-31',
        budgetAmount: 0,
        monthTarget: null,
        monthAllocated: 0,
        actualGross: 18000,
        salesOk: true,
      })
      expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(3)
    })

    it('fails soft when the month read errors or drifts without flipping today to PARTIAL', async () => {
      mocks.prisma.budgetDay.findFirst.mockResolvedValue(BUDGET_DAY)
      mocks.prisma.budgetDay.findMany.mockResolvedValue(MONTH_BUDGET_DAYS)
      mocks.fetchGroupedSales.mockImplementation(
        (_conn: unknown, query: { groupBy: string }) => {
          if (query.groupBy === 'day') {
            return Promise.reject(new SwiftPosHttpError(503, 'SwiftDOSnet returned 503'))
          }
          return Promise.resolve(query.groupBy === 'hour' ? HOUR_REPORT : REPORT)
        },
      )

      const failed = await GET(request(`${url}?pace=1`))
      const failedBody = await failed.json()

      expect(failed.status).toBe(200)
      expect(failedBody.state).toBe('OK')
      expect(failedBody.partial).toBe(false)
      expect(failedBody.complete).toBe(true)
      expect(failedBody.totals).toEqual(REPORT.totals)
      expect(failedBody.pace.monthToDate).toEqual({
        from: '2026-12-01',
        to: '2026-12-15',
        monthEnd: '2026-12-31',
        budgetAmount: 800,
        monthTarget: null,
        monthAllocated: 1500,
        actualGross: null,
        salesOk: false,
      })

      resetSwiftPosRouteCaches()
      mocks.fetchGroupedSales.mockImplementation(
        (_conn: unknown, query: { groupBy: string }) => {
          if (query.groupBy === 'day') {
            return Promise.resolve({ ...DAY_REPORT, groupBy: 'location', groupByMismatch: true })
          }
          return Promise.resolve(query.groupBy === 'hour' ? HOUR_REPORT : REPORT)
        },
      )

      const drift = await GET(request(`${url}?pace=1`))
      const driftBody = await drift.json()

      expect(drift.status).toBe(200)
      expect(driftBody.state).toBe('OK')
      expect(driftBody.partial).toBe(false)
      expect(driftBody.complete).toBe(true)
      expect(driftBody.totals).toEqual(REPORT.totals)
      expect(driftBody.pace.monthToDate).toMatchObject({
        from: '2026-12-01',
        to: '2026-12-15',
        monthEnd: '2026-12-31',
        budgetAmount: 800,
        monthTarget: null,
        monthAllocated: 1500,
        actualGross: null,
        salesOk: false,
      })
    })

    it('fails soft when the budget period read errors without failing the route', async () => {
      mocks.prisma.budgetDay.findFirst.mockResolvedValue(BUDGET_DAY)
      mocks.prisma.budgetDay.findMany.mockResolvedValue(MONTH_BUDGET_DAYS)
      mocks.prisma.budgetPeriod.findFirst.mockRejectedValue(new Error('period read failed'))

      const res = await GET(request(`${url}?pace=1`))
      const body = await res.json()

      expect(res.status).toBe(200)
      expect(body.state).toBe('OK')
      expect(body.totals).toEqual(REPORT.totals)
      expect(body.pace.budgetAccess).toBe(true)
      expect(body.pace.budget).toBeNull()
      expect(body.pace.monthToDate).toEqual({
        from: '2026-12-01',
        to: '2026-12-15',
        monthEnd: '2026-12-31',
        budgetAmount: null,
        monthTarget: null,
        monthAllocated: null,
        actualGross: null,
        salesOk: false,
      })
      // No month budget → no extra groupBy=day vendor call.
      expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(2)
    })

    it('flags month totals partial when the vendor day totals are incomplete', async () => {
      mocks.prisma.budgetDay.findFirst.mockResolvedValue(BUDGET_DAY)
      mocks.prisma.budgetDay.findMany.mockResolvedValue(MONTH_BUDGET_DAYS)
      mocks.fetchGroupedSales.mockImplementation(
        (_conn: unknown, query: { groupBy: string }) =>
          Promise.resolve(
            query.groupBy === 'hour'
              ? HOUR_REPORT
              : query.groupBy === 'day'
                ? { ...DAY_REPORT, truncated: true, totals: null }
                : REPORT,
          ),
      )

      const res = await GET(request(`${url}?pace=1`))
      const body = await res.json()

      expect(body.state).toBe('OK')
      expect(body.pace.monthToDate).toEqual({
        from: '2026-12-01',
        to: '2026-12-15',
        monthEnd: '2026-12-31',
        budgetAmount: 800,
        monthTarget: null,
        monthAllocated: 1500,
        actualGross: 18000,
        salesOk: true,
        salesPartial: true,
      })
    })

    it('caches the month read separately, refreshes all three on refresh=1 and re-reads on a new day', async () => {
      mocks.prisma.budgetDay.findFirst.mockResolvedValue(BUDGET_DAY)
      mocks.prisma.budgetDay.findMany.mockResolvedValue(MONTH_BUDGET_DAYS)

      const first = await GET(request(`${url}?pace=1`))
      const firstBody = await first.json()
      expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(3)
      expect(firstBody.cached).toBe(false)

      const second = await GET(request(`${url}?pace=1`))
      const secondBody = await second.json()
      expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(3)
      expect(secondBody.cached).toBe(true)
      expect(secondBody.pace.monthToDate).toEqual(firstBody.pace.monthToDate)

      const refreshed = await GET(request(`${url}?pace=1&refresh=1`))
      const refreshedBody = await refreshed.json()
      expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(6)
      expect(refreshedBody.cached).toBe(false)
      expect(refreshedBody.state).toBe('OK')

      await GET(request(`${url}?pace=1`))
      expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(6)

      // Next trading day: the cache key carries the date and from/to range too.
      vi.setSystemTime(new Date('2026-12-16T01:00:00Z'))
      await GET(request(`${url}?pace=1`))
      expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(9)
      expect(mocks.fetchGroupedSales).toHaveBeenCalledWith(expect.any(Object), {
        groupBy: 'day',
        from: '2026-12-01',
        to: '2026-12-16',
      })
      expect(mocks.prisma.budgetDay.findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            date: {
              gte: new Date('2026-12-01T00:00:00.000Z'),
              lte: new Date('2026-12-31T00:00:00.000Z'),
            },
          }),
        }),
      )
    })

    it('uses the prior month range and budget before 06:00 on the 1st trading day', async () => {
      // 05:30 on 1 Jan 2027 local (NZDT) → still the 2026-12-31 trading day.
      vi.setSystemTime(new Date('2026-12-31T16:30:00Z'))
      mocks.prisma.budgetDay.findFirst.mockResolvedValue(BUDGET_DAY)
      mocks.prisma.budgetDay.findMany.mockResolvedValue([
        {
          id: 'bd-dec',
          date: new Date('2026-12-01T00:00:00.000Z'),
          isWorkingDay: true,
          allocations: [{ amount: 650, category: { name: 'REVENUE' } }],
        },
      ])

      const res = await GET(request(`${url}?pace=1`))
      const body = await res.json()

      expect(res.status).toBe(200)
      expect(body.state).toBe('OK')
      expect(body.date).toBe('2026-12-31')
      expect(body.pace.monthToDate.from).toBe('2026-12-01')
      expect(body.pace.monthToDate.to).toBe('2026-12-31')
      expect(body.pace.monthToDate.monthEnd).toBe('2026-12-31')
      expect(body.pace.monthToDate.budgetAmount).toBe(650)
      expect(body.pace.monthToDate.monthAllocated).toBe(650)
      expect(mocks.prisma.budgetDay.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            date: {
              gte: new Date('2026-12-01T00:00:00.000Z'),
              lte: new Date('2026-12-31T00:00:00.000Z'),
            },
          }),
        }),
      )
      expect(mocks.fetchGroupedSales).toHaveBeenCalledWith(expect.any(Object), {
        groupBy: 'day',
        from: '2026-12-01',
        to: '2026-12-31',
      })
    })
  })
})

describe('GET /api/admin/swiftpos/sales/summary — shared SwiftPOS source (#423)', () => {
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
    swiftPosTradingDayStart: '07:00',
    swiftPosSalesPullTime: '07:15',
    swiftPosSalesRefreshMinutes: 10,
    swiftPosDocketRefreshSeconds: 15,
  }
  const sharedVenue = (overrides: Record<string, unknown> = {}) =>
    venue('A', {
      swiftPosBaseUrl: null,
      sharingEnabled: true,
      sharingScopes: { swiftpos: true },
      sharedSwiftPosVenueId: 'SRC',
      sharedSwiftPosVenue: SOURCE,
      ...overrides,
    })

  it('reads through the source connection, uses the shared config and reports sharedFrom (#626)', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(sharedVenue())
    mocks.fetchGroupedSales.mockResolvedValue(REPORT)
    mocks.prisma.budgetDay.findFirst.mockResolvedValue(null)
    mocks.canAccessAtVenue.mockResolvedValue(true)

    const res = await GET(request('/api/admin/swiftpos/sales/summary'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.sharedFrom).toBe('SOURCE VENUE')
    expect(body.tradingDay.start).toBe('07:00')
    expect(body.refreshMinutes).toBe(10)
    expect(mocks.fetchGroupedSales).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-source:5080' }),
      expect.objectContaining({ groupBy: 'location' }),
    )
  })

  it('uses the consumer venue master-group map, never the shared source map (#552)', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(
      sharedVenue({
        swiftPosMasterGroupLocationMap: { '2': ['10'] },
        sharedSwiftPosVenue: { ...SOURCE, swiftPosMasterGroupLocationMap: { '1': ['99'] } },
      }),
    )
    mocks.fetchGroupedSales.mockResolvedValue({ ...REPORT, attribution: 'mastergroup' })

    const res = await GET(request('/api/admin/swiftpos/sales/summary'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(mocks.fetchGroupedSales).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-source:5080' }),
      expect.objectContaining({ groupBy: 'location', attribute: '10:2' }),
    )
    expect(body.masterGroupAttribution).toEqual({ configured: true, applied: true, reason: null })
  })

  it('fails closed with 409 when the shared source has not enabled SWIFTPOS', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(
      sharedVenue({ sharedSwiftPosVenue: { ...SOURCE, sharingScopes: null } }),
    )
    const res = await GET(request('/api/admin/swiftpos/sales/summary'))
    expect(res.status).toBe(409)
    expect(mocks.fetchGroupedSales).not.toHaveBeenCalled()
  })
})

describe('GET /api/admin/swiftpos/sales/summary location filter (#443)', () => {
  const url = '/api/admin/swiftpos/sales/summary'
  const LOC1_TOTALS = { gross: 1000, net: 869.57, gst: 130.43, receipts: 40, qty: 80, avg: 25 }
  const LOC2_TOTALS = { gross: 400, net: 347.83, gst: 52.17, receipts: 10, qty: 20, avg: 40 }

  it('rejects an invalid or over-cap location with 422 before any venue or vendor read', async () => {
    for (const query of ['?location=abc', '?location=0', '?location=32768']) {
      const res = await GET(request(`${url}${query}`))
      expect(res.status).toBe(422)
      const body = await res.json()
      expect(body.error).toMatch(/INVALID LOCATION/)
    }
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
    expect(mocks.fetchGroupedSales).not.toHaveBeenCalled()
  })

  it('fans out one vendor call per selected location, merges rows/totals and caches per location', async () => {
    mocks.fetchGroupedSales.mockImplementation((_connection: unknown, query: { location?: number }) =>
      Promise.resolve(
        query.location === 1
          ? { ...REPORT, rows: [ROWS[0]], totals: LOC1_TOTALS }
          : { ...REPORT, rows: [ROWS[1]], totals: LOC2_TOTALS },
      ),
    )
    const res = await GET(request(`${url}?location=2&location=1`))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.appliedLocations).toEqual([1, 2])
    expect(body.rows).toEqual([ROWS[0], ROWS[1]])
    expect(body.totals).toEqual({
      gross: 1400,
      net: 1217.4,
      gst: 182.6,
      receipts: 50,
      qty: 100,
      avg: 28,
    })
    expect(body.complete).toBe(true)
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(2)
    expect(mocks.fetchGroupedSales.mock.calls.map((call) => call[1])).toEqual([
      expect.objectContaining({ groupBy: 'location', location: 1 }),
      expect.objectContaining({ groupBy: 'location', location: 2 }),
    ])

    // Same selection from cache; a subset reuses the per-location cache entry.
    const again = await GET(request(`${url}?location=1&location=2`))
    expect((await again.json()).cached).toBe(true)
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(2)
    const subset = await GET(request(`${url}?location=2`))
    const subsetBody = await subset.json()
    expect(subsetBody.rows).toEqual([ROWS[1]])
    expect(subsetBody.totals.gross).toBe(400)
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(2)
  })

  it('limits locationOptions to the venue configured locations (empty = all lookups)', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValueOnce(
      venue('A', { swiftPosLastCheck: LOOKUP_CHECK, swiftPosLocationIds: ['2'] }),
    )
    let body = await (await GET(request(url))).json()
    expect(body.locationOptions).toEqual([{ id: '2', name: 'UPSTAIRS' }])

    resetSwiftPosRouteCaches()
    mocks.prisma.venue.findUnique.mockResolvedValueOnce(
      venue('A', { swiftPosLastCheck: LOOKUP_CHECK, swiftPosLocationIds: [] }),
    )
    body = await (await GET(request(url))).json()
    expect(body.locationOptions).toEqual(LOOKUP_CHECK.options.locations)
  })

  it('restricts unfiltered location rows and totals to the venue configured locations', async () => {
    const outsideRow = {
      key: '3',
      label: 'OUTSIDE',
      gross: 900,
      net: 782.61,
      gst: 117.39,
      receipts: 9,
      qty: 18,
      avg: 100,
    }
    const vendorReport = {
      ...REPORT,
      rows: [...ROWS, outsideRow],
      totals: {
        gross: 2300,
        net: 2000,
        gst: 300,
        receipts: 59,
        qty: 118,
        avg: 38.98,
      },
    }
    mocks.prisma.venue.findUnique.mockResolvedValueOnce(
      venue('A', { swiftPosLastCheck: LOOKUP_CHECK, swiftPosLocationIds: ['1'] }),
    )
    mocks.fetchGroupedSales.mockResolvedValueOnce(vendorReport)
    let body = await (await GET(request(url))).json()
    expect(body.state).toBe('OK')
    expect(body.locationOptions).toEqual([{ id: '1', name: 'MAIN BAR' }])
    expect(body.rows).toEqual([ROWS[0]])
    expect(body.rows.some((row: { key: string }) => row.key === '3')).toBe(false)
    expect(body.totals).toEqual({
      gross: 1000,
      net: 869.57,
      gst: 130.43,
      receipts: 40,
      qty: 80,
      avg: 25,
    })
    expect(body.complete).toBe(true)
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(1)

    // Empty configuration keeps the vendor rows and totals untouched.
    resetSwiftPosRouteCaches()
    mocks.prisma.venue.findUnique.mockResolvedValueOnce(
      venue('A', { swiftPosLastCheck: LOOKUP_CHECK, swiftPosLocationIds: [] }),
    )
    mocks.fetchGroupedSales.mockResolvedValueOnce(vendorReport)
    body = await (await GET(request(url))).json()
    expect(body.rows).toEqual([...ROWS, outsideRow])
    expect(body.totals).toEqual(vendorReport.totals)
  })

  it('caps multi-location fan-out at 4 concurrent vendor calls', async () => {
    let inFlight = 0
    let maxInFlight = 0
    mocks.fetchGroupedSales.mockImplementation(
      async (_connection: unknown, query: { location?: number }) => {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await Promise.resolve()
        inFlight -= 1
        const location = query.location ?? 1
        return {
          ...REPORT,
          rows: [
            {
              key: String(location),
              label: `LOC ${location}`,
              gross: location * 10,
              net: location * 8,
              gst: location * 2,
              receipts: 1,
              qty: 1,
              avg: location * 10,
            },
          ],
          totals: {
            gross: location * 10,
            net: location * 8,
            gst: location * 2,
            receipts: 1,
            qty: 1,
            avg: location * 10,
          },
        }
      },
    )
    const query = Array.from({ length: 6 }, (_, i) => `location=${i + 1}`).join('&')
    const res = await GET(request(`${url}?${query}`))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(6)
    expect(maxInFlight).toBeLessThanOrEqual(4)
    expect(maxInFlight).toBeGreaterThan(1)
    expect(body.appliedLocations).toEqual([1, 2, 3, 4, 5, 6])
    expect(body.rows).toHaveLength(6)
    expect(body.totals.gross).toBe(210)
  })

  it('marks one failed location call partial instead of returning a complete total', async () => {
    mocks.fetchGroupedSales.mockImplementation((_connection: unknown, query: { location?: number }) => {
      if (query.location === 2) return Promise.reject(new Error('connection refused'))
      return Promise.resolve({ ...REPORT, rows: [ROWS[0]], totals: LOC1_TOTALS })
    })
    const res = await GET(request(`${url}?location=1&location=2`))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.rows).toEqual([ROWS[0]])
    expect(body.totals.gross).toBe(1000)
    expect(body.partial).toBe(true)
    expect(body.complete).toBe(false)
    expect(body.appliedLocations).toEqual([1, 2])
  })

  it('scopes pace hourly sales per location while the budget stays venue-wide', async () => {
    mocks.prisma.budgetDay.findFirst.mockResolvedValue(BUDGET_DAY)
    mocks.prisma.budgetDay.findMany.mockResolvedValue([])
    mocks.fetchGroupedSales.mockImplementation(
      (_connection: unknown, query: { groupBy: string; location?: number }) =>
        Promise.resolve(
          query.groupBy === 'hour'
            ? HOUR_REPORT
            : query.location === 1
              ? { ...REPORT, rows: [ROWS[0]], totals: LOC1_TOTALS }
              : { ...REPORT, rows: [ROWS[1]], totals: LOC2_TOTALS },
        ),
    )
    const res = await GET(request(`${url}?pace=1&location=1&location=2`))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.appliedLocations).toEqual([1, 2])
    expect(body.totals.gross).toBe(1400)
    expect(body.pace.hourOk).toBe(true)
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(4)
    expect(
      mocks.fetchGroupedSales.mock.calls.filter((call) => call[1].groupBy === 'hour'),
    ).toHaveLength(2)
    expect(
      mocks.fetchGroupedSales.mock.calls.filter((call) => call[1].groupBy === 'location'),
    ).toHaveLength(2)
    // Budget lookup stays venue-wide (venueId only, no location).
    expect(mocks.prisma.budgetDay.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ period: { venueId: 'A', deletedAt: null } }),
      }),
    )
    expect(body.pace.budget).toEqual({ date: '2026-12-15', amount: 1000 })
  })
})

describe('GET /api/admin/swiftpos/sales/summary?pace=1 service opening hours (#495)', () => {
  const url = '/api/admin/swiftpos/sales/summary'

  function serviceRow(overrides: Record<string, unknown> = {}) {
    return {
      id: 'svc-1',
      venueId: 'A',
      name: 'LUNCH',
      sortOrder: 0,
      slots: [{ dayOfWeek: 2, startTime: '11:30', endTime: '14:30' }],
      exceptions: [],
      ...overrides,
    }
  }

  const TWO_WINDOWS = [
    serviceRow(),
    serviceRow({
      id: 'svc-2',
      name: 'DINNER',
      sortOrder: 1,
      slots: [{ dayOfWeek: 2, startTime: '17:00', endTime: '21:00' }],
    }),
  ]

  beforeEach(() => {
    mocks.fetchGroupedSales.mockImplementation(
      (_conn: unknown, query: { groupBy: string }) =>
        Promise.resolve(query.groupBy === 'hour' ? HOUR_REPORT : REPORT),
    )
    mocks.prisma.budgetDay.findFirst.mockResolvedValue(BUDGET_DAY)
  })

  it('paces from the union of active service windows and keeps vendor reads date-only', async () => {
    mocks.prisma.service.findMany.mockResolvedValue(TWO_WINDOWS)

    const res = await GET(request(`${url}?pace=1`))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    // 14:00 local: 150 of 420 open minutes elapsed.
    expect(body.pace.elapsedFraction).toBeCloseTo(150 / 420, 10)
    expect(body.pace.tradingDayStart).toBe('11:30')
    expect(body.pace.openHours).toEqual({
      mode: 'SERVICES',
      configured: true,
      closed: false,
      windows: [
        { startMins: 690, endMins: 870, names: ['LUNCH'] },
        { startMins: 1020, endMins: 1260, names: ['DINNER'] },
      ],
      totalMinutes: 420,
      elapsedOpenMinutes: 150,
      firstOpen: '11:30',
      lastClose: '21:00',
      caption: '11:30–14:30, 17:00–21:00',
    })
    expect(body.tradingDay).toEqual({
      date: '2026-12-15',
      start: '11:30',
      label: 'TRADING DAY 2026-12-15 · SERVICES 11:30–14:30, 17:00–21:00 · DAY BOUNDARY 06:00',
    })
    expect(mocks.prisma.service.findMany).toHaveBeenCalledWith({
      where: { venueId: 'A', isActive: true, deletedAt: null },
      include: { slots: true, exceptions: true },
      orderBy: { sortOrder: 'asc' },
    })
    // Owner decision: vendor `from`/`to` stay date-only (no datetime switch).
    expect(mocks.fetchGroupedSales).toHaveBeenCalledWith(expect.any(Object), {
      groupBy: 'location',
      from: '2026-12-15',
      to: '2026-12-15',
    })
    expect(mocks.fetchGroupedSales).toHaveBeenCalledWith(expect.any(Object), {
      groupBy: 'hour',
      from: '2026-12-15',
      to: '2026-12-15',
    })
  })

  it('omits the DAY BOUNDARY suffix when the first open equals the boundary', async () => {
    mocks.prisma.service.findMany.mockResolvedValue([
      serviceRow({ slots: [{ dayOfWeek: 2, startTime: '06:00', endTime: '21:00' }] }),
    ])

    const body = await (await GET(request(`${url}?pace=1`))).json()

    expect(body.pace.openHours.caption).toBe('06:00–21:00')
    expect(body.tradingDay).toEqual({
      date: '2026-12-15',
      start: '06:00',
      label: 'TRADING DAY 2026-12-15 · SERVICES 06:00–21:00',
    })
  })

  it('reports CLOSED with zero elapsed when services are configured but today has no windows', async () => {
    mocks.prisma.service.findMany.mockResolvedValue([
      serviceRow({
        exceptions: [
          {
            date: new Date('2026-12-15T00:00:00.000Z'),
            closed: true,
            startTime: null,
            endTime: null,
          },
        ],
      }),
    ])

    const res = await GET(request(`${url}?pace=1`))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.pace.elapsedFraction).toBe(0)
    expect(body.pace.tradingDayStart).toBe('06:00')
    expect(body.pace.openHours).toEqual({
      mode: 'CLOSED',
      configured: true,
      closed: true,
      windows: [],
      totalMinutes: 0,
      elapsedOpenMinutes: 0,
      firstOpen: null,
      lastClose: null,
      caption: '',
    })
    expect(body.tradingDay).toEqual({
      date: '2026-12-15',
      start: '06:00',
      label: 'TRADING DAY 2026-12-15 · NO SERVICE HOURS TODAY',
    })
    // Budget achievement data still available on a closed day.
    expect(body.pace.budgetAccess).toBe(true)
    expect(body.pace.budget).toEqual({ date: '2026-12-15', amount: 1000 })
  })

  it('falls back to the legacy 06:00 24-hour pace when no services are configured', async () => {
    mocks.prisma.service.findMany.mockResolvedValue([])

    const body = await (await GET(request(`${url}?pace=1`))).json()

    expect(body.pace.elapsedFraction).toBeCloseTo(1 / 3, 10)
    expect(body.pace.tradingDayStart).toBe('06:00')
    expect(body.pace.openHours).toEqual({
      mode: 'FALLBACK',
      configured: false,
      closed: false,
      windows: [],
      totalMinutes: 0,
      elapsedOpenMinutes: 0,
      firstOpen: null,
      lastClose: null,
      caption: '',
    })
    expect(body.tradingDay).toEqual({
      date: '2026-12-15',
      start: '06:00',
      label: 'TRADING DAY 2026-12-15 · 06:00–06:00',
    })
  })

  it('falls back when only slot-less services exist', async () => {
    mocks.prisma.service.findMany.mockResolvedValue([serviceRow({ slots: [], exceptions: [] })])

    const body = await (await GET(request(`${url}?pace=1`))).json()

    expect(body.pace.openHours.mode).toBe('FALLBACK')
    expect(body.pace.elapsedFraction).toBeCloseTo(1 / 3, 10)
  })

  it('fails soft to FALLBACK when the services read throws', async () => {
    mocks.prisma.service.findMany.mockRejectedValue(new Error('db down'))

    const res = await GET(request(`${url}?pace=1`))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.pace.openHours.mode).toBe('FALLBACK')
    expect(body.pace.openHours.configured).toBe(false)
    expect(body.pace.elapsedFraction).toBeCloseTo(1 / 3, 10)
    expect(body.totals).toEqual(REPORT.totals)
  })

  it('is 0 before opening and 1 after the last close', async () => {
    mocks.prisma.service.findMany.mockResolvedValue(TWO_WINDOWS)

    // 10:00 local on 15 Dec (still trading day 2026-12-15) → before the 11:30 open.
    vi.setSystemTime(new Date('2026-12-14T21:00:00Z'))
    const before = await (await GET(request(`${url}?pace=1`))).json()
    expect(before.date).toBe('2026-12-15')
    expect(before.pace.elapsedFraction).toBe(0)
    expect(before.pace.openHours.elapsedOpenMinutes).toBe(0)

    // 22:00 local on 15 Dec → after the 21:00 close.
    resetSwiftPosRouteCaches()
    vi.setSystemTime(new Date('2026-12-15T09:00:00Z'))
    const after = await (await GET(request(`${url}?pace=1`))).json()
    expect(after.date).toBe('2026-12-15')
    expect(after.pace.elapsedFraction).toBe(1)
    expect(after.pace.openHours.elapsedOpenMinutes).toBe(420)
  })

  it('treats the pre-boundary early morning of the next calendar day as after close', async () => {
    mocks.prisma.service.findMany.mockResolvedValue(TWO_WINDOWS)
    // 01:00 local on 16 Dec (NZDT) is still the 2026-12-15 trading day.
    vi.setSystemTime(new Date('2026-12-15T12:00:00Z'))

    const body = await (await GET(request(`${url}?pace=1`))).json()

    expect(body.date).toBe('2026-12-15')
    expect(body.pace.elapsedFraction).toBe(1)
    expect(body.pace.openHours.mode).toBe('SERVICES')
  })

  it('reflects a service-hours edit on the next request even while vendor reads stay cached', async () => {
    mocks.prisma.service.findMany.mockResolvedValue([serviceRow()])
    const first = await (await GET(request(`${url}?pace=1`))).json()
    expect(first.cached).toBe(false)
    expect(first.pace.openHours.caption).toBe('11:30–14:30')
    const vendorCalls = mocks.fetchGroupedSales.mock.calls.length

    mocks.prisma.service.findMany.mockResolvedValue([
      serviceRow({ slots: [{ dayOfWeek: 2, startTime: '12:00', endTime: '14:30' }] }),
    ])
    const second = await (await GET(request(`${url}?pace=1`))).json()

    // Vendor responses come from the ~60 s cache, but framing/pace are recomputed.
    expect(mocks.fetchGroupedSales.mock.calls.length).toBe(vendorCalls)
    expect(second.cached).toBe(true)
    expect(second.pace.openHours.caption).toBe('12:00–14:30')
    expect(second.pace.elapsedFraction).toBeCloseTo(120 / 150, 10)
    expect(second.tradingDay.label).toBe(
      'TRADING DAY 2026-12-15 · SERVICES 12:00–14:30 · DAY BOUNDARY 06:00',
    )
  })

  it('does not read services on a plain summary request', async () => {
    await GET(request(url))
    expect(mocks.prisma.service.findMany).not.toHaveBeenCalled()
  })
})

describe('GET /api/admin/swiftpos/sales/summary ALL VENUES (#494)', () => {
  const url = '/api/admin/swiftpos/sales/summary'
  const ALL = { 'admin-active-venue': 'all' }

  it('returns one row per accessible venue and a combined total over OK venues', async () => {
    const res = await GET(request(url, ALL))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(body.state).toBe('ALL_VENUES')
    expect(body.generatedAt).toBe('2026-12-15T01:00:00.000Z')
    expect(body.refreshMinutes).toBe(5)
    expect(body.appliedLocations).toEqual([])
    expect(body.venues).toHaveLength(2)
    expect(
      body.venues.map((row: { state: string; venueId: string; venueName: string; sharedFrom: string | null }) => [
        row.state,
        row.venueId,
        row.venueName,
        row.sharedFrom,
      ]),
    ).toEqual([
      ['OK', 'A', 'VENUE A', null],
      ['OK', 'B', 'VENUE B', null],
    ])
    expect(body.totals).toEqual({
      gross: 2800,
      net: 2434.8,
      gst: 365.2,
      receipts: 100,
      qty: 200,
      avg: 28,
    })
    expect(body.partial).toBe(false)
    expect(body.complete).toBe(true)
    expect(body.truncated).toBe(false)
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(2)
    expect(mocks.fetchGroupedSales).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-a:5080' }),
      { groupBy: 'location', from: '2026-12-15', to: '2026-12-15' },
    )
    expect(mocks.fetchGroupedSales).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-b:5080' }),
      { groupBy: 'location', from: '2026-12-15', to: '2026-12-15' },
    )
  })

  it('isolates one venue vendor failure into an ERROR row — HTTP 200, partial total over OK venues', async () => {
    mocks.fetchGroupedSales.mockImplementation((connection: { baseUrl?: string }) => {
      if (connection.baseUrl?.includes('swift-b')) {
        return Promise.reject(new Error('connection refused'))
      }
      return Promise.resolve(REPORT)
    })

    const res = await GET(request(url, ALL))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('ALL_VENUES')
    expect(body.venues[0]).toMatchObject({ state: 'OK', venueId: 'A' })
    expect(body.venues[1]).toMatchObject({ state: 'ERROR', venueId: 'B' })
    expect(body.venues[1].error).toContain('connection refused')
    expect(body.partial).toBe(true)
    expect(body.complete).toBe(false)
    expect(body.totals).toEqual(REPORT.totals)
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(2)
  })

  it('maps AUTH_FAILED at one venue to that row only while the other venue stays OK', async () => {
    mocks.fetchGroupedSales.mockImplementation((connection: { baseUrl?: string }) => {
      if (connection.baseUrl?.includes('swift-b')) {
        return Promise.reject(
          new SwiftPosHttpError(401, 'SwiftDOSnet returned 401 Unauthorized', 'AUTH_INVALID'),
        )
      }
      return Promise.resolve(REPORT)
    })

    const res = await GET(request(url, ALL))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('ALL_VENUES')
    expect(body.venues[0]).toMatchObject({ state: 'OK', venueId: 'A' })
    expect(body.venues[1]).toMatchObject({
      state: 'AUTH_FAILED',
      venueId: 'B',
      error: 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN',
      vendorCode: 'AUTH_INVALID',
    })
    expect(body.partial).toBe(true)
    expect(body.totals).toEqual(REPORT.totals)
  })

  it('does not call the vendor for a NOT_CONFIGURED venue', async () => {
    mocks.prisma.venue.findMany.mockResolvedValueOnce([
      venue('A', { swiftPosLastCheck: LOOKUP_CHECK }),
      venue('B', { swiftPosBaseUrl: null, swiftPosLastCheck: LOOKUP_CHECK }),
    ])
    const res = await GET(request(url, ALL))
    const body = await res.json()
    expect(body.venues[0]).toMatchObject({ state: 'OK', venueId: 'A' })
    expect(body.venues[1]).toMatchObject({
      state: 'NOT_CONFIGURED',
      venueId: 'B',
    })
    expect(body.venues[1].error).toContain('SWIFT POS NOT CONNECTED')
    expect(body.partial).toBe(true)
    expect(body.totals).toEqual(REPORT.totals)
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(1)
    expect(mocks.resolveSwiftPosIdentity).toHaveBeenCalledTimes(1)
  })

  it('returns a named NO_ACCESS row and skips the vendor for a venue without the grant', async () => {
    mocks.canAccessAtVenue.mockImplementation((_session: unknown, venueId: string, key: string) =>
      Promise.resolve(key === 'ops.inventory.view' ? venueId === 'A' : true),
    )
    const res = await GET(request(url, ALL))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('ALL_VENUES')
    expect(body.venues[0]).toMatchObject({ state: 'OK', venueId: 'A' })
    expect(body.venues[1]).toMatchObject({
      state: 'NO_ACCESS',
      venueId: 'B',
      error: 'NO ACCESS',
    })
    expect(body.partial).toBe(true)
    expect(body.totals).toEqual(REPORT.totals)
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(1)
    expect(mocks.resolveSwiftPosIdentity).toHaveBeenCalledTimes(1)
  })

  it('labels and excludes a shared-SwiftPOS receiver row from the combined total', async () => {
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
    mocks.prisma.venue.findMany.mockResolvedValueOnce([
      venue('A', {
        sharingEnabled: true,
        sharingScopes: { swiftpos: true },
        sharedSwiftPosVenueId: null,
        sharedSwiftPosVenue: null,
        swiftPosLastCheck: LOOKUP_CHECK,
      }),
      venue('B', {
        swiftPosBaseUrl: null,
        sharingEnabled: true,
        sharingScopes: { swiftpos: true },
        sharedSwiftPosVenueId: 'A',
        sharedSwiftPosVenue: ORIGIN,
        swiftPosLastCheck: LOOKUP_CHECK,
      }),
    ])

    const res = await GET(request(url, ALL))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('ALL_VENUES')
    expect(body.venues[0]).toMatchObject({ state: 'OK', venueId: 'A', sharedFrom: null })
    expect(body.venues[1]).toMatchObject({
      state: 'OK',
      venueId: 'B',
      sharedFrom: 'VENUE A',
    })
    // Both venues read the shared source connection, but the receiver's numbers
    // are not added on top of the source's.
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(2)
    expect(body.totals).toEqual(REPORT.totals)
    expect(body.partial).toBe(false)
    expect(body.complete).toBe(true)
  })

  it('applies the location filter per venue', async () => {
    const LOC1 = { gross: 1000, net: 869.57, gst: 130.43, receipts: 40, qty: 80, avg: 25 }
    const LOC2 = { gross: 400, net: 347.83, gst: 52.17, receipts: 10, qty: 20, avg: 40 }
    mocks.fetchGroupedSales.mockImplementation(
      (_conn: unknown, query: { location?: number }) =>
        Promise.resolve(
          query.location === 1
            ? { ...REPORT, rows: [ROWS[0]], totals: LOC1 }
            : { ...REPORT, rows: [ROWS[1]], totals: LOC2 },
        ),
    )
    const res = await GET(request(`${url}?location=2&location=1`, ALL))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('ALL_VENUES')
    expect(body.appliedLocations).toEqual([1, 2])
    expect(body.venues[0].appliedLocations).toEqual([1, 2])
    expect(body.venues[1].appliedLocations).toEqual([1, 2])
    expect(body.venues[0].rows).toEqual([ROWS[0], ROWS[1]])
    expect(body.venues[0].totals.gross).toBe(1400)
    expect(body.totals.gross).toBe(2800)
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(4)
  })

  it('loops pace budget/hourly work per venue and keeps per-venue budgets/MTD', async () => {
    mocks.fetchGroupedSales.mockImplementation(
      (_conn: unknown, query: { groupBy: string }) =>
        Promise.resolve(query.groupBy === 'hour' ? HOUR_REPORT : REPORT),
    )
    mocks.prisma.budgetDay.findFirst.mockImplementation(
      ({ where }: { where: { period: { venueId: string } } }) =>
        Promise.resolve(where.period.venueId === 'A' ? BUDGET_DAY : null),
    )
    mocks.prisma.budgetDay.findMany.mockResolvedValue([])

    const res = await GET(request(`${url}?pace=1`, ALL))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('ALL_VENUES')
    expect(body.venues).toHaveLength(2)
    expect(body.venues[0]).toMatchObject({
      state: 'OK',
      venueId: 'A',
      totals: REPORT.totals,
    })
    expect(body.venues[0].pace).toMatchObject({
      budgetAccess: true,
      budget: { date: '2026-12-15', amount: 1000 },
      hourOk: true,
      locationPartial: false,
    })
    expect(body.venues[1]).toMatchObject({ state: 'OK', venueId: 'B' })
    expect(body.venues[1].pace).toMatchObject({
      budgetAccess: true,
      budget: null,
      hourOk: true,
    })
    expect(body.venues[1].pace.monthToDate).toEqual({
      from: '2026-12-01',
      to: '2026-12-15',
      monthEnd: '2026-12-31',
      budgetAmount: null,
      monthTarget: null,
      monthAllocated: null,
      actualGross: null,
      salesOk: false,
    })
    expect(body.totals).toEqual({
      gross: 2800,
      net: 2434.8,
      gst: 365.2,
      receipts: 100,
      qty: 200,
      avg: 28,
    })
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(4)
    expect(mocks.prisma.budgetDay.findFirst).toHaveBeenCalledTimes(2)
    expect(mocks.prisma.budgetPeriod.findFirst).toHaveBeenCalledTimes(2)
  })
})

describe('GET /api/admin/swiftpos/sales/summary configured scope + master-group attribution (#552)', () => {
  const url = '/api/admin/swiftpos/sales/summary'
  const LOC1_TOTALS = { gross: 1000, net: 869.57, gst: 130.43, receipts: 40, qty: 80, avg: 25 }
  const LIVE_MAP = { '1': ['1', '2', '3', '4', '5', '8'], '2': ['6'] }
  const LIVE_ATTRIBUTE = '1:1,2:1,3:1,4:1,5:1,8:1,6:2'

  function configuredVenue(overrides: Record<string, unknown> = {}) {
    return venue('A', {
      swiftPosLastCheck: LOOKUP_CHECK,
      swiftPosLocationIds: ['1'],
      swiftPosMasterGroupLocationMap: LIVE_MAP,
      ...overrides,
    })
  }

  it('auto-scopes pace hourly + month-to-date day reads to configured locations when no location= filter is given', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(
      configuredVenue({ swiftPosMasterGroupLocationMap: null }),
    )
    mocks.prisma.budgetDay.findFirst.mockResolvedValue(BUDGET_DAY)
    mocks.prisma.budgetDay.findMany.mockResolvedValue(MONTH_BUDGET_DAYS)
    mocks.fetchGroupedSales.mockImplementation(
      (_conn: unknown, query: { groupBy: string; location?: number }) => {
        if (query.groupBy === 'hour') {
          return Promise.resolve({
            ...HOUR_REPORT,
            rows: [HOUR_ROWS[0]],
            totals: { gross: 600, net: 521.74, gst: 78.26, receipts: 20, qty: 40, avg: 30 },
          })
        }
        if (query.groupBy === 'day') return Promise.resolve(DAY_REPORT)
        return Promise.resolve(REPORT)
      },
    )

    const res = await GET(request(`${url}?pace=1`))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.locationScope).toEqual({ source: 'CONFIGURED', locations: [1] })
    expect(body.masterGroupAttribution).toEqual({
      configured: false,
      applied: false,
      reason: null,
    })
    // Location rows/totals keep the single unfiltered read + configured post-filter.
    expect(body.rows).toEqual([ROWS[0]])
    expect(body.totals).toEqual(LOC1_TOTALS)
    // Hourly + month-to-date day fan out per configured location (location 1 only).
    expect(body.pace.hourly).toEqual([HOUR_ROWS[0]])
    expect(body.pace.monthToDate).toEqual({
      from: '2026-12-01',
      to: '2026-12-15',
      monthEnd: '2026-12-31',
      budgetAmount: 800,
      monthTarget: null,
      monthAllocated: 1500,
      actualGross: 18000,
      salesOk: true,
    })
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(3)
    expect(mocks.fetchGroupedSales).toHaveBeenCalledWith(expect.any(Object), {
      groupBy: 'location',
      from: '2026-12-15',
      to: '2026-12-15',
    })
    expect(mocks.fetchGroupedSales).toHaveBeenCalledWith(expect.any(Object), {
      groupBy: 'hour',
      from: '2026-12-15',
      to: '2026-12-15',
      location: 1,
    })
    expect(mocks.fetchGroupedSales).toHaveBeenCalledWith(expect.any(Object), {
      groupBy: 'day',
      from: '2026-12-01',
      to: '2026-12-15',
      location: 1,
    })
    // Budget lookup stays venue-wide.
    expect(mocks.prisma.budgetDay.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ period: { venueId: 'A', deletedAt: null } }),
      }),
    )
  })

  it('propagates a failed configured-location call on the month-to-date day read as salesPartial without flipping today', async () => {
    const LOOKUP_THREE = {
      options: {
        locations: [
          { id: '1', name: 'MAIN BAR' },
          { id: '2', name: 'UPSTAIRS' },
          { id: '3', name: 'OUTSIDE' },
        ],
        terminals: [],
      },
    }
    mocks.prisma.venue.findUnique.mockResolvedValue(
      configuredVenue({
        swiftPosLastCheck: LOOKUP_THREE,
        swiftPosLocationIds: ['1', '2'],
        swiftPosMasterGroupLocationMap: null,
      }),
    )
    mocks.prisma.budgetDay.findFirst.mockResolvedValue(BUDGET_DAY)
    mocks.prisma.budgetDay.findMany.mockResolvedValue(MONTH_BUDGET_DAYS)
    mocks.fetchGroupedSales.mockImplementation(
      (_conn: unknown, query: { groupBy: string; location?: number }) => {
        if (query.groupBy === 'day') {
          if (query.location === 2) {
            return Promise.reject(new SwiftPosHttpError(503, 'SwiftDOSnet returned 503'))
          }
          return Promise.resolve(DAY_REPORT)
        }
        if (query.groupBy === 'hour') return Promise.resolve(HOUR_REPORT)
        return Promise.resolve(REPORT)
      },
    )

    const res = await GET(request(`${url}?pace=1`))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.partial).toBe(false)
    expect(body.complete).toBe(true)
    expect(body.pace.monthToDate).toMatchObject({
      from: '2026-12-01',
      to: '2026-12-15',
      budgetAmount: 800,
      actualGross: 18000,
      salesOk: true,
      salesPartial: true,
    })
    expect(mocks.fetchGroupedSales).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ groupBy: 'day', location: 1 }),
    )
    expect(mocks.fetchGroupedSales).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ groupBy: 'day', location: 2 }),
    )
  })

  it('sends the serialised consumer map to every read, applies the echo and reports applied metadata', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(configuredVenue())
    mocks.prisma.budgetDay.findFirst.mockResolvedValue(BUDGET_DAY)
    mocks.prisma.budgetDay.findMany.mockResolvedValue(MONTH_BUDGET_DAYS)
    mocks.fetchGroupedSales.mockImplementation(
      (
        _conn: unknown,
        query: { groupBy: string; location?: number; attribute?: string },
      ) => {
        if (query.attribute !== LIVE_ATTRIBUTE) return Promise.resolve(REPORT)
        if (query.groupBy === 'hour') {
          return Promise.resolve({ ...HOUR_REPORT, attribution: 'mastergroup' })
        }
        if (query.groupBy === 'day') {
          return Promise.resolve({ ...DAY_REPORT, attribution: 'mastergroup' })
        }
        return Promise.resolve({
          ...REPORT,
          rows: [ROWS[0]],
          totals: LOC1_TOTALS,
          attribution: 'mastergroup',
        })
      },
    )

    const res = await GET(request(`${url}?pace=1`))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(3)
    for (const call of mocks.fetchGroupedSales.mock.calls) {
      expect(call[1]).toMatchObject({ attribute: LIVE_ATTRIBUTE })
    }
    expect(mocks.fetchGroupedSales).toHaveBeenCalledWith(expect.any(Object), {
      groupBy: 'location',
      from: '2026-12-15',
      to: '2026-12-15',
      attribute: LIVE_ATTRIBUTE,
    })
    expect(mocks.fetchGroupedSales).toHaveBeenCalledWith(expect.any(Object), {
      groupBy: 'hour',
      from: '2026-12-15',
      to: '2026-12-15',
      location: 1,
      attribute: LIVE_ATTRIBUTE,
    })
    expect(mocks.fetchGroupedSales).toHaveBeenCalledWith(expect.any(Object), {
      groupBy: 'day',
      from: '2026-12-01',
      to: '2026-12-15',
      location: 1,
      attribute: LIVE_ATTRIBUTE,
    })
    expect(body.locationScope).toEqual({ source: 'CONFIGURED', locations: [1] })
    expect(body.masterGroupAttribution).toEqual({
      configured: true,
      applied: true,
      reason: null,
    })
    expect(body.rows).toEqual([ROWS[0]])
    expect(body.totals).toEqual(LOC1_TOTALS)
    expect(body.pace.hourly).toEqual(HOUR_ROWS)
    expect(body.pace.monthToDate.actualGross).toBe(18000)
    expect(mocks.prisma.venue.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ swiftPosMasterGroupLocationMap: true }),
      }),
    )
  })

  it('fails soft to POS-location numbers with a visible reason when an old build omits the echo', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(configuredVenue())
    mocks.fetchGroupedSales.mockResolvedValue(REPORT)

    const body = await (await GET(request(url))).json()

    expect(body.state).toBe('OK')
    expect(body.masterGroupAttribution.configured).toBe(true)
    expect(body.masterGroupAttribution.applied).toBe(false)
    expect(body.masterGroupAttribution.reason).toContain('DID NOT CONFIRM')
    expect(body.masterGroupAttribution.reason).toContain('OLD BUILD')
    expect(mocks.fetchGroupedSales).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ attribute: LIVE_ATTRIBUTE }),
    )
  })

  it('ignores name-only master-group keys, omits the param and explains why', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(
      configuredVenue({ swiftPosMasterGroupLocationMap: { '1': ['Food'] } }),
    )
    mocks.fetchGroupedSales.mockResolvedValue(REPORT)

    const body = await (await GET(request(url))).json()

    expect(body.masterGroupAttribution).toMatchObject({
      configured: true,
      applied: false,
      ignoredMasterGroupKeys: ['FOOD'],
    })
    expect(body.masterGroupAttribution.reason).toContain('NO NUMERIC MASTER GROUP IDS')
    expect(mocks.fetchGroupedSales.mock.calls[0][1]).not.toHaveProperty('attribute')
  })

  it('includes the attribution map in the cache key so saving a mapping refetches totals', async () => {
    mocks.prisma.venue.findUnique
      .mockResolvedValueOnce(
        configuredVenue({ swiftPosMasterGroupLocationMap: { '1': ['10'] } }),
      )
      .mockResolvedValueOnce(
        configuredVenue({ swiftPosMasterGroupLocationMap: { '1': ['20'] } }),
      )
    mocks.fetchGroupedSales.mockResolvedValue({ ...REPORT, attribution: 'mastergroup' })

    const first = await GET(request(url))
    const second = await GET(request(url))

    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(2)
    expect(mocks.fetchGroupedSales.mock.calls[0][1]).toMatchObject({ attribute: '10:1' })
    expect(mocks.fetchGroupedSales.mock.calls[1][1]).toMatchObject({ attribute: '20:1' })
    expect((await second.json()).cached).toBe(false)
  })

  it('loads each venue own map in ALL VENUES and attributes per venue', async () => {
    mocks.prisma.venue.findMany.mockResolvedValueOnce([
      configuredVenue({
        id: 'A',
        name: 'VENUE A',
        swiftPosMasterGroupLocationMap: { '1': ['10'] },
      }),
      configuredVenue({
        id: 'B',
        name: 'VENUE B',
        swiftPosBaseUrl: 'http://swift-b:5080',
        swiftPosMasterGroupLocationMap: { '1': ['20'] },
      }),
    ])
    mocks.fetchGroupedSales.mockResolvedValue({ ...REPORT, attribution: 'mastergroup' })

    const res = await GET(request(url, { 'admin-active-venue': 'all' }))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('ALL_VENUES')
    expect(body.venues.every((row: { state: string }) => row.state === 'OK')).toBe(true)
    expect(
      mocks.fetchGroupedSales.mock.calls.map((call) => call[1].attribute).sort(),
    ).toEqual(['10:1', '20:1'])
    expect(body.venues[0].masterGroupAttribution).toEqual({
      configured: true,
      applied: true,
      reason: null,
    })
    expect(body.venues[1].masterGroupAttribution).toEqual({
      configured: true,
      applied: true,
      reason: null,
    })
    expect(mocks.prisma.venue.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ swiftPosMasterGroupLocationMap: true }),
      }),
    )
  })
})

describe('GET /api/admin/swiftpos/sales/summary pending open-table sales (#558/#628)', () => {
  const url = '/api/admin/swiftpos/sales/summary'
  const line = (addedAt: string, value: number) => ({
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
  })
  const OPEN_DOCKETS = [
    {
      transactionId: 9001,
      transactionKey: '9001',
      source: 'OPEN_TABLE',
      tableNumber: 12,
      tableName: 'TABLE 12',
      booking: 'STAFF',
      covers: 0,
      clerk: '7 (Jane)',
      terminal: 'BAR',
      opened: '2026-12-14 22:00:00',
      saleTotal: 999,
      locationNumber: 1,
      locationName: 'MAIN BAR',
      lines: [
        line('2026-12-14 22:05:00', 400),
        line('2026-12-15 12:30:00', 80),
      ],
    },
    {
      transactionId: 9002,
      transactionKey: '9002',
      source: 'OPEN_TABLE',
      tableNumber: 5,
      tableName: 'TABLE 5',
      booking: '',
      covers: 2,
      clerk: '8 (Sam)',
      terminal: 'BAR',
      opened: '2026-12-15 12:00:00',
      saleTotal: 125.5,
      locationNumber: 2,
      locationName: 'UPSTAIRS',
      lines: [line('2026-12-15 12:05:00', 125.5)],
    },
  ]

  it('adds pendingSales to plain and pace OK responses without touching finalised totals', async () => {
    mocks.fetchKitchenDockets.mockResolvedValue(OPEN_DOCKETS)

    const plain = await GET(request(url))
    const body = await plain.json()

    expect(plain.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.complete).toBe(true)
    expect(body.partial).toBe(false)
    expect(body.totals).toEqual(REPORT.totals)
    expect(body.pendingSales).toMatchObject({
      available: true,
      tradingDay: { date: '2026-12-15', start: '06:00' },
      total: 205.5,
      tableCount: 2,
      excludedTotal: 0,
      excludedTableCount: 0,
      excludedTableNumbers: [],
      noLocationCount: 0,
      fetchedAt: '2026-12-15T01:00:00.000Z',
      freshness: { level: 'LIVE' },
    })
    expect(body.pendingSales.tables).toHaveLength(2)
    expect(body.pendingSales.tables[0]).toMatchObject({
      tableNumber: 12,
      label: 'TABLE 12 · STAFF',
      locationNumber: 1,
      locationName: 'MAIN BAR',
      opened: '2026-12-14 22:00:00',
      todayValue: 80,
      excluded: false,
    })
    // Pending reads the table-tracking feed with no date window and no
    // master-group `attribute` parameter.
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledWith(expect.any(Object), null, '')
    expect(mocks.prisma.venue.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ swiftPosExcludedTableNumbers: true }),
      }),
    )

    resetSwiftPosRouteCaches()
    mocks.fetchGroupedSales.mockImplementation(
      (_conn: unknown, query: { groupBy: string }) =>
        Promise.resolve(query.groupBy === 'hour' ? HOUR_REPORT : REPORT),
    )
    const pace = await GET(request(`${url}?pace=1`))
    const paceBody = await pace.json()
    expect(pace.status).toBe(200)
    expect(paceBody.state).toBe('OK')
    expect(paceBody.pendingSales).toMatchObject({ available: true, total: 205.5, tableCount: 2 })
    expect(paceBody.totals).toEqual(REPORT.totals)
  })

  it('scopes pendingSales by the configured or explicit POS location scope', async () => {
    mocks.fetchKitchenDockets.mockResolvedValue([
      ...OPEN_DOCKETS,
      {
        ...OPEN_DOCKETS[0],
        transactionId: 9003,
        transactionKey: '9003',
        tableNumber: 7,
        saleTotal: 20,
        locationNumber: null,
        locationName: null,
        lines: [line('2026-12-15 12:35:00', 20)],
      },
    ])
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', { swiftPosLastCheck: LOOKUP_CHECK, swiftPosLocationIds: ['1'] }),
    )

    const configured = await (await GET(request(url))).json()
    expect(configured.locationScope).toEqual({ source: 'CONFIGURED', locations: [1] })
    expect(configured.pendingSales).toMatchObject({
      available: true,
      total: 80,
      tableCount: 1,
      noLocationCount: 1,
    })
    expect(configured.pendingSales.tables.map((t: { tableNumber: number }) => t.tableNumber)).toEqual([
      12,
    ])
    // Finalised totals are scoped by the same configured location and stay untouched.
    expect(configured.totals.gross).toBe(1000)
    expect(configured.complete).toBe(true)

    resetSwiftPosRouteCaches()
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', { swiftPosLastCheck: LOOKUP_CHECK, swiftPosLocationIds: [] }),
    )
    const explicit = await (await GET(request(`${url}?location=2`))).json()
    expect(explicit.locationScope).toEqual({ source: 'EXPLICIT', locations: [2] })
    expect(explicit.pendingSales).toMatchObject({
      available: true,
      total: 125.5,
      tableCount: 1,
      noLocationCount: 1,
    })
    expect(explicit.pendingSales.tables.map((t: { tableNumber: number }) => t.tableNumber)).toEqual([
      5,
    ])
  })

  it('reflects saved excluded table numbers immediately even while the pending vendor cache is warm', async () => {
    mocks.fetchKitchenDockets.mockResolvedValue(OPEN_DOCKETS)
    mocks.prisma.venue.findUnique
      .mockResolvedValueOnce(venue('A', { swiftPosLastCheck: LOOKUP_CHECK }))
      .mockResolvedValueOnce(
        venue('A', {
          swiftPosLastCheck: LOOKUP_CHECK,
          swiftPosExcludedTableNumbers: ['12'],
        }),
      )

    const first = await (await GET(request(url))).json()
    expect(first.pendingSales).toMatchObject({ total: 205.5, excludedTotal: 0 })
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(1)

    const second = await (await GET(request(url))).json()
    expect(second.totals).toEqual(REPORT.totals)
    expect(second.pendingSales).toMatchObject({
      available: true,
      total: 125.5,
      tableCount: 1,
      excludedTotal: 80,
      excludedTableCount: 1,
      excludedTableNumbers: ['12'],
    })
    expect(
      second.pendingSales.tables.find((t: { tableNumber: number }) => t.tableNumber === 12),
    ).toMatchObject({ excluded: true, todayValue: 80 })
    // Exclusions are applied after the vendor cache — no second vendor read.
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(1)
  })

  it('soft-fails only pendingSales on table-tracking errors and keeps the trading day', async () => {
    for (const rejection of [
      new SwiftPosHttpError(404, 'SwiftDOSnet returned 404 Not Found'),
      new SwiftPosHttpError(500, 'SwiftDOSnet returned 500 Internal Server Error'),
      new Error('The operation was aborted due to timeout'),
    ]) {
      resetSwiftPosRouteCaches()
      mocks.fetchKitchenDockets.mockRejectedValueOnce(rejection)
      const res = await GET(request(url))
      const body = await res.json()
      expect(res.status).toBe(200)
      expect(body.state).toBe('OK')
      expect(body.complete).toBe(true)
      expect(body.partial).toBe(false)
      expect(body.totals).toEqual(REPORT.totals)
      expect(body.pendingSales).toMatchObject({
        available: false,
        tradingDay: { date: '2026-12-15', start: '06:00' },
        total: 0,
        tableCount: 0,
        tables: [],
        fetchedAt: null,
      })
      expect(body.pendingSales.error).toBeTruthy()
    }

    // Header saleTotal is no longer needed — today's line values still count.
    resetSwiftPosRouteCaches()
    mocks.fetchKitchenDockets.mockResolvedValue([{ ...OPEN_DOCKETS[0], saleTotal: null }])
    const missing = await GET(request(url))
    const missingBody = await missing.json()
    expect(missing.status).toBe(200)
    expect(missingBody.state).toBe('OK')
    expect(missingBody.complete).toBe(true)
    expect(missingBody.totals).toEqual(REPORT.totals)
    expect(missingBody.pendingSales).toMatchObject({
      available: true,
      total: 80,
      tableCount: 1,
      excludedTotal: 0,
    })
  })

  it('applies the venue timezone and resolved trading-day start to the pending window', async () => {
    // 2026-12-16 08:00 NZDT (UTC+13) == 2026-12-15 19:00 UTC.
    vi.setSystemTime(new Date('2026-12-15T19:00:00Z'))
    mocks.fetchKitchenDockets.mockResolvedValue([
      {
        ...OPEN_DOCKETS[0],
        lines: [line('2026-12-15 10:00:00', 11), line('2026-12-16 07:00:00', 22)],
      },
    ])

    const standard = await (await GET(request(url))).json()
    expect(standard.pendingSales).toMatchObject({
      available: true,
      tradingDay: { date: '2026-12-16', start: '06:00' },
      total: 22,
      tableCount: 1,
    })

    // Saved trading-day start is used for the pending window.
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', { swiftPosLastCheck: LOOKUP_CHECK, swiftPosTradingDayStart: '09:00' }),
    )
    const customStart = await (await GET(request(url))).json()
    expect(customStart.pendingSales).toMatchObject({
      available: true,
      tradingDay: { date: '2026-12-15', start: '09:00' },
      total: 33,
      tableCount: 1,
    })

    // Venue timezone is honoured (UTC at 19:00 on 15 Dec = trading day 15 Dec);
    // the consumer timezone is not part of the vendor cache fingerprint, so
    // the cached raw dockets are reused.
    const callsBeforeUtc = mocks.fetchKitchenDockets.mock.calls.length
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', { swiftPosLastCheck: LOOKUP_CHECK, timezone: 'UTC' }),
    )
    const utc = await (await GET(request(url))).json()
    expect(utc.pendingSales).toMatchObject({
      available: true,
      tradingDay: { date: '2026-12-15', start: '06:00' },
      total: 33,
      tableCount: 1,
    })
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(callsBeforeUtc)
  })

  it('caches pendingSales ~60 s, bypasses with refresh=1 and never caches a failed read', async () => {
    mocks.fetchKitchenDockets.mockResolvedValue(OPEN_DOCKETS)
    await GET(request(url))
    await GET(request(url))
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(1)

    vi.setSystemTime(new Date('2026-12-15T01:01:01Z'))
    await GET(request(url))
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(2)

    await GET(request(`${url}?refresh=1`))
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(3)

    resetSwiftPosRouteCaches()
    mocks.fetchKitchenDockets.mockRejectedValueOnce(new Error('connection refused'))
    const failed = await (await GET(request(url))).json()
    expect(failed.pendingSales.available).toBe(false)
    const retried = await (await GET(request(url))).json()
    expect(retried.pendingSales.available).toBe(true)
    expect(retried.pendingSales.total).toBe(205.5)
  })

  it('does not read pending sales for a venue without a SwiftDOSnet connection', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(venue('A', { swiftPosBaseUrl: null }))
    const res = await GET(request(url))
    const body = await res.json()
    expect(body.state).toBe('NOT_CONFIGURED')
    expect(mocks.fetchKitchenDockets).not.toHaveBeenCalled()
  })

  it('includes each venue own pendingSales in ALL VENUES OK rows', async () => {
    mocks.fetchKitchenDockets.mockImplementation((connection: { baseUrl?: string }) => {
      if (connection.baseUrl?.includes('swift-a')) {
        return Promise.resolve(OPEN_DOCKETS)
      }
      return Promise.resolve([
        {
          ...OPEN_DOCKETS[1],
          transactionId: 9100,
          transactionKey: '9100',
          saleTotal: 45,
          lines: [line('2026-12-15 12:05:00', 45)],
        },
      ])
    })
    mocks.prisma.venue.findMany.mockResolvedValueOnce([
      venue('A', {
        swiftPosLastCheck: LOOKUP_CHECK,
        swiftPosExcludedTableNumbers: ['12'],
      }),
      venue('B', { swiftPosLastCheck: LOOKUP_CHECK, swiftPosExcludedTableNumbers: [] }),
    ])

    const res = await GET(request(url, { 'admin-active-venue': 'all' }))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('ALL_VENUES')
    expect(body.venues[0]).toMatchObject({ state: 'OK', venueId: 'A' })
    expect(body.venues[0].pendingSales).toMatchObject({
      available: true,
      total: 125.5,
      tableCount: 1,
      excludedTotal: 80,
      excludedTableCount: 1,
      excludedTableNumbers: ['12'],
    })
    expect(body.venues[1]).toMatchObject({ state: 'OK', venueId: 'B' })
    expect(body.venues[1].pendingSales).toMatchObject({
      available: true,
      total: 45,
      tableCount: 1,
      excludedTotal: 0,
    })
    expect(body.totals).toEqual({
      gross: 2800,
      net: 2434.8,
      gst: 365.2,
      receipts: 100,
      qty: 200,
      avg: 28,
    })
    expect(mocks.prisma.venue.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ swiftPosExcludedTableNumbers: true }),
      }),
    )
  })
})
