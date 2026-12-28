import { mockStaffWithAccess } from '@/test-helpers/access'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { NextRequest } from 'next/server'
import { GET } from '@/app/api/admin/swiftpos/dockets/route'
import { SwiftPosHttpError } from '@/lib/swiftpos.server'
import { encryptSecret } from '@/lib/secret-encryption.server'
import { resetSwiftPosRouteCaches } from '@/lib/swiftpos-route-cache.server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  fetchKitchenDockets: vi.fn(),
  fetchPaidDockets: vi.fn(),
  fetchSwiftPosProbe: vi.fn(),
  fetchProducts: vi.fn(),
  resolveSwiftPosIdentity: vi.fn(),
  prisma: {
    venue: { findUnique: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
    staffPermission: { findUnique: vi.fn() },
    swiftPosDocketLineState: { findMany: vi.fn() },
    swiftPosDocketHold: { findMany: vi.fn() },
    swiftPosPrintGroup: { findMany: vi.fn() },
    menuItem: { findMany: vi.fn() },
  },
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/swiftpos.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/swiftpos.server')>()
  return {
    ...actual,
    fetchKitchenDockets: mocks.fetchKitchenDockets,
    fetchPaidDockets: mocks.fetchPaidDockets,
    fetchSwiftPosProbe: mocks.fetchSwiftPosProbe,
    fetchProducts: mocks.fetchProducts,
  }
})
vi.mock('@/lib/swiftpos-identity.server', () => ({
  resolveSwiftPosIdentity: mocks.resolveSwiftPosIdentity,
}))

function session(role: 'ADMIN' | 'MANAGER', homeVenueId: string, availableVenueIds: string[]) {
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
  swiftPosBaseUrl: `http://swift-${id.toLowerCase()}:5080`,
  swiftPosAuthMode: 'NONE',
  swiftPosAuthToken: null,
  timezone: 'Pacific/Auckland',
  ...overrides,
})

beforeEach(() => {
  vi.clearAllMocks()
  resetSwiftPosRouteCaches()
  mocks.fetchKitchenDockets.mockResolvedValue([])
  mocks.fetchPaidDockets.mockResolvedValue({
    rows: [],
    clearedBefore: null,
    truncated: false,
    pages: 1,
    total: 0,
  })
  // Older SwiftDOSnet builds answer neither /api/health; freshness is UNKNOWN.
  mocks.fetchSwiftPosProbe.mockResolvedValue({ httpStatus: 404, body: null })
  mocks.resolveSwiftPosIdentity.mockResolvedValue({
    status: 'OK',
    service: 'SwiftDOSNet',
    apiVersion: '1',
    authMode: 'none',
    message: 'SWIFTDOSNET — API 1 — AUTH NONE',
    canProceed: true,
  })
  mocks.prisma.staff.findUnique.mockResolvedValue(mockStaffWithAccess(["orders.orders.view","orders.orders.status"]))
  mocks.prisma.staff.findMany.mockResolvedValue([])
  mocks.prisma.swiftPosDocketLineState.findMany.mockResolvedValue([])
  mocks.prisma.swiftPosDocketHold.findMany.mockResolvedValue([])
  mocks.prisma.swiftPosPrintGroup.findMany.mockResolvedValue([])
  mocks.prisma.menuItem.findMany.mockResolvedValue([])
  mocks.fetchProducts.mockResolvedValue({ rows: [], total: 0, truncated: false })
  mocks.prisma.venue.findUnique.mockImplementation(({ where }: { where: { id: string } }) =>
    Promise.resolve(venue(where.id)),
  )
})

