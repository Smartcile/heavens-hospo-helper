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
  },
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/permissions', () => ({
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

function session(role: 'ADMIN' | 'MANAGER', homeVenueId: string, availableVenueIds: string[]) {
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
  mocks.prisma.venue.findUnique.mockImplementation(({ where }: { where: { id: string } }) =>
    Promise.resolve(venue(where.id, { swiftPosLastCheck: LOOKUP_CHECK })),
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
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A', 'B']))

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

  it('returns SELECT_VENUE (200, no vendor call) for ADMIN on ALL VENUES', async () => {
    const res = await GET(
      request('/api/admin/swiftpos/sales/summary', { 'admin-active-venue': 'all' }),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('SELECT_VENUE')
    expect(body.code).toBe('VENUE_REQUIRED')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
    expect(mocks.resolveSwiftPosIdentity).not.toHaveBeenCalled()
    expect(mocks.fetchGroupedSales).not.toHaveBeenCalled()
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
