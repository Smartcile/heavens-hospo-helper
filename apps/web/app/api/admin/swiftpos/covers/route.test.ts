import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  fetchCoversReport: vi.fn(),
  resolveSwiftPosIdentity: vi.fn(),
  prisma: {
    venue: { findUnique: vi.fn() },
  },
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess: mocks.guardAccess }))
// Keep the real SwiftPosHttpError / auth mapping; replace only the vendor fetch.
vi.mock('@/lib/swiftpos.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/swiftpos.server')>()
  return { ...actual, fetchCoversReport: mocks.fetchCoversReport }
})
vi.mock('@/lib/swiftpos-identity.server', () => ({
  resolveSwiftPosIdentity: mocks.resolveSwiftPosIdentity,
}))

import { GET } from './route'
import { SwiftPosHttpError } from '@/lib/swiftpos.server'
import { SWIFTPOS_COVERS_UNAVAILABLE_MESSAGE } from '@/lib/swiftpos-covers.server'
import { encryptSecret } from '@/lib/secret-encryption.server'
import { resetSwiftPosRouteCaches } from '@/lib/swiftpos-route-cache.server'
import { getTodayDate } from '@/lib/utils'
import { formatDateKey } from '@/lib/scheduling'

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

const ROW = {
  key: '2026-11-01',
  label: '2026-11-01',
  adultCovers: 20,
  childCovers: 3,
  covers: 23,
  receipts: 10,
  coversPerReceipt: 2.3,
  gross: 460.5,
  avgSpendPerCover: 20.02,
}

const TOTALS = { ...ROW, key: 'TOTAL', label: 'Total' }

const REPORT = {
  groupBy: 'day',
  rows: [ROW],
  totals: TOTALS,
  comparison: null,
  truncated: false,
}

const COMPARISON_REPORT = {
  ...REPORT,
  comparison: {
    from: '2026-10-02',
    to: '2026-10-31',
    rows: [{ ...ROW, covers: 20, receipts: 9 }],
    totals: { ...TOTALS, covers: 20, receipts: 9 },
  },
  truncated: true,
}

beforeEach(() => {
  vi.clearAllMocks()
  resetSwiftPosRouteCaches()
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.resolveSwiftPosIdentity.mockResolvedValue(OK_IDENTITY)
  mocks.fetchCoversReport.mockResolvedValue(REPORT)
  mocks.prisma.venue.findUnique.mockImplementation(({ where }: { where: { id: string } }) =>
    Promise.resolve(venue(where.id)),
  )
})

describe('GET /api/admin/swiftpos/covers guards and venue scope', () => {
  it('requires a session', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect((await GET(request('/api/admin/swiftpos/covers'))).status).toBe(401)
  })

  it('returns the guardAccess denial', async () => {
    mocks.guardAccess.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 }),
    )
    const res = await GET(request('/api/admin/swiftpos/covers'))
    expect(res.status).toBe(403)
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
    expect(mocks.fetchCoversReport).not.toHaveBeenCalled()
  })

  it('uses the manager active venue, not the requested home venue', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A', 'B']))

    const res = await GET(
      request('/api/admin/swiftpos/covers?from=2026-11-01&to=2026-11-02', {
        'admin-active-venue': 'B',
      }),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.venueId).toBe('B')
    expect(body.venueName).toBe('VENUE B')
    expect(mocks.prisma.venue.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'B' } }),
    )
    expect(mocks.fetchCoversReport).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-b:5080' }),
      expect.objectContaining({ from: '2026-11-01', to: '2026-11-02' }),
    )
  })

  it('lets an admin read an accessible venue and refuses an inaccessible one', async () => {
    const ok = await GET(request('/api/admin/swiftpos/covers?venueId=B'))
    expect(ok.status).toBe(200)
    expect((await ok.json()).venueId).toBe('B')

    const refused = await GET(request('/api/admin/swiftpos/covers?venueId=C'))
    expect(refused.status).toBe(403)
    expect(mocks.fetchCoversReport).toHaveBeenCalledTimes(1)
  })

  it('returns 404 when the venue does not exist', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(null)
    const res = await GET(request('/api/admin/swiftpos/covers'))
    expect(res.status).toBe(404)
    expect(mocks.fetchCoversReport).not.toHaveBeenCalled()
  })

  it('returns 400 when the venue has no SwiftDOSnet URL', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(venue('A', { swiftPosBaseUrl: null }))
    const res = await GET(request('/api/admin/swiftpos/covers'))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('SWIFTPOS NOT CONNECTED')
    expect(mocks.resolveSwiftPosIdentity).not.toHaveBeenCalled()
    expect(mocks.fetchCoversReport).not.toHaveBeenCalled()
  })

  it('blocks on an identity mismatch before the cache or vendor call', async () => {
    mocks.resolveSwiftPosIdentity.mockResolvedValue(MISMATCH_IDENTITY)
    const res = await GET(request('/api/admin/swiftpos/covers?from=2026-11-01&to=2026-11-02'))
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe('NOT A SWIFTDOSNET ENDPOINT')
    expect(mocks.fetchCoversReport).not.toHaveBeenCalled()
  })
})

