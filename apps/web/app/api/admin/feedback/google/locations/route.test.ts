import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  prisma: {
    feedbackConnector: { findUnique: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  listGoogleAccountsAndLocations: vi.fn(),
  recordGoogleConnectorFailure: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess: mocks.guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; },
  resolveScopedVenueId: mocks.resolveScopedVenueId,
  requireScopedVenueId: vi.fn(),
  sessionCanAccessVenue: vi.fn(),
}))
vi.mock('@/lib/feedback-google-api.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/feedback-google-api.server')>()
  return {
    ...actual,
    listGoogleAccountsAndLocations: mocks.listGoogleAccountsAndLocations,
    recordGoogleConnectorFailure: mocks.recordGoogleConnectorFailure,
  }
})

import { encryptSecret } from '@/lib/secret-encryption.server'
import { GET } from './route'

const ENV_KEYS = ['NEXTAUTH_SECRET'] as const
const savedEnv: Record<string, string | undefined> = {}

const ADMIN = {
  user: { id: 'u1', name: 'Admin User', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
}

function req(query = 'venueId=v1') {
  return new NextRequest(`http://localhost/api/admin/feedback/google/locations?${query}`)
}

function connectedRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'c1',
    venueId: 'v1',
    source: 'GOOGLE',
    deletedAt: null,
    googleAccessToken: encryptSecret('access-token'),
    googleRefreshToken: encryptSecret('refresh-token'),
    googleTokenExpiresAt: new Date('2026-12-21T23:00:00.000Z'),
    googleConnectedAt: new Date('2026-12-01T00:00:00.000Z'),
    consecutiveFailures: 0,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key]
  process.env.NEXTAUTH_SECRET = 'test-locations-secret'
  mocks.getServerSession.mockResolvedValue(ADMIN)
  mocks.guardAccess.mockResolvedValue(null)
  mocks.resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  mocks.prisma.feedbackConnector.findUnique.mockResolvedValue(connectedRow())
  mocks.listGoogleAccountsAndLocations.mockResolvedValue({
    ok: true,
    accounts: [{ accountId: '101', accountName: 'Akarana Group' }],
    locations: [
      {
        accountId: '101',
        accountName: 'Akarana Group',
        locationId: '456',
        locationName: 'Akarana Eatery',
        address: '1 Queen St, Auckland',
      },
    ],
  })
  mocks.recordGoogleConnectorFailure.mockResolvedValue(undefined)
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
})

describe('GET /api/admin/feedback/google/locations', () => {
  it('requires a session, import grant and venue scope', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect((await GET(req())).status).toBe(401)

    mocks.getServerSession.mockResolvedValue(ADMIN)
    mocks.guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(req())).status).toBe(403)

    mocks.guardAccess.mockResolvedValue(null)
    mocks.resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await GET(req())).status).toBe(403)
    expect(mocks.prisma.feedbackConnector.findUnique).not.toHaveBeenCalled()
    expect(mocks.listGoogleAccountsAndLocations).not.toHaveBeenCalled()
  })

  it('returns 409 when Google is not connected', async () => {
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue(null)
    const missing = await GET(req())
    expect(missing.status).toBe(409)
    expect((await missing.json()).error).toContain('CONNECT GOOGLE FIRST')

    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue(
      connectedRow({
        googleConnectedAt: null,
        googleAccessToken: null,
        googleRefreshToken: null,
      }),
    )
    const disconnected = await GET(req())
    expect(disconnected.status).toBe(409)
    expect(mocks.listGoogleAccountsAndLocations).not.toHaveBeenCalled()
  })

  it('records NEEDS RECONNECT when stored tokens cannot be decrypted', async () => {
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue(
      connectedRow({ googleAccessToken: 'garbage', googleRefreshToken: 'garbage' }),
    )
    const res = await GET(req())
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe('NOT AUTHORISED - RECONNECT GOOGLE')
    expect(mocks.recordGoogleConnectorFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        failure: expect.objectContaining({ code: 'AUTH', error: 'NOT AUTHORISED - RECONNECT GOOGLE' }),
      }),
    )
    expect(mocks.listGoogleAccountsAndLocations).not.toHaveBeenCalled()
  })

  it('returns the account/location picker without exposing tokens', async () => {
    const res = await GET(req())
    expect(res.status).toBe(200)
    expect(mocks.listGoogleAccountsAndLocations).toHaveBeenCalledWith(
      expect.objectContaining({
        row: expect.objectContaining({ id: 'c1' }),
        now: expect.any(Date),
      }),
    )
    const body = await res.json()
    expect(body).toMatchObject({
      venueId: 'v1',
      accounts: [{ accountId: '101', accountName: 'Akarana Group' }],
      locations: [
        expect.objectContaining({
          accountId: '101',
          locationId: '456',
          locationName: 'Akarana Eatery',
        }),
      ],
    })
    expect(JSON.stringify(body)).not.toContain('access-token')
    expect(JSON.stringify(body)).not.toContain('refresh-token')
  })

  it('records Google failures and maps budget/auth/API errors to route statuses', async () => {
    const block = {
      scope: 'DAILY' as const,
      windowKey: '2026-12-21',
      used: 100,
      limit: 100,
      nextWindowStart: new Date('2026-12-22T00:00:00.000Z'),
      error: 'REQUEST LIMIT REACHED - DAILY GOOGLE API BUDGET (100/100)',
    }
    mocks.listGoogleAccountsAndLocations.mockResolvedValueOnce({
      ok: false,
      failure: { ok: false, code: 'BUDGET', error: block.error, budget: block },
    })
    const budget = await GET(req())
    expect(budget.status).toBe(429)
    expect(await budget.json()).toMatchObject({
      error: block.error,
      code: 'BUDGET',
      budget: { scope: 'DAILY', window: '2026-12-21', used: 100, limit: 100 },
    })
    expect(mocks.recordGoogleConnectorFailure).toHaveBeenCalledWith(
      expect.objectContaining({ failure: expect.objectContaining({ code: 'BUDGET' }) }),
    )

    mocks.listGoogleAccountsAndLocations.mockResolvedValueOnce({
      ok: false,
      failure: { ok: false, code: 'AUTH', error: 'NOT AUTHORISED - RECONNECT GOOGLE' },
    })
    const auth = await GET(req())
    expect(auth.status).toBe(409)

    mocks.listGoogleAccountsAndLocations.mockResolvedValueOnce({
      ok: false,
      failure: {
        ok: false,
        code: 'API',
        error: 'API ACCESS DENIED - CHECK BASIC API ACCESS APPROVAL',
      },
    })
    const api = await GET(req())
    expect(api.status).toBe(502)
    expect((await api.json()).error).toBe(
      'API ACCESS DENIED - CHECK BASIC API ACCESS APPROVAL',
    )
    expect(mocks.recordGoogleConnectorFailure).toHaveBeenCalledTimes(3)
  })
})