describe('GET /api/admin/swiftpos/dockets venue scoping', () => {
  it('uses the manager active venue, not their home venue', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A', 'B']))

    const res = await GET(
      request('/api/admin/swiftpos/dockets?minutes=30', {
        'admin-active-venue': 'B',
      }),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.venueId).toBe('B')
    expect(mocks.prisma.venue.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'B' } }),
    )
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-b:5080' }),
      expect.any(String),
      expect.any(String),
    )
  })

  it('lets an admin read an accessible venue', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))

    const res = await GET(request('/api/admin/swiftpos/dockets?venueId=B'))

    expect(res.status).toBe(200)
    expect((await res.json()).venueId).toBe('B')
  })

  it('refuses an admin venue that is not accessible', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))

    const res = await GET(request('/api/admin/swiftpos/dockets?venueId=C'))

    expect(res.status).toBe(403)
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
    expect(mocks.fetchKitchenDockets).not.toHaveBeenCalled()
  })

  it('blocks the docket feed on a MISMATCH before calling SwiftDOSnet', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
    mocks.resolveSwiftPosIdentity.mockResolvedValue({
      status: 'MISMATCH',
      service: 'OtherPOS',
      apiVersion: '1',
      authMode: 'none',
      message: 'NOT A SWIFTDOSNET ENDPOINT',
      canProceed: false,
    })

    const res = await GET(request('/api/admin/swiftpos/dockets'))

    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe('NOT A SWIFTDOSNET ENDPOINT')
    expect(mocks.fetchKitchenDockets).not.toHaveBeenCalled()
  })

  it('proceeds when /api/version is MISSING (older build)', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
    mocks.resolveSwiftPosIdentity.mockResolvedValue({
      status: 'MISSING',
      service: null,
      apiVersion: null,
      authMode: null,
      message: 'IDENTITY UNVERIFIED — SWIFTDOSNET BUILD HAS NO /api/version',
      canProceed: true,
    })

    const res = await GET(request('/api/admin/swiftpos/dockets'))

    expect(res.status).toBe(200)
    expect(mocks.fetchKitchenDockets).toHaveBeenCalled()
  })

  it('returns a clear AUTH FAILED body (and flag) on a 401 — no generic 502', async () => {
    mocks.fetchKitchenDockets.mockRejectedValue(
      new SwiftPosHttpError(401, 'SwiftDOSnet returned 401 Unauthorized', 'AUTH_INVALID'),
    )

    const res = await GET(request('/api/admin/swiftpos/dockets'))
    const body = await res.json()

    expect(res.status).toBe(502)
    expect(body.error).toBe('AUTH FAILED — CHECK THE SWIFTPOS TOKEN')
    expect(body.authFailed).toBe(true)
    expect(body.vendorCode).toBe('AUTH_INVALID')
    // The vendor body is never echoed.
    expect(JSON.stringify(body)).not.toContain('Unauthorized')
  })

  it('returns the same clear message on a 403 scope denial', async () => {
    mocks.fetchKitchenDockets.mockRejectedValue(
      new SwiftPosHttpError(403, 'SwiftDOSnet returned 403 Forbidden', 'SCOPE_DENIED'),
    )

    const res = await GET(request('/api/admin/swiftpos/dockets'))
    const body = await res.json()

    expect(res.status).toBe(502)
    expect(body.error).toBe('AUTH FAILED — CHECK THE SWIFTPOS TOKEN')
    expect(body.authFailed).toBe(true)
    expect(body.vendorCode).toBe('SCOPE_DENIED')
  })

  it('passes the stored Bearer token to the vendor call on a TOKEN-mode venue', async () => {
    const token = 'sdos_DocketsToken1234'
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', { swiftPosAuthMode: 'TOKEN', swiftPosAuthToken: encryptSecret(token) }),
    )

    const res = await GET(request('/api/admin/swiftpos/dockets'))

    expect(res.status).toBe(200)
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledWith(
      expect.objectContaining({ authMode: 'TOKEN', authToken: token }),
      expect.any(String),
      expect.any(String),
    )
  })
})