describe('GET /api/admin/swiftpos/covers query validation', () => {
  it('defaults blank dates to venue-local today', async () => {
    const res = await GET(request('/api/admin/swiftpos/covers'))
    const body = await res.json()
    const today = formatDateKey(getTodayDate('Pacific/Auckland'))

    expect(res.status).toBe(200)
    expect(body.from).toBe(today)
    expect(body.to).toBe(today)
    expect(mocks.fetchCoversReport).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ from: today, to: today, groupBy: 'day' }),
    )
  })

  it('rejects malformed or conflicting queries (400) before any vendor call', async () => {
    const cases: Array<[string, string]> = [
      ['from=2026-13-01&to=2026-12-02', 'FROM MUST BE A YYYY-MM-DD DATE'],
      ['from=2026-11-30&to=2026-11-01', 'FROM MUST NOT BE AFTER TO'],
      ['groupBy=week', 'GROUPBY MUST BE ONE OF DAY, MONTH, DOW, HOUR, LOCATION, TERMINAL, CLERK'],
      ['location=1&location=2', 'LOCATION MUST BE A SINGLE VALUE'],
      ['location=1,2', 'LOCATION MUST BE A SINGLE VALUE'],
      ['location=0', 'LOCATION MUST BE A WHOLE NUMBER FROM 1 TO 32767'],
      ['terminal=5&terminal=6', 'TERMINAL MUST BE A SINGLE VALUE'],
      ['clerk=1,2', 'CLERK MUST BE A SINGLE VALUE'],
      ['table=-1', 'TABLE MUST BE A WHOLE NUMBER FROM 0 TO 2147483647'],
      [
        'from=2026-11-01&to=2026-11-30&compareFrom=2026-10-01',
        'PROVIDE BOTH COMPARE FROM AND COMPARE TO, OR NEITHER',
      ],
      [
        'from=2026-11-01&to=2026-11-30&compareFrom=2026-10-31&compareTo=2026-10-01',
        'COMPARE FROM MUST BE BEFORE COMPARE TO',
      ],
      [
        'from=2026-11-01&to=2026-11-30&compareFrom=2026-11-15&compareTo=2026-11-25',
        'COMPARE WINDOW MUST NOT OVERLAP THE CURRENT RANGE',
      ],
      [
        'venueId=A&refresh=1&media=1',
        'MEDIA FILTER IS NOT SUPPORTED FOR COVERS — COVERS ARE A RECEIPT-HEADER FACT',
      ],
      [
        'category=DRINKS',
        'CATEGORY FILTER IS NOT SUPPORTED FOR COVERS — COVERS ARE A RECEIPT-HEADER FACT',
      ],
      [
        'product=ABC',
        'PRODUCT FILTER IS NOT SUPPORTED FOR COVERS — COVERS ARE A RECEIPT-HEADER FACT',
      ],
    ]
    for (const [query, error] of cases) {
      const res = await GET(request(`/api/admin/swiftpos/covers?${query}`))
      expect(res.status).toBe(400)
      expect((await res.json()).error).toContain(error)
      expect(mocks.resolveSwiftPosIdentity).not.toHaveBeenCalled()
      expect(mocks.fetchCoversReport).not.toHaveBeenCalled()
    }
  })

  it('passes the validated query through and returns the success envelope', async () => {
    mocks.fetchCoversReport.mockResolvedValue(COMPARISON_REPORT)
    const res = await GET(
      request(
        '/api/admin/swiftpos/covers?from=2026-11-01&to=2026-11-02&groupBy=clerk&location=1&terminal=5&clerk=2&table=0&compareFrom=2026-10-01&compareTo=2026-10-31',
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(mocks.fetchCoversReport).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-a:5080' }),
      {
        from: '2026-11-01',
        to: '2026-11-02',
        groupBy: 'clerk',
        location: 1,
        terminal: 5,
        clerk: 2,
        table: 0,
        compareFrom: '2026-10-01',
        compareTo: '2026-10-31',
      },
    )
    expect(body).toMatchObject({
      venueId: 'A',
      venueName: 'VENUE A',
      from: '2026-11-01',
      to: '2026-11-02',
      groupBy: 'clerk',
      filter: { location: 1, terminal: 5, clerk: 2, table: 0 },
      compare: { from: '2026-10-01', to: '2026-10-31' },
      rows: [ROW],
      totals: TOTALS,
      comparison: COMPARISON_REPORT.comparison,
      truncated: true,
      cached: false,
    })
    expect(typeof body.durationMs).toBe('number')
    expect(typeof body.fetchedAt).toBe('string')
    expect(Number.isNaN(new Date(body.fetchedAt).getTime())).toBe(false)
  })
})

