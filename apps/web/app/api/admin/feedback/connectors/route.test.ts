import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  prisma,
  getServerSession,
  guardAccess,
  resolveScopedVenueId,
  requireScopedVenueId,
} = vi.hoisted(() => ({
  prisma: {
    feedbackConnector: { findMany: vi.fn(), findUnique: vi.fn(), upsert: vi.fn() },
    syncLog: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  requireScopedVenueId: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma, Prisma: { DbNull: 'DBNULL', InputJsonValue: undefined } }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; },
  resolveScopedVenueId,
  requireScopedVenueId,
  getManagerVenueId: vi.fn(),
  getAccessibleVenueIds: vi.fn(),
}))

import { GET, PUT } from './route'

const ADMIN = {
  user: { id: 'u1', name: 'Admin User', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
}

function getReq(qs = '') {
  const url = `http://localhost/api/admin/feedback/connectors${qs ? `?${qs}` : ''}`
  return new NextRequest(url)
}

function putReq(body: unknown) {
  return new NextRequest('http://localhost/api/admin/feedback/connectors', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const CONNECTOR_ROW = {
  id: 'c1',
  venueId: 'v1',
  source: 'DISHCULT',
  config: { url: 'https://dishcult.com/restaurant/akarana/reviews' },
  isEnabled: true,
  lastAttemptAt: new Date('2026-12-21T20:00:00.000Z'),
  lastSyncAt: new Date('2026-12-21T20:00:00.000Z'),
  lastStatus: 'SUCCESS',
  lastError: null,
  lastResult: { fetched: 2, created: 1, skipped: 1, warnings: 0 },
  consecutiveFailures: 0,
  nextAttemptAt: new Date('2026-12-22T11:00:00.000Z'),
  createdAt: new Date('2026-12-01T00:00:00.000Z'),
  updatedAt: new Date('2026-12-21T20:00:00.000Z'),
  deletedAt: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  requireScopedVenueId.mockReturnValue({ venueId: 'v1' })
  prisma.feedbackConnector.findMany.mockResolvedValue([])
  prisma.feedbackConnector.findUnique.mockResolvedValue(null)
  prisma.syncLog.findMany.mockResolvedValue([])
  prisma.feedbackConnector.upsert.mockImplementation(async ({ create }: { create: Record<string, unknown> }) => ({
    ...CONNECTOR_ROW,
    ...create,
    id: 'c1',
  }))
})

describe('GET /api/admin/feedback/connectors', () => {
  it('requires a session, import grant and venue scope', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(getReq())).status).toBe(401)

    getServerSession.mockResolvedValue(ADMIN)
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(getReq())).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'feedback.inbox.import')

    guardAccess.mockResolvedValue(null)
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await GET(getReq())).status).toBe(403)
  })

  it('returns all three source cards, the ResDiary note and recent FEEDBACK runs', async () => {
    prisma.feedbackConnector.findMany.mockResolvedValue([CONNECTOR_ROW])
    prisma.syncLog.findMany.mockResolvedValue([
      {
        id: 'log1',
        status: 'SUCCESS',
        message: 'DISHCULT SYNC - 1 NEW, 1 SKIPPED, 0 WARNINGS',
        detail: { created: 1, skipped: 1 },
        externalId: 'DISHCULT',
        createdAt: new Date('2026-12-21T20:00:00.000Z'),
      },
    ])

    const res = await GET(getReq('venueId=v1'))
    expect(res.status).toBe(200)
    const body = await res.json()

    expect(prisma.feedbackConnector.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ venueId: 'v1', deletedAt: null }) }),
    )
    expect(prisma.syncLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ venueId: 'v1', entity: 'FEEDBACK', deletedAt: null }),
        take: 20,
      }),
    )
    expect(body.venueId).toBe('v1')
    expect(body.connectors.map((c: { source: string }) => c.source)).toEqual([
      'DISHCULT',
      'GOOGLE',
      'TRIPADVISOR',
    ])
    expect(body.connectors[0]).toMatchObject({
      id: 'c1',
      source: 'DISHCULT',
      url: 'https://dishcult.com/restaurant/akarana/reviews',
      isEnabled: true,
      lastStatus: 'SUCCESS',
      lastResult: { fetched: 2, created: 1, skipped: 1, warnings: 0 },
    })
    expect(body.connectors[1]).toMatchObject({ id: null, source: 'GOOGLE', url: '', isEnabled: false })
    expect(body.resdiary.csvOnly).toBe(true)
    expect(body.resdiary.note).toContain('RESDIARY')
    expect(body.notice).toContain('UNOFFICIAL AUTO-IMPORT')
    expect(body.recentRuns).toEqual([
      {
        id: 'log1',
        status: 'SUCCESS',
        message: 'DISHCULT SYNC - 1 NEW, 1 SKIPPED, 0 WARNINGS',
        detail: { created: 1, skipped: 1 },
        externalId: 'DISHCULT',
        createdAt: '2026-12-21T20:00:00.000Z',
      },
    ])
  })
})

