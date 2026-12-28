import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  fetchLookups: vi.fn(),
  fetchSwiftPosProbe: vi.fn(),
  prisma: {
    venue: { findUnique: vi.fn(), update: vi.fn() },
  },
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess: mocks.guardAccess }))
vi.mock('@/lib/swiftpos.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/swiftpos.server')>()
  return {
    ...actual,
    fetchLookups: mocks.fetchLookups,
    fetchSwiftPosProbe: mocks.fetchSwiftPosProbe,
  }
})

// The identity helper is deliberately NOT mocked: the health POST must refresh
// the same cache the data routes read (reviewer finding on PR 1).
import { GET, POST } from './route'
import {
  resetSwiftPosIdentityCache,
  resolveSwiftPosIdentity,
} from '@/lib/swiftpos-identity.server'
import { SwiftPosHttpError } from '@/lib/swiftpos.server'
import { encryptSecret } from '@/lib/secret-encryption.server'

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
    swiftPosAuthMode: 'NONE',
    swiftPosAuthToken: null,
    swiftPosTokenUpdatedAt: null,
    swiftPosLastCheckAt: null,
    swiftPosLastCheckOk: null,
    swiftPosLastCheck: null,
    ...overrides,
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status < 400,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response
}

function mockVersion(body: unknown, status = 200): void {
  globalThis.fetch = vi.fn(() =>
    Promise.resolve(jsonResponse(body, status)),
  ) as unknown as typeof fetch
}

const VERSION = { service: 'SwiftDOSNet', apiVersion: '1', authMode: 'none' }

const LOOKUPS = {
  locations: [{}, {}, {}],
  terminals: Array.from({ length: 12 }, () => ({})),
  clerks: Array.from({ length: 63 }, () => ({})),
}

beforeEach(() => {
  vi.clearAllMocks()
  resetSwiftPosIdentityCache()
  mockVersion(VERSION)
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.fetchLookups.mockResolvedValue(LOOKUPS)
  // The local SwiftDOSNet build answers neither /api/health nor /api/status.
  mocks.fetchSwiftPosProbe.mockResolvedValue({ httpStatus: 404, body: null })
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
      request('/api/admin/swiftpos/health', { 'admin-active-venue': 'B' }),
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
  })

  it('returns only the masked auth state and rotation stamp — never the token', async () => {
    const token = 'sdos_SuperSecretToken1234'
    const updatedAt = new Date('2026-12-01T08:30:00.000Z')
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venueRow('A', {
        swiftPosAuthMode: 'TOKEN',
        swiftPosAuthToken: encryptSecret(token),
        swiftPosTokenUpdatedAt: updatedAt,
      }),
    )

    const res = await GET(request('/api/admin/swiftpos/health'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toMatchObject({
      authConfigured: true,
      authHint: '****1234',
      tokenUpdatedAt: '2026-12-01T08:30:00.000Z',
    })
    expect(body.swiftPosAuthToken).toBeUndefined()
    expect(body.swiftPosTokenUpdatedAt).toBeUndefined()
    expect(JSON.stringify(body)).not.toContain(token)
    expect(JSON.stringify(body)).not.toContain(encryptSecret(token))
    // The rotation timestamp column is part of the health venue select.
    const call = mocks.prisma.venue.findUnique.mock.calls[0][0]
    expect(call.select.swiftPosTokenUpdatedAt).toBe(true)
  })

  it('returns a null tokenUpdatedAt for a legacy token with no stamp', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venueRow('A', {
        swiftPosAuthMode: 'TOKEN',
        swiftPosAuthToken: encryptSecret('sdos_LegacyToken1234'),
      }),
    )
    const res = await GET(request('/api/admin/swiftpos/health'))
    const body = await res.json()
    expect(body).toMatchObject({ authConfigured: true, tokenUpdatedAt: null })
  })

  it('reports no token configured when the stored ciphertext cannot be decrypted', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venueRow('A', { swiftPosAuthMode: 'TOKEN', swiftPosAuthToken: 'not-an-envelope' }),
    )

    const res = await GET(request('/api/admin/swiftpos/health'))
    const body = await res.json()

    expect(body).toMatchObject({ authConfigured: false, authHint: null })
  })
})

