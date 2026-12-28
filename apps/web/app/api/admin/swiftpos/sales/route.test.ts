import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  fetchProductSales: vi.fn(),
  resolveSwiftPosIdentity: vi.fn(),
  computeSwiftPosConsumption: vi.fn(),
  prisma: {
    venue: { findUnique: vi.fn() },
    menuItem: { findMany: vi.fn() },
  },
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess: mocks.guardAccess }))
// Keep the real SwiftPosHttpError / isSwiftPosAuthFailure; replace only the fetch.
vi.mock('@/lib/swiftpos.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/swiftpos.server')>()
  return { ...actual, fetchProductSales: mocks.fetchProductSales }
})
vi.mock('@/lib/swiftpos-identity.server', () => ({
  resolveSwiftPosIdentity: mocks.resolveSwiftPosIdentity,
}))
vi.mock('@/lib/swiftpos-consumption.server', () => ({
  computeSwiftPosConsumption: mocks.computeSwiftPosConsumption,
}))

import { SwiftPosHttpError } from '@/lib/swiftpos.server'
import { GET } from './route'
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
  swiftPosBaseUrl: `http://swift-${id.toLowerCase()}:5080`,
  swiftPosAuthMode: 'NONE',
  swiftPosAuthToken: null,
  timezone: 'Pacific/Auckland',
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

const ITEMS = [
  { id: 'm1', name: 'ASAHI TAP', swiftPosId: 'TAP ASAHI', serves: [] },
  { id: 'm2', name: 'ASAHI JUG', swiftPosId: 'tap asahi', serves: [] },
  { id: 'm3', name: 'HEINEKEN', swiftPosId: 'BTL HEINEKEN', serves: [] },
]

const sale = (inventoryCode: string, qty: number) => ({
  inventoryCode,
  label: inventoryCode,
  qty,
  gross: qty * 10,
  net: qty * 9,
})

beforeEach(() => {
  vi.clearAllMocks()
  resetSwiftPosRouteCaches()
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.resolveSwiftPosIdentity.mockResolvedValue(OK_IDENTITY)
  mocks.fetchProductSales.mockResolvedValue({ sales: [], truncated: false })
  mocks.prisma.menuItem.findMany.mockResolvedValue(ITEMS)
  // A = the admin's home venue; B is also accessible.
  mocks.prisma.venue.findUnique.mockImplementation(({ where }: { where: { id: string } }) =>
    Promise.resolve(venue(where.id)),
  )
})

describe('GET /api/admin/swiftpos/sales hardening', () => {
  it('requires a session', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect((await GET(request('/api/admin/swiftpos/sales'))).status).toBe(401)
  })

  it('rejects a malformed date (400) without touching SwiftDOSnet', async () => {
    const res = await GET(
      request('/api/admin/swiftpos/sales?from=2026-13-01&to=2026-12-02'),
    )
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('FROM MUST BE A YYYY-MM-DD DATE')
    expect(mocks.fetchProductSales).not.toHaveBeenCalled()
  })

  it('rejects from after to (400)', async () => {
    const res = await GET(
      request('/api/admin/swiftpos/sales?from=2026-11-30&to=2026-11-01'),
    )
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('FROM MUST NOT BE AFTER TO')
    expect(mocks.fetchProductSales).not.toHaveBeenCalled()
  })

  it('uses the manager active venue, not the requested home venue', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A', 'B']))

    const res = await GET(
      request('/api/admin/swiftpos/sales?from=2026-11-01&to=2026-11-02', {
        'admin-active-venue': 'B',
      }),
    )

    expect(res.status).toBe(200)
    expect((await res.json()).from).toBe('2026-11-01')
    expect(mocks.prisma.venue.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'B' } }),
    )
    expect(mocks.fetchProductSales).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-b:5080' }),
      '2026-11-01',
      '2026-11-02',
      expect.objectContaining({ location: null, terminal: null }),
    )
    expect(mocks.prisma.menuItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'B', deletedAt: null } }),
    )
  })

  it('refuses an admin venue that is not accessible', async () => {
    const res = await GET(request('/api/admin/swiftpos/sales?venueId=C'))
    expect(res.status).toBe(403)
    expect(mocks.fetchProductSales).not.toHaveBeenCalled()
  })

  it('blocks on an identity mismatch before firing the sales request', async () => {
    mocks.resolveSwiftPosIdentity.mockResolvedValue({
      status: 'MISMATCH',
      service: 'OtherPOS',
      apiVersion: '1',
      authMode: 'none',
      message: 'NOT A SWIFTDOSNET ENDPOINT',
      canProceed: false,
    })

    const res = await GET(
      request('/api/admin/swiftpos/sales?from=2026-11-01&to=2026-11-02'),
    )

    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe('NOT A SWIFTDOSNET ENDPOINT')
    expect(mocks.fetchProductSales).not.toHaveBeenCalled()
  })

  it('surfaces duplicate codes and ambiguous sales instead of picking one product', async () => {
    mocks.fetchProductSales.mockResolvedValue({
      truncated: false,
      sales: [sale('TAP ASAHI', 4), sale('BTL HEINEKEN', 2)],
    })

    const res = await GET(
      request('/api/admin/swiftpos/sales?from=2026-11-01&to=2026-11-02'),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.matchedQty).toBe(2)
    expect(body.matched.map((m: { itemName: string }) => m.itemName)).toEqual(['HEINEKEN'])
    expect(body.duplicates).toEqual([
      {
        code: 'TAP ASAHI',
        items: [
          { id: 'm1', name: 'ASAHI TAP' },
          { id: 'm2', name: 'ASAHI JUG' },
        ],
      },
    ])
    expect(body.ambiguous).toHaveLength(1)
    expect(body.ambiguous[0].sale.inventoryCode).toBe('TAP ASAHI')
    expect(body.ambiguous[0].candidates).toHaveLength(2)
  })
})

