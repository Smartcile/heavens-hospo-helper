import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { NextRequest } from 'next/server'
import { GET } from '@/app/api/admin/swiftpos/dockets/route'
import { SwiftPosHttpError } from '@/lib/swiftpos.server'
import { encryptSecret } from '@/lib/secret-encryption.server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  fetchKitchenDockets: vi.fn(),
  resolveSwiftPosIdentity: vi.fn(),
  prisma: {
    venue: { findUnique: vi.fn() },
    staff: { findUnique: vi.fn() },
    staffPermission: { findUnique: vi.fn() },
  },
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/swiftpos.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/swiftpos.server')>()
  return { ...actual, fetchKitchenDockets: mocks.fetchKitchenDockets }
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
  mocks.fetchKitchenDockets.mockResolvedValue([])
  mocks.resolveSwiftPosIdentity.mockResolvedValue({
    status: 'OK',
    service: 'SwiftDOSNet',
    apiVersion: '1',
    authMode: 'none',
    message: 'SWIFTDOSNET — API 1 — AUTH NONE',
    canProceed: true,
  })
  mocks.prisma.staff.findUnique.mockResolvedValue({ restricted: true })
  mocks.prisma.staffPermission.findUnique.mockResolvedValue({ id: 'grant' })
  mocks.prisma.venue.findUnique.mockImplementation(({ where }: { where: { id: string } }) =>
    Promise.resolve(venue(where.id)),
  )
})

describe('GET /api/admin/swiftpos/dockets venue scoping', () => {
  it('uses the manager active venue, not their home venue', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A', 'B']))

    const res = await GET(
      request('/api/admin/swiftpos/dockets?venueId=A&minutes=30', {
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