describe('GET /api/admin/swiftpos/dockets vendor cache (#374)', () => {
  const url = '/api/admin/swiftpos/dockets?venueId=A&minutes=30'

  it('serves a repeated docket read from cache, keeps generatedAt and still runs guards', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
    mocks.fetchKitchenDockets.mockResolvedValue([{ id: 'd1' }])

    const first = await GET(request(url))
    const firstBody = await first.json()
    const second = await GET(request(url))
    const secondBody = await second.json()

    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(1)
    expect(mocks.getServerSession).toHaveBeenCalledTimes(2)
    expect(mocks.prisma.venue.findUnique).toHaveBeenCalledTimes(2)
    expect(mocks.resolveSwiftPosIdentity).toHaveBeenCalledTimes(2)
    expect(secondBody.generatedAt).toBe(firstBody.generatedAt)
    expect(secondBody.from).toBe(firstBody.from)
    expect(secondBody.dockets).toMatchObject([{ id: 'd1' }])
  })

  it('?refresh=1 bypasses the cache', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
    await GET(request(url))
    await GET(request(url))
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(1)

    await GET(request(`${url}&refresh=1`))
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(2)
  })

  it('misses for a different venue, minutes window or credential fingerprint', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
    await GET(request(url))
    await GET(request('/api/admin/swiftpos/dockets?venueId=A&minutes=60'))
    await GET(request('/api/admin/swiftpos/dockets?venueId=B&minutes=30'))

    const tokenA = 'sdos_DocketsCacheAAAA'
    const tokenB = 'sdos_DocketsCacheBBBB'
    mocks.prisma.venue.findUnique.mockResolvedValueOnce(
      venue('A', { swiftPosAuthMode: 'TOKEN', swiftPosAuthToken: encryptSecret(tokenA) }),
    )
    await GET(request('/api/admin/swiftpos/dockets?venueId=A&minutes=120'))
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', { swiftPosAuthMode: 'TOKEN', swiftPosAuthToken: encryptSecret(tokenB) }),
    )
    await GET(request('/api/admin/swiftpos/dockets?venueId=A&minutes=120'))

    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(5)
  })

  it('does not cache a vendor failure', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
    mocks.fetchKitchenDockets.mockRejectedValueOnce(new Error('connection refused'))
    const failed = await GET(request(url))
    expect(failed.status).toBe(502)

    mocks.fetchKitchenDockets.mockResolvedValue([])
    const second = await GET(request(url))
    expect(second.status).toBe(200)
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(2)
  })
})

describe('GET /api/admin/swiftpos/dockets freshness + refresh setting (#312)', () => {
  const url = '/api/admin/swiftpos/dockets?venueId=A&minutes=60'

  it('returns refreshSeconds (default 5), fetchedAt, freshness, cached and no-store', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
    mocks.fetchSwiftPosProbe.mockResolvedValue({
      httpStatus: 200,
      body: {
        checkedAt: '2026-12-15T11:59:00Z',
        ok: true,
        sources: [
          {
            name: 'tabletracking',
            state: 'fresh',
            lastSuccess: { finishedAt: '2026-12-15T11:56:00Z' },
          },
        ],
      },
    })

    const first = await GET(request(url))
    const firstBody = await first.json()
    expect(first.status).toBe(200)
    expect(first.headers.get('cache-control')).toContain('no-store')
    expect(firstBody.refreshSeconds).toBe(5)
    expect(firstBody.fetchedAt).toBe(firstBody.generatedAt)
    expect(firstBody.cached).toBe(false)
    expect(firstBody.freshness).toMatchObject({
      level: 'LIVE',
      vendorState: 'fresh',
      checkedAt: '2026-12-15T11:59:00Z',
    })
    expect(typeof firstBody.freshness.message).toBe('string')

    const second = await GET(request(url))
    const secondBody = await second.json()
    expect(secondBody.cached).toBe(true)
    expect(secondBody.fetchedAt).toBe(firstBody.fetchedAt)
    expect(secondBody.freshness).toEqual(firstBody.freshness)
    expect(mocks.fetchSwiftPosProbe).toHaveBeenCalledTimes(1)
  })

  it('clamps the stored refresh setting to 5–60 and passes a valid value through', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))

    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', { swiftPosDocketRefreshSeconds: 3 }),
    )
    expect((await (await GET(request(url))).json()).refreshSeconds).toBe(5)

    resetSwiftPosRouteCaches()
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', { swiftPosDocketRefreshSeconds: 99 }),
    )
    expect((await (await GET(request(url))).json()).refreshSeconds).toBe(60)

    resetSwiftPosRouteCaches()
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', { swiftPosDocketRefreshSeconds: 15 }),
    )
    expect((await (await GET(request(url))).json()).refreshSeconds).toBe(15)
  })

  it('maps a stale/unavailable vendor health source and still returns dockets', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
    mocks.fetchKitchenDockets.mockResolvedValue([{ transactionId: 1, lines: [] }])
    mocks.fetchSwiftPosProbe.mockResolvedValue({
      httpStatus: 200,
      body: {
        checkedAt: '2026-12-15T11:59:00Z',
        ok: true,
        sources: [{ name: 'tabletracking', state: 'disabled' }],
      },
    })

    const res = await GET(request(url))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.freshness.level).toBe('SNAPSHOT')
    expect(body.dockets).toMatchObject([{ transactionId: 1, lines: [] }])

    resetSwiftPosRouteCaches()
    mocks.fetchSwiftPosProbe.mockResolvedValue({ httpStatus: 404, body: null })
    const unknown = await (await GET(request(url))).json()
    expect(unknown.freshness).toMatchObject({ level: 'UNKNOWN', vendorState: null })
  })

  it('?refresh=1 bypasses both the dockets and health caches', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
    await GET(request(url))
    await GET(request(url))
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(1)
    expect(mocks.fetchSwiftPosProbe).toHaveBeenCalledTimes(1)

    await GET(request(`${url}&refresh=1`))
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(2)
    expect(mocks.fetchSwiftPosProbe).toHaveBeenCalledTimes(2)
  })
})

