import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canAccessAtVenue: vi.fn(),
  fetchGroupedSales: vi.fn(),
  resolveSwiftPosIdentity: vi.fn(),
  prisma: {
    venue: { findUnique: vi.fn() },
    budgetDay: { findMany: vi.fn() },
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
  return { ...actual, fetchGroupedSales: mocks.fetchGroupedSales }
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
  swiftPosTokenUpdatedAt: null,
  timezone: 'Pacific/Auckland',
  swiftPosTradingDayStart: '06:00',
  swiftPosSalesRefreshMinutes: 5,
  swiftPosLastCheck: null,
  swiftPosLocationIds: [],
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

const TOTALS = {
  gross: 1400,
  net: 1217.4,
  gst: 182.6,
  receipts: 50,
  qty: 100,
  avg: 28,
}

const ADJUSTMENTS = { gross: 10, net: 10, gst: 0 }

const REPORT = {
  groupBy: 'day',
  rows: ROWS,
  totals: TOTALS,
  adjustments: ADJUSTMENTS,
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

const TODAY_AUTO = { groupBy: 'day', from: '2026-12-15', to: '2026-12-15', discounts: true }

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
  mocks.fetchGroupedSales.mockImplementation(
    (_connection: unknown, query: { groupBy: string }) =>
      Promise.resolve({ ...REPORT, groupBy: query.groupBy }),
  )
  mocks.prisma.venue.findUnique.mockImplementation(({ where }: { where: { id: string } }) =>
    Promise.resolve(venue(where.id, { swiftPosLastCheck: LOOKUP_CHECK })),
  )
  mocks.prisma.budgetDay.findMany.mockResolvedValue([])
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const REPORT_URL = '/api/admin/swiftpos/sales/report'

describe('GET /api/admin/swiftpos/sales/report guards and venue scope', () => {
  it('requires a session', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect((await GET(request(REPORT_URL))).status).toBe(401)
    expect(mocks.fetchGroupedSales).not.toHaveBeenCalled()
  })

  it('returns the guardAccess denial with no venue or vendor call', async () => {
    mocks.guardAccess.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 }),
    )
    const res = await GET(request(REPORT_URL))
    expect(res.status).toBe(403)
    expect(mocks.guardAccess).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'ops.inventory.view',
    )
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
    expect(mocks.fetchGroupedSales).not.toHaveBeenCalled()
  })

  it('checks ops.inventory.view at the resolved venue before any vendor call', async () => {
    mocks.canAccessAtVenue.mockResolvedValueOnce(false)
    const res = await GET(request(`${REPORT_URL}?venueId=B`))
    expect(res.status).toBe(403)
    expect(mocks.canAccessAtVenue).toHaveBeenCalledWith(expect.anything(), 'B', 'ops.inventory.view')
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
    expect(mocks.fetchGroupedSales).not.toHaveBeenCalled()
  })

  it('uses the manager active venue and refuses an explicit other venue', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'B', ['B']))

    const res = await GET(request(REPORT_URL, { 'admin-active-venue': 'B' }))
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
      TODAY_AUTO,
    )

    const refused = await GET(
      request(`${REPORT_URL}?venueId=A`, { 'admin-active-venue': 'B' }),
    )
    expect(refused.status).toBe(403)
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(1)
  })

  it('lets an admin read an accessible venue and refuses an inaccessible one', async () => {
    const ok = await GET(request(`${REPORT_URL}?venueId=B`))
    expect(ok.status).toBe(200)
    expect((await ok.json()).venueId).toBe('B')

    const refused = await GET(request(`${REPORT_URL}?venueId=C`))
    expect(refused.status).toBe(403)
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(1)
  })

  it('returns SELECT_VENUE for an ADMIN ALL scope with no venue', async () => {
    const res = await GET(request(REPORT_URL, { 'admin-active-venue': 'all' }))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('SELECT_VENUE')
    expect(body.code).toBe('VENUE_REQUIRED')
    expect(body.needsVenue).toBe(true)
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
    expect(mocks.fetchGroupedSales).not.toHaveBeenCalled()
  })

  it('returns 404 when the venue does not exist', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(null)
    const res = await GET(request(REPORT_URL))
    expect(res.status).toBe(404)
    expect(mocks.fetchGroupedSales).not.toHaveBeenCalled()
  })

  it('returns NOT_CONFIGURED (200) when the venue has no SwiftDOSnet URL', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(venue('A', { swiftPosBaseUrl: null }))
    const res = await GET(request(REPORT_URL))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('NOT_CONFIGURED')
    expect(body.error).toContain('SWIFT POS NOT CONNECTED')
    expect(body.today).toBe('2026-12-15')
    expect(body.tradingDay.label).toBe('TRADING DAY 2026-12-15 · 06:00–06:00')
    expect(mocks.resolveSwiftPosIdentity).not.toHaveBeenCalled()
    expect(mocks.fetchGroupedSales).not.toHaveBeenCalled()
  })

  it('returns AUTH_FAILED on identity mismatch before the cache or vendor call', async () => {
    mocks.resolveSwiftPosIdentity.mockResolvedValue(MISMATCH_IDENTITY)
    const res = await GET(request(REPORT_URL))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('AUTH_FAILED')
    expect(body.error).toBe('NOT A SWIFTDOSNET ENDPOINT')
    expect(mocks.fetchGroupedSales).not.toHaveBeenCalled()
  })

  it('re-checks identity before a cached hit: a later MISMATCH returns AUTH_FAILED with no vendor call', async () => {
    const first = await GET(request(REPORT_URL))
    expect(first.status).toBe(200)
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(1)

    mocks.resolveSwiftPosIdentity.mockResolvedValue(MISMATCH_IDENTITY)
    const second = await GET(request(REPORT_URL))
    const body = await second.json()
    expect(second.status).toBe(200)
    expect(body.state).toBe('AUTH_FAILED')
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(1)
  })
})