describe('GET /api/admin/swiftpos/sales multi-location', () => {
  it('keeps the single-call response shape when no filter is given', async () => {
    mocks.fetchProductSales.mockResolvedValue({ sales: [sale('BTL HEINEKEN', 2)], truncated: false })

    const res = await GET(request('/api/admin/swiftpos/sales?from=2026-11-01&to=2026-11-02'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(mocks.fetchProductSales).toHaveBeenCalledTimes(1)
    expect(body).toMatchObject({
      from: '2026-11-01',
      to: '2026-11-02',
      totalQty: 2,
      matchedQty: 2,
      calls: 1,
      partial: false,
      truncated: false,
      complete: true,
      filter: { locations: [], terminals: [] },
    })
    expect(body.groups).toHaveLength(1)
    expect(body.groups[0]).toMatchObject({
      label: 'ALL LOCATIONS — ALL TERMINALS',
      locationId: null,
      terminalId: null,
      ok: true,
      totalQty: 2,
      rows: 1,
    })
    expect(body.failures).toEqual([])
  })

  it('makes one call per location × terminal combination and merges by code', async () => {
    mocks.fetchProductSales.mockImplementation(
      (_base: string, _from: string, _to: string, filter: { location: number | null }) =>
        Promise.resolve({
          // The same product at both locations must become one combined line.
          sales: [sale('BTL HEINEKEN', filter.location === 1 ? 2 : 3)],
          truncated: false,
        }),
    )

    const res = await GET(
      request('/api/admin/swiftpos/sales?from=2026-11-01&to=2026-11-02&location=1&location=2&terminal=5'),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(mocks.fetchProductSales).toHaveBeenCalledTimes(2)
    expect(mocks.fetchProductSales).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ baseUrl: 'http://swift-a:5080' }),
      '2026-11-01',
      '2026-11-02',
      expect.objectContaining({ location: 1, terminal: 5 }),
    )
    expect(mocks.fetchProductSales).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ baseUrl: 'http://swift-a:5080' }),
      '2026-11-01',
      '2026-11-02',
      expect.objectContaining({ location: 2, terminal: 5 }),
    )
    expect(body.filter).toEqual({ locations: [1, 2], terminals: [5] })
    expect(body.calls).toBe(2)
    expect(body.complete).toBe(true)
    expect(body.totalQty).toBe(5)
    expect(body.matched).toHaveLength(1)
    expect(body.matched[0].qty).toBe(5)
    expect(body.groups).toHaveLength(2)
    expect(body.groups.map((g: { locationId: number }) => g.locationId)).toEqual([1, 2])
  })

  it('labels the groups from the snapshot lookups when they are cached', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', {
        swiftPosLastCheck: {
          options: {
            locations: [{ id: '1', name: 'MAIN BAR' }],
            terminals: [{ id: '5', name: 'TILL 5' }],
          },
        },
      }),
    )

    const res = await GET(
      request('/api/admin/swiftpos/sales?from=2026-11-01&to=2026-11-02&location=1&terminal=5'),
    )
    const body = await res.json()

    expect(body.groups[0]).toMatchObject({
      label: 'MAIN BAR — TILL 5',
      locationName: 'MAIN BAR',
      terminalName: 'TILL 5',
    })
  })

  it('rejects a non-numeric location instead of dropping it from the total', async () => {
    const res = await GET(
      request('/api/admin/swiftpos/sales?from=2026-11-01&to=2026-11-02&location=MAIN'),
    )
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('LOCATION MUST BE A POSITIVE NUMBER')
    expect(mocks.fetchProductSales).not.toHaveBeenCalled()
  })

  it('rejects more than 16 combinations with a 422 and no calls', async () => {
    const params = Array.from({ length: 17 }, (_, i) => `location=${i + 1}`).join('&')
    const res = await GET(
      request(`/api/admin/swiftpos/sales?from=2026-11-01&to=2026-11-02&${params}`),
    )

    expect(res.status).toBe(422)
    expect((await res.json()).error).toContain('TOO MANY LOCATION/TERMINAL COMBINATIONS (17)')
    expect(mocks.fetchProductSales).not.toHaveBeenCalled()
  })

  it('reports one failed combination as partial and never sums it into the total', async () => {
    mocks.fetchProductSales.mockImplementation(
      (_base: string, _from: string, _to: string, filter: { location: number | null }) =>
        filter.location === 2
          ? Promise.reject(new Error('SwiftDOSnet returned 503 — SQL is down'))
          : Promise.resolve({ sales: [sale('BTL HEINEKEN', 4)], truncated: false }),
    )

    const res = await GET(
      request('/api/admin/swiftpos/sales?from=2026-11-01&to=2026-11-02&location=1&location=2'),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.partial).toBe(true)
    expect(body.complete).toBe(false)
    expect(body.calls).toBe(2)
    expect(body.totalQty).toBe(4)
    expect(body.failures).toHaveLength(1)
    expect(body.failures[0]).toMatchObject({
      locationId: 2,
      ok: false,
      error: 'SwiftDOSnet returned 503 — SQL is down',
    })
    expect(body.groups[1]).toMatchObject({ ok: false, totalQty: 0, rows: 0 })
  })

  it('aborts the whole report on an auth failure (auth is global, not per location)', async () => {
    mocks.fetchProductSales.mockRejectedValue(
      new SwiftPosHttpError(401, 'SwiftDOSnet returned 401 Unauthorized', 'AUTH_INVALID'),
    )

    const res = await GET(
      request('/api/admin/swiftpos/sales?from=2026-11-01&to=2026-11-02&location=1&location=2'),
    )
    const body = await res.json()

    expect(res.status).toBe(502)
    expect(body.error).toBe('AUTH FAILED — CHECK THE SWIFTPOS TOKEN')
    expect(body.authFailed).toBe(true)
    expect(body.vendorCode).toBe('AUTH_INVALID')
    expect(mocks.prisma.menuItem.findMany).not.toHaveBeenCalled()
  })

  it('aborts on a 403 (scope denied) the same way', async () => {
    mocks.fetchProductSales.mockRejectedValue(
      new SwiftPosHttpError(403, 'SwiftDOSnet returned 403 Forbidden', 'SCOPE_DENIED'),
    )

    const res = await GET(
      request('/api/admin/swiftpos/sales?from=2026-11-01&to=2026-11-02&location=1&location=2'),
    )
    const body = await res.json()

    expect(res.status).toBe(502)
    expect(body.error).toBe('AUTH FAILED — CHECK THE SWIFTPOS TOKEN')
    expect(body.authFailed).toBe(true)
    expect(body.vendorCode).toBe('SCOPE_DENIED')
    expect(mocks.prisma.menuItem.findMany).not.toHaveBeenCalled()
  })

  it('passes the stored Bearer token to the sales call on a TOKEN-mode venue', async () => {
    const token = 'sdos_SalesToken1234'
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', { swiftPosAuthMode: 'TOKEN', swiftPosAuthToken: encryptSecret(token) }),
    )

    const res = await GET(
      request('/api/admin/swiftpos/sales?from=2026-11-01&to=2026-11-02'),
    )

    expect(res.status).toBe(200)
    expect(mocks.fetchProductSales).toHaveBeenCalledWith(
      expect.objectContaining({ authMode: 'TOKEN', authToken: token }),
      '2026-11-01',
      '2026-11-02',
      expect.any(Object),
    )
  })

  it('returns a 502 with every failure when no combination succeeded', async () => {
    mocks.fetchProductSales.mockRejectedValue(new Error('connection refused'))

    const res = await GET(
      request('/api/admin/swiftpos/sales?from=2026-11-01&to=2026-11-02&location=1&location=2'),
    )
    const body = await res.json()

    expect(res.status).toBe(502)
    expect(body.error).toContain('COULD NOT REACH SWIFTDOSNET')
    expect(body.failures).toHaveLength(2)
  })

  it('surfaces a truncated page and never calls the report complete', async () => {
    mocks.fetchProductSales.mockResolvedValue({
      sales: [sale('BTL HEINEKEN', 990)],
      truncated: true,
    })

    const res = await GET(request('/api/admin/swiftpos/sales?from=2026-11-01&to=2026-11-02&location=1'))
    const body = await res.json()

    expect(body.truncated).toBe(true)
    expect(body.complete).toBe(false)
    expect(body.groups[0].truncated).toBe(true)
  })

  it('warns on a range wider than 31 days', async () => {
    const res = await GET(
      request('/api/admin/swiftpos/sales?from=2026-10-01&to=2026-12-31'),
    )
    const body = await res.json()

    expect(body.warnings).toHaveLength(1)
    expect(body.warnings[0]).toContain('WIDE RANGE')
    expect(body.warnings[0]).toContain('1,000 ROWS')
  })

  it('has no warning for a short range', async () => {
    const res = await GET(request('/api/admin/swiftpos/sales?from=2026-11-01&to=2026-11-30'))
    expect((await res.json()).warnings).toEqual([])
  })
})