describe('GET /api/admin/swiftpos/dockets dual feed + KVS (#396)', () => {
  const url = '/api/admin/swiftpos/dockets?venueId=A&minutes=60'

  it('returns straightDockets, straight metadata, dietary map and canUpdate additively', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
    mocks.fetchPaidDockets.mockResolvedValue({
      rows: [
        {
          transactionId: 501,
          transactionKey: '501',
          source: 'STRAIGHT',
          tableNumber: 0,
          tableName: '',
          booking: '',
          covers: 0,
          clerk: 'JANE',
          terminal: 'REG 1',
          opened: '2026-12-15 11:55:00',
          receiptNumber: 12,
          lines: [
            {
              detailId: 1,
              lineKey: '1',
              addedAt: '2026-12-15 11:55:00',
              inventoryCode: 'COFFEE',
              description: 'FLAT WHITE',
              quantity: 1,
              value: 6,
              seat: null,
              clerk: 3,
              printGroup: 'DRINKS',
              pluText: '',
              system: false,
              instruction: false,
            },
          ],
        },
      ],
      clearedBefore: '2026-12-15 11:00:00',
      truncated: true,
      pages: 2,
      total: 120,
    })
    mocks.prisma.menuItem.findMany.mockResolvedValue([
      { swiftPosId: ' coffee ', dietaryInfo: 'MILK', recipe: null },
    ])
    mocks.prisma.swiftPosDocketLineState.findMany.mockResolvedValue([
      {
        source: 'STRAIGHT',
        transactionId: '501',
        lineKey: '1',
        status: 'READY',
        statusAt: new Date('2026-12-15T11:57:00.000Z'),
        statusById: 'staff-2',
        heldAt: new Date('2026-12-15T11:58:00.000Z'),
        heldById: 'staff-2',
      },
    ])
    mocks.prisma.swiftPosDocketHold.findMany.mockResolvedValue([
      {
        source: 'STRAIGHT',
        transactionId: '501',
        heldAt: new Date('2026-12-15T11:58:30.000Z'),
        heldById: 'staff-2',
      },
    ])
    mocks.prisma.staff.findMany.mockResolvedValue([
      { id: 'staff-2', firstName: 'JANE', lastName: 'COOK' },
    ])

    const res = await GET(request(url))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(body.dockets).toEqual([])
    expect(body.straightDockets).toHaveLength(1)
    expect(body.straightDockets[0]).toMatchObject({
      source: 'STRAIGHT',
      transactionKey: '501',
      tableNumber: 0,
      held: true,
      heldAt: '2026-12-15T11:58:30.000Z',
      heldById: 'staff-2',
      heldByName: 'JANE COOK',
    })
    expect(body.straightDockets[0].lines[0]).toMatchObject({
      lineKey: '1',
      status: 'READY',
      statusById: 'staff-2',
      statusByName: 'JANE COOK',
      held: true,
      heldAt: '2026-12-15T11:58:00.000Z',
      heldById: 'staff-2',
      heldByName: 'JANE COOK',
    })
    expect(body.straight).toMatchObject({
      available: true,
      error: null,
      truncated: true,
      clearedBefore: '2026-12-15 11:00:00',
    })
    expect(body.dietary).toEqual({ COFFEE: ['MILK'] })
    expect(body.canUpdate).toBe(true)
    expect(mocks.fetchPaidDockets).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-a:5080' }),
      expect.any(String),
      expect.any(String),
      expect.objectContaining({ signal: expect.anything() }),
    )
  })

  it('soft-fails paid-dockets on a 500 and still returns the open dockets', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
    mocks.fetchKitchenDockets.mockResolvedValue([
      {
        transactionId: 9001,
        tableNumber: 12,
        lines: [],
      },
    ])
    mocks.fetchPaidDockets.mockRejectedValue(
      new SwiftPosHttpError(500, 'SwiftDOSnet returned 500 Internal Server Error'),
    )

    const res = await GET(request(url))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.dockets).toHaveLength(1)
    expect(body.straightDockets).toEqual([])
    expect(body.straight.available).toBe(false)
    expect(body.straight.error).toContain('500')
  })

  it('reports canUpdate=false for a restricted manager without orders.orders.status', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A']))
    mocks.prisma.staff.findUnique.mockResolvedValue(mockStaffWithAccess(["orders.orders.view"]))

    const res = await GET(request(url))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.canUpdate).toBe(false)
  })
})