describe('GET /api/admin/swiftpos/sales/report query validation + trading day', () => {
  it('rejects bad / reversed / over-wide dates and unknown or repeated params before any vendor call', async () => {
    const cases: Array<[string, RegExp]> = [
      ['?from=2026-13-01', /FROM MUST BE A YYYY-MM-DD DATE/],
      ['?to=2026-02-30', /TO MUST BE A YYYY-MM-DD DATE/],
      ['?from=2026-12-10&to=2026-12-01', /FROM MUST NOT BE AFTER TO/],
      ['?from=2024-01-01&to=2025-01-02', /DATE RANGE TOO WIDE/],
      ['?groupBy=weekday', /GROUPBY MUST BE ONE OF/],
      ['?from=2026-12-01&from=2026-12-02', /FROM MUST BE A SINGLE VALUE/],
      ['?groupBy=day&groupBy=hour', /GROUPBY MUST BE A SINGLE VALUE/],
    ]
    for (const [query, expected] of cases) {
      const res = await GET(request(`${REPORT_URL}${query}`))
      expect(res.status).toBe(400)
      const body = await res.json()
      expect(String(body.error)).toMatch(expected)
    }
    expect(mocks.fetchGroupedSales).not.toHaveBeenCalled()
  })

  it('ignores unrelated query keys but rejects a repeated to date before any vendor call', async () => {
    const unknown = await GET(request(`${REPORT_URL}?from=2026-12-01&to=2026-12-01&unknown=1`))
    expect(unknown.status).toBe(200)
    expect((await unknown.json()).state).toBe('OK')
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(1)

    const repeatedTo = await GET(request(`${REPORT_URL}?to=2026-12-01&to=2026-12-02`))
    expect(repeatedTo.status).toBe(400)
    expect(String((await repeatedTo.json()).error)).toMatch(/TO MUST BE A SINGLE VALUE/)
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(1)
  })

  it('rejects an invalid or over-cap location with 422 before any venue or vendor read', async () => {
    for (const query of ['?location=abc', '?location=0', '?location=32768']) {
      const res = await GET(request(`${REPORT_URL}${query}`))
      expect(res.status).toBe(422)
      const body = await res.json()
      expect(body.error).toMatch(/INVALID LOCATION/)
    }
    const overCap = Array.from({ length: 17 }, (_, i) => `location=${i + 1}`).join('&')
    const tooMany = await GET(request(`${REPORT_URL}?${overCap}`))
    expect(tooMany.status).toBe(422)
    expect((await tooMany.json()).error).toMatch(/TOO MANY LOCATIONS/)
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
    expect(mocks.fetchGroupedSales).not.toHaveBeenCalled()
  })

  it('defaults blank dates to the venue trading day (before 06:00 is the previous day)', async () => {
    // 05:30 on 16 Dec local (NZDT) → still the 15 Dec trading day.
    vi.setSystemTime(new Date('2026-12-15T16:30:00Z'))
    const res = await GET(request(REPORT_URL))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.from).toBe('2026-12-15')
    expect(body.to).toBe('2026-12-15')
    expect(body.today).toBe('2026-12-15')
    expect(body.timezone).toBe('Pacific/Auckland')
    expect(body.tradingDay).toEqual({
      date: '2026-12-15',
      start: '06:00',
      label: 'TRADING DAY 2026-12-15 · 06:00–06:00',
      defaulted: true,
    })
    expect(mocks.fetchGroupedSales).toHaveBeenCalledWith(expect.any(Object), TODAY_AUTO)
  })

  it('honours the venue trading-day start and keeps explicit dates unchanged', async () => {
    vi.setSystemTime(new Date('2026-12-15T18:00:00Z')) // 07:00 local 16 Dec
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', {
        swiftPosTradingDayStart: '08:00',
        swiftPosLastCheck: LOOKUP_CHECK,
      }),
    )

    const blank = await GET(request(REPORT_URL))
    const blankBody = await blank.json()
    expect(blankBody.from).toBe('2026-12-15')
    expect(blankBody.tradingDay.start).toBe('08:00')
    expect(blankBody.tradingDay.label).toBe('TRADING DAY 2026-12-15 · 08:00–08:00')

    const explicit = await GET(request(`${REPORT_URL}?from=2026-11-01&to=2026-11-02&groupBy=PRODUCT`))
    const explicitBody = await explicit.json()
    expect(explicitBody.from).toBe('2026-11-01')
    expect(explicitBody.to).toBe('2026-11-02')
    expect(explicitBody.groupBy).toBe('product')
    expect(explicitBody.tradingDay.defaulted).toBe(false)
    expect(mocks.fetchGroupedSales).toHaveBeenLastCalledWith(expect.any(Object), {
      groupBy: 'product',
      from: '2026-11-01',
      to: '2026-11-02',
      discounts: true,
    })
  })

  it('accepts every whitelisted groupBy and echoes it', async () => {
    for (const groupBy of [
      'day',
      'week',
      'month',
      'hour',
      'dow',
      'location',
      'terminal',
      'clerk',
      'membertype',
      'product',
      'category',
      'printgroup',
      'media',
    ]) {
      resetSwiftPosRouteCaches()
      const res = await GET(request(`${REPORT_URL}?groupBy=${groupBy}`))
      const body = await res.json()
      expect(res.status).toBe(200)
      expect(body.state).toBe('OK')
      expect(body.groupBy).toBe(groupBy)
    }
  })
})

