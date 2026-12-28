import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  prisma,
  getServerSession,
  guardAccess,
  canAccess,
  requireScopedVenueId,
  getManagerVenueId,
  getAccessibleVenueIds,
} = vi.hoisted(() => ({
  prisma: {
    feedbackItem: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() },
    customer: { findMany: vi.fn() },
    booking: { findMany: vi.fn() },
    event: { findMany: vi.fn() },
    wooOrder: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canAccess: vi.fn(),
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
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess, canAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; },
  requireScopedVenueId,
  getManagerVenueId,
  getAccessibleVenueIds,
  resolveScopedVenueId: vi.fn(),
}))

import { GET, POST } from './route'
import { staffHasPermission } from '@/lib/permissions'

const ADMIN = {
  user: { id: 'u1', name: 'Admin User', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}
const MANAGER = {
  user: { id: 'm1', name: 'Manager', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
}

const getReq = (qs = '') =>
  ({
    url: `http://localhost/api/admin/feedback${qs ? `?${qs}` : ''}`,
    nextUrl: new URL(`http://localhost/api/admin/feedback${qs ? `?${qs}` : ''}`),
  }) as unknown as NextRequest

const postReq = (body: unknown) =>
  ({
    json: async () => body,
    nextUrl: new URL('http://localhost/api/admin/feedback'),
  }) as unknown as NextRequest

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'f1',
    venueId: 'v1',
    source: 'GOOGLE',
    externalId: null,
    idempotencyKey: 'GOOGLE:h:abc',
    authorLabel: 'Jane',
    authorEmail: 'jane@example.com',
    authorPhone: null,
    rating: 5,
    ratingScale: 5,
    subscores: null,
    body: 'Great view',
    receivedAt: new Date('2026-12-01T00:00:00.000Z'),
    serviceDate: null,
    sourceUrl: null,
    payload: null,
    status: 'NEW',
    riskFlag: false,
    riskReason: null,
    assigneeId: null,
    dueAt: null,
    history: [],
    customerId: null,
    bookingId: null,
    eventId: null,
    wooOrderId: null,
    linkMethod: null,
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
    updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    deletedAt: null,
    assignee: null,
    customer: null,
    booking: null,
    event: null,
    wooOrder: null,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(staffHasPermission).mockResolvedValue(true)
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  canAccess.mockResolvedValue(true)
  requireScopedVenueId.mockReturnValue({ venueId: 'v1' })
  getManagerVenueId.mockReturnValue(null)
  getAccessibleVenueIds.mockReturnValue(['v1', 'v2'])
  prisma.feedbackItem.findMany.mockResolvedValue([])
  prisma.feedbackItem.findFirst.mockResolvedValue(null)
  prisma.feedbackItem.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
    row({ ...data, id: 'f-new' }),
  )
  prisma.staff.findMany.mockResolvedValue([])
  prisma.customer.findMany.mockResolvedValue([])
  prisma.booking.findMany.mockResolvedValue([])
  prisma.event.findMany.mockResolvedValue([])
  prisma.wooOrder.findMany.mockResolvedValue([])
})