describe('GET /api/admin/swiftpos/dockets — shared SwiftPOS source (#423)', () => {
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
    swiftPosDocketRefreshSeconds: 20,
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

  it('reads dockets through the source connection with the shared docket refresh setting', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(sharedVenue())
    const res = await GET(request('/api/admin/swiftpos/dockets?minutes=30'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-source:5080' }),
      expect.any(String),
      expect.any(String),
    )
    expect(body.refreshSeconds).toBe(20)
  })

  it('fails closed when the source is not sharing SWIFTPOS', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(
      sharedVenue({ sharedSwiftPosVenue: { ...SOURCE, sharingScopes: { swiftpos: false } } }),
    )
    const res = await GET(request('/api/admin/swiftpos/dockets?minutes=30'))
    expect(res.status).toBe(409)
    expect(mocks.fetchKitchenDockets).not.toHaveBeenCalled()
  })
})

describe('GET /api/admin/swiftpos/dockets location filter (#443)', () => {
  const straightRow = (transactionId: number, locationNumber: number | null) => ({
    transactionId,
    transactionKey: String(transactionId),
    source: 'STRAIGHT',
    tableNumber: 0,
    tableName: '',
    booking: '',
    covers: 0,
    clerk: 'JANE',
    terminal: 'REG 1',
    opened: '2026-12-15 11:55:00',
    locationNumber,
    lines: [
      {
        detailId: 1,
        lineKey: '1',
        addedAt: '2026-12-15 11:55:00',
        inventoryCode: 'COFFEE',
        description: 'FLAT WHITE',
        quantity: 1,
        value: 6,
        seat: null,
        clerk: 3,
        printGroup: 'DRINKS',
        pluText: '',
        system: false,
        instruction: false,
      },
    ],
  })

  beforeEach(() => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
    mocks.fetchKitchenDockets.mockResolvedValue([
      { transactionId: 9001, tableNumber: 12, lines: [] },
    ])
    mocks.fetchPaidDockets.mockResolvedValue({
      rows: [straightRow(501, 1), straightRow(502, 2), straightRow(503, null)],
      clearedBefore: null,
      truncated: false,
      pages: 1,
      total: 3,
    })
  })

  it('rejects an invalid location with 422 before any vendor call', async () => {
    const res = await GET(
      request('/api/admin/swiftpos/dockets?venueId=A&minutes=60&location=abc'),
    )
    expect(res.status).toBe(422)
    expect(mocks.fetchKitchenDockets).not.toHaveBeenCalled()
    expect(mocks.fetchPaidDockets).not.toHaveBeenCalled()
  })

  it('filters paid/straight dockets post-cache while open dockets stay unfiltered with a note', async () => {
    const res = await GET(
      request('/api/admin/swiftpos/dockets?venueId=A&minutes=60&location=1'),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.appliedLocations).toEqual([1])
    expect(body.openDocketsNote).toBe('OPEN DOCKETS SHOW ALL LOCATIONS')
    // Open dockets are still unfiltered by the location query.
    expect(body.dockets).toHaveLength(1)
    // Straight receipts filtered by Receipt.LocationNumber.
    expect(body.straightDockets.map((docket: { transactionId: number }) => docket.transactionId)).toEqual([501])
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(1)
    expect(mocks.fetchPaidDockets).toHaveBeenCalledTimes(1)

    // Another selection reuses the shared post-cache vendor read.
    const res2 = await GET(
      request('/api/admin/swiftpos/dockets?venueId=A&minutes=60&location=2'),
    )
    const body2 = await res2.json()
    expect(body2.appliedLocations).toEqual([2])
    expect(
      body2.straightDockets.map((docket: { transactionId: number }) => docket.transactionId),
    ).toEqual([502])
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(1)
    expect(mocks.fetchPaidDockets).toHaveBeenCalledTimes(1)

    // No filter keeps every straight receipt and omits the note.
    const res3 = await GET(request('/api/admin/swiftpos/dockets?venueId=A&minutes=60'))
    const body3 = await res3.json()
    expect(body3.appliedLocations).toEqual([])
    expect(body3.openDocketsNote).toBeNull()
    expect(body3.straightDockets).toHaveLength(3)
  })
})