describe('GET /api/admin/swiftpos/sales/report payload, totals and adjustments', () => {
  it('returns the full OK payload shape with vendor totals and adjustments', async () => {
    const res = await GET(request(REPORT_URL))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(body).toMatchObject({
      state: 'OK',
      venueId: 'A',
      venueName: 'VENUE A',
      sharedFrom: null,
      from: '2026-12-15',
      to: '2026-12-15',
      groupBy: 'day',
      timezone: 'Pacific/Auckland',
      today: '2026-12-15',
      appliedLocations: [],
      filter: { locations: [] },
      locationOptions: LOOKUP_CHECK.options.locations,
      rows: ROWS,
      totals: TOTALS,
      totalsSource: 'VENDOR',
      adjustments: ADJUSTMENTS,
      truncated: false,
      partial: false,
      complete: true,
      warnings: [],
      cached: false,
    })
    expect(typeof body.fetchedAt).toBe('string')
    expect(Number.isNaN(new Date(body.fetchedAt).getTime())).toBe(false)
    const text = JSON.stringify(body)
    expect(text).not.toContain('http://swift-')
    expect(text).not.toContain('authToken')
  })

  it('keeps vendor totals when rows are truncated — never sums the capped page', async () => {
    mocks.fetchGroupedSales.mockResolvedValue({
      ...REPORT,
      rows: [ROWS[0]],
      totals: { ...TOTALS, gross: 9999 },
      truncated: true,
    })
    const res = await GET(request(REPORT_URL))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.rows).toHaveLength(1)
    expect(body.totals.gross).toBe(9999)
    expect(body.totalsSource).toBe('VENDOR')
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
    const res = await GET(request(REPORT_URL))
    const body = await res.json()
    expect(body.state).toBe('OK')
    expect(body.totalsSource).toBe('ROWS')
    expect(body.totals.gross).toBe(1000)
    expect(body.truncated).toBe(true)
    expect(body.partial).toBe(true)
    expect(body.complete).toBe(false)
  })

  it('returns row-summed totals with adjustments so the client can suppress the combined identity', async () => {
    mocks.fetchGroupedSales.mockResolvedValue({
      ...REPORT,
      totals: null,
      adjustments: ADJUSTMENTS,
    })
    const res = await GET(request(REPORT_URL))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.totalsSource).toBe('ROWS')
    expect(body.totals.gross).toBe(1400)
    expect(body.adjustments).toEqual(ADJUSTMENTS)
    expect(body.complete).toBe(true)
  })

  it('passes through null/absent adjustments for older vendor builds and keeps an exact zero block', async () => {
    mocks.fetchGroupedSales.mockResolvedValueOnce({ ...REPORT, adjustments: null })
    let res = await GET(request(REPORT_URL))
    expect((await res.json()).adjustments).toBeNull()

    const withoutField = { ...REPORT }
    delete (withoutField as { adjustments?: unknown }).adjustments
    resetSwiftPosRouteCaches()
    mocks.fetchGroupedSales.mockResolvedValueOnce(withoutField)
    res = await GET(request(REPORT_URL))
    expect((await res.json()).adjustments).toBeNull()

    resetSwiftPosRouteCaches()
    mocks.fetchGroupedSales.mockResolvedValueOnce({
      ...REPORT,
      adjustments: { gross: 0, net: 0, gst: 0 },
    })
    res = await GET(request(REPORT_URL))
    expect((await res.json()).adjustments).toEqual({ gross: 0, net: 0, gst: 0 })
  })

  it('warns on a range wider than 31 days and warns when configured locations are not applied', async () => {
    const wide = await GET(request(`${REPORT_URL}?from=2026-11-01&to=2026-12-15`))
    const wideBody = await wide.json()
    expect(wideBody.warnings).toHaveLength(1)
    expect(wideBody.warnings[0]).toContain('WIDE RANGE')

    resetSwiftPosRouteCaches()
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', {
        swiftPosLastCheck: LOOKUP_CHECK,
        swiftPosLocationIds: ['1'],
      }),
    )
    const configured = await GET(request(`${REPORT_URL}?groupBy=hour`))
    const configuredBody = await configured.json()
    expect(configuredBody.warnings.join(' ')).toContain('VENUE LOCATIONS CONFIGURED (1)')
    expect(configuredBody.adjustments).toEqual(ADJUSTMENTS)
    expect(configuredBody.totals).toEqual(TOTALS)
    expect(configuredBody.totalsSource).toBe('VENDOR')
  })
})

describe('GET /api/admin/swiftpos/sales/report vendor errors + contract drift', () => {
  it('maps a vendor auth failure to 200 AUTH_FAILED with the vendor code and no vendor body', async () => {
    mocks.fetchGroupedSales.mockRejectedValue(
      new SwiftPosHttpError(401, 'SwiftDOSnet returned 401 Unauthorized', 'AUTH_INVALID'),
    )
    const res = await GET(request(REPORT_URL))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('AUTH_FAILED')
    expect(body.authFailed).toBe(true)
    expect(body.vendorCode).toBe('AUTH_INVALID')
    expect(body.error).toBe('AUTH FAILED — CHECK THE SWIFTPOS TOKEN')
    expect(body).not.toHaveProperty('rows')
  })

  it('maps a vendor 5xx to 502 unavailable, never an empty OK report, and does not cache it', async () => {
    mocks.fetchGroupedSales.mockRejectedValueOnce(
      new SwiftPosHttpError(503, 'SwiftDOSnet returned 503 Service Unavailable — SQL is down'),
    )
    const failed = await GET(request(REPORT_URL))
    const failedBody = await failed.json()
    expect(failed.status).toBe(502)
    expect(failedBody.state).toBe('ERROR')
    expect(failedBody.error).toContain('COULD NOT REACH SWIFTDOSNET')
    expect(failedBody.error).toContain('SQL is down')
    expect(failedBody).not.toHaveProperty('rows')

    const second = await GET(request(REPORT_URL))
    expect(second.status).toBe(200)
    expect((await second.json()).state).toBe('OK')
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(2)
  })

  it('flags groupBy contract drift instead of rendering the wrong dimension', async () => {
    mocks.fetchGroupedSales.mockResolvedValue({
      ...REPORT,
      groupBy: 'day',
      groupByMismatch: true,
    })
    const res = await GET(request(`${REPORT_URL}?groupBy=location`))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('ERROR')
    expect(body.error).toContain('GROUPBY DAY INSTEAD OF LOCATION')
    expect(body).not.toHaveProperty('rows')
  })
})

