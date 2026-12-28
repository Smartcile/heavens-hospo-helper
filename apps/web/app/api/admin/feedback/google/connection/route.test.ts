import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  prisma: {
    feedbackConnector: { findUnique: vi.fn(), update: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  requireScopedVenueId: vi.fn(),
  revokeGoogleToken: vi.fn(),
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
  requireScopedVenueId: mocks.requireScopedVenueId,
  resolveScopedVenueId: vi.fn(),
  sessionCanAccessVenue: vi.fn(),
}))
vi.mock('@/lib/feedback-google-api.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/feedback-google-api.server')>()
  return {
    ...actual,
    revokeGoogleToken: mocks.revokeGoogleToken,
  }
})

import { encryptSecret } from '@/lib/secret-encryption.server'
import { DELETE, PUT } from './route'

const ENV_KEYS = ['NEXTAUTH_SECRET', 'GOOGLE_REVIEWS_DAILY_REQUEST_LIMIT', 'GOOGLE_REVIEWS_MONTHLY_REQUEST_LIMIT'] as const
const savedEnv: Record<string, string | undefined> = {}

const ADMIN = {
  user: { id: 'u1', name: 'Admin User', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
}

function putReq(body: unknown) {
  return new NextRequest('http://localhost/api/admin/feedback/google/connection', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

function deleteReq(body: unknown = { venueId: 'v1' }) {
  return new NextRequest('http://localhost/api/admin/feedback/google/connection', {
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function existingRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'c1',
    venueId: 'v1',
    source: 'GOOGLE',
    config: { url: 'https://www.google.com/maps/place/Akarana' },
    isEnabled: true,
    lastAttemptAt: new Date('2026-12-20T20:00:00.000Z'),
    lastSyncAt: new Date('2026-12-20T20:00:00.000Z'),
    lastStatus: 'ERROR',
    lastError: 'HTTP 500 - SOURCE ERROR',
    lastResult: { fetched: 1, created: 0, skipped: 1, warnings: 0 },
    consecutiveFailures: 2,
    nextAttemptAt: new Date('2026-12-25T00:00:00.000Z'),
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
    updatedAt: new Date('2026-12-20T20:00:00.000Z'),
    deletedAt: null,
    googleAccountId: '111',
    googleLocationId: '222',
    googleLocationName: 'Old Location',
    googleAccessToken: encryptSecret('old-access-token'),
    googleRefreshToken: encryptSecret('old-refresh-token'),
    googleTokenExpiresAt: new Date('2026-12-21T23:00:00.000Z'),
    googleConnectedAt: new Date('2026-12-01T00:00:00.000Z'),
    googleSyncFromDate: new Date('2026-12-05T00:00:00.000Z'),
    googleApiEnabled: false,
    googleRequestDayKey: null,
    googleRequestDayCount: 0,
    googleRequestMonthKey: null,
    googleRequestMonthCount: 0,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key]
  process.env.NEXTAUTH_SECRET = 'test-connection-secret'
  delete process.env.GOOGLE_REVIEWS_DAILY_REQUEST_LIMIT
  delete process.env.GOOGLE_REVIEWS_MONTHLY_REQUEST_LIMIT
  mocks.getServerSession.mockResolvedValue(ADMIN)
  mocks.guardAccess.mockResolvedValue(null)
  mocks.requireScopedVenueId.mockReturnValue({ venueId: 'v1' })
  mocks.prisma.feedbackConnector.findUnique.mockResolvedValue(existingRow())
  mocks.prisma.feedbackConnector.update.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => ({ ...existingRow(), ...data }),
  )
  mocks.revokeGoogleToken.mockResolvedValue({ ok: true })
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
})

describe('PUT /api/admin/feedback/google/connection', () => {
  it('requires a session, import grant, valid body and venue scope', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect((await PUT(putReq({ accountId: '101', locationId: '456' }))).status).toBe(401)

    mocks.getServerSession.mockResolvedValue(ADMIN)
    mocks.guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await PUT(putReq({ accountId: '101', locationId: '456' }))).status).toBe(403)

    mocks.guardAccess.mockResolvedValue(null)
    expect((await PUT(putReq('not-json'))).status).toBe(400)
    expect((await PUT(putReq({ venueId: 'v1', accountId: 'abc', locationId: '456' }))).status).toBe(400)
    expect((await PUT(putReq({ venueId: 'v1', accountId: '101', locationId: 'locations/x' }))).status).toBe(400)
    expect(
      (await PUT(putReq({ venueId: 'v1', accountId: '101', locationId: '456', syncFromDate: '05/12/2026' }))).status,
    ).toBe(400)
    expect(
      (await PUT(putReq({ venueId: 'v1', accountId: '101', locationId: '456', apiEnabled: 'yes' }))).status,
    ).toBe(400)

    mocks.requireScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await PUT(putReq({ venueId: 'v2', accountId: '101', locationId: '456' }))).status).toBe(403)
    mocks.requireScopedVenueId.mockReturnValue({ error: 'VENUE_REQUIRED' })
    const missing = await PUT(putReq({ accountId: '101', locationId: '456' }))
    expect(missing.status).toBe(400)
    expect((await missing.json()).code).toBe('VENUE_REQUIRED')
    expect(mocks.prisma.feedbackConnector.update).not.toHaveBeenCalled()
  })

  it('refuses to save a mapping before Google is connected', async () => {
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue(null)
    const res = await PUT(putReq({ venueId: 'v1', accountId: '101', locationId: '456' }))
    expect(res.status).toBe(409)
    expect((await res.json()).error).toContain('CONNECT GOOGLE')
    expect(mocks.prisma.feedbackConnector.update).not.toHaveBeenCalled()

    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue(
      existingRow({
        googleConnectedAt: null,
        googleAccessToken: null,
        googleRefreshToken: null,
      }),
    )
    const disconnected = await PUT(putReq({ venueId: 'v1', accountId: '101', locationId: '456' }))
    expect(disconnected.status).toBe(409)
    expect(mocks.prisma.feedbackConnector.update).not.toHaveBeenCalled()
  })

  it('saves the mapped location, date, API toggle and preserves URL/enabled fields', async () => {
    const res = await PUT(
      putReq({
        venueId: 'v1',
        accountId: 'accounts/101',
        locationId: 'locations/456',
        locationName: 'Akarana Eatery',
        syncFromDate: '2026-12-10',
        apiEnabled: true,
      }),
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.feedbackConnector.update).toHaveBeenCalledTimes(1)
    const call = mocks.prisma.feedbackConnector.update.mock.calls[0][0]
    expect(call.where).toEqual({ id: 'c1' })
    expect(call.data).toEqual({
      googleAccountId: '101',
      googleLocationId: '456',
      googleLocationName: 'Akarana Eatery',
      googleApiEnabled: true,
      googleSyncFromDate: new Date('2026-12-10T00:00:00.000Z'),
      lastError: null,
      lastStatus: null,
      consecutiveFailures: 0,
      nextAttemptAt: null,
      googleBackfillPageToken: null,
      googleBackfillSkip: 0,
      googleBackfillStopAfterPage: false,
    })
    expect(call.data).not.toHaveProperty('config')
    expect(call.data).not.toHaveProperty('isEnabled')

    const body = await res.json()
    expect(body.venueId).toBe('v1')
    expect(body.connector).toMatchObject({
      id: 'c1',
      source: 'GOOGLE',
      url: 'https://www.google.com/maps/place/Akarana',
      isEnabled: true,
      google: {
        apiEnabled: true,
        connected: true,
        accountId: '101',
        locationId: '456',
        locationName: 'Akarana Eatery',
        syncFromDate: '2026-12-10',
        status: 'CONNECTED',
        dailyRequestLimit: 100,
        monthlyRequestLimit: 1000,
      },
    })
    expect(JSON.stringify(body)).not.toContain('old-access-token')
    expect(JSON.stringify(body)).not.toContain('old-refresh-token')
  })

  it('clears stale locationName and backlog cursor when the mapped location changes without a name', async () => {
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue(
      existingRow({
        googleBackfillPageToken: 'tok-stale',
        googleBackfillSkip: 5,
        googleBackfillStopAfterPage: true,
      }),
    )
    const res = await PUT(
      putReq({
        venueId: 'v1',
        accountId: '999',
        locationId: '888',
        apiEnabled: true,
      }),
    )
    expect(res.status).toBe(200)
    const data = mocks.prisma.feedbackConnector.update.mock.calls[0][0].data
    expect(data).toMatchObject({
      googleAccountId: '999',
      googleLocationId: '888',
      googleLocationName: null,
      googleApiEnabled: true,
      googleBackfillPageToken: null,
      googleBackfillSkip: 0,
      googleBackfillStopAfterPage: false,
    })
  })

  it('clears syncFromDate, preserves omitted apiEnabled/locationName and keeps failures when mapping is unchanged', async () => {
    mocks.prisma.feedbackConnector.update.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({ ...existingRow(), ...data }),
    )
    const res = await PUT(
      putReq({
        venueId: 'v1',
        accountId: '111',
        locationId: '222',
        syncFromDate: null,
      }),
    )
    expect(res.status).toBe(200)
    const data = mocks.prisma.feedbackConnector.update.mock.calls[0][0].data
    expect(data).toEqual({
      googleAccountId: '111',
      googleLocationId: '222',
      googleLocationName: 'Old Location',
      googleApiEnabled: false,
      googleSyncFromDate: null,
    })
  })
})