describe('GET /api/admin/swiftpos/dockets composition map (#467 PR4)', () => {
  it('returns the additive composition map from local option groups with no extra vendor call', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
    mocks.fetchKitchenDockets.mockResolvedValue([
      {
        transactionId: 9001,
        tableNumber: 12,
        lines: [
          {
            detailId: 1,
            addedAt: '2026-12-15 11:55:00',
            inventoryCode: 'CATCH',
            description: "TODAY'S CATCH",
            quantity: 1,
            value: 22.7,
            seat: null,
            clerk: 1,
            printGroup: 'GRILL',
            pluText: '',
            system: false,
            instruction: false,
          },
        ],
      },
    ])
    mocks.prisma.menuItem.findMany.mockImplementation(
      ({ select }: { select?: Record<string, unknown> }) => {
        if (select && 'optionGroups' in select) {
          return Promise.resolve([
            {
              id: 'catch',
              name: "TODAY'S CATCH",
              swiftPosId: 'CATCH',
              optionGroups: [
                {
                  id: 'g1',
                  name: 'SIDE',
                  quantityBasis: 'PER_COVER',
                  choices: [
                    {
                      id: 'c1',
                      name: 'HALF-FRY',
                      swiftPosCode: 'HALF-FRY',
                      componentQty: 1,
                      menuItemId: null,
                      recipeId: null,
                      inventoryItemId: null,
                      menuItem: null,
                    },
                  ],
                },
              ],
            },
          ])
        }
        return Promise.resolve([{ swiftPosId: 'CATCH', dietaryInfo: null, recipe: null }])
      },
    )

    const res = await GET(request('/api/admin/swiftpos/dockets?venueId=A&minutes=60'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(body.composition).toMatchObject({
      CATCH: {
        role: 'PARENT',
        productName: "TODAY'S CATCH",
        choiceName: null,
        parent: null,
      },
      'HALF-FRY': {
        role: 'COMPONENT',
        productName: 'HALF-FRY',
        choiceName: 'HALF-FRY',
        parent: { itemId: 'catch', productName: "TODAY'S CATCH" },
      },
    })
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(1)
    expect(mocks.fetchPaidDockets).toHaveBeenCalledTimes(1)
  })
})

describe('GET /api/admin/swiftpos/dockets print groups (#630)', () => {
  it('returns additive printGroups and resolves each line printGroupId (category move, number, label, UNMAPPED, instructions follow dish)', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
    mocks.prisma.swiftPosPrintGroup.findMany.mockResolvedValue([
      {
        id: 'g-grill',
        name: 'Grill',
        swiftPosPrintGroupNumber: 1,
        sortOrder: 1,
        categories: [{ id: 'c1', categoryKey: '#3', label: 'Mains', swiftPosCategoryNumber: 3 }],
        printers: [],
      },
      {
        id: 'g-beer',
        name: 'Beer',
        swiftPosPrintGroupNumber: 18,
        sortOrder: 2,
        categories: [],
        printers: [],
      },
    ])
    mocks.fetchProducts.mockResolvedValue({
      rows: [
        {
          inventoryCode: 'STEAK',
          description: 'Steak',
          category: 'Mains',
          categoryNumber: 3,
          printGroupNumber: 1,
          printGroupName: 'Grill',
          masterGroup: '',
          masterGroupName: '',
          active: true,
          discontinued: false,
          price: 0,
        },
      ],
      total: 1,
      truncated: false,
    })
    mocks.fetchKitchenDockets.mockResolvedValue([
      {
        transactionId: 9001,
        tableNumber: 12,
        lines: [
          {
            detailId: 1,
            inventoryCode: 'STEAK',
            description: 'STEAK',
            quantity: 1,
            value: 30,
            printGroup: 'Wrong Label',
            printGroupNumber: 18,
            instruction: false,
          },
          {
            detailId: 2,
            inventoryCode: 'SIDE',
            description: 'NO SAUCE',
            quantity: 0,
            value: 0,
            printGroup: 'Global Instructions',
            printGroupNumber: 20,
            instruction: true,
          },
          {
            detailId: 3,
            inventoryCode: 'BEER',
            description: 'LAGER',
            quantity: 1,
            value: 9,
            printGroup: 'Beer',
            printGroupNumber: 18,
            instruction: false,
          },
          {
            detailId: 4,
            inventoryCode: 'MYSTERY',
            description: 'MYSTERY',
            quantity: 1,
            value: 5,
            printGroup: 'Unknown',
            printGroupNumber: 999,
            instruction: false,
          },
        ],
      },
    ])
    mocks.fetchPaidDockets.mockResolvedValue({
      rows: [
        {
          transactionId: 501,
          transactionKey: '501',
          source: 'STRAIGHT',
          tableNumber: 0,
          tableName: '',
          booking: '',
          covers: 0,
          clerk: 'JANE',
          terminal: 'REG 1',
          opened: '2026-12-15 11:55:00',
          lines: [
            {
              detailId: 1,
              lineKey: '1',
              addedAt: '2026-12-15 11:55:00',
              inventoryCode: 'BEER',
              description: 'LAGER',
              quantity: 1,
              value: 9,
              seat: null,
              clerk: 3,
              printGroup: 'Beer',
              printGroupNumber: 18,
              pluText: '',
              system: false,
              instruction: false,
            },
          ],
        },
      ],
      clearedBefore: null,
      truncated: false,
      pages: 1,
      total: 1,
    })

    const res = await GET(request('/api/admin/swiftpos/dockets?venueId=A&minutes=60'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.printGroups).toEqual([
      { id: 'g-grill', name: 'Grill', swiftPosPrintGroupNumber: 1, sortOrder: 1 },
      { id: 'g-beer', name: 'Beer', swiftPosPrintGroupNumber: 18, sortOrder: 2 },
    ])
    // Product category override wins over the line's printGroupNumber (Beer -> Grill).
    expect(body.dockets[0].lines[0].printGroupId).toBe('g-grill')
    // Instruction follows the dish above even with print group 20.
    expect(body.dockets[0].lines[1].printGroupId).toBe('g-grill')
    // Number match for the beer line; unknown stays UNMAPPED (null).
    expect(body.dockets[0].lines[2].printGroupId).toBe('g-beer')
    expect(body.dockets[0].lines[3].printGroupId).toBeNull()
    expect(body.straightDockets[0].lines[0].printGroupId).toBe('g-beer')
    expect(mocks.fetchProducts).toHaveBeenCalledTimes(1)
  })

  it('degrades to UNMAPPED lines when the local print-group read fails — dockets still render', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
    mocks.prisma.swiftPosPrintGroup.findMany.mockRejectedValue(new Error('db down'))
    mocks.fetchKitchenDockets.mockResolvedValue([
      {
        transactionId: 9001,
        tableNumber: 12,
        lines: [
          {
            detailId: 1,
            inventoryCode: 'BEER',
            description: 'LAGER',
            quantity: 1,
            value: 9,
            printGroup: 'Beer',
            printGroupNumber: 18,
          },
        ],
      },
    ])

    const res = await GET(request('/api/admin/swiftpos/dockets?venueId=A&minutes=60'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.printGroups).toEqual([])
    expect(body.dockets[0].lines[0].printGroupId).toBeNull()
  })
})