describe('GET /api/admin/swiftpos/sales/report cache', () => {
  it('serves a repeated report from cache and keeps fetchedAt + guards', async () => {
    const first = await GET(request(REPORT_URL))
    const firstBody = await first.json()
    const second = await GET(request(REPORT_URL))
    const secondBody = await second.json()

    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(1)
    expect(mocks.getServerSession).toHaveBeenCalledTimes(2)
    expect(mocks.guardAccess).toHaveBeenCalledTimes(2)
    expect(mocks.resolveSwiftPosIdentity).toHaveBeenCalledTimes(2)
    expect(firstBody.cached).toBe(false)
    expect(secondBody.cached).toBe(true)
    expect(secondBody.fetchedAt).toBe(firstBody.fetchedAt)
    expect(secondBody.totals).toEqual(firstBody.totals)
    expect(secondBody.adjustments).toEqual(firstBody.adjustments)
  })

  it('?refresh=1 bypasses the cache and updates the stored entry', async () => {
    await GET(request(REPORT_URL))
    await GET(request(REPORT_URL))
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(1)

    await GET(request(`${REPORT_URL}?refresh=1`))
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(2)

    await GET(request(REPORT_URL))
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(2)
  })

  it('misses for a different venue, date, groupBy or selected location', async () => {
    await GET(request(REPORT_URL))
    await GET(request(`${REPORT_URL}?venueId=B`))
    await GET(request(`${REPORT_URL}?from=2026-12-01&to=2026-12-15`))
    await GET(request(`${REPORT_URL}?groupBy=hour`))
    await GET(request(`${REPORT_URL}?location=1`))
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(5)
  })

  it('misses when the stored credential changes and never echoes the token or base URL', async () => {
    const tokenA = 'sdos_ReportTokenAAAA'
    const tokenB = 'sdos_ReportTokenBBBB'
    mocks.prisma.venue.findUnique.mockResolvedValueOnce(
      venue('A', { swiftPosAuthMode: 'TOKEN', swiftPosAuthToken: encryptSecret(tokenA) }),
    )
    const first = await GET(request(REPORT_URL))
    const firstText = JSON.stringify(await first.json())

    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', { swiftPosAuthMode: 'TOKEN', swiftPosAuthToken: encryptSecret(tokenB) }),
    )
    const second = await GET(request(REPORT_URL))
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

describe('GET /api/admin/swiftpos/sales/report location filter + configured locations', () => {
  const LOC1_TOTALS = { gross: 1000, net: 869.57, gst: 130.43, receipts: 40, qty: 80, avg: 25 }
  const LOC2_TOTALS = { gross: 400, net: 347.83, gst: 52.17, receipts: 10, qty: 20, avg: 40 }

  it('fans out one vendor call per selected location, merges rows/totals/adjustments and caches per location', async () => {
    mocks.fetchGroupedSales.mockImplementation(
      (_connection: unknown, query: { groupBy: string; location?: number }) =>
        Promise.resolve({
          ...REPORT,
          groupBy: query.groupBy,
          rows: query.location === 1 ? [ROWS[0]] : [ROWS[1]],
          totals: query.location === 1 ? LOC1_TOTALS : LOC2_TOTALS,
          adjustments:
            query.location === 1
              ? { gross: 3, net: 3, gst: 0 }
              : { gross: 2, net: 2, gst: 0 },
        }),
    )

    const res = await GET(request(`${REPORT_URL}?location=2&location=1`))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.appliedLocations).toEqual([1, 2])
    expect(body.filter).toEqual({ locations: [1, 2] })
    expect(body.rows).toEqual([ROWS[0], ROWS[1]])
    expect(body.totals).toEqual(TOTALS)
    expect(body.adjustments).toEqual({ gross: 5, net: 5, gst: 0 })
    expect(body.complete).toBe(true)
    expect(body.totalsSource).toBe('VENDOR')
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(2)
    expect(mocks.fetchGroupedSales.mock.calls.map((call) => call[1])).toEqual([
      expect.objectContaining({ groupBy: 'day', from: '2026-12-15', to: '2026-12-15', location: 1 }),
      expect.objectContaining({ groupBy: 'day', from: '2026-12-15', to: '2026-12-15', location: 2 }),
    ])

    const again = await GET(request(`${REPORT_URL}?location=1&location=2`))
    expect((await again.json()).cached).toBe(true)
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(2)

    const subset = await GET(request(`${REPORT_URL}?location=2`))
    const subsetBody = await subset.json()
    expect(subsetBody.rows).toEqual([ROWS[1]])
    expect(subsetBody.totals.gross).toBe(400)
    expect(subsetBody.adjustments).toEqual({ gross: 2, net: 2, gst: 0 })
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(2)
  })

  it('marks one failed location call partial/incomplete and aborts on auth', async () => {
    mocks.fetchGroupedSales.mockImplementation(
      (_connection: unknown, query: { location?: number }) =>
        query.location === 2
          ? Promise.reject(new SwiftPosHttpError(503, 'SwiftDOSnet returned 503'))
          : Promise.resolve({ ...REPORT, rows: [ROWS[0]], totals: LOC1_TOTALS }),
    )
    const partial = await GET(request(`${REPORT_URL}?location=1&location=2`))
    const partialBody = await partial.json()
    expect(partial.status).toBe(200)
    expect(partialBody.state).toBe('OK')
    expect(partialBody.partial).toBe(true)
    expect(partialBody.complete).toBe(false)
    expect(partialBody.totals.gross).toBe(1000)
    expect(partialBody.rows).toEqual([ROWS[0]])
    expect(partialBody.adjustments).toEqual(ADJUSTMENTS)

    resetSwiftPosRouteCaches()
    mocks.fetchGroupedSales.mockRejectedValue(
      new SwiftPosHttpError(403, 'SwiftDOSnet returned 403 Forbidden', 'SCOPE_DENIED'),
    )
    const auth = await GET(request(`${REPORT_URL}?location=1&location=2`))
    const authBody = await auth.json()
    expect(auth.status).toBe(200)
    expect(authBody.state).toBe('AUTH_FAILED')
    expect(authBody.authFailed).toBe(true)
    expect(authBody.vendorCode).toBe('SCOPE_DENIED')
    expect(authBody).not.toHaveProperty('rows')
  })

  it('returns 502 when every location call fails', async () => {
    mocks.fetchGroupedSales.mockRejectedValue(new Error('connection refused'))
    const res = await GET(request(`${REPORT_URL}?location=1&location=2`))
    const body = await res.json()
    expect(res.status).toBe(502)
    expect(body.state).toBe('ERROR')
    expect(body.error).toContain('COULD NOT REACH SWIFTDOSNET')
  })

  it('marks a mixed CONTRACT failure among location calls partial while keeping successful locations', async () => {
    mocks.fetchGroupedSales.mockImplementation(
      (_connection: unknown, query: { groupBy: string; location?: number }) =>
        query.location === 2
          ? Promise.resolve({ ...REPORT, groupBy: 'day', groupByMismatch: true })
          : Promise.resolve({
              ...REPORT,
              groupBy: query.groupBy,
              rows: [ROWS[0]],
              totals: LOC1_TOTALS,
              adjustments: { gross: 3, net: 3, gst: 0 },
            }),
    )
    const res = await GET(request(`${REPORT_URL}?location=1&location=2`))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.partial).toBe(true)
    expect(body.complete).toBe(false)
    expect(body.rows).toEqual([ROWS[0]])
    expect(body.totals).toEqual(LOC1_TOTALS)
    expect(body.totalsSource).toBe('VENDOR')
    expect(body.adjustments).toEqual({ gross: 3, net: 3, gst: 0 })
  })

  it('restricts unfiltered location rows/totals to the venue configured locations and drops unattributable adjustments', async () => {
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
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', {
        swiftPosLastCheck: LOOKUP_CHECK,
        swiftPosLocationIds: ['1'],
      }),
    )
    mocks.fetchGroupedSales.mockResolvedValue({
      ...REPORT,
      groupBy: 'location',
      rows: [ROWS[0], outsideRow],
      totals: {
        gross: 2300,
        net: 2000,
        gst: 300,
        receipts: 59,
        qty: 118,
        avg: 38.98,
      },
    })

    const res = await GET(request(`${REPORT_URL}?groupBy=location`))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.locationOptions).toEqual([{ id: '1', name: 'MAIN BAR' }])
    expect(body.rows).toEqual([ROWS[0]])
    expect(body.totals).toEqual(LOC1_TOTALS)
    expect(body.totalsSource).toBe('ROWS')
    expect(body.adjustments).toBeNull()
    expect(body.complete).toBe(true)
    expect(body.warnings.join(' ')).toContain('LIMITED TO THE VENUE CONFIGURED LOCATIONS')
    expect(body.warnings.join(' ')).toContain('HEADER ADJUSTMENTS CANNOT BE ATTRIBUTED')
  })

  it('leaves totals untouched when the configured list covers every lookup location', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', {
        swiftPosLastCheck: LOOKUP_CHECK,
        swiftPosLocationIds: ['1', '2'],
      }),
    )
    mocks.fetchGroupedSales.mockResolvedValue({
      ...REPORT,
      groupBy: 'location',
      totals: { ...TOTALS, gross: 9999 },
    })
    const res = await GET(request(`${REPORT_URL}?groupBy=location`))
    const body = await res.json()
    expect(body.rows).toEqual(ROWS)
    expect(body.totals.gross).toBe(9999)
    expect(body.totalsSource).toBe('VENDOR')
    expect(body.adjustments).toEqual(ADJUSTMENTS)
    expect(body.warnings).toEqual([])
  })
})