describe('DELETE /api/admin/feedback/google/connection', () => {
  it('requires a session, import grant and venue scope', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect((await DELETE(deleteReq())).status).toBe(401)

    mocks.getServerSession.mockResolvedValue(ADMIN)
    mocks.guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await DELETE(deleteReq())).status).toBe(403)

    mocks.guardAccess.mockResolvedValue(null)
    mocks.requireScopedVenueId.mockReturnValue({ error: 'VENUE_REQUIRED' })
    expect((await DELETE(deleteReq({}))).status).toBe(400)
    expect(mocks.prisma.feedbackConnector.update).not.toHaveBeenCalled()
  })

  it('is idempotent when no Google connector exists', async () => {
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue(null)
    const res = await DELETE(deleteReq())
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toMatchObject({ venueId: 'v1', disconnected: true })
    expect(body.connector).toMatchObject({ source: 'GOOGLE', google: { status: 'NOT CONNECTED' } })
    expect(mocks.revokeGoogleToken).not.toHaveBeenCalled()
  })

  it('revokes best-effort, clears encrypted tokens/mapping and keeps the connector + public URL', async () => {
    const res = await DELETE(deleteReq())
    expect(res.status).toBe(200)
    expect(mocks.revokeGoogleToken).toHaveBeenCalledWith(
      expect.objectContaining({ connectorId: 'c1', token: 'old-refresh-token' }),
    )
    expect(mocks.revokeGoogleToken).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.feedbackConnector.update).toHaveBeenCalledTimes(1)
    const data = mocks.prisma.feedbackConnector.update.mock.calls[0][0].data as Record<string, unknown>
    expect(data).toMatchObject({
      googleAccessToken: null,
      googleRefreshToken: null,
      googleTokenExpiresAt: null,
      googleConnectedAt: null,
      googleAccountId: null,
      googleLocationId: null,
      googleLocationName: null,
      googleApiEnabled: false,
      googleBackfillPageToken: null,
      googleBackfillSkip: 0,
      googleBackfillStopAfterPage: false,
      lastError: null,
      lastStatus: null,
      consecutiveFailures: 0,
      nextAttemptAt: null,
    })
    expect(data).not.toHaveProperty('googleRequestDayCount')
    expect(data).not.toHaveProperty('config')
    expect(data).not.toHaveProperty('isEnabled')
    expect(data).not.toHaveProperty('deletedAt')
    const body = await res.json()
    expect(body.disconnected).toBe(true)
    expect(body.connector).toMatchObject({
      id: 'c1',
      url: 'https://www.google.com/maps/place/Akarana',
      isEnabled: true,
      google: {
        connected: false,
        apiEnabled: false,
        accountId: null,
        locationId: null,
        status: 'NOT CONNECTED',
      },
    })
    expect(JSON.stringify(body)).not.toContain('old-access-token')
    expect(JSON.stringify(body)).not.toContain('old-refresh-token')
  })

  it('still completes local disconnect when revoke fails or tokens cannot be decrypted', async () => {
    mocks.revokeGoogleToken.mockResolvedValue({
      ok: false,
      failure: { ok: false, code: 'NETWORK', error: 'NETWORK - GOOGLE API REQUEST FAILED' },
    })
    const revokedFailed = await DELETE(deleteReq())
    expect(revokedFailed.status).toBe(200)
    expect(mocks.prisma.feedbackConnector.update).toHaveBeenCalled()

    vi.clearAllMocks()
    mocks.getServerSession.mockResolvedValue(ADMIN)
    mocks.guardAccess.mockResolvedValue(null)
    mocks.requireScopedVenueId.mockReturnValue({ venueId: 'v1' })
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue(
      existingRow({ googleAccessToken: 'garbage', googleRefreshToken: 'garbage' }),
    )
    mocks.prisma.feedbackConnector.update.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({ ...existingRow(), ...data }),
    )
    const decryptFailed = await DELETE(deleteReq())
    expect(decryptFailed.status).toBe(200)
    expect(mocks.revokeGoogleToken).not.toHaveBeenCalled()
    expect(mocks.prisma.feedbackConnector.update).toHaveBeenCalledTimes(1)
  })
})
