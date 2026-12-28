import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextResponse, type NextRequest } from 'next/server'
import { GET } from '@/app/api/admin/swiftpos/gift-cards/lookups/route'
import { SwiftPosHttpError } from '@/lib/swiftpos.server'
import { resetSwiftPosRouteCaches } from '@/lib/swiftpos-route-cache.server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canAccessAtVenue: vi.fn(),
  fetchLookups: vi.fn(),
  fetchProducts: vi.fn(),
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
  return {
    ...actual,
    fetchLookups: mocks.fetchLookups,
    fetchProducts: mocks.fetchProducts,
    fetchMemberTypes: mocks.fetchMemberTypes,
  }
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

const EMPTY_LISTS = {
  medias: [],
  products: [],
  masterGroups: [],
  memberTypes: [],
}

beforeEach(() => {
  vi.clearAllMocks()
  resetSwiftPosRouteCaches()
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.canAccessAtVenue.mockResolvedValue(true)
  mocks.resolveSwiftPosIdentity.mockResolvedValue(OK_IDENTITY)
  mocks.fetchLookups.mockResolvedValue({
    medias: [
      { value: '1', text: 'EFTPOS' },
      { value: '2', text: 'Gift Card Online' },
    ],
  })
  mocks.fetchProducts.mockResolvedValue({
    rows: [
      {
        inventoryCode: 'GC-1',
        description: 'Gift Card $50',
        masterGroup: 12,
        masterGroupName: 'Global Group',
        active: true,
        discontinued: false,
      },
    ],
    total: 1,
    truncated: false,
  })
  mocks.fetchMemberTypes.mockResolvedValue({
    types: [{ value: '4', text: 'Gift Cards', groupDescription: null }],
    statuses: [{ value: '1', text: 'Active' }],
  })
  mocks.prisma.venue.findUnique.mockImplementation(({ where }: { where: { id: string } }) =>
    Promise.resolve(venue(where.id)),
  )
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('GET /api/admin/swiftpos/gift-cards/lookups (#568 Phase 2)', () => {
  it('requires a session and performance.giftcards.view at the venue', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect((await GET(request('/api/admin/swiftpos/gift-cards/lookups'))).status).toBe(401)

    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A']))
    mocks.guardAccess.mockResolvedValue(
      NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
    )
    expect((await GET(request('/api/admin/swiftpos/gift-cards/lookups'))).status).toBe(403)

    mocks.guardAccess.mockResolvedValue(null)
    mocks.canAccessAtVenue.mockResolvedValue(false)
    expect((await GET(request('/api/admin/swiftpos/gift-cards/lookups'))).status).toBe(403)
    expect(mocks.fetchLookups).not.toHaveBeenCalled()
  })

  it('uses the manager active venue and refuses inaccessible admin venues', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A', 'B']))
    const res = await GET(
      request('/api/admin/swiftpos/gift-cards/lookups', { 'admin-active-venue': 'B' }),
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.venue.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'B' } }),
    )
    expect(mocks.canAccessAtVenue).toHaveBeenCalledWith(
      expect.anything(),
      'B',
      'performance.giftcards.view',
    )

    mocks.fetchLookups.mockClear()
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
    const denied = await GET(request('/api/admin/swiftpos/gift-cards/lookups?venueId=C'))
    expect(denied.status).toBe(403)
    expect(mocks.fetchLookups).not.toHaveBeenCalled()
  })

  it('returns read-only media, product, master-group and member-type lookups', async () => {
    const res = await GET(request('/api/admin/swiftpos/gift-cards/lookups?venueId=A'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body).toMatchObject({
      state: 'OK',
      venueId: 'A',
      venueName: 'VENUE A',
      medias: [
        { id: '1', name: 'EFTPOS' },
        { id: '2', name: 'Gift Card Online' },
      ],
      products: [
        {
          code: 'GC-1',
          description: 'Gift Card $50',
          masterGroupKey: '12',
          masterGroupName: 'Global Group',
          active: true,
          discontinued: false,
        },
      ],
      masterGroups: [{ key: '12', name: 'Global Group' }],
      memberTypes: [{ value: '4', text: 'Gift Cards', groupDescription: null }],
      cached: false,
      error: null,
    })
  })

  it('caches per venue/connection and bypasses with refresh=1', async () => {
    const first = await (await GET(request('/api/admin/swiftpos/gift-cards/lookups'))).json()
    const second = await (await GET(request('/api/admin/swiftpos/gift-cards/lookups'))).json()
    expect(first.cached).toBe(false)
    expect(second.cached).toBe(true)
    expect(mocks.fetchLookups).toHaveBeenCalledTimes(1)

    const forced = await (
      await GET(request('/api/admin/swiftpos/gift-cards/lookups?refresh=1'))
    ).json()
    expect(forced.cached).toBe(false)
    expect(mocks.fetchLookups).toHaveBeenCalledTimes(2)
  })

  it('reports PARTIAL honestly when one vendor source fails and keeps the others', async () => {
    mocks.fetchLookups.mockRejectedValueOnce(new SyntaxError('bad shape'))
    const res = await GET(request('/api/admin/swiftpos/gift-cards/lookups'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body).toMatchObject({
      state: 'PARTIAL',
      medias: [],
      mediasError: 'INVALID RESPONSE FROM SWIFTDOSNET',
      products: [expect.objectContaining({ code: 'GC-1' })],
      masterGroups: [{ key: '12', name: 'Global Group' }],
    })
  })

  it('fails soft NOT_CONNECTED without calling the vendor', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(venue('A', { swiftPosBaseUrl: null }))
    const res = await GET(request('/api/admin/swiftpos/gift-cards/lookups'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body).toMatchObject({ state: 'NOT_CONNECTED', ...EMPTY_LISTS, cached: false })
    expect(mocks.fetchLookups).not.toHaveBeenCalled()
  })

  it('fails soft AUTH_FAILED when the identity guard blocks', async () => {
    mocks.resolveSwiftPosIdentity.mockResolvedValue({
      status: 'MISMATCH',
      service: 'OtherPOS',
      apiVersion: '1',
      authMode: 'none',
      message: 'NOT A SWIFTDOSNET ENDPOINT',
      canProceed: false,
    })
    const res = await GET(request('/api/admin/swiftpos/gift-cards/lookups'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body).toMatchObject({
      state: 'AUTH_FAILED',
      ...EMPTY_LISTS,
      error: 'NOT A SWIFTDOSNET ENDPOINT',
    })
    expect(mocks.fetchLookups).not.toHaveBeenCalled()
  })

  it('maps an all-source 404, auth failure and outage without a fake OK list', async () => {
    const notFound = new SwiftPosHttpError(404, 'SwiftDOSnet returned 404')
    mocks.fetchLookups.mockRejectedValueOnce(notFound)
    mocks.fetchProducts.mockRejectedValueOnce(notFound)
    mocks.fetchMemberTypes.mockRejectedValueOnce(notFound)
    const missing = await GET(request('/api/admin/swiftpos/gift-cards/lookups'))
    const missingBody = await missing.json()
    expect(missing.status).toBe(200)
    expect(missingBody).toMatchObject({ state: 'NOT_AVAILABLE', ...EMPTY_LISTS })

    resetSwiftPosRouteCaches()
    const authError = new SwiftPosHttpError(401, 'SwiftDOSnet returned 401', 'AUTH_REQUIRED')
    mocks.fetchLookups.mockRejectedValueOnce(authError)
    mocks.fetchProducts.mockRejectedValueOnce(authError)
    mocks.fetchMemberTypes.mockRejectedValueOnce(authError)
    const auth = await GET(request('/api/admin/swiftpos/gift-cards/lookups'))
    const authBody = await auth.json()
    expect(auth.status).toBe(200)
    expect(authBody).toMatchObject({
      state: 'AUTH_FAILED',
      authFailed: true,
      vendorCode: 'AUTH_REQUIRED',
    })

    resetSwiftPosRouteCaches()
    const downError = new Error('timeout')
    mocks.fetchLookups.mockRejectedValueOnce(downError)
    mocks.fetchProducts.mockRejectedValueOnce(downError)
    mocks.fetchMemberTypes.mockRejectedValueOnce(downError)
    const down = await GET(request('/api/admin/swiftpos/gift-cards/lookups'))
    const downBody = await down.json()
    expect(down.status).toBe(200)
    expect(downBody).toMatchObject({ state: 'UNAVAILABLE', ...EMPTY_LISTS })
  })

  it('fails closed when the shared SwiftPOS link is broken', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', { sharedSwiftPosVenueId: 'SRC', sharingEnabled: false }),
    )
    const res = await GET(request('/api/admin/swiftpos/gift-cards/lookups'))
    const body = await res.json()
    expect(res.status).toBe(409)
    expect(body).toMatchObject({ state: 'ERROR', ...EMPTY_LISTS })
    expect(mocks.fetchLookups).not.toHaveBeenCalled()
  })
})