describe('GET /api/admin/swiftpos/sales/report — shared SwiftPOS source (#423)', () => {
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
      swiftPosLastCheck: LOOKUP_CHECK,
      swiftPosLocationIds: ['2'],
      ...overrides,
    })

  it('reads through the source connection, keeps consumer location config and reports sharedFrom', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(sharedVenue())
    const res = await GET(request(REPORT_URL))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.sharedFrom).toBe('SOURCE VENUE')
    expect(body.tradingDay.start).toBe('07:00')
    expect(body.locationOptions).toEqual([{ id: '2', name: 'UPSTAIRS' }])
    expect(mocks.fetchGroupedSales).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-source:5080' }),
      expect.objectContaining({ groupBy: 'day' }),
    )
  })

  it('uses the consumer venue master-group map, never the shared source map (#552)', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(
      sharedVenue({
        swiftPosMasterGroupLocationMap: { '2': ['10'] },
        sharedSwiftPosVenue: { ...SOURCE, swiftPosMasterGroupLocationMap: { '1': ['99'] } },
      }),
    )
    mocks.fetchGroupedSales.mockResolvedValue({
      ...REPORT,
      groupBy: 'day',
      attribution: 'mastergroup',
    })

    const res = await GET(request(REPORT_URL))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(mocks.fetchGroupedSales).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-source:5080' }),
      expect.objectContaining({ groupBy: 'day', location: 2, attribute: '10:2' }),
    )
    expect(body.masterGroupAttribution).toEqual({ configured: true, applied: true, reason: null })
  })

  it('fails closed with 409 when the shared source has not enabled SWIFTPOS', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(
      sharedVenue({ sharedSwiftPosVenue: { ...SOURCE, sharingScopes: null } }),
    )
    const res = await GET(request(REPORT_URL))
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.state).toBe('ERROR')
    expect(body.error).toContain('NOT SHARING SWIFTPOS')
    expect(mocks.fetchGroupedSales).not.toHaveBeenCalled()
  })
})