describe('GET /api/admin/swiftpos/sales trading day (#123)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('blank from/to defaults to the current trading day, not the calendar date', async () => {
    vi.useFakeTimers()
    // 05:30 on the 16th in Pacific/Auckland (NZDT) → still the 15th's trading day.
    vi.setSystemTime(new Date('2026-12-15T16:30:00Z'))

    const res = await GET(request('/api/admin/swiftpos/sales'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.from).toBe('2026-12-15')
    expect(body.to).toBe('2026-12-15')
    expect(mocks.fetchProductSales).toHaveBeenCalledWith(
      expect.any(Object),
      '2026-12-15',
      '2026-12-15',
      expect.any(Object),
    )
    expect(body.tradingDay).toEqual({
      date: '2026-12-15',
      start: '06:00',
      label: 'TRADING DAY 2026-12-15 · 06:00–06:00',
      defaulted: true,
    })
  })

  it('after the trading-day start blank dates resolve to the new trading day', async () => {
    vi.useFakeTimers()
    // 06:05 on the 16th local.
    vi.setSystemTime(new Date('2026-12-15T17:05:00Z'))

    const res = await GET(request('/api/admin/swiftpos/sales'))
    const body = await res.json()

    expect(body.from).toBe('2026-12-16')
    expect(body.to).toBe('2026-12-16')
    expect(body.tradingDay.date).toBe('2026-12-16')
  })

  it('honours the venue trading-day start and keeps explicit from/to unchanged', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-15T17:05:00Z'))
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', { swiftPosTradingDayStart: '08:00' }),
    )

    const blank = await GET(request('/api/admin/swiftpos/sales'))
    expect((await blank.json()).from).toBe('2026-12-15')

    const explicit = await GET(
      request('/api/admin/swiftpos/sales?from=2026-11-01&to=2026-11-02'),
    )
    const explicitBody = await explicit.json()
    expect(explicitBody.from).toBe('2026-11-01')
    expect(explicitBody.to).toBe('2026-11-02')
    expect(explicitBody.tradingDay.defaulted).toBe(false)
  })
})