describe('GET /api/admin/feedback', () => {
  it('requires a session and the view grant', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(getReq())).status).toBe(401)

    getServerSession.mockResolvedValue(ADMIN)
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const denied = await GET(getReq())
    expect(denied.status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'feedback.inbox.view')
  })

  it('locks a MANAGER to their active venue even when another venue is requested', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    getManagerVenueId.mockReturnValue('v1')
    getAccessibleVenueIds.mockReturnValue(['v1'])
    prisma.feedbackItem.findMany.mockResolvedValue([row()])

    const res = await GET(getReq('venueId=v2&source=GOOGLE'))
    expect(res.status).toBe(200)
    expect(prisma.feedbackItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ venueId: { in: ['v1'] }, source: 'GOOGLE' }) }),
    )
    const body = await res.json()
    expect(body.venueId).toBe('v1')
    expect(body.venueIds).toEqual(['v1'])
    expect(body.items).toHaveLength(1)
  })

  it('refuses a venue filter where the caller lacks feedback.inbox.view', async () => {
    vi.mocked(staffHasPermission).mockImplementation(async (_staffId, venueId) => venueId === 'v1')
    const res = await GET(getReq('venueId=v2'))
    expect(res.status).toBe(403)
    expect(prisma.feedbackItem.findMany).not.toHaveBeenCalled()
  })

  it('refuses an inaccessible venue filter for an ADMIN', async () => {
    getAccessibleVenueIds.mockReturnValue(['v1'])
    const res = await GET(getReq('venueId=v9'))
    expect(res.status).toBe(403)
    expect(prisma.feedbackItem.findMany).not.toHaveBeenCalled()
  })

  it('aggregates every accessible venue for an explicit all filter', async () => {
    await GET(getReq('venueId=all'))
    expect(prisma.feedbackItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ venueId: { in: ['v1', 'v2'] } }) }),
    )
    const res = await GET(getReq('venueId=all'))
    const body = await res.json()
    expect(body.venueId).toBeNull()
    expect(body.venueIds).toEqual(['v1', 'v2'])
  })

  it('validates filter values before querying', async () => {
    expect((await GET(getReq('source=NOPE'))).status).toBe(400)
    expect((await GET(getReq('status=NOPE'))).status).toBe(400)
    expect((await GET(getReq('theme=NOPE'))).status).toBe(400)
    expect((await GET(getReq('rating=0'))).status).toBe(400)
    expect((await GET(getReq('rating=1.5'))).status).toBe(400)
    expect((await GET(getReq('ratingScale=0'))).status).toBe(400)
    expect((await GET(getReq('ratingScale=1.5'))).status).toBe(400)
    expect((await GET(getReq('ratingScale=101'))).status).toBe(400)
    expect((await GET(getReq('from=not-a-date'))).status).toBe(400)
    expect((await GET(getReq('to=not-a-date'))).status).toBe(400)
    expect((await GET(getReq('risk=maybe'))).status).toBe(400)
    expect((await GET(getReq('linked=maybe'))).status).toBe(400)
    expect(prisma.feedbackItem.findMany).not.toHaveBeenCalled()
  })

  it('describes RISK/CLEAR in the risk filter error copy', async () => {
    const res = await GET(getReq('risk=maybe'))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('RISK FILTER MUST BE RISK/CLEAR OR 1/0')
  })

  it('filters ratings by value and scale together', async () => {
    prisma.feedbackItem.findMany.mockResolvedValue([row({ rating: 8, ratingScale: 10 })])
    const res = await GET(getReq('venueId=v1&rating=8&ratingScale=10'))
    expect(res.status).toBe(200)
    const where = prisma.feedbackItem.findMany.mock.calls[0][0].where
    expect(where).toMatchObject({ rating: 8, ratingScale: 10 })
    const body = await res.json()
    expect(body.filters).toMatchObject({ rating: 8, ratingScale: 10 })
    expect(body.items[0]).toMatchObject({ rating: 8, ratingScale: 10 })
  })

  it('excludes soft-deleted items by default and includes them on request', async () => {
    await GET(getReq('venueId=v1'))
    expect(prisma.feedbackItem.findMany.mock.calls[0][0].where).toMatchObject({ deletedAt: null })

    prisma.feedbackItem.findMany.mockResolvedValue([
      row({ id: 'f-deleted', deletedAt: new Date('2026-12-02T00:00:00.000Z'), payload: { subject: 'Hidden' } }),
    ])
    const res = await GET(getReq('venueId=v1&includeDeleted=1'))
    expect(res.status).toBe(200)
    const where = prisma.feedbackItem.findMany.mock.calls[1][0].where
    expect(where.deletedAt).toBeUndefined()
    const body = await res.json()
    expect(body.filters.includeDeleted).toBe(true)
    expect(body.items[0].deletedAt).toBe('2026-12-02T00:00:00.000Z')
    expect(body.items[0]).not.toHaveProperty('payload')
  })

  it('omits raw payload data from inbox list items', async () => {
    prisma.feedbackItem.findMany.mockResolvedValue([row({ payload: { subject: 'Email subject', raw: 'row' } })])
    const res = await GET(getReq('venueId=v1'))
    const body = await res.json()
    expect(body.items[0]).not.toHaveProperty('payload')
  })

  it('applies SQL filters plus post-query theme/search filters and returns counts + permissions', async () => {
    prisma.feedbackItem.findMany.mockResolvedValue([
      row({ id: 'f1', body: 'Great view', authorLabel: 'Jane' }),
      row({ id: 'f2', body: 'Cold chips', authorLabel: 'Bob' }),
    ])
    canAccess.mockImplementation(async (_session: unknown, _req: unknown, key: string) =>
      key !== 'feedback.inbox.respond',
    )

    const res = await GET(
      getReq(
        'venueId=v1&source=GOOGLE&status=NEW&rating=5&from=2026-12-01&to=2026-12-31&risk=risk&linked=linked&theme=VIEW_LOCATION&search=jane',
      ),
    )
    expect(res.status).toBe(200)
    const where = prisma.feedbackItem.findMany.mock.calls[0][0].where
    expect(where).toMatchObject({
      venueId: { in: ['v1'] },
      deletedAt: null,
      source: 'GOOGLE',
      status: 'NEW',
      rating: 5,
      riskFlag: true,
      OR: [
        { customerId: { not: null } },
        { bookingId: { not: null } },
        { eventId: { not: null } },
        { wooOrderId: { not: null } },
      ],
    })
    expect(where.receivedAt.gte).toBeInstanceOf(Date)
    expect(where.receivedAt.lte).toBeInstanceOf(Date)

    const body = await res.json()
    expect(body.items.map((item: { id: string }) => item.id)).toEqual(['f1'])
    expect(body.total).toBe(1)
    expect(body.counts.total).toBe(1)
    expect(body.counts.new).toBe(1)
    expect(body.permissions).toEqual({
      canTriage: true,
      canImport: true,
      canRespond: false,
      canViewRequests: true,
      canManageRequests: true,
    })
    expect(body.filters).toMatchObject({
      source: 'GOOGLE',
      status: 'NEW',
      rating: 5,
      theme: 'VIEW_LOCATION',
      risk: true,
      linked: 'LINKED',
      search: 'jane',
    })
  })

  it('handles risk=clear and linked=unlinked filters', async () => {
    await GET(getReq('venueId=v1&risk=clear&linked=unlinked'))
    const where = prisma.feedbackItem.findMany.mock.calls[0][0].where
    expect(where).toMatchObject({
      riskFlag: false,
      customerId: null,
      bookingId: null,
      eventId: null,
      wooOrderId: null,
    })
  })

  it('marks truncated results and includes relation labels', async () => {
    prisma.feedbackItem.findMany.mockResolvedValue([
      row({
        id: 'f1',
        customerId: 'c1',
        customer: { id: 'c1', name: 'Jane Smith', email: 'jane@example.com' },
        assignee: { id: 's1', firstName: 'Ana', lastName: 'Lee' },
      }),
    ])
    const res = await GET(getReq('venueId=v1'))
    const body = await res.json()
    expect(body.truncated).toBe(false)
    expect(body.items[0].links.customer).toEqual({ id: 'c1', label: 'Jane Smith' })
    expect(body.items[0].assigneeName).toBe('Ana Lee')
  })
})

