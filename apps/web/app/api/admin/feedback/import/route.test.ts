import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { prisma, getServerSession, guardAccess, requireScopedVenueId, getManagerVenueId, getAccessibleVenueIds } =
  vi.hoisted(() => ({
    prisma: {
      feedbackItem: { findMany: vi.fn(), create: vi.fn() },
      $transaction: vi.fn(),
    },
    getServerSession: vi.fn(),
    guardAccess: vi.fn(),
    requireScopedVenueId: vi.fn(),
    getManagerVenueId: vi.fn(),
    getAccessibleVenueIds: vi.fn(),
  }))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; },
  requireScopedVenueId,
  getManagerVenueId,
  getAccessibleVenueIds,
  resolveScopedVenueId: vi.fn(),
}))

import { buildFeedbackIdempotencyKey } from '@/lib/feedback'
import { GET, POST } from './route'

const ADMIN = {
  user: { id: 'u1', name: 'Admin User', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
}

const getReq = (qs = '') =>
  ({
    url: `http://localhost/api/admin/feedback/import${qs ? `?${qs}` : ''}`,
    nextUrl: new URL(`http://localhost/api/admin/feedback/import${qs ? `?${qs}` : ''}`),
  }) as unknown as NextRequest

const postReq = (body: unknown) =>
  ({
    json: async () => body,
    nextUrl: new URL('http://localhost/api/admin/feedback/import'),
  }) as unknown as NextRequest

const values = (overrides: Record<string, unknown> = {}) => ({
  source: 'GOOGLE',
  preset: 'GOOGLE',
  externalId: null,
  authorLabel: 'Jane',
  authorEmail: null,
  authorPhone: null,
  rating: 5,
  ratingScale: 5,
  subscores: null,
  receivedAt: '2026-12-01',
  serviceDate: null,
  sourceUrl: null,
  body: 'Lovely meal',
  raw: { Reviewer: 'Jane' },
  ...overrides,
})

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  requireScopedVenueId.mockReturnValue({ venueId: 'v1' })
  getManagerVenueId.mockReturnValue(null)
  getAccessibleVenueIds.mockReturnValue(['v1'])
  prisma.feedbackItem.findMany.mockResolvedValue([])
  prisma.feedbackItem.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: 'f-new',
    ...data,
  }))
  prisma.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma))
})

describe('GET /api/admin/feedback/import', () => {
  it('requires a session, import grant and strict venue scope', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(getReq())).status).toBe(401)

    getServerSession.mockResolvedValue(ADMIN)
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(getReq())).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'feedback.inbox.import')

    guardAccess.mockResolvedValue(null)
    requireScopedVenueId.mockReturnValue({ error: 'VENUE_REQUIRED' })
    const missing = await GET(getReq())
    expect(missing.status).toBe(400)
    expect((await missing.json()).code).toBe('VENUE_REQUIRED')

    requireScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await GET(getReq('venueId=v2'))).status).toBe(403)
  })

  it('returns existing keys and the Google/TripAdvisor/ResDiary presets', async () => {
    prisma.feedbackItem.findMany.mockResolvedValue([
      { id: 'f1', idempotencyKey: 'GOOGLE:ext:g-1' },
      { id: 'f2', idempotencyKey: 'RESDIARY:h:abcd' },
    ])
    const res = await GET(getReq('venueId=v1'))
    expect(res.status).toBe(200)
    expect(prisma.feedbackItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'v1' } }),
    )
    const body = await res.json()
    expect(body.venueId).toBe('v1')
    expect(body.items).toEqual([
      { id: 'f1', idempotencyKey: 'GOOGLE:ext:g-1' },
      { id: 'f2', idempotencyKey: 'RESDIARY:h:abcd' },
    ])
    expect(body.existing).toEqual([
      { id: 'feedback:f1', name: 'GOOGLE:ext:g-1' },
      { id: 'feedback:f2', name: 'RESDIARY:h:abcd' },
    ])
    expect(body.presets.map((preset: { key: string }) => preset.key)).toEqual([
      'GOOGLE',
      'TRIPADVISOR',
      'RESDIARY',
      'GENERIC',
    ])
  })
})

