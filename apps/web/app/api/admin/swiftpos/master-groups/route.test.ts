import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextResponse, type NextRequest } from 'next/server'
import { GET } from '@/app/api/admin/swiftpos/master-groups/route'
import { SwiftPosHttpError } from '@/lib/swiftpos.server'
import { resetSwiftPosRouteCaches } from '@/lib/swiftpos-route-cache.server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canAccessAtVenue: vi.fn(),
  fetchProducts: vi.fn(),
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
  return { ...actual, fetchProducts: mocks.fetchProducts }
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

beforeEach(() => {
  vi.clearAllMocks()
  resetSwiftPosRouteCaches()
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.canAccessAtVenue.mockResolvedValue(true)
  mocks.resolveSwiftPosIdentity.mockResolvedValue(OK_IDENTITY)
  mocks.fetchProducts.mockResolvedValue({ rows: [], total: 0, truncated: false })
  mocks.prisma.venue.findUnique.mockImplementation(({ where }: { where: { id: string } }) =>
    Promise.resolve(venue(where.id)),
  )
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('GET /api/admin/swiftpos/master-groups (#482)', () => {
  it('requires a session and the ops.inventory.view grant', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect((await GET(request('/api/admin/swiftpos/master-groups'))).status).toBe(401)

    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A']))
    mocks.guardAccess.mockResolvedValue(
      NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
    )
    expect((await GET(request('/api/admin/swiftpos/master-groups'))).status).toBe(403)
  })

  it('uses the restricted manager active venue and refuses inaccessible admin venues', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A', 'B']))
    const res = await GET(
      request('/api/admin/swiftpos/master-groups', { 'admin-active-venue': 'B' }),
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.venue.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'B' } }),
    )
    expect(mocks.canAccessAtVenue).toHaveBeenCalledWith(
      expect.anything(),
      'B',
      'ops.inventory.view',
    )

    mocks.fetchProducts.mockClear()
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
    const denied = await GET(request('/api/admin/swiftpos/master-groups?venueId=C'))
    expect(denied.status).toBe(403)
    expect(mocks.fetchProducts).not.toHaveBeenCalled()
  })

  it('returns distinct master groups ({ key, name }) built from the product master', async () => {
    mocks.fetchProducts.mockResolvedValue({
      rows: [
        { inventoryCode: 'A', masterGroup: 12, masterGroupName: 'Food' },
        { inventoryCode: 'B', masterGroup: '12', masterGroupName: 'Food' },
        { inventoryCode: 'C', masterGroup: '7', masterGroupName: 'Coffee' },
        { inventoryCode: 'D', masterGroup: '', masterGroupName: '' },
      ],
      total: 4,
      truncated: false,
    })

    const res = await GET(request('/api/admin/swiftpos/master-groups?venueId=B'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toMatchObject({
      state: 'OK',
      venueId: 'B',
      groups: [
        { key: '7', name: 'Coffee' },
        { key: '12', name: 'Food' },
      ],
      truncated: false,
      cached: false,
    })
  })

  it('caches the product-master read per venue and bypasses it with refresh=1', async () => {
    mocks.fetchProducts.mockResolvedValue({
      rows: [{ inventoryCode: 'A', masterGroup: 12, masterGroupName: 'Food' }],
      total: 1,
      truncated: false,
    })

    const first = await (await GET(request('/api/admin/swiftpos/master-groups'))).json()
    const second = await (await GET(request('/api/admin/swiftpos/master-groups'))).json()
    expect(first.cached).toBe(false)
    expect(second.cached).toBe(true)
    expect(mocks.fetchProducts).toHaveBeenCalledTimes(1)

    const forced = await (
      await GET(request('/api/admin/swiftpos/master-groups?refresh=1'))
    ).json()
    expect(forced.cached).toBe(false)
    expect(mocks.fetchProducts).toHaveBeenCalledTimes(2)
  })

  it('fails soft NOT_CONFIGURED when the venue has no SwiftDOSnet URL', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(venue('A', { swiftPosBaseUrl: null }))

    const res = await GET(request('/api/admin/swiftpos/master-groups'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toMatchObject({ state: 'NOT_CONFIGURED', groups: [] })
    expect(body.error).toMatch(/NOT CONNECTED/)
    expect(mocks.fetchProducts).not.toHaveBeenCalled()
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

    const res = await GET(request('/api/admin/swiftpos/master-groups'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toMatchObject({
      state: 'AUTH_FAILED',
      groups: [],
      error: 'NOT A SWIFTDOSNET ENDPOINT',
      identity: expect.objectContaining({ status: 'MISMATCH' }),
    })
    expect(mocks.fetchProducts).not.toHaveBeenCalled()
  })

  it('fails soft on a vendor auth failure or unreachable vendor (never a fake OK list)', async () => {
    mocks.fetchProducts.mockRejectedValueOnce(
      new SwiftPosHttpError(401, 'SwiftDOSnet returned 401 Unauthorized', 'AUTH_REQUIRED'),
    )
    const auth = await GET(request('/api/admin/swiftpos/master-groups'))
    expect(auth.status).toBe(200)
    expect(await auth.json()).toMatchObject({
      state: 'AUTH_FAILED',
      groups: [],
      authFailed: true,
      vendorCode: 'AUTH_REQUIRED',
      error: 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN',
    })

    mocks.fetchProducts.mockRejectedValueOnce(new Error('timeout'))
    const down = await GET(request('/api/admin/swiftpos/master-groups'))
    expect(down.status).toBe(200)
    expect(await down.json()).toMatchObject({
      state: 'ERROR',
      groups: [],
    })
  })

  it('fails closed when the shared SwiftPOS link is broken', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', { sharedSwiftPosVenueId: 'SRC', sharingEnabled: false }),
    )

    const res = await GET(request('/api/admin/swiftpos/master-groups'))
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(body).toMatchObject({ state: 'ERROR', groups: [] })
    expect(mocks.fetchProducts).not.toHaveBeenCalled()
  })
})
