import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextResponse, type NextRequest } from 'next/server'
import { GET } from '@/app/api/admin/swiftpos/members/lookups/route'
import { SwiftPosHttpError } from '@/lib/swiftpos.server'
import { resetSwiftPosRouteCaches } from '@/lib/swiftpos-route-cache.server'
import { SWIFTPOS_AUTH_FAILED_MESSAGE } from '@/lib/swiftpos-connection'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canAccessAtVenue: vi.fn(),
  fetchMemberTypes: vi.fn(),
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
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }),
  guardAccess: mocks.guardAccess,
  canAccessAtVenue: mocks.canAccessAtVenue,
}))
vi.mock('@/lib/swiftpos.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/swiftpos.server')>()
  return { ...actual, fetchMemberTypes: mocks.fetchMemberTypes }
})
vi.mock('@/lib/swiftpos-identity.server', () => ({
  resolveSwiftPosIdentity: mocks.resolveSwiftPosIdentity,
}))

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
  timezone: 'Pacific/Auckland',
  deletedAt: null,
  sharingEnabled: true,
  sharingScopes: null,
  sharedSwiftPosVenueId: null,
  sharedSwiftPosVenue: null,
  swiftPosBaseUrl: `http://swift-${id.toLowerCase()}:5080`,
  swiftPosAuthMode: 'NONE',
  swiftPosAuthToken: null,
  swiftPosTokenUpdatedAt: null,
  swiftPosTradingDayStart: '06:00',
  swiftPosSalesPullTime: '06:05',
  swiftPosSalesRefreshMinutes: 5,
  swiftPosDocketRefreshSeconds: 5,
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

const LOOKUPS = {
  types: [
    { value: '2', text: 'Member', groupDescription: null },
    { value: '4', text: 'Gift Cards', groupDescription: null },
  ],
  statuses: [] as { value: string; text: string }[],
}

