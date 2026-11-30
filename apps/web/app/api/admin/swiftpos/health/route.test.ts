import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  fetchLookups: vi.fn(),
  fetchSwiftPosIdentity: vi.fn(),
  prisma: {
    venue: { findUnique: vi.fn(), update: vi.fn() },
  },
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess: mocks.guardAccess }))
vi.mock('@/lib/swiftpos.server', () => ({ fetchLookups: mocks.fetchLookups }))
vi.mock('@/lib/swiftpos-identity.server', () => ({
  fetchSwiftPosIdentity: mocks.fetchSwiftPosIdentity,
}))

import { GET, POST } from './route'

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
    json: async () => null,
  } as unknown as NextRequest
}

function venueRow(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: `VENUE ${id}`,
    swiftPosBaseUrl: `http://swift-${id.toLowerCase()}:5080`,
    swiftPosLastCheckAt: null,
    swiftPosLastCheckOk: null,
    swiftPosLastCheck: null,
    ...overrides,
  }
}

const OK_IDENTITY = {
  status: 'OK',
  service: 'SwiftDOSNet',
  apiVersion: '1',
  authMode: 'none',
  message: 'SWIFTDOSNET — API 1 — AUTH NONE',
  canProceed: true,
}

const LOOKUPS = {
  locations: [{}, {}, {}],
  terminals: Array.from({ length: 12 }, () => ({})),
  clerks: Array.from({ length: 63 }, () => ({})),
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.fetchSwiftPosIdentity.mockResolvedValue(OK_IDENTITY)
  mocks.fetchLookups.mockResolvedValue(LOOKUPS)
  mocks.prisma.venue.update.mockResolvedValue({ id: 'A' })
  mocks.prisma.venue.findUnique.mockImplementation(({ where }: { where: { id: string } }) =>
    Promise.resolve(venueRow(where.id)),
  )
})

describe('GET /api/admin/swiftpos/health', () => {
  it('returns 401 without a session', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    const res = await GET(request('/api/admin/swiftpos/health'))
    expect(res.status).toBe(401)
  })

  it('returns the guard response when the grant is missing', async () => {
    mocks.guardAccess.mockResolvedValue(
      NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
    )
    const res = await GET(request('/api/admin/swiftpos/health'))
    expect(res.status).toBe(403)
  })

  it('uses the active venue for a manager, not the requested home venue', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A', 'B']))

    const res = await GET(
      request('/api/admin/swiftpos/health?venueId=A', { 'admin-active-venue': 'B' }),
    )

    expect(res.status).toBe(200)
    expect((await res.json()).venueId).toBe('B')
    expect(mocks.prisma.venue.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'B' } }),
    )
  })

  it('refuses an admin venue that is not accessible', async () => {
    const res = await GET(request('/api/admin/swiftpos/health?venueId=C'))
    expect(res.status).toBe(403)
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
  })

  it('returns 400 when the venue has no SwiftDOSnet URL', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(venueRow('A', { swiftPosBaseUrl: null }))
    const res = await GET(request('/api/admin/swiftpos/health'))
    expect(res.status).toBe(400)
  })

  it('returns the cached snapshot without calling the POS', async () => {
    const snapshot = { checkedAt: '2026-11-30T00:00:00.000Z', ok: true, message: 'CONNECTED' }
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venueRow('A', {
        swiftPosLastCheckAt: new Date('2026-11-30T00:00:00.000Z'),
        swiftPosLastCheckOk: true,
        swiftPosLastCheck: snapshot,
      }),
    )

    const res = await GET(request('/api/admin/swiftpos/health'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toMatchObject({ lastCheckOk: true, snapshot })
    expect(mocks.fetchLookups).not.toHaveBeenCalled()
    expect(mocks.fetchSwiftPosIdentity).not.toHaveBeenCalled()
  })
})

describe('POST /api/admin/swiftpos/health', () => {
  it('checks identity + lookups, caches success and reports the counts', async () => {
    const res = await POST(request('/api/admin/swiftpos/health'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.ok).toBe(true)
    expect(body.snapshot).toMatchObject({
      ok: true,
      counts: { locations: 3, terminals: 12, clerks: 63 },
      identity: { status: 'OK' },
    })
    expect(body.snapshot.message).toBe(
      'CONNECTED — SWIFTDOSNET — API 1 — AUTH NONE — 3 LOCATIONS — 12 TERMINALS — 63 CLERKS',
    )
    expect(mocks.fetchSwiftPosIdentity).toHaveBeenCalledWith('http://swift-a:5080')
    expect(mocks.prisma.venue.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'A' },
        data: expect.objectContaining({ swiftPosLastCheckOk: true }),
      }),
    )
  })

  it('fails closed on an identity mismatch and still caches the failure', async () => {
    mocks.fetchSwiftPosIdentity.mockResolvedValue({
      status: 'MISMATCH',
      service: 'OtherPOS',
      apiVersion: '1',
      authMode: 'none',
      message: 'NOT A SWIFTDOSNET ENDPOINT',
      canProceed: false,
    })

    const res = await POST(request('/api/admin/swiftpos/health'))
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(body.error).toBe('NOT A SWIFTDOSNET ENDPOINT')
    expect(mocks.fetchLookups).not.toHaveBeenCalled()
    expect(mocks.prisma.venue.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ swiftPosLastCheckOk: false }) }),
    )
  })

  it('caches a lookup failure as not connected and returns 502', async () => {
    mocks.fetchLookups.mockRejectedValue(new Error('SwiftDOSnet returned 503 — SQL is down'))

    const res = await POST(request('/api/admin/swiftpos/health'))
    const body = await res.json()

    expect(res.status).toBe(502)
    expect(body.snapshot.ok).toBe(false)
    expect(body.snapshot.message).toMatch(/SQL is down/)
    expect(mocks.prisma.venue.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ swiftPosLastCheckOk: false }) }),
    )
  })

  it('allows a MISSING identity (older build) when lookups answer', async () => {
    mocks.fetchSwiftPosIdentity.mockResolvedValue({
      status: 'MISSING',
      service: null,
      apiVersion: null,
      authMode: null,
      message: 'IDENTITY UNVERIFIED — SWIFTDOSNET BUILD HAS NO /api/version',
      canProceed: true,
    })

    const res = await POST(request('/api/admin/swiftpos/health'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.snapshot.ok).toBe(true)
    expect(body.snapshot.identity.status).toBe('MISSING')
  })

  it('short-circuits AUTH REQUIRED instead of calling lookups', async () => {
    mocks.fetchSwiftPosIdentity.mockResolvedValue({
      status: 'AUTH_REQUIRED',
      service: 'SwiftDOSNet',
      apiVersion: '1',
      authMode: 'token',
      message: 'AUTH REQUIRED — TOKEN NOT CONFIGURED',
      canProceed: false,
    })

    const res = await POST(request('/api/admin/swiftpos/health'))
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe('AUTH REQUIRED — TOKEN NOT CONFIGURED')
    expect(mocks.fetchLookups).not.toHaveBeenCalled()
  })
})