describe('GET /api/admin/swiftpos/sales/report configured scope + master-group attribution (#552)', () => {
  const LOC1_TOTALS = { gross: 1000, net: 869.57, gst: 130.43, receipts: 40, qty: 80, avg: 25 }
  const LOC2_TOTALS = { gross: 400, net: 347.83, gst: 52.17, receipts: 10, qty: 20, avg: 40 }
  const LIVE_MAP = { '1': ['1', '2', '3', '4', '5', '8'], '2': ['6'] }
  const LIVE_ATTRIBUTE = '1:1,2:1,3:1,4:1,5:1,8:1,6:2'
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

  it('auto-scopes a non-location breakdown to configured locations, fans out and merges totals/adjustments', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', {
        swiftPosLastCheck: LOOKUP_THREE,
        swiftPosLocationIds: ['1', '2'],
      }),
    )
    mocks.fetchGroupedSales.mockImplementation(
      (_connection: unknown, query: { groupBy: string; location?: number }) =>
        Promise.resolve({
          ...REPORT,
          groupBy: query.groupBy,
          rows: query.location === 1 ? [ROWS[0]] : [ROWS[1]],
          totals: query.location === 1 ? LOC1_TOTALS : LOC2_TOTALS,
          adjustments:
            query.location === 1
              ? { gross: 3, net: 3, gst: 0 }
              : { gross: 2, net: 2, gst: 0 },
        }),
    )

    const res = await GET(request(`${REPORT_URL}?groupBy=day`))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.locationScope).toEqual({ source: 'CONFIGURED', locations: [1, 2] })
    expect(body.appliedLocations).toEqual([])
    expect(body.rows).toEqual([ROWS[0], ROWS[1]])
    expect(body.totals).toEqual(TOTALS)
    expect(body.adjustments).toEqual({ gross: 5, net: 5, gst: 0 })
    expect(body.totalsSource).toBe('VENDOR')
    expect(body.complete).toBe(true)
    expect(body.warnings.join(' ')).toContain('VENUE LOCATIONS CONFIGURED (2)')
    expect(body.warnings.join(' ')).toContain('IS LIMITED TO THE VENUE CONFIGURED LOCATIONS')
    expect(body.warnings.join(' ')).not.toContain('COUNTS EVERY LOCATION')
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(2)
    expect(mocks.fetchGroupedSales.mock.calls.map((call) => call[1])).toEqual([
      expect.objectContaining({ groupBy: 'day', location: 1 }),
      expect.objectContaining({ groupBy: 'day', location: 2 }),
    ])
  })

  it('applies attribution to every non-location groupBy with configured scope fan-out and omits adjustments', async () => {
    const groups = [
      'day',
      'week',
      'month',
      'hour',
      'dow',
      'terminal',
      'clerk',
      'membertype',
      'product',
      'category',
      'printgroup',
      'media',
    ]
    for (const groupBy of groups) {
      resetSwiftPosRouteCaches()
      mocks.fetchGroupedSales.mockClear()
      mocks.prisma.venue.findUnique.mockResolvedValue(
        venue('A', {
          swiftPosLastCheck: LOOKUP_CHECK,
          swiftPosLocationIds: ['1'],
          swiftPosMasterGroupLocationMap: LIVE_MAP,
        }),
      )
      mocks.fetchGroupedSales.mockImplementation(
        (
          _connection: unknown,
          query: { groupBy: string; location?: number; attribute?: string },
        ) =>
          Promise.resolve({
            ...REPORT,
            groupBy: query.groupBy,
            rows: [ROWS[0]],
            totals: LOC1_TOTALS,
            adjustments: null,
            attribution: query.attribute === LIVE_ATTRIBUTE ? 'mastergroup' : null,
          }),
      )

      const res = await GET(request(`${REPORT_URL}?groupBy=${groupBy}`))
      const body = await res.json()

      expect(res.status).toBe(200)
      expect(body.state).toBe('OK')
      expect(body.groupBy).toBe(groupBy)
      expect(body.masterGroupAttribution).toEqual({
        configured: true,
        applied: true,
        reason: null,
      })
      expect(body.adjustments).toBeNull()
      expect(body.locationScope).toEqual({ source: 'CONFIGURED', locations: [1] })
      expect(mocks.fetchGroupedSales.mock.calls.length).toBeGreaterThan(0)
      for (const call of mocks.fetchGroupedSales.mock.calls) {
        expect(call[1]).toMatchObject({ groupBy, location: 1, attribute: LIVE_ATTRIBUTE })
      }
    }
  })

  it('applies attribution to location groupBy with the single unfiltered attributed read + configured subset', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', {
        swiftPosLastCheck: LOOKUP_CHECK,
        swiftPosLocationIds: ['1'],
        swiftPosMasterGroupLocationMap: LIVE_MAP,
      }),
    )
    mocks.fetchGroupedSales.mockResolvedValue({
      ...REPORT,
      groupBy: 'location',
      rows: [ROWS[0], ROWS[1]],
      totals: TOTALS,
      adjustments: null,
      attribution: 'mastergroup',
    })

    const res = await GET(request(`${REPORT_URL}?groupBy=location`))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.locationScope).toEqual({ source: 'CONFIGURED', locations: [1] })
    expect(body.masterGroupAttribution).toEqual({
      configured: true,
      applied: true,
      reason: null,
    })
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(1)
    expect(mocks.fetchGroupedSales.mock.calls[0][1]).toMatchObject({
      groupBy: 'location',
      attribute: LIVE_ATTRIBUTE,
    })
    expect(mocks.fetchGroupedSales.mock.calls[0][1]).not.toHaveProperty('location')
    expect(body.rows).toEqual([ROWS[0]])
    expect(body.totals).toEqual(LOC1_TOTALS)
    expect(body.adjustments).toBeNull()
    expect(body.warnings.join(' ')).toContain('LIMITED TO THE VENUE CONFIGURED LOCATIONS')
  })

  it('fails soft with POS-location numbers + reason when an old build omits the attribution echo', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', {
        swiftPosLastCheck: LOOKUP_CHECK,
        swiftPosLocationIds: ['1'],
        swiftPosMasterGroupLocationMap: LIVE_MAP,
      }),
    )
    mocks.fetchGroupedSales.mockResolvedValue({
      ...REPORT,
      groupBy: 'day',
      adjustments: ADJUSTMENTS,
    })

    const res = await GET(request(`${REPORT_URL}?groupBy=day`))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.masterGroupAttribution.configured).toBe(true)
    expect(body.masterGroupAttribution.applied).toBe(false)
    expect(body.masterGroupAttribution.reason).toContain('DID NOT CONFIRM')
    expect(body.masterGroupAttribution.reason).toContain('OLD BUILD')
    expect(mocks.fetchGroupedSales.mock.calls[0][1]).toMatchObject({
      groupBy: 'day',
      location: 1,
      attribute: LIVE_ATTRIBUTE,
    })
    // Fail-soft POS-location numbers keep their honest header residual.
    expect(body.adjustments).toEqual(ADJUSTMENTS)
  })

  it('ignores name-only master-group keys, omits the param and reports why', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', {
        swiftPosLastCheck: LOOKUP_CHECK,
        swiftPosLocationIds: ['1'],
        swiftPosMasterGroupLocationMap: { '1': ['Food'] },
      }),
    )
    mocks.fetchGroupedSales.mockResolvedValue({ ...REPORT, groupBy: 'day' })

    const body = await (await GET(request(`${REPORT_URL}?groupBy=day`))).json()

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
        venue('A', {
          swiftPosLastCheck: LOOKUP_CHECK,
          swiftPosLocationIds: ['1'],
          swiftPosMasterGroupLocationMap: { '1': ['10'] },
        }),
      )
      .mockResolvedValueOnce(
        venue('A', {
          swiftPosLastCheck: LOOKUP_CHECK,
          swiftPosLocationIds: ['1'],
          swiftPosMasterGroupLocationMap: { '1': ['20'] },
        }),
      )
    mocks.fetchGroupedSales.mockResolvedValue({
      ...REPORT,
      groupBy: 'day',
      attribution: 'mastergroup',
    })

    const first = await GET(request(`${REPORT_URL}?groupBy=day`))
    const second = await GET(request(`${REPORT_URL}?groupBy=day`))

    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(2)
    expect(mocks.fetchGroupedSales.mock.calls[0][1]).toMatchObject({ attribute: '10:1' })
    expect(mocks.fetchGroupedSales.mock.calls[1][1]).toMatchObject({ attribute: '20:1' })
    expect((await second.json()).cached).toBe(false)
  })
})

describe('GET /api/admin/swiftpos/sales/report day-row range clip (#578)', () => {
  const dayRow = (key: string, gross: number) => ({
    key,
    label: key,
    gross,
    net: gross,
    gst: 0,
    receipts: 1,
    qty: 1,
    avg: gross,
  })

  it('clips out-of-range day rows to from..to, keeps vendor totals and reports outsideRange + warning', async () => {
    mocks.fetchGroupedSales.mockResolvedValue({
      ...REPORT,
      groupBy: 'day',
      rows: [
        dayRow('2026-10-18', 120),
        dayRow('2026-11-29', 30),
        dayRow('2026-11-30', 500),
        dayRow('2026-12-15', 400),
        dayRow('2026-12-16', 20),
      ],
      totals: TOTALS,
      adjustments: ADJUSTMENTS,
    })

    const res = await GET(
      request(`${REPORT_URL}?from=2026-11-30&to=2026-12-15&groupBy=day`),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.rows.map((row: { key: string }) => row.key)).toEqual([
      '2026-11-30',
      '2026-12-15',
    ])
    expect(body.outsideRange).toEqual({ count: 3, gross: 170 })
    // Vendor totals stay the receipt-range truth, never re-summed from clipped rows.
    expect(body.totals).toEqual(TOTALS)
    expect(body.totalsSource).toBe('VENDOR')
    expect(body.adjustments).toEqual(ADJUSTMENTS)
    expect(body.warnings).toContain(
      '3 DAY ROWS OUTSIDE 11-30..12-15 HIDDEN — DAY BUCKETS USE SOLD TIME, TOTALS USE RECEIPT TIME',
    )
  })

  it('leaves non-day groups and in-range day rows untouched', async () => {
    mocks.fetchGroupedSales.mockResolvedValue({ ...REPORT, groupBy: 'product', rows: ROWS })
    const product = await GET(
      request(`${REPORT_URL}?from=2026-11-30&to=2026-12-15&groupBy=product`),
    )
    const productBody = await product.json()
    expect(productBody.rows).toEqual(ROWS)
    expect(productBody.outsideRange).toEqual({ count: 0, gross: 0 })
    expect(productBody.warnings.join(' ')).not.toContain('HIDDEN')

    resetSwiftPosRouteCaches()
    mocks.fetchGroupedSales.mockResolvedValue({
      ...REPORT,
      groupBy: 'day',
      rows: [dayRow('2026-12-01', 50)],
    })
    const day = await GET(request(`${REPORT_URL}?from=2026-12-01&to=2026-12-01`))
    const dayBody = await day.json()
    expect(dayBody.rows.map((row: { key: string }) => row.key)).toEqual(['2026-12-01'])
    expect(dayBody.outsideRange).toEqual({ count: 0, gross: 0 })
    expect(dayBody.warnings).toEqual([])
  })

  it('clips after the per-location merge and keeps the merged vendor totals', async () => {
    mocks.fetchGroupedSales.mockImplementation(
      (_connection: unknown, query: { groupBy: string; location?: number }) =>
        Promise.resolve({
          ...REPORT,
          groupBy: query.groupBy,
          rows:
            query.location === 1
              ? [dayRow('2026-11-29', 25), dayRow('2026-11-30', 300)]
              : [dayRow('2026-12-15', 200), dayRow('2026-12-16', 10)],
          totals: query.location === 1 ? { ...TOTALS, gross: 325 } : { ...TOTALS, gross: 210 },
          adjustments: { gross: 1, net: 1, gst: 0 },
        }),
    )

    const res = await GET(
      request(`${REPORT_URL}?from=2026-11-30&to=2026-12-15&location=1&location=2`),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.rows.map((row: { key: string }) => row.key)).toEqual([
      '2026-11-30',
      '2026-12-15',
    ])
    expect(body.outsideRange).toEqual({ count: 2, gross: 35 })
    expect(body.totals.gross).toBe(535)
    expect(body.totalsSource).toBe('VENDOR')
  })
})