beforeEach(() => {
  vi.clearAllMocks()
  resetSwiftPosRouteCaches()
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.canAccessAtVenue.mockResolvedValue(true)
  mocks.resolveSwiftPosIdentity.mockResolvedValue(OK_IDENTITY)
  mocks.fetchMemberTypes.mockResolvedValue(LOOKUPS)
  mocks.prisma.venue.findUnique.mockImplementation(({ where }: { where: { id: string } }) =>
    Promise.resolve(venue(where.id)),
  )
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('GET /api/admin/swiftpos/members/lookups (#550)', () => {
  it('requires a session and the customers.customers.view grant', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect((await GET(request('/api/admin/swiftpos/members/lookups'))).status).toBe(401)

    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A']))
    mocks.guardAccess.mockResolvedValue(
      NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
    )
    expect((await GET(request('/api/admin/swiftpos/members/lookups'))).status).toBe(403)
    expect(mocks.fetchMemberTypes).not.toHaveBeenCalled()
  })

  it('uses the restricted manager active venue and refuses inaccessible venues', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A', 'B']))
    const res = await GET(
      request('/api/admin/swiftpos/members/lookups', { 'admin-active-venue': 'B' }),
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.venue.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'B' } }),
    )
    expect(mocks.canAccessAtVenue).toHaveBeenCalledWith(
      expect.anything(),
      'B',
      'customers.customers.view',
    )

    mocks.fetchMemberTypes.mockClear()
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
    const denied = await GET(request('/api/admin/swiftpos/members/lookups?venueId=C'))
    expect(denied.status).toBe(403)
    expect(mocks.fetchMemberTypes).not.toHaveBeenCalled()
  })

  it('returns parsed types and statuses with state OK', async () => {
    const res = await GET(request('/api/admin/swiftpos/members/lookups?venueId=B'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toEqual({
      state: 'OK',
      venueId: 'B',
      venueName: 'VENUE B',
      types: LOOKUPS.types,
      statuses: [],
      cached: false,
    })
    expect(mocks.fetchMemberTypes).toHaveBeenCalledTimes(1)
    expect(mocks.fetchMemberTypes).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-b:5080' }),
    )
  })

  it('fails soft NOT_CONNECTED when the venue has no SwiftDOSnet URL', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(venue('A', { swiftPosBaseUrl: null }))

    const res = await GET(request('/api/admin/swiftpos/members/lookups'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toMatchObject({
      state: 'NOT_CONNECTED',
      venueId: 'A',
      types: [],
      statuses: [],
      cached: false,
    })
    expect(body.error).toMatch(/NOT CONNECTED/)
    expect(mocks.resolveSwiftPosIdentity).not.toHaveBeenCalled()
    expect(mocks.fetchMemberTypes).not.toHaveBeenCalled()
  })

  it('fails closed when the shared SwiftPOS link is broken', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', { sharedSwiftPosVenueId: 'SRC', sharingEnabled: false }),
    )

    const res = await GET(request('/api/admin/swiftpos/members/lookups'))
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(body).toMatchObject({ state: 'ERROR', types: [], statuses: [], cached: false })
    expect(mocks.fetchMemberTypes).not.toHaveBeenCalled()
  })

  it('resolves the shared source connection for a receiving venue', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', {
        sharedSwiftPosVenueId: 'SRC',
        sharingEnabled: true,
        sharedSwiftPosVenue: {
          id: 'SRC',
          name: 'SOURCE VENUE',
          isActive: true,
          deletedAt: null,
          sharingEnabled: true,
          sharingScopes: { swiftpos: true },
          sharedSwiftPosVenueId: null,
          swiftPosBaseUrl: 'http://swift-src:5080',
          swiftPosAuthMode: 'NONE',
          swiftPosAuthToken: null,
          swiftPosTokenUpdatedAt: null,
          swiftPosTradingDayStart: '06:00',
          swiftPosSalesPullTime: '06:05',
          swiftPosSalesRefreshMinutes: 5,
          swiftPosDocketRefreshSeconds: 5,
        },
      }),
    )

    const res = await GET(request('/api/admin/swiftpos/members/lookups?venueId=A'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toMatchObject({ state: 'OK', venueId: 'A', venueName: 'VENUE A' })
    expect(mocks.resolveSwiftPosIdentity).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-src:5080' }),
    )
    expect(mocks.fetchMemberTypes).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-src:5080' }),
    )
  })

  it('fails soft AUTH_FAILED when the identity guard blocks the build', async () => {
    mocks.resolveSwiftPosIdentity.mockResolvedValue({
      status: 'MISMATCH',
      service: 'OtherPOS',
      apiVersion: '1',
      authMode: 'none',
      message: 'NOT A SWIFTDOSNET ENDPOINT',
      canProceed: false,
    })

    const res = await GET(request('/api/admin/swiftpos/members/lookups'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toMatchObject({
      state: 'AUTH_FAILED',
      types: [],
      statuses: [],
      cached: false,
      error: 'NOT A SWIFTDOSNET ENDPOINT',
      identity: expect.objectContaining({ status: 'MISMATCH' }),
    })
    expect(mocks.fetchMemberTypes).not.toHaveBeenCalled()
  })

  it('fails soft AUTH_FAILED when the vendor requires a token that is not configured', async () => {
    mocks.resolveSwiftPosIdentity.mockResolvedValue({
      status: 'AUTH_REQUIRED',
      service: 'SwiftDOSNet',
      apiVersion: '1',
      authMode: 'token',
      message: 'AUTH REQUIRED — TOKEN NOT CONFIGURED',
      canProceed: false,
    })

    const res = await GET(request('/api/admin/swiftpos/members/lookups'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toMatchObject({
      state: 'AUTH_FAILED',
      authFailed: true,
      error: 'AUTH REQUIRED — TOKEN NOT CONFIGURED',
      types: [],
      statuses: [],
    })
    expect(mocks.fetchMemberTypes).not.toHaveBeenCalled()
  })

  it('returns NOT_AVAILABLE with the running build when the vendor endpoint is missing (404)', async () => {
    mocks.resolveSwiftPosIdentity.mockResolvedValue({ ...OK_IDENTITY, build: '2.2.1+0022139' })
    mocks.fetchMemberTypes.mockRejectedValueOnce(
      new SwiftPosHttpError(404, 'SwiftDOSnet returned 404 Not Found'),
    )

    const res = await GET(request('/api/admin/swiftpos/members/lookups'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toMatchObject({
      state: 'NOT_AVAILABLE',
      types: [],
      statuses: [],
      cached: false,
      build: '2.2.1+0022139',
    })
    expect(body.error).toMatch(/NOT AVAILABLE/)
    expect(body.error).toMatch(/BUILD 2\.2\.1\+0022139/)
    expect(body.error).not.toContain('secret')
  })

  it('maps vendor 401/403 auth failures to AUTH_FAILED with the vendor code', async () => {
    mocks.fetchMemberTypes.mockRejectedValueOnce(
      new SwiftPosHttpError(401, 'SwiftDOSnet returned 401 Unauthorized', 'AUTH_INVALID'),
    )
    const auth = await GET(request('/api/admin/swiftpos/members/lookups'))
    expect(auth.status).toBe(200)
    expect(await auth.json()).toMatchObject({
      state: 'AUTH_FAILED',
      types: [],
      statuses: [],
      cached: false,
      authFailed: true,
      vendorCode: 'AUTH_INVALID',
      error: SWIFTPOS_AUTH_FAILED_MESSAGE,
    })

    mocks.fetchMemberTypes.mockRejectedValueOnce(
      new SwiftPosHttpError(403, 'SwiftDOSnet returned 403 Forbidden', 'SCOPE_DENIED'),
    )
    const scope = await GET(request('/api/admin/swiftpos/members/lookups'))
    expect(scope.status).toBe(200)
    expect(await scope.json()).toMatchObject({
      state: 'AUTH_FAILED',
      authFailed: true,
      vendorCode: 'SCOPE_DENIED',
      error: SWIFTPOS_AUTH_FAILED_MESSAGE,
    })
  })

  it('fails soft UNAVAILABLE on an unreachable vendor or malformed response', async () => {
    mocks.fetchMemberTypes.mockRejectedValueOnce(new Error('timeout'))
    const down = await GET(request('/api/admin/swiftpos/members/lookups'))
    expect(down.status).toBe(200)
    expect(await down.json()).toMatchObject({
      state: 'UNAVAILABLE',
      types: [],
      statuses: [],
      cached: false,
      error: 'COULD NOT REACH SWIFTDOSNET: timeout',
    })

    mocks.fetchMemberTypes.mockRejectedValueOnce(new SyntaxError('Unexpected token'))
    const malformed = await GET(request('/api/admin/swiftpos/members/lookups'))
    expect(malformed.status).toBe(200)
    expect(await malformed.json()).toMatchObject({
      state: 'UNAVAILABLE',
      error: 'SWIFTDOSNET RETURNED AN INVALID MEMBER LOOKUPS RESPONSE',
    })
  })

  it('caches the lookup read per venue, bypasses it with refresh=1 and misses on a fingerprint change', async () => {
    const first = await (await GET(request('/api/admin/swiftpos/members/lookups'))).json()
    const second = await (await GET(request('/api/admin/swiftpos/members/lookups'))).json()
    expect(first.cached).toBe(false)
    expect(second.cached).toBe(true)
    expect(mocks.fetchMemberTypes).toHaveBeenCalledTimes(1)

    const forced = await (
      await GET(request('/api/admin/swiftpos/members/lookups?refresh=1'))
    ).json()
    expect(forced.cached).toBe(false)
    expect(mocks.fetchMemberTypes).toHaveBeenCalledTimes(2)

    // A connection base-URL change changes the fingerprint, so the cache misses.
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', { swiftPosBaseUrl: 'http://swift-new:5080' }),
    )
    const moved = await (await GET(request('/api/admin/swiftpos/members/lookups'))).json()
    expect(moved.cached).toBe(false)
    expect(mocks.fetchMemberTypes).toHaveBeenCalledTimes(3)
    expect(mocks.fetchMemberTypes).toHaveBeenLastCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-new:5080' }),
    )
  })
})