describe('GET /api/admin/swiftpos/health — shared SwiftPOS source (#423)', () => {
  const SOURCE = {
    id: 'SRC',
    name: 'SOURCE VENUE',
    isActive: true,
    deletedAt: null,
    sharingEnabled: true,
    sharingScopes: { swiftpos: true },
    sharedSwiftPosVenueId: null,
    swiftPosBaseUrl: 'http://swift-source:5080',
    swiftPosAuthMode: 'TOKEN',
    swiftPosAuthToken: encryptSecret('sdos_SourceSecret1234'),
    swiftPosTokenUpdatedAt: new Date('2026-12-01T00:00:00.000Z'),
    swiftPosTradingDayStart: '06:00',
    swiftPosSalesPullTime: '06:05',
    swiftPosSalesRefreshMinutes: 5,
    swiftPosDocketRefreshSeconds: 5,
  }
  it('shows the shared source connection but NEVER its token hint or stamp', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venueRow('A', {
        swiftPosBaseUrl: null,
        sharingEnabled: true,
        sharingScopes: { swiftpos: true },
        sharedSwiftPosVenueId: 'SRC',
        sharedSwiftPosVenue: SOURCE,
      }),
    )
    const res = await GET(request('/api/admin/swiftpos/health'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body).toMatchObject({
      venueId: 'A',
      venueName: 'VENUE A',
      baseUrl: 'http://swift-source:5080',
      authConfigured: true,
      authHint: null,
      tokenUpdatedAt: null,
      shared: true,
      sharedFrom: 'SOURCE VENUE',
    })
    const text = JSON.stringify(body)
    expect(text).not.toContain('sdos_SourceSecret1234')
    expect(text).not.toContain('****1234')
  })

  it('fails closed with 409 when the shared source is not sharing SWIFTPOS', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venueRow('A', {
        swiftPosBaseUrl: null,
        sharingEnabled: true,
        sharedSwiftPosVenueId: 'SRC',
        sharedSwiftPosVenue: { ...SOURCE, sharingScopes: null },
      }),
    )
    const res = await GET(request('/api/admin/swiftpos/health'))
    expect(res.status).toBe(409)
    expect((await res.json()).error).toContain('NOT SHARING SWIFTPOS')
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
    expect(mocks.prisma.venue.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'A' },
        data: expect.objectContaining({ swiftPosLastCheckOk: true }),
      }),
    )
  })

  it('refreshes a cached OK when the forced check reports a mismatch', async () => {
    // Seed the cache the data routes read with a good identity.
    const cached = await resolveSwiftPosIdentity('http://swift-a:5080')
    expect(cached.status).toBe('OK')

    // The vendor target changed; TEST CONNECTION must override the cached OK.
    mockVersion({ service: 'OtherPOS', apiVersion: '1', authMode: 'none' })
    const res = await POST(request('/api/admin/swiftpos/health'))
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(body.snapshot.identity.status).toBe('MISMATCH')
    expect(body.error).toBe('NOT A SWIFTDOSNET ENDPOINT')

    // ...and the cache now matches the health verdict for the data routes.
    const after = await resolveSwiftPosIdentity('http://swift-a:5080')
    expect(after.status).toBe('MISMATCH')
    expect(after.canProceed).toBe(false)
  })

  it('fails closed on an identity mismatch and still caches the failure', async () => {
    mockVersion({ service: 'OtherPOS', apiVersion: '1', authMode: 'none' })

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
    mockVersion({}, 404)

    const res = await POST(request('/api/admin/swiftpos/health'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.snapshot.ok).toBe(true)
    expect(body.snapshot.identity.status).toBe('MISSING')
  })

  it('short-circuits AUTH REQUIRED instead of calling lookups', async () => {
    mockVersion({ service: 'SwiftDOSNet', apiVersion: '1', authMode: 'token' })

    const res = await POST(request('/api/admin/swiftpos/health'))
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe('AUTH REQUIRED — TOKEN NOT CONFIGURED')
    expect(mocks.fetchLookups).not.toHaveBeenCalled()
  })

  it('accepts vendor token mode when a HHH token resolves, sending the Bearer header', async () => {
    const token = 'sdos_TokenForHealth1234'
    mockVersion({ service: 'SwiftDOSNet', apiVersion: '1', authMode: 'token' })
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venueRow('A', {
        swiftPosAuthMode: 'TOKEN',
        swiftPosAuthToken: encryptSecret(token),
        swiftPosTokenUpdatedAt: new Date('2026-12-10T00:00:00.000Z'),
      }),
    )

    const res = await POST(request('/api/admin/swiftpos/health'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.snapshot.identity).toMatchObject({ status: 'OK', authMode: 'token' })
    expect(body.snapshot.message).toContain('AUTH TOKEN')
    expect(mocks.fetchLookups).toHaveBeenCalledWith(
      expect.objectContaining({ authMode: 'TOKEN', authToken: token }),
    )
    expect(body.authConfigured).toBe(true)
    expect(body.authHint).toBe('****1234')
    expect(body.tokenUpdatedAt).toBe('2026-12-10T00:00:00.000Z')
    expect(JSON.stringify(body)).not.toContain(token)
    expect(body.swiftPosAuthToken).toBeUndefined()
  })

  it('carries tokenUpdatedAt on a failed POST too (never the token)', async () => {
    const token = 'sdos_TokenForFailedHealth1234'
    mockVersion({ service: 'SwiftDOSNet', apiVersion: '1', authMode: 'token' })
    mocks.fetchLookups.mockRejectedValue(
      new SwiftPosHttpError(401, 'SwiftDOSnet returned 401 Unauthorized', 'AUTH_INVALID'),
    )
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venueRow('A', {
        swiftPosAuthMode: 'TOKEN',
        swiftPosAuthToken: encryptSecret(token),
        swiftPosTokenUpdatedAt: new Date('2026-12-10T00:00:00.000Z'),
      }),
    )

    const res = await POST(request('/api/admin/swiftpos/health'))
    const body = await res.json()

    expect(res.status).toBe(502)
    expect(body.tokenUpdatedAt).toBe('2026-12-10T00:00:00.000Z')
    expect(JSON.stringify(body)).not.toContain(token)
  })

  it('names a 401 auth failure instead of a generic 502', async () => {
    mocks.fetchLookups.mockRejectedValue(
      new SwiftPosHttpError(401, 'SwiftDOSnet returned 401 Unauthorized', 'AUTH_INVALID'),
    )

    const res = await POST(request('/api/admin/swiftpos/health'))
    const body = await res.json()

    expect(res.status).toBe(502)
    expect(body.error).toBe('AUTH FAILED — CHECK THE SWIFTPOS TOKEN')
    expect(body.authFailed).toBe(true)
    expect(body.snapshot.ok).toBe(false)
    expect(body.snapshot.message).toBe('NOT CONNECTED — AUTH FAILED — CHECK THE SWIFTPOS TOKEN')
    expect(mocks.prisma.venue.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ swiftPosLastCheckOk: false }) }),
    )
  })

  it('names a 403 scope denial the same way', async () => {
    mocks.fetchLookups.mockRejectedValue(
      new SwiftPosHttpError(403, 'SwiftDOSnet returned 403 Forbidden', 'SCOPE_DENIED'),
    )

    const res = await POST(request('/api/admin/swiftpos/health'))
    const body = await res.json()

    expect(res.status).toBe(502)
    expect(body.error).toBe('AUTH FAILED — CHECK THE SWIFTPOS TOKEN')
    expect(body.authFailed).toBe(true)
  })

  it('records HEALTH: NOT AVAILABLE when neither optional endpoint exists', async () => {
    const res = await POST(request('/api/admin/swiftpos/health'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.snapshot.health).toMatchObject({ source: 'NONE', available: false })
    expect(body.snapshot.health.message).toBe('HEALTH: NOT AVAILABLE')
    expect(mocks.fetchSwiftPosProbe).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-a:5080' }),
      '/api/health',
    )
    expect(mocks.fetchSwiftPosProbe).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-a:5080' }),
      '/api/status?limit=1',
    )
  })

  it('falls back to /api/status when /api/health is missing', async () => {
    mocks.fetchSwiftPosProbe.mockImplementation(
      (_baseUrl: string, path: string) =>
        Promise.resolve(
          path === '/api/health'
            ? { httpStatus: 404, body: null }
            : { httpStatus: 200, body: { lastSyncAt: new Date().toISOString() } },
        ),
    )

    const res = await POST(request('/api/admin/swiftpos/health'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.snapshot.health).toMatchObject({ source: 'STATUS', available: true })
    expect(body.snapshot.health.message).toContain('STATUS FALLBACK')
  })

  it('never calls /api/diagnostics', async () => {
    await POST(request('/api/admin/swiftpos/health'))

    const paths = mocks.fetchSwiftPosProbe.mock.calls.map((call) => call[1])
    expect(paths).not.toContain('/api/diagnostics')
  })
})