describe('GET /api/admin/swiftpos/sales/report actual vs budget (#625)', () => {
  const budgetDayRow = (
    date: string,
    isWorkingDay: boolean,
    allocations: Array<{ name: string; amount: number }>,
  ) => ({
    date: new Date(`${date}T00:00:00.000Z`),
    isWorkingDay,
    allocations: allocations.map((entry) => ({
      amount: entry.amount,
      category: { name: entry.name },
    })),
  })

  const dayRow = (key: string, gross: number) => ({
    key,
    label: key,
    gross,
    net: gross,
    gst: 0,
    receipts: 1,
    qty: 1,
    avg: gross,
  })

  it('returns budget only for groupBy=day, reads live venue budgets after the vendor cache and echoes days', async () => {
    mocks.prisma.budgetDay.findMany.mockResolvedValue([
      budgetDayRow('2026-12-15', true, [
        { name: 'REVENUE', amount: 800 },
        { name: 'COGS', amount: 200 },
      ]),
    ])
    const res = await GET(request(`${REPORT_URL}?from=2026-12-14&to=2026-12-15&groupBy=day`))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.budget).toMatchObject({
      access: true,
      state: 'OK',
      from: '2026-12-14',
      to: '2026-12-15',
      total: 800,
      missingDayCount: 1,
    })
    expect(body.budget.days).toEqual([
      { date: '2026-12-14', amount: null, closed: false },
      { date: '2026-12-15', amount: 800, closed: false },
    ])
    expect(mocks.canAccessAtVenue).toHaveBeenCalledWith(
      expect.anything(),
      'A',
      'performance.budget.view',
    )
    expect(mocks.prisma.budgetDay.findMany).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.budgetDay.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          date: {
            gte: new Date('2026-12-14T00:00:00.000Z'),
            lte: new Date('2026-12-15T00:00:00.000Z'),
          },
          period: { venueId: 'A', deletedAt: null },
        },
      }),
    )

    resetSwiftPosRouteCaches()
    mocks.prisma.budgetDay.findMany.mockClear()
    mocks.canAccessAtVenue.mockClear()
    const nonDay = await GET(request(`${REPORT_URL}?groupBy=product`))
    const nonDayBody = await nonDay.json()
    expect(nonDayBody.state).toBe('OK')
    expect(nonDayBody).not.toHaveProperty('budget')
    expect(mocks.prisma.budgetDay.findMany).not.toHaveBeenCalled()
    expect(mocks.canAccessAtVenue).not.toHaveBeenCalledWith(
      expect.anything(),
      'A',
      'performance.budget.view',
    )
  })

  it('returns NO_ACCESS with no amounts when performance.budget.view is missing', async () => {
    mocks.canAccessAtVenue.mockImplementation(
      (_session: unknown, _venueId: string, key: string) =>
        Promise.resolve(key !== 'performance.budget.view'),
    )
    mocks.prisma.budgetDay.findMany.mockResolvedValue([
      budgetDayRow('2026-12-15', true, [{ name: 'REVENUE', amount: 987.65 }]),
    ])
    const res = await GET(request(REPORT_URL))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.rows).toEqual(ROWS)
    expect(body.budget).toEqual({ access: false, state: 'NO_ACCESS' })
    expect(JSON.stringify(body.budget)).not.toContain('987.65')
    expect(mocks.prisma.budgetDay.findMany).not.toHaveBeenCalled()
  })

  it('fails soft to NO_ACCESS without breaking sales when the permission check or budget read throws', async () => {
    const original = mocks.canAccessAtVenue.getMockImplementation()
    mocks.canAccessAtVenue.mockImplementation(
      (_session: unknown, _venueId: string, key: string) =>
        key === 'performance.budget.view'
          ? Promise.reject(new Error('permission lookup failed'))
          : Promise.resolve(true),
    )
    const permissionFailed = await GET(request(REPORT_URL))
    const permissionBody = await permissionFailed.json()
    expect(permissionFailed.status).toBe(200)
    expect(permissionBody.state).toBe('OK')
    expect(permissionBody.rows).toEqual(ROWS)
    expect(permissionBody.budget).toEqual({ access: false, state: 'NO_ACCESS' })
    expect(mocks.prisma.budgetDay.findMany).not.toHaveBeenCalled()

    if (original) mocks.canAccessAtVenue.mockImplementation(original)
    else mocks.canAccessAtVenue.mockResolvedValue(true)
    resetSwiftPosRouteCaches()
    mocks.prisma.budgetDay.findMany.mockRejectedValue(new Error('budget db down'))
    const dbFailed = await GET(request(REPORT_URL))
    const dbBody = await dbFailed.json()
    expect(dbFailed.status).toBe(200)
    expect(dbBody.state).toBe('OK')
    expect(dbBody.totals).toEqual(TOTALS)
    expect(dbBody.budget).toEqual({ access: false, state: 'NO_ACCESS' })
  })

  it('reads budgets fresh on cached sales responses and on ?refresh=1', async () => {
    mocks.prisma.budgetDay.findMany.mockResolvedValueOnce([
      budgetDayRow('2026-12-15', true, [{ name: 'REVENUE', amount: 500 }]),
    ])
    const first = await GET(request(REPORT_URL))
    const firstBody = await first.json()
    expect(firstBody.cached).toBe(false)
    expect(firstBody.budget.total).toBe(500)

    mocks.prisma.budgetDay.findMany.mockResolvedValueOnce([
      budgetDayRow('2026-12-15', true, [{ name: 'REVENUE', amount: 700 }]),
    ])
    const second = await GET(request(REPORT_URL))
    const secondBody = await second.json()
    expect(secondBody.cached).toBe(true)
    expect(secondBody.fetchedAt).toBe(firstBody.fetchedAt)
    expect(secondBody.budget.total).toBe(700)
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.budgetDay.findMany).toHaveBeenCalledTimes(2)

    mocks.prisma.budgetDay.findMany.mockResolvedValueOnce([
      budgetDayRow('2026-12-15', false, [{ name: 'REVENUE', amount: 900 }]),
    ])
    const refreshed = await GET(request(`${REPORT_URL}?refresh=1`))
    const refreshedBody = await refreshed.json()
    expect(refreshedBody.cached).toBe(false)
    expect(refreshedBody.budget.total).toBe(0)
    expect(refreshedBody.budget.state).toBe('ZERO_BUDGET')
    expect(refreshedBody.budget.days[0]).toMatchObject({ date: '2026-12-15', amount: 0, closed: true })
    expect(mocks.fetchGroupedSales).toHaveBeenCalledTimes(2)
    expect(mocks.prisma.budgetDay.findMany).toHaveBeenCalledTimes(3)
  })

  it('returns NO_BUDGET with missingDayCount when the venue has no live BudgetDay rows in range', async () => {
    const res = await GET(request(`${REPORT_URL}?from=2026-12-14&to=2026-12-15`))
    const body = await res.json()
    expect(body.budget).toMatchObject({
      access: true,
      state: 'NO_BUDGET',
      from: '2026-12-14',
      to: '2026-12-15',
      total: null,
      missingDayCount: 2,
    })
    expect(body.budget.days).toEqual([
      { date: '2026-12-14', amount: null, closed: false },
      { date: '2026-12-15', amount: null, closed: false },
    ])
  })

  it('keeps day rows clipped and totals untouched while comparison uses vendor totals', async () => {
    mocks.fetchGroupedSales.mockResolvedValue({
      ...REPORT,
      groupBy: 'day',
      rows: [dayRow('2026-12-14', 100), dayRow('2026-12-15', 400), dayRow('2026-12-16', 999)],
      totals: TOTALS,
    })
    mocks.prisma.budgetDay.findMany.mockResolvedValue([
      budgetDayRow('2026-12-14', true, [{ name: 'REVENUE', amount: 1000 }]),
      budgetDayRow('2026-12-15', true, [{ name: 'REVENUE', amount: 1000 }]),
    ])
    const res = await GET(request(`${REPORT_URL}?from=2026-12-14&to=2026-12-15`))
    const body = await res.json()
    expect(body.rows.map((row: { key: string }) => row.key)).toEqual([
      '2026-12-14',
      '2026-12-15',
    ])
    expect(body.outsideRange).toEqual({ count: 1, gross: 999 })
    expect(body.totals).toEqual(TOTALS)
    expect(body.budget.total).toBe(2000)
    expect(body.budget.days).toHaveLength(2)
  })
})