describe('POST /api/admin/feedback', () => {
  const validBody = {
    venueId: 'v1',
    source: 'MANUAL',
    authorLabel: 'Jane',
    authorEmail: 'jane@example.com',
    rating: '5',
    ratingScale: 5,
    receivedAt: '2026-12-01',
    serviceDate: '2026-11-30',
    sourceUrl: 'https://example.com/review/1',
    body: 'I got food poisoning after dinner',
  }

  it('requires a session and the triage grant', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await POST(postReq(validBody))).status).toBe(401)

    getServerSession.mockResolvedValue(ADMIN)
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const denied = await POST(postReq(validBody))
    expect(denied.status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'feedback.inbox.triage')
  })

  it('rejects malformed payloads and invalid input', async () => {
    expect((await POST({ json: async () => null } as unknown as NextRequest)).status).toBe(400)
    expect((await POST(postReq({ ...validBody, body: '' }))).status).toBe(400)
    expect((await POST(postReq({ ...validBody, receivedAt: '' }))).status).toBe(400)
    expect((await POST(postReq({ ...validBody, source: 'CSV' }))).status).toBe(400)
    expect((await POST(postReq({ ...validBody, source: 'NOPE' }))).status).toBe(400)
    expect((await POST(postReq({ ...validBody, ratingScale: null }))).status).toBe(400)
    expect((await POST(postReq({ ...validBody, rating: 'bad' }))).status).toBe(400)
    expect((await POST(postReq({ ...validBody, sourceUrl: 'javascript:alert(1)' }))).status).toBe(400)
    expect((await POST(postReq({ ...validBody, authorEmail: 'not-an-email' }))).status).toBe(400)
    expect((await POST(postReq({ ...validBody, serviceDate: 'nope' }))).status).toBe(400)
  })

  it('enforces the strict venue scope for writes', async () => {
    requireScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await POST(postReq(validBody))).status).toBe(403)

    requireScopedVenueId.mockReturnValue({ error: 'VENUE_REQUIRED' })
    const res = await POST(postReq(validBody))
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe('VENUE_REQUIRED')
    expect(prisma.feedbackItem.create).not.toHaveBeenCalled()
  })

  it('returns 409 for a duplicate idempotency key', async () => {
    prisma.feedbackItem.findFirst.mockResolvedValue({ id: 'existing-1', deletedAt: null })
    const res = await POST(postReq(validBody))
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ error: 'THIS FEEDBACK ALREADY EXISTS', id: 'existing-1' })
    expect(prisma.feedbackItem.create).not.toHaveBeenCalled()
  })

  it('flags risk wording, stores dates and attributes the history entry', async () => {
    const res = await POST(postReq(validBody))
    expect(res.status).toBe(201)
    expect(requireScopedVenueId).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'v1')
    const data = prisma.feedbackItem.create.mock.calls[0][0].data
    expect(data).toMatchObject({
      venueId: 'v1',
      source: 'MANUAL',
      authorLabel: 'Jane',
      authorEmail: 'jane@example.com',
      rating: 5,
      ratingScale: 5,
      body: 'I got food poisoning after dinner',
      status: 'NEW',
      riskFlag: true,
    })
    expect(data.idempotencyKey).toMatch(/^MANUAL:h:[0-9a-f]{16}$/)
    expect(data.receivedAt).toEqual(new Date('2026-12-01T00:00:00.000Z'))
    expect(data.serviceDate).toEqual(new Date('2026-11-30T00:00:00.000Z'))
    expect(data.riskReason).toContain('CUSTOMER ALLEGATION')
    expect(data.riskReason).toContain('NOT CONFIRMED')
    expect(data.history).toEqual([
      expect.objectContaining({
        type: 'CREATED',
        by: 'u1',
        byName: 'Admin User',
        note: 'CAPTURED MANUALLY',
      }),
    ])
    const body = await res.json()
    expect(body.item.id).toBe('f-new')
    expect(body.item.riskFlag).toBe(true)
    expect(body.item.receivedDay).toBe('2026-12-01')
  })

  it('keeps a manual risk flag as an unconfirmed allegation and allows email capture', async () => {
    await POST(
      postReq({
        ...validBody,
        source: 'EMAIL',
        rating: null,
        ratingScale: null,
        body: 'Not happy at all',
        riskFlag: true,
        payload: { subject: 'Feedback', messageId: '<abc@example.com>' },
      }),
    )
    const data = prisma.feedbackItem.create.mock.calls[0][0].data
    expect(data.source).toBe('EMAIL')
    expect(data.rating).toBeNull()
    expect(data.ratingScale).toBeNull()
    expect(data.riskFlag).toBe(true)
    expect(data.riskReason).toBe('CUSTOMER ALLEGATION - MANUALLY FLAGGED (NOT CONFIRMED)')
    expect(data.payload).toEqual({ subject: 'Feedback', messageId: '<abc@example.com>' })
    expect(data.history[0].note).toBe('CAPTURED FROM EMAIL')
  })

  it('scans the email subject for risk wording alongside the body', async () => {
    await POST(
      postReq({
        ...validBody,
        source: 'EMAIL',
        rating: null,
        ratingScale: null,
        body: 'Lovely meal and view',
        payload: { subject: 'I got food poisoning here', messageId: '<abc@example.com>' },
      }),
    )
    const data = prisma.feedbackItem.create.mock.calls[0][0].data
    expect(data.riskFlag).toBe(true)
    expect(data.riskReason).toContain('FOOD POISONING')
    expect(data.riskReason).toContain('CUSTOMER ALLEGATION')
  })

  it('turns a unique-constraint race into a 409', async () => {
    prisma.feedbackItem.create.mockRejectedValue({ code: 'P2002' })
    const res = await POST(postReq(validBody))
    expect(res.status).toBe(409)
  })
})