describe('PUT /api/admin/feedback/connectors', () => {
  it('requires a session, import grant, valid source/URL and venue scope', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await PUT(putReq({ source: 'DISHCULT', url: '' }))).status).toBe(401)

    getServerSession.mockResolvedValue(ADMIN)
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await PUT(putReq({ source: 'DISHCULT', url: '' }))).status).toBe(403)

    guardAccess.mockResolvedValue(null)
    const badJson = new NextRequest('http://localhost/api/admin/feedback/connectors', {
      method: 'PUT',
      body: 'not-json',
    })
    expect((await PUT(badJson)).status).toBe(400)

    expect(
      (await PUT(putReq({ venueId: 'v1', source: 'RESDIARY', url: 'https://example.com', isEnabled: false }))).status,
    ).toBe(400)
    expect((await PUT(putReq({ venueId: 'v1', source: 'NOPE', url: '', isEnabled: false }))).status).toBe(400)
    expect(
      (await PUT(putReq({ venueId: 'v1', source: 'DISHCULT', url: 'http://dishcult.com/x', isEnabled: true }))).status,
    ).toBe(400)
    expect(
      (await PUT(putReq({ venueId: 'v1', source: 'GOOGLE', url: 'https://evil.example/x', isEnabled: true }))).status,
    ).toBe(400)
    expect(
      (await PUT(putReq({ venueId: 'v1', source: 'DISHCULT', url: '', isEnabled: true }))).status,
    ).toBe(400)

    requireScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect(
      (await PUT(putReq({ venueId: 'v2', source: 'DISHCULT', url: 'https://dishcult.com/x', isEnabled: true }))).status,
    ).toBe(403)
    requireScopedVenueId.mockReturnValue({ error: 'VENUE_REQUIRED' })
    const missingVenue = await PUT(
      putReq({ source: 'DISHCULT', url: 'https://dishcult.com/x', isEnabled: true }),
    )
    expect(missingVenue.status).toBe(400)
    expect((await missingVenue.json()).code).toBe('VENUE_REQUIRED')
    expect(prisma.feedbackConnector.upsert).not.toHaveBeenCalled()
  })

  it('upserts a valid connector with the allowlisted HTTPS URL', async () => {
    const res = await PUT(
      putReq({
        venueId: 'v1',
        source: 'dishcult',
        url: 'https://dishcult.com/restaurant/akarana/reviews',
        isEnabled: true,
      }),
    )
    expect(res.status).toBe(200)

    expect(prisma.feedbackConnector.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId_source: { venueId: 'v1', source: 'DISHCULT' } },
        create: expect.objectContaining({
          venueId: 'v1',
          source: 'DISHCULT',
          config: { url: 'https://dishcult.com/restaurant/akarana/reviews' },
          isEnabled: true,
          deletedAt: null,
        }),
        update: expect.objectContaining({
          config: { url: 'https://dishcult.com/restaurant/akarana/reviews' },
          isEnabled: true,
          deletedAt: null,
        }),
      }),
    )
    const body = await res.json()
    expect(body.connector).toMatchObject({
      id: 'c1',
      source: 'DISHCULT',
      url: 'https://dishcult.com/restaurant/akarana/reviews',
      isEnabled: true,
    })
  })

  it('resets failure backoff when the source URL changes but not when only toggling', async () => {
    prisma.feedbackConnector.findUnique.mockResolvedValue({
      ...CONNECTOR_ROW,
      config: { url: 'https://dishcult.com/restaurant/old' },
      consecutiveFailures: 2,
      nextAttemptAt: new Date('2026-12-25T00:00:00.000Z'),
      lastError: 'HTTP 500 - SOURCE ERROR',
    })
    await PUT(
      putReq({
        venueId: 'v1',
        source: 'DISHCULT',
        url: 'https://dishcult.com/restaurant/new',
        isEnabled: true,
      }),
    )
    const changed = prisma.feedbackConnector.upsert.mock.calls[0][0].update
    expect(changed).toMatchObject({
      consecutiveFailures: 0,
      nextAttemptAt: null,
      lastError: null,
      lastStatus: null,
      lastResult: 'DBNULL',
    })

    vi.clearAllMocks()
    prisma.feedbackConnector.findUnique.mockResolvedValue({
      ...CONNECTOR_ROW,
      consecutiveFailures: 2,
      nextAttemptAt: new Date('2026-12-25T00:00:00.000Z'),
    })
    prisma.feedbackConnector.upsert.mockResolvedValue(CONNECTOR_ROW)
    await PUT(
      putReq({
        venueId: 'v1',
        source: 'DISHCULT',
        url: 'https://dishcult.com/restaurant/akarana/reviews',
        isEnabled: false,
      }),
    )
    const unchanged = prisma.feedbackConnector.upsert.mock.calls[0][0].update
    expect(unchanged.consecutiveFailures).toBeUndefined()
    expect(unchanged.nextAttemptAt).toBeUndefined()
    expect(unchanged.lastStatus).toBeUndefined()
    expect(unchanged.lastResult).toBeUndefined()
    expect(unchanged.isEnabled).toBe(false)
  })

  it('preserves Google connection fields when saving the public URL / enabled flag', async () => {
    prisma.feedbackConnector.findUnique.mockResolvedValue({
      ...CONNECTOR_ROW,
      source: 'GOOGLE',
      config: { url: 'https://www.google.com/maps/place/Akarana' },
      googleApiEnabled: true,
      googleAccountId: '101',
      googleLocationId: '456',
      googleLocationName: 'Akarana Eatery',
      googleConnectedAt: new Date('2026-12-01T00:00:00.000Z'),
      googleAccessToken: 'v1:secret-access',
      googleRefreshToken: 'v1:secret-refresh',
    })
    const res = await PUT(
      putReq({
        venueId: 'v1',
        source: 'GOOGLE',
        url: 'https://www.google.com/maps/place/Akarana',
        isEnabled: true,
      }),
    )
    expect(res.status).toBe(200)
    const update = prisma.feedbackConnector.upsert.mock.calls[0][0].update as Record<string, unknown>
    expect(Object.keys(update).filter((key) => key.startsWith('google'))).toEqual([])
    expect(update).toMatchObject({
      config: { url: 'https://www.google.com/maps/place/Akarana' },
      isEnabled: true,
    })
    const body = await res.json()
    expect(JSON.stringify(body)).not.toContain('secret-access')
    expect(JSON.stringify(body)).not.toContain('secret-refresh')
  })

  it('allows enabling a GOOGLE connector with no public URL when the API is connected and mapped', async () => {
    prisma.feedbackConnector.findUnique.mockResolvedValue({
      ...CONNECTOR_ROW,
      source: 'GOOGLE',
      config: null,
      googleApiEnabled: true,
      googleAccountId: '101',
      googleLocationId: '456',
      googleConnectedAt: new Date('2026-12-01T00:00:00.000Z'),
      googleAccessToken: 'v1:secret-access',
    })
    const res = await PUT(
      putReq({ venueId: 'v1', source: 'GOOGLE', url: '', isEnabled: true }),
    )
    expect(res.status).toBe(200)
    const update = prisma.feedbackConnector.upsert.mock.calls[0][0].update as Record<string, unknown>
    expect(update).toMatchObject({ config: 'DBNULL', isEnabled: true })

    prisma.feedbackConnector.findUnique.mockResolvedValue(null)
    prisma.feedbackConnector.upsert.mockClear()
    const rejected = await PUT(
      putReq({ venueId: 'v1', source: 'GOOGLE', url: '', isEnabled: true }),
    )
    expect(rejected.status).toBe(400)
    expect((await rejected.json()).error).toContain('SOURCE URL IS REQUIRED')
    expect(prisma.feedbackConnector.upsert).not.toHaveBeenCalled()
  })
})