describe('GET /api/admin/swiftpos/covers error mapping', () => {
  const url = '/api/admin/swiftpos/covers?from=2026-11-01&to=2026-11-02'

  it('maps auth failures to 502 authFailed with the vendor code and no vendor body', async () => {
    mocks.fetchCoversReport.mockRejectedValue(
      new SwiftPosHttpError(401, 'SwiftDOSnet returned 401 Unauthorized', 'AUTH_INVALID'),
    )
    const res = await GET(request(url))
    const body = await res.json()

    expect(res.status).toBe(502)
    expect(body.error).toBe('AUTH FAILED — CHECK THE SWIFTPOS TOKEN')
    expect(body.authFailed).toBe(true)
    expect(body.vendorCode).toBe('AUTH_INVALID')
    expect(body).not.toHaveProperty('rows')
  })

  it('maps a vendor 404 to a clear 502 unavailable message', async () => {
    mocks.fetchCoversReport.mockRejectedValue(
      new SwiftPosHttpError(404, 'SwiftDOSnet returned 404 Not Found'),
    )
    const res = await GET(request(url))
    expect(res.status).toBe(502)
    expect((await res.json()).error).toBe(SWIFTPOS_COVERS_UNAVAILABLE_MESSAGE)
  })

  it('maps a vendor 500 to 502 unavailable and never an empty 200 report', async () => {
    mocks.fetchCoversReport.mockRejectedValue(
      new SwiftPosHttpError(500, 'SwiftDOSnet returned 500 Internal Server Error — covers failed'),
    )
    const res = await GET(request(url))
    const body = await res.json()
    expect(res.status).toBe(502)
    expect(body.error).toContain('COULD NOT REACH SWIFTDOSNET')
    expect(body.error).toContain('covers failed')
    expect(body).not.toHaveProperty('rows')
  })

  it('passes a vendor 400 validation error through as 400', async () => {
    mocks.fetchCoversReport.mockRejectedValue(
      new SwiftPosHttpError(400, 'SwiftDOSnet returned 400 Bad Request — media is not supported'),
    )
    const res = await GET(request(url))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('media is not supported')
  })

  it('maps a vendor 503 problem to 502 unavailable', async () => {
    mocks.fetchCoversReport.mockRejectedValue(
      new SwiftPosHttpError(503, 'SwiftDOSnet returned 503 Service Unavailable — SQL is down'),
    )
    const res = await GET(request(url))
    const body = await res.json()
    expect(res.status).toBe(502)
    expect(body.error).toContain('COULD NOT REACH SWIFTDOSNET')
    expect(body.error).toContain('SQL is down')
  })
})