describe('POST /api/admin/feedback/import', () => {
  it('requires a session, import grant, payload shape and venue scope', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await POST(postReq({ rows: [] }))).status).toBe(401)

    getServerSession.mockResolvedValue(ADMIN)
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await POST(postReq({ rows: [] }))).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'feedback.inbox.import')

    guardAccess.mockResolvedValue(null)
    expect((await POST({ json: async () => null } as unknown as NextRequest)).status).toBe(400)
    expect((await POST(postReq({ venueId: 'v1', rows: [] }))).status).toBe(400)
    const tooMany = await POST(
      postReq({ venueId: 'v1', rows: Array.from({ length: 501 }, () => ({ action: 'CREATE', values: values() })) }),
    )
    expect(tooMany.status).toBe(400)
    expect((await tooMany.json()).error).toContain('MAX 500')

    requireScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await POST(postReq({ venueId: 'v2', rows: [{ action: 'CREATE', values: values() }] }))).status).toBe(403)
    requireScopedVenueId.mockReturnValue({ error: 'VENUE_REQUIRED' })
    const missingVenue = await POST(postReq({ rows: [{ action: 'CREATE', values: values() }] }))
    expect(missingVenue.status).toBe(400)
    expect((await missingVenue.json()).code).toBe('VENUE_REQUIRED')
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('creates rows, warns on bad values, flags risk and skips non-CREATE/invalid rows', async () => {
    const res = await POST(
      postReq({
        venueId: 'v1',
        rows: [
          {
            action: 'CREATE',
            values: values({ body: 'I got food poisoning after dinner', raw: { Reviewer: 'Jane', Score: '5' } }),
          },
          {
            action: 'CREATE',
            values: values({
              authorLabel: 'Bob',
              body: 'Cold food',
              rating: 9,
              ratingScale: 5,
            }),
          },
          { action: 'SKIP', values: values() },
          { action: 'UPDATE', values: values() },
          { action: 'CREATE', values: values({ receivedAt: '' }) },
          { action: 'CREATE', values: values({ receivedAt: 'sometime last week' }) },
          { action: 'CREATE', values: values({ body: '   ' }) },
          { action: 'CREATE', values: values({ authorLabel: 'Nothing', body: '', rating: null }) },
          {
            action: 'CREATE',
            values: values({
              authorLabel: 'Sue',
              body: 'Nice view',
              authorEmail: 'not-an-email',
              sourceUrl: 'javascript:alert(1)',
            }),
          },
          { action: 'CREATE', values: values({ body: 'I got food poisoning after dinner', raw: { Reviewer: 'Jane', Score: '5' } }) },
        ],
      }),
    )

    expect(res.status).toBe(201)
    const summary = await res.json()
    expect(summary.created).toBe(4)
    expect(summary.skipped).toBe(6)
    expect(summary.updated).toBe(0)
    expect(summary.revived).toBe(0)
    expect(prisma.feedbackItem.create).toHaveBeenCalledTimes(4)

    const first = prisma.feedbackItem.create.mock.calls[0][0].data
    expect(first).toMatchObject({
      venueId: 'v1',
      source: 'GOOGLE',
      authorLabel: 'Jane',
      rating: 5,
      ratingScale: 5,
      body: 'I got food poisoning after dinner',
      status: 'NEW',
      riskFlag: true,
    })
    expect(first.idempotencyKey).toMatch(/^GOOGLE:h:[0-9a-f]{16}$/)
    expect(first.receivedAt).toEqual(new Date('2026-12-01T00:00:00.000Z'))
    expect(first.riskReason).toContain('CUSTOMER ALLEGATION')
    expect(first.payload).toEqual({ Reviewer: 'Jane', Score: '5' })
    expect(first.history).toEqual([
      expect.objectContaining({
        type: 'IMPORTED',
        by: 'u1',
        note: expect.stringContaining('CSV'),
      }),
    ])

    const second = prisma.feedbackItem.create.mock.calls[1][0].data
    expect(second.rating).toBeNull()
    expect(second.ratingScale).toBe(5)

    const ratingOnly = prisma.feedbackItem.create.mock.calls[2][0].data
    expect(ratingOnly).toMatchObject({
      authorLabel: 'Jane',
      rating: 5,
      ratingScale: 5,
      body: '',
      riskFlag: false,
      riskReason: null,
    })

    const fourth = prisma.feedbackItem.create.mock.calls[3][0].data
    expect(fourth.authorEmail).toBeNull()
    expect(fourth.sourceUrl).toBeNull()

    expect(summary.warnings.some((w: string) => w.includes('OUTSIDE 1-5'))).toBe(true)
    expect(summary.warnings.some((w: string) => w.includes('AUTHOR EMAIL IS NOT VALID'))).toBe(true)
    expect(summary.warnings.some((w: string) => w.includes('SOURCE URL MUST START'))).toBe(true)
    expect(summary.warnings.some((w: string) => w.includes('REVIEW DATE IS MISSING'))).toBe(true)
    expect(summary.warnings.some((w: string) => w.includes('NOT RECOGNISED'))).toBe(true)
    expect(summary.warnings.some((w: string) => w.includes('REVIEW TEXT OR RATING IS REQUIRED'))).toBe(true)
    expect(summary.warnings.some((w: string) => w.includes('IMPORTS ONLY CREATE'))).toBe(true)
    expect(summary.warnings.some((w: string) => w.includes('ALREADY IMPORTED'))).toBe(true)
  })

  it('creates a rating-only row with an external id and skips it on re-import', async () => {
    const stored: { id: string; idempotencyKey: string }[] = []
    prisma.feedbackItem.findMany.mockImplementation(async () => stored.map((row) => ({ ...row })))
    prisma.feedbackItem.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      const created = { id: `f${stored.length + 1}`, idempotencyKey: String(data.idempotencyKey) }
      stored.push(created)
      return { ...data, ...created }
    })

    const payload = {
      venueId: 'v1',
      rows: [
        {
          action: 'CREATE',
          values: values({
            authorLabel: 'Star Only',
            body: '',
            rating: 4,
            ratingScale: 5,
            externalId: 'g-star',
            raw: { Reviewer: 'Star Only', Score: '4' },
          }),
        },
      ],
    }

    const first = await POST(postReq(payload))
    expect(first.status).toBe(201)
    expect(await first.json()).toMatchObject({ created: 1, skipped: 0 })
    const created = prisma.feedbackItem.create.mock.calls[0][0].data
    expect(created).toMatchObject({
      authorLabel: 'Star Only',
      body: '',
      rating: 4,
      ratingScale: 5,
      externalId: 'g-star',
      idempotencyKey: 'GOOGLE:ext:g-star',
      riskFlag: false,
      riskReason: null,
      payload: { Reviewer: 'Star Only', Score: '4' },
    })

    const second = await POST(postReq(payload))
    expect(second.status).toBe(201)
    const summary = await second.json()
    expect(summary).toMatchObject({ created: 0, skipped: 1 })
    expect(summary.warnings.some((w: string) => w.includes('ALREADY IMPORTED'))).toBe(true)
    expect(prisma.feedbackItem.create).toHaveBeenCalledTimes(1)
  })

  it('is idempotent: re-posting the same rows creates nothing the second time', async () => {
    const stored: { id: string; idempotencyKey: string }[] = []
    prisma.feedbackItem.findMany.mockImplementation(async () => stored.map((row) => ({ ...row })))
    prisma.feedbackItem.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      const created = { id: `f${stored.length + 1}`, idempotencyKey: String(data.idempotencyKey) }
      stored.push(created)
      return { ...data, ...created }
    })

    const payload = {
      venueId: 'v1',
      rows: [
        { action: 'CREATE', values: values({ externalId: 'g-1', body: 'Lovely meal' }) },
        { action: 'CREATE', values: values({ externalId: null, body: 'Great view' }) },
      ],
    }

    const first = await POST(postReq(payload))
    expect(first.status).toBe(201)
    expect((await first.json()).created).toBe(2)
    expect(stored.map((row) => row.idempotencyKey)).toEqual([
      'GOOGLE:ext:g-1',
      expect.stringMatching(/^GOOGLE:h:[0-9a-f]{16}$/),
    ])

    const second = await POST(postReq(payload))
    expect(second.status).toBe(201)
    const secondSummary = await second.json()
    expect(secondSummary.created).toBe(0)
    expect(secondSummary.skipped).toBe(2)
    expect(secondSummary.warnings.filter((w: string) => w.includes('ALREADY IMPORTED'))).toHaveLength(2)
    expect(prisma.feedbackItem.create).toHaveBeenCalledTimes(2)
  })

  it('skips re-imported rows whose existing key belongs to a soft-deleted item', async () => {
    prisma.feedbackItem.findMany.mockResolvedValue([
      { id: 'f-deleted', idempotencyKey: 'GOOGLE:ext:g-1', deletedAt: new Date('2026-12-02T00:00:00.000Z') },
    ])
    const res = await POST(
      postReq({
        venueId: 'v1',
        rows: [{ action: 'CREATE', values: values({ externalId: 'g-1', body: 'Lovely meal' }) }],
      }),
    )
    expect(res.status).toBe(201)
    const summary = await res.json()
    expect(summary).toMatchObject({ created: 0, skipped: 1, revived: 0 })
    expect(summary.warnings.some((w: string) => w.includes('ALREADY IMPORTED'))).toBe(true)
    expect(prisma.feedbackItem.create).not.toHaveBeenCalled()
  })

  it('normalises noisy row fields to the same key as a clean payload', async () => {
    await POST(
      postReq({
        venueId: 'v1',
        rows: [
          {
            action: 'CREATE',
            values: values({
              externalId: null,
              authorLabel: '  Jane\tDoe ',
              authorEmail: ' JANE@EXAMPLE.COM ',
              body: ' Lovely   meal ',
              sourceUrl: 'https://Example.com/review/1',
            }),
          },
        ],
      }),
    )
    const key = prisma.feedbackItem.create.mock.calls[0][0].data.idempotencyKey
    expect(key).toBe(
      buildFeedbackIdempotencyKey({
        source: 'GOOGLE',
        externalId: null,
        authorLabel: 'Jane Doe',
        authorEmail: 'jane@example.com',
        rating: 5,
        ratingScale: 5,
        receivedAt: '2026-12-01',
        body: 'Lovely meal',
        sourceUrl: 'https://example.com/review/1',
      }),
    )
  })

  it('writes sanitised subscores on create and keeps them out of the idempotency key', async () => {
    const stored: { id: string; idempotencyKey: string }[] = []
    prisma.feedbackItem.findMany.mockImplementation(async () => stored.map((row) => ({ ...row })))
    prisma.feedbackItem.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      const created = { id: `f${stored.length + 1}`, idempotencyKey: String(data.idempotencyKey) }
      stored.push(created)
      return { ...data, ...created }
    })

    const row = (subscores: Record<string, unknown>) => ({
      action: 'CREATE',
      values: values({
        source: 'RESDIARY',
        preset: 'RESDIARY',
        rating: 4.8,
        subscores,
      }),
    })

    const first = await POST(
      postReq({
        venueId: 'v1',
        rows: [
          row({
            'Food And Drink': 5,
            Atmosphere: 5,
            Service: 5,
            'Value For Money': 4,
            Bad: 'nope',
            Negative: -1,
            TooBig: 101,
          }),
        ],
      }),
    )
    expect(first.status).toBe(201)
    expect((await first.json()).created).toBe(1)
    expect(prisma.feedbackItem.create.mock.calls[0][0].data).toMatchObject({
      source: 'RESDIARY',
      rating: 4.8,
      ratingScale: 5,
      subscores: { 'Food And Drink': 5, Atmosphere: 5, Service: 5, 'Value For Money': 4 },
    })

    // Different subscores, same stable fields -> same key, skipped on re-import.
    const second = await POST(postReq({ venueId: 'v1', rows: [row({ Atmosphere: 1 })] }))
    const summary = await second.json()
    expect(summary.created).toBe(0)
    expect(summary.skipped).toBe(1)
    expect(summary.warnings.some((w: string) => w.includes('ALREADY IMPORTED'))).toBe(true)
    expect(prisma.feedbackItem.create).toHaveBeenCalledTimes(1)
  })

  it('omits subscores when no entry is usable', async () => {
    const res = await POST(
      postReq({
        venueId: 'v1',
        rows: [
          {
            action: 'CREATE',
            values: values({ subscores: { Bad: 'nope', Negative: -1, TooBig: 101 } }),
          },
        ],
      }),
    )
    expect(res.status).toBe(201)
    expect((await res.json()).created).toBe(1)
    const created = prisma.feedbackItem.create.mock.calls[0][0].data
    expect(created.subscores).toBeUndefined()
    expect('subscores' in created).toBe(false)
  })

  it('rolls the import back and returns 500 if the transaction fails', async () => {
    prisma.$transaction.mockRejectedValue(new Error('db down'))
    const res = await POST(postReq({ venueId: 'v1', rows: [{ action: 'CREATE', values: values() }] }))
    expect(res.status).toBe(500)
    expect((await res.json()).error).toContain('IMPORT FAILED')
  })
})