describe('GET /api/admin/swiftpos/sales/report discounts + promotionPricing (#671)', () => {
  const DISCOUNTS = [
    { kind: 'discount', id: 11, lines: 4, receipts: 3, amount: 12.5 },
    { kind: 'mixmatch', id: 2, lines: 6, receipts: 3, amount: 45 },
    { kind: 'promotion', id: 18, lines: 12, receipts: 8, amount: 45 },
  ]
  const PRICING = {
    lines: 12,
    actualGross: 180,
    standardGross: 225,
    discount: 45,
  }

  it('requests discounts=true and surfaces the additive blocks without changing totals', async () => {
    mocks.fetchGroupedSales.mockResolvedValue({
      ...REPORT,
      discounts: DISCOUNTS,
      promotionPricing: PRICING,
    })

    const res = await GET(request(REPORT_URL))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(mocks.fetchGroupedSales).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ discounts: true }),
    )
    expect(body.state).toBe('OK')
    expect(body.discounts).toEqual(DISCOUNTS)
    expect(body.promotionPricing).toEqual(PRICING)
    // Existing totals / reconciliation untouched.
    expect(body.totals).toEqual(TOTALS)
    expect(body.adjustments).toEqual(ADJUSTMENTS)
  })

  it('passes through null when an older build omits discounts / promotionPricing', async () => {
    const res = await GET(request(REPORT_URL))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.discounts).toBeNull()
    expect(body.promotionPricing).toBeNull()
    expect(body.totals).toEqual(TOTALS)
  })

  it('merges discounts per selected location (sums lines/receipts/amount by kind+id)', async () => {
    mocks.fetchGroupedSales.mockImplementation(
      (_connection: unknown, query: { groupBy: string; location?: number }) =>
        Promise.resolve({
          ...REPORT,
          groupBy: query.groupBy,
          rows: [{ ...ROWS[0], key: String(query.location ?? 1) }],
          totals: TOTALS,
          discounts:
            query.location === 2
              ? [{ kind: 'discount', id: 11, lines: 1, receipts: 1, amount: 2.5 }]
              : [{ kind: 'discount', id: 11, lines: 3, receipts: 2, amount: 10 }],
          promotionPricing:
            query.location === 2
              ? null
              : { lines: 4, actualGross: 60, standardGross: 75, discount: 15 },
        }),
    )

    const res = await GET(request(`${REPORT_URL}?location=1&location=2`))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.discounts).toEqual([
      { kind: 'discount', id: 11, lines: 4, receipts: 3, amount: 12.5 },
    ])
    expect(body.promotionPricing).toEqual({
      lines: 4,
      actualGross: 60,
      standardGross: 75,
      discount: 15,
    })
  })

  it('omits the blocks when a configured location subset recomputes totals from kept rows', async () => {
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
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', { swiftPosLastCheck: LOOKUP_CHECK, swiftPosLocationIds: ['1'] }),
    )
    mocks.fetchGroupedSales.mockResolvedValue({
      ...REPORT,
      groupBy: 'location',
      rows: [ROWS[0], outsideRow],
      totals: { gross: 2300, net: 2000, gst: 300, receipts: 59, qty: 118, avg: 38.98 },
      discounts: DISCOUNTS,
      promotionPricing: PRICING,
    })

    const res = await GET(request(`${REPORT_URL}?groupBy=location`))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.discounts).toBeNull()
    expect(body.promotionPricing).toBeNull()
    expect(body.totalsSource).toBe('ROWS')
  })
})

