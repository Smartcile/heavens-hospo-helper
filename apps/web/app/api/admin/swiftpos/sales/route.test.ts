import { beforeEach, describe, expect, it, vi } from 'vitest'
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
vi.mock('@/lib/permissions', () => ({ guardAccess: mocks.guardAccess }))
vi.mock('@/lib/swiftpos.server', () => ({ fetchProductSales: mocks.fetchProductSales }))
vi.mock('@/lib/swiftpos-identity.server', () => ({
  resolveSwiftPosIdentity: mocks.resolveSwiftPosIdentity,
}))
vi.mock('@/lib/swiftpos-consumption.server', () => ({
  computeSwiftPosConsumption: mocks.computeSwiftPosConsumption,
}))

import { GET } from './route'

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

const venue = (id: string) => ({
  id,
  swiftPosBaseUrl: `http://swift-${id.toLowerCase()}:5080`,
  timezone: 'Pacific/Auckland',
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

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.resolveSwiftPosIdentity.mockResolvedValue(OK_IDENTITY)
  mocks.fetchProductSales.mockResolvedValue([])
  mocks.prisma.menuItem.findMany.mockResolvedValue(ITEMS)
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
      request('/api/admin/swiftpos/sales?venueId=A&from=2026-11-01&to=2026-11-02', {
        'admin-active-venue': 'B',
      }),
    )

    expect(res.status).toBe(200)
    expect((await res.json()).from).toBe('2026-11-01')
    expect(mocks.prisma.venue.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'B' } }),
    )
    expect(mocks.fetchProductSales).toHaveBeenCalledWith(
      'http://swift-b:5080',
      '2026-11-01',
      '2026-11-02',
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
    mocks.fetchProductSales.mockResolvedValue([
      { inventoryCode: 'TAP ASAHI', label: 'Asahi', qty: 4, gross: 40, net: 0 },
      { inventoryCode: 'BTL HEINEKEN', label: 'Heineken', qty: 2, gross: 20, net: 0 },
    ])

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