describe('GET /api/admin/swiftpos/sales vendor cache (#374)', () => {
  const url = '/api/admin/swiftpos/sales?from=2026-11-01&to=2026-11-02'

  it('serves a repeated report from cache without a second vendor call and keeps fetchedAt', async () => {
    mocks.fetchProductSales.mockResolvedValue({ sales: [sale('BTL HEINEKEN', 2)], truncated: false })

    const first = await GET(request(url))
    const firstBody = await first.json()
    const second = await GET(request(url))
    const secondBody = await second.json()

    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(mocks.fetchProductSales).toHaveBeenCalledTimes(1)
    // Guards still run on a cached hit.
    expect(mocks.getServerSession).toHaveBeenCalledTimes(2)
    expect(mocks.guardAccess).toHaveBeenCalledTimes(2)
    expect(secondBody.fetchedAt).toBe(firstBody.fetchedAt)
    expect(secondBody.totalQty).toBe(2)
  })

  it('?refresh=1 bypasses the cache and updates the stored entry', async () => {
    mocks.fetchProductSales.mockResolvedValue({ sales: [sale('BTL HEINEKEN', 2)], truncated: false })
    await GET(request(url))
    await GET(request(url))
    expect(mocks.fetchProductSales).toHaveBeenCalledTimes(1)

    await GET(request(`${url}&refresh=1`))
    expect(mocks.fetchProductSales).toHaveBeenCalledTimes(2)

    await GET(request(url))
    expect(mocks.fetchProductSales).toHaveBeenCalledTimes(2)
  })

  it('misses for a different query or venue', async () => {
    await GET(request(url))
    await GET(request('/api/admin/swiftpos/sales?from=2026-11-01&to=2026-11-03'))
    await GET(request('/api/admin/swiftpos/sales?venueId=B&from=2026-11-01&to=2026-11-02'))
    expect(mocks.fetchProductSales).toHaveBeenCalledTimes(3)
  })

  it('misses when the stored credential changes (fingerprint never uses the raw token)', async () => {
    const tokenA = 'sdos_CacheTokenAAAA'
    const tokenB = 'sdos_CacheTokenBBBB'
    mocks.prisma.venue.findUnique.mockResolvedValueOnce(
      venue('A', { swiftPosAuthMode: 'TOKEN', swiftPosAuthToken: encryptSecret(tokenA) }),
    )
    await GET(request(url))

    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', { swiftPosAuthMode: 'TOKEN', swiftPosAuthToken: encryptSecret(tokenB) }),
    )
    await GET(request(url))

    expect(mocks.fetchProductSales).toHaveBeenCalledTimes(2)
  })

  it('does not cache a failed vendor read', async () => {
    mocks.fetchProductSales.mockRejectedValueOnce(new Error('connection refused'))
    const failed = await GET(request(url))
    expect(failed.status).toBe(502)

    mocks.fetchProductSales.mockResolvedValue({ sales: [sale('BTL HEINEKEN', 1)], truncated: false })
    const second = await GET(request(url))
    expect(second.status).toBe(200)
    expect(mocks.fetchProductSales).toHaveBeenCalledTimes(2)
  })

  it('re-checks identity before a cached hit: MISMATCH returns 409 with no second vendor call', async () => {
    mocks.fetchProductSales.mockResolvedValue({ sales: [sale('BTL HEINEKEN', 2)], truncated: false })
    const first = await GET(request(url))
    expect(first.status).toBe(200)
    expect(mocks.fetchProductSales).toHaveBeenCalledTimes(1)

    mocks.resolveSwiftPosIdentity.mockResolvedValue({
      status: 'MISMATCH',
      service: 'OtherPOS',
      apiVersion: '1',
      authMode: 'none',
      message: 'NOT A SWIFTDOSNET ENDPOINT',
      canProceed: false,
    })
    const second = await GET(request(url))
    expect(second.status).toBe(409)
    expect((await second.json()).error).toBe('NOT A SWIFTDOSNET ENDPOINT')
    expect(mocks.fetchProductSales).toHaveBeenCalledTimes(1)
  })
})

