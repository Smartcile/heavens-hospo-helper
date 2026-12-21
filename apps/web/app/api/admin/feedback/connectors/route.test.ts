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
vi.mock('@/lib/permissions', () => ({ guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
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
})