describe('GET /api/admin/feedback/connectors — Google API view (#617)', () => {
  it('exposes non-secret Google connection + budget fields and never tokens', async () => {
    const today = '2026-12-21'
    const month = '2026-12'
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-21T12:00:00.000Z'))
    process.env.GOOGLE_REVIEWS_DAILY_REQUEST_LIMIT = '80'
    process.env.GOOGLE_REVIEWS_MONTHLY_REQUEST_LIMIT = '900'
    try {
      prisma.feedbackConnector.findMany.mockResolvedValue([
        {
          ...CONNECTOR_ROW,
          id: 'cg',
          source: 'GOOGLE',
          config: null,
          googleApiEnabled: true,
          googleConnectedAt: new Date('2026-12-01T00:00:00.000Z'),
          googleAccessToken: 'v1:secret-access-envelope',
          googleRefreshToken: 'v1:secret-refresh-envelope',
          googleAccountId: '101',
          googleLocationId: '456',
          googleLocationName: 'Akarana Eatery',
          googleSyncFromDate: new Date('2026-12-05T00:00:00.000Z'),
          googleRequestDayKey: today,
          googleRequestDayCount: 4,
          googleRequestMonthKey: month,
          googleRequestMonthCount: 30,
        },
      ])
      const res = await GET(getReq('venueId=v1'))
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body.connectors[1]).toMatchObject({
        id: 'cg',
        source: 'GOOGLE',
        url: '',
        google: {
          apiEnabled: true,
          connected: true,
          accountId: '101',
          locationId: '456',
          locationName: 'Akarana Eatery',
          syncFromDate: '2026-12-05',
          status: 'CONNECTED',
          requestDayKey: today,
          requestDayCount: 4,
          requestMonthKey: month,
          requestMonthCount: 30,
          dailyRequestLimit: 80,
          monthlyRequestLimit: 900,
        },
      })
      expect(body.connectors[0].google).toBeNull()
      const text = JSON.stringify(body)
      expect(text).not.toContain('secret-access')
      expect(text).not.toContain('secret-refresh')
    } finally {
      delete process.env.GOOGLE_REVIEWS_DAILY_REQUEST_LIMIT
      delete process.env.GOOGLE_REVIEWS_MONTHLY_REQUEST_LIMIT
      vi.useRealTimers()
    }
  })
})