describe('GET /api/admin/swiftpos/covers vendor cache (#374)', () => {
  const url = '/api/admin/swiftpos/covers?from=2026-11-01&to=2026-11-02'

  it('serves a repeated report from cache without a second vendor call and keeps fetchedAt', async () => {
    const first = await GET(request(url))
    const firstBody = await first.json()
    const second = await GET(request(url))
    const secondBody = await second.json()

    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(mocks.fetchCoversReport).toHaveBeenCalledTimes(1)
    // Guards still run on a cached hit.
    expect(mocks.getServerSession).toHaveBeenCalledTimes(2)
    expect(mocks.guardAccess).toHaveBeenCalledTimes(2)
    expect(secondBody.fetchedAt).toBe(firstBody.fetchedAt)
    expect(firstBody.cached).toBe(false)
    expect(secondBody.cached).toBe(true)
    expect(secondBody.rows).toEqual([ROW])
  })

  it('?refresh=1 bypasses the cache and updates the stored entry', async () => {
    await GET(request(url))
    await GET(request(url))
    expect(mocks.fetchCoversReport).toHaveBeenCalledTimes(1)

    await GET(request(`${url}&refresh=1`))
    expect(mocks.fetchCoversReport).toHaveBeenCalledTimes(2)

    await GET(request(url))
    expect(mocks.fetchCoversReport).toHaveBeenCalledTimes(2)
  })

  it('misses for a different query or venue', async () => {
    await GET(request(url))
    await GET(request('/api/admin/swiftpos/covers?from=2026-11-01&to=2026-11-03'))
    await GET(request('/api/admin/swiftpos/covers?venueId=B&from=2026-11-01&to=2026-11-02'))
    expect(mocks.fetchCoversReport).toHaveBeenCalledTimes(3)
  })

  it('misses when the stored credential changes and never echoes the token or base URL', async () => {
    const tokenA = 'sdos_CoversCacheAAAA'
    const tokenB = 'sdos_CoversCacheBBBB'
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

    expect(mocks.fetchCoversReport).toHaveBeenCalledTimes(2)
    expect(mocks.fetchCoversReport).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ authToken: tokenA }),
      expect.any(Object),
    )
    expect(mocks.fetchCoversReport).toHaveBeenNthCalledWith(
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

  it('does not cache a failed vendor read', async () => {
    mocks.fetchCoversReport.mockRejectedValueOnce(new Error('connection refused'))
    const failed = await GET(request(url))
    expect(failed.status).toBe(502)

    mocks.fetchCoversReport.mockResolvedValue(REPORT)
    const second = await GET(request(url))
    expect(second.status).toBe(200)
    expect(mocks.fetchCoversReport).toHaveBeenCalledTimes(2)
  })

  it('re-checks identity before a cached hit: MISMATCH returns 409 with no second vendor call', async () => {
    const first = await GET(request(url))
    expect(first.status).toBe(200)
    expect(mocks.fetchCoversReport).toHaveBeenCalledTimes(1)

    mocks.resolveSwiftPosIdentity.mockResolvedValue(MISMATCH_IDENTITY)
    const second = await GET(request(url))
    expect(second.status).toBe(409)
    expect((await second.json()).error).toBe('NOT A SWIFTDOSNET ENDPOINT')
    expect(mocks.fetchCoversReport).toHaveBeenCalledTimes(1)
  })

  it('still validates the query (400) before a cache lookup', async () => {
    await GET(request(url))
    const bad = await GET(request('/api/admin/swiftpos/covers?groupBy=week'))
    expect(bad.status).toBe(400)
    expect(mocks.fetchCoversReport).toHaveBeenCalledTimes(1)
  })
})

describe('GET /api/admin/swiftpos/covers — shared SwiftPOS source (#423)', () => {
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
  const sharedVenue = (overrides: Record<string, unknown> = {}) =>
    venue('A', {
      swiftPosBaseUrl: null,
      sharingEnabled: true,
      sharingScopes: { swiftpos: true },
      sharedSwiftPosVenueId: 'SRC',
      sharedSwiftPosVenue: SOURCE,
      ...overrides,
    })

  it('reads covers through the source connection and fails closed when its scope is off', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(sharedVenue())
    const ok = await GET(request('/api/admin/swiftpos/covers?from=2026-11-01&to=2026-11-02'))
    expect(ok.status).toBe(200)
    expect(mocks.fetchCoversReport).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-source:5080' }),
      expect.any(Object),
    )

    mocks.prisma.venue.findUnique.mockResolvedValue(
      sharedVenue({ sharedSwiftPosVenue: { ...SOURCE, sharingScopes: null } }),
    )
    const blocked = await GET(request('/api/admin/swiftpos/covers?from=2026-11-01&to=2026-11-02'))
    expect(blocked.status).toBe(409)
    expect((await blocked.json()).error).toContain('NOT SHARING SWIFTPOS')
  })
})