describe('GET /api/admin/swiftpos/sales — shared SwiftPOS source (#423)', () => {
  const SHARED_SOURCE = {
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
      timezone: 'Pacific/Auckland',
      swiftPosBaseUrl: null,
      sharingEnabled: true,
      sharingScopes: { swiftpos: true },
      sharedSwiftPosVenueId: 'SRC',
      sharedSwiftPosVenue: SHARED_SOURCE,
      ...overrides,
    })

  it('uses the source connection and shared trading-day config, never the consumer URL', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(sharedVenue())
    mocks.fetchProductSales.mockResolvedValue({ sales: [sale('BTL HEINEKEN', 2)], truncated: false })

    const res = await GET(request('/api/admin/swiftpos/sales'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(mocks.fetchProductSales).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-source:5080' }),
      expect.any(String),
      expect.any(String),
      expect.any(Object),
    )
    expect(body.tradingDay.start).toBe('07:00')
    expect(body.matchedQty).toBe(2)
  })

  it('fails closed with 409 when the source has not enabled SWIFTPOS (legacy null scopes default OFF)', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(
      sharedVenue({ sharedSwiftPosVenue: { ...SHARED_SOURCE, sharingScopes: null } }),
    )
    const res = await GET(request('/api/admin/swiftpos/sales'))
    expect(res.status).toBe(409)
    expect((await res.json()).error).toContain('NOT SHARING SWIFTPOS')
    expect(mocks.fetchProductSales).not.toHaveBeenCalled()
  })

  it('fails closed when the consumer sharing master gate is off', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(sharedVenue({ sharingEnabled: false }))
    const res = await GET(request('/api/admin/swiftpos/sales'))
    expect(res.status).toBe(409)
    expect((await res.json()).error).toContain('SHARING IS OFF')
    expect(mocks.fetchProductSales).not.toHaveBeenCalled()
  })
})
