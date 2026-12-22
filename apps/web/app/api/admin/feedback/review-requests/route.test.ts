import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { prisma, getServerSession, guardAccess, canAccess, issuePremade } = vi.hoisted(() => ({
  prisma: {
    reviewRequest: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    reviewRequestTemplate: { findFirst: vi.fn() },
    reviewRequestOptOut: { findMany: vi.fn(), upsert: vi.fn() },
    giftCard: { findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    venue: { findFirst: vi.fn() },
    customer: { findFirst: vi.fn() },
    event: { findFirst: vi.fn() },
    booking: { findFirst: vi.fn() },
    feedbackItem: { findFirst: vi.fn() },
    wooOrder: { findFirst: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canAccess: vi.fn(),
  issuePremade: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess, canAccess }))
vi.mock('@/lib/gift-cards', () => ({ issuePremade }))
vi.mock('@/lib/feedback.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/feedback.server')>()
  return {
    ...actual,
    resolveFeedbackReadVenueIds: vi.fn((session: { user: { role: string; venueId: string; availableVenueIds?: string[] } }, req: NextRequest) => {
      if (session.user.role === 'MANAGER') return { venueIds: [session.user.venueId], venueId: session.user.venueId }
      const requested = req.nextUrl?.searchParams?.get('venueId') ?? ''
      const accessible = session.user.availableVenueIds ?? [session.user.venueId]
      if (requested === 'all') return { venueIds: accessible, venueId: null }
      if (requested) {
        if (!accessible.includes(requested)) return { error: 'FORBIDDEN' }
        return { venueIds: [requested], venueId: requested }
      }
      return { venueIds: accessible, venueId: null }
    }),
  }
})

import { GET, POST } from './route'

const ADMIN = {
  user: { id: 'u1', name: 'Admin User', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}
const MANAGER = {
  user: { id: 'm1', name: 'Manager User', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
}

const VENUE = {
  id: 'v1',
  name: 'Harbour',
  googleReviewUrl: 'https://g.page/r/harbour',
  reviewRequestCooldownDays: 30,
}

const CUSTOMER = { id: 'c1', name: 'Jane Doe', email: 'jane@example.com', phone: '021 555 1234' }

function makeRequestRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'r1',
    venueId: 'v1',
    customerId: 'c1',
    eventId: null,
    bookingId: null,
    feedbackItemId: null,
    templateId: null,
    templateName: 'NEUTRAL DEFAULT',
    recipientName: 'Jane Doe',
    recipientEmail: 'jane@example.com',
    recipientKey: 'email:jane@example.com',
    subject: 'Thank you for visiting Harbour',
    body: 'Hi Jane Doe, thanks. https://g.page/r/harbour',
    channel: 'EMAIL',
    status: 'REQUESTED',
    suppressionKey: 'email:jane@example.com',
    cooldownUntil: new Date(Date.now() + 30 * 86_400_000),
    sentAt: null,
    openedAt: null,
    reviewedAt: null,
    declinedAt: null,
    voucherGiftCardId: null,
    remindersSent: 0,
    createdById: 'u1',
    idempotencyKey: null,
    history: [],
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
    updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    deletedAt: null,
    customer: null,
    event: null,
    booking: null,
    feedbackItem: null,
    voucherGiftCard: null,
    createdBy: { id: 'u1', firstName: 'Admin', lastName: 'User' },
    ...overrides,
  }
}

function getReq(qs = '') {
  return new NextRequest(`http://localhost/api/admin/feedback/review-requests${qs ? `?${qs}` : ''}`)
}

function postReq(body: unknown, cookie?: string) {
  return new NextRequest('http://localhost/api/admin/feedback/review-requests', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  })
}

const BASE_POST = {
  venueId: 'v1',
  channel: 'EMAIL',
  customerId: 'c1',
  visitDate: '2026-12-05',
  subject: 'Thank you for visiting {{venue_name}}',
  body: 'Hi {{customer_name}}, thank you for visiting {{venue_name}} on {{visit_date}}: {{review_url}}',
  idempotencyKey: 'req-key-1',
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  canAccess.mockResolvedValue(true)
  issuePremade.mockResolvedValue({ id: 'gc-new', number: '20260009', amount: 50, status: 'ISSUED' })
  prisma.reviewRequest.findMany.mockResolvedValue([])
  prisma.reviewRequest.findFirst.mockResolvedValue(null)
  prisma.reviewRequest.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
    makeRequestRow({ ...data, id: 'r1' }),
  )
  prisma.reviewRequest.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
    makeRequestRow({ ...data }),
  )
  prisma.reviewRequestTemplate.findFirst.mockResolvedValue(null)
  prisma.reviewRequestOptOut.findMany.mockResolvedValue([])
  prisma.giftCard.findMany.mockResolvedValue([])
  prisma.giftCard.findFirst.mockResolvedValue(null)
  prisma.venue.findFirst.mockResolvedValue(VENUE)
  prisma.customer.findFirst.mockResolvedValue(CUSTOMER)
  prisma.event.findFirst.mockResolvedValue(null)
  prisma.booking.findFirst.mockResolvedValue(null)
  prisma.feedbackItem.findFirst.mockResolvedValue(null)
  prisma.wooOrder.findFirst.mockResolvedValue(null)
})

describe('GET /api/admin/feedback/review-requests', () => {
  it('requires a session and the requests.view grant', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(getReq())).status).toBe(401)

    getServerSession.mockResolvedValue(ADMIN)
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(getReq())).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'feedback.requests.view')
  })

  it('locks a MANAGER to their venue and returns history, report and venue settings', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.reviewRequest.findMany.mockResolvedValue([
      makeRequestRow({ status: 'SENT', sentAt: new Date('2026-12-02T00:00:00.000Z') }),
      makeRequestRow({ id: 'r2', status: 'REVIEWED', reviewedAt: new Date('2026-12-03T00:00:00.000Z') }),
    ])
    const res = await GET(getReq())
    expect(res.status).toBe(200)
    const where = prisma.reviewRequest.findMany.mock.calls[0][0].where
    expect(where).toEqual({ venueId: { in: ['v1'] }, deletedAt: null })
    const body = await res.json()
    expect(body.venueId).toBe('v1')
    expect(body.requests).toHaveLength(2)
    expect(body.requests[1]).toMatchObject({ id: 'r2', status: 'REVIEWED', remindersSent: 0 })
    expect(body.report.total).toBe(2)
    expect(body.report.sent).toBe(2)
    expect(body.report.reviewed).toBe(1)
    expect(body.report.reviewRate).toBe(0.5)
    expect(body.venue).toEqual({
      id: 'v1',
      name: 'Harbour',
      googleReviewUrl: 'https://g.page/r/harbour',
      cooldownDays: 30,
    })
    expect(body.permissions).toEqual({
      canManage: true,
      canViewGiftCards: true,
      canIssueGiftCards: true,
    })
  })

  it('lets an ADMIN aggregate venues and only includes voucher options with the gift-card view grant', async () => {
    prisma.reviewRequest.findMany.mockResolvedValue([])
    canAccess.mockImplementation(async (_s: unknown, _r: unknown, key: string) => key === 'feedback.requests.manage')
    prisma.giftCard.findMany.mockResolvedValue([
      { id: 'gc1', number: '20260001', amount: 25, status: 'ISSUED', customerName: null },
    ])

    const res = await GET(getReq('venueId=all&include=vouchers'))
    expect(res.status).toBe(200)
    expect(prisma.reviewRequest.findMany.mock.calls[0][0].where.venueId).toEqual({ in: ['v1', 'v2'] })
    expect(prisma.giftCard.findMany).not.toHaveBeenCalled()
    const body = await res.json()
    expect(body.venue).toBeNull()
    expect(body.vouchers).toEqual([])
    expect(body.permissions).toMatchObject({ canManage: true, canViewGiftCards: false, canIssueGiftCards: false })

    canAccess.mockResolvedValue(true)
    const withVouchers = await GET(getReq('venueId=v1&include=vouchers'))
    expect(prisma.giftCard.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          venueId: { in: ['v1'] },
          status: { in: ['ISSUED', 'SENT'] },
          deletedAt: null,
        }),
      }),
    )
    expect((await withVouchers.json()).vouchers).toHaveLength(1)
  })

  it('filters by status/channel/link and validates the filters', async () => {
    await GET(getReq('venueId=v1&status=sent&channel=print&customerId=c1&eventId=e1&feedbackItemId=f1'))
    const where = prisma.reviewRequest.findMany.mock.calls[0][0].where
    expect(where).toMatchObject({
      status: 'SENT',
      channel: 'PRINT',
      customerId: 'c1',
      eventId: 'e1',
      feedbackItemId: 'f1',
    })
    expect((await GET(getReq('status=NOPE'))).status).toBe(400)
    expect((await GET(getReq('channel=SMS'))).status).toBe(400)
  })
})

describe('POST /api/admin/feedback/review-requests — validation + compliance', () => {
  it('requires session, manage grant, valid body, channel and venue', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await POST(postReq(BASE_POST))).status).toBe(401)

    getServerSession.mockResolvedValue(ADMIN)
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await POST(postReq(BASE_POST))).status).toBe(403)
    expect(guardAccess).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), 'feedback.requests.manage')

    guardAccess.mockResolvedValue(null)
    const badJson = new NextRequest('http://localhost/api/admin/feedback/review-requests', {
      method: 'POST',
      body: 'not-json',
    })
    expect((await POST(badJson)).status).toBe(400)

    expect((await POST(postReq({ ...BASE_POST, channel: 'SMS' }))).status).toBe(422)
    expect((await POST(postReq({ ...BASE_POST, channel: 'CARRIER_PIGEON' }))).status).toBe(422)
    expect(
      (await POST(postReq({ ...BASE_POST, venueId: 'v3' }))).status,
    ).toBe(403)
    const required = await POST(postReq({ ...BASE_POST, venueId: undefined }, 'admin-active-venue=all'))
    expect(required.status).toBe(400)
    expect((await required.json()).code).toBe('VENUE_REQUIRED')
    expect(prisma.reviewRequest.create).not.toHaveBeenCalled()
  })

  it('hard-blocks (422) rating-gating copy, unknown merge fields and a missing review URL', async () => {
    const gating = await POST(
      postReq({ ...BASE_POST, body: 'Please leave us a 5 star review' }),
    )
    expect(gating.status).toBe(422)
    expect((await gating.json()).error).toContain('BLOCKED')

    const merge = await POST(postReq({ ...BASE_POST, body: 'Hi {{nope}}' }))
    expect(merge.status).toBe(422)
    expect((await merge.json()).error).toContain('UNKNOWN MERGE FIELD')

    prisma.venue.findFirst.mockResolvedValue({ ...VENUE, googleReviewUrl: null })
    const noUrl = await POST(postReq(BASE_POST))
    expect(noUrl.status).toBe(422)
    expect((await noUrl.json()).error).toContain('GOOGLE REVIEW URL')
    expect(prisma.reviewRequest.create).not.toHaveBeenCalled()
  })

  it('requires an email for EMAIL, a contact key, and validates the recipient email', async () => {
    prisma.customer.findFirst.mockResolvedValue({ id: 'c1', name: 'Jane', email: null, phone: null })
    const noContact = await POST(postReq(BASE_POST))
    expect(noContact.status).toBe(422)

    prisma.customer.findFirst.mockResolvedValue({ id: 'c1', name: 'Jane', email: null, phone: '021 555 1234' })
    const noEmail = await POST(postReq(BASE_POST))
    expect(noEmail.status).toBe(422)
    expect((await noEmail.json()).error).toContain('RECIPIENT EMAIL IS REQUIRED')

    const badEmail = await POST(postReq({ ...BASE_POST, recipientEmail: 'not-an-email' }))
    expect(badEmail.status).toBe(422)
    expect((await badEmail.json()).error).toContain('NOT A VALID EMAIL')
    expect(prisma.reviewRequest.create).not.toHaveBeenCalled()
  })
})

describe('POST /api/admin/feedback/review-requests — creation + voucher compliance', () => {
  it('creates a REQUESTED record with rendered snapshots, cooldown and NONE voucher by default (no silent auto-issue)', async () => {
    const res = await POST(postReq(BASE_POST))
    expect(res.status).toBe(201)
    expect(issuePremade).not.toHaveBeenCalled()
    expect(prisma.giftCard.findFirst).not.toHaveBeenCalled()
    expect(prisma.giftCard.update).not.toHaveBeenCalled()
    expect(prisma.giftCard.updateMany).not.toHaveBeenCalled()

    const data = prisma.reviewRequest.create.mock.calls[0][0].data
    expect(data).toMatchObject({
      venueId: 'v1',
      customerId: 'c1',
      recipientName: 'Jane Doe',
      recipientEmail: 'jane@example.com',
      recipientKey: 'email:jane@example.com',
      suppressionKey: 'email:jane@example.com',
      channel: 'EMAIL',
      status: 'REQUESTED',
      remindersSent: 0,
      templateName: 'NEUTRAL DEFAULT',
      createdById: 'u1',
      idempotencyKey: 'req-key-1',
      subject: 'Thank you for visiting Harbour',
      body: 'Hi Jane Doe, thank you for visiting Harbour on 2026-12-05: https://g.page/r/harbour',
    })
    expect(data.cooldownUntil).toBeInstanceOf(Date)
    const days = (data.cooldownUntil.getTime() - Date.now()) / 86_400_000
    expect(days).toBeGreaterThan(29.9)
    expect(days).toBeLessThan(30.1)
    expect(data.history).toEqual([
      expect.objectContaining({ type: 'CREATED', by: 'u1', note: expect.stringContaining('EMAIL') }),
    ])
    const body = await res.json()
    expect(body.request).toMatchObject({
      id: 'r1',
      status: 'REQUESTED',
      renderedSubject: 'Thank you for visiting Harbour',
      voucher: null,
    })
  })

  it('uses the venue cooldown setting and template copy when provided', async () => {
    prisma.venue.findFirst.mockResolvedValue({ ...VENUE, reviewRequestCooldownDays: 7 })
    prisma.reviewRequestTemplate.findFirst.mockResolvedValue({
      id: 't1',
      name: 'PRINT TEMPLATE',
      channel: 'PRINT',
      subject: null,
      body: 'Thanks {{customer_name}} - {{review_url}}',
    })
    const res = await POST(
      postReq({ ...BASE_POST, channel: 'PRINT', templateId: 't1', subject: undefined, body: undefined }),
    )
    expect(res.status).toBe(201)
    const data = prisma.reviewRequest.create.mock.calls[0][0].data
    expect(data.subject).toBeNull()
    expect(data.body).toBe('Thanks Jane Doe - https://g.page/r/harbour')
    expect(data.templateId).toBe('t1')
    expect(data.templateName).toBe('PRINT TEMPLATE')
    const days = (data.cooldownUntil.getTime() - Date.now()) / 86_400_000
    expect(days).toBeGreaterThan(6.9)
    expect(days).toBeLessThan(7.1)

    // Template channel mismatch is refused
    prisma.reviewRequestTemplate.findFirst.mockResolvedValue({
      id: 't2',
      name: 'EMAIL',
      channel: 'EMAIL',
      subject: 'Hi',
      body: 'Body {{review_url}}',
    })
    const mismatch = await POST(postReq({ ...BASE_POST, channel: 'PRINT', templateId: 't2' }))
    expect(mismatch.status).toBe(422)
  })

  it('ignores a 1-star linked feedback rating (review gating banned) and creates the request', async () => {
    prisma.feedbackItem.findFirst.mockResolvedValue({
      id: 'f1',
      authorLabel: 'Jane Doe',
      authorEmail: 'jane@example.com',
      authorPhone: null,
      serviceDate: new Date('2026-12-04T00:00:00.000Z'),
      receivedAt: new Date('2026-12-05T00:00:00.000Z'),
      customerId: 'c1',
      rating: 1,
    })
    const res = await POST(
      postReq({
        venueId: 'v1',
        channel: 'PRINT',
        feedbackItemId: 'f1',
        subject: undefined,
        body: 'Hi {{customer_name}}, hear about your visit: {{review_url}}',
        visitDate: undefined,
      }),
    )
    expect(res.status).toBe(201)
    expect(prisma.feedbackItem.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        // Rating is not even selected - eligibility never reads sentiment.
        select: expect.not.objectContaining({ rating: true }),
      }),
    )
    const data = prisma.reviewRequest.create.mock.calls[0][0].data
    expect(data.feedbackItemId).toBe('f1')
    expect(data.body).toContain('Hi Jane Doe')
  })

  it('links an existing same-venue ISSUED/SENT voucher read-only and never writes the card', async () => {
    prisma.giftCard.findFirst.mockResolvedValue({
      id: 'gc1',
      number: '20260001',
      amount: 50,
      status: 'SENT',
      customerName: 'Jane Doe',
    })
    const res = await POST(
      postReq({ ...BASE_POST, voucher: { mode: 'EXISTING', giftCardId: 'gc1' } }),
    )
    expect(res.status).toBe(201)
    expect(prisma.giftCard.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'gc1', venueId: 'v1', deletedAt: null } }),
    )
    expect(prisma.giftCard.update).not.toHaveBeenCalled()
    expect(prisma.giftCard.updateMany).not.toHaveBeenCalled()
    expect(issuePremade).not.toHaveBeenCalled()
    const update = prisma.reviewRequest.update.mock.calls[0][0].data
    expect(update.voucherGiftCardId).toBe('gc1')
    expect(update.history).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'VOUCHER_LINKED', voucherGiftCardId: 'gc1' }),
      ]),
    )
    const body = await res.json()
    expect(body.request.voucher).toMatchObject({ id: 'gc1', number: '20260001', status: 'SENT' })
  })

  it('rejects an existing voucher without the gift-card view grant or with a bad status', async () => {
    guardAccess.mockImplementation(async (_s: unknown, _r: unknown, key: string) =>
      key === 'performance.giftcards.view'
        ? NextResponse.json({ error: 'Forbidden' }, { status: 403 })
        : null,
    )
    const denied = await POST(
      postReq({ ...BASE_POST, voucher: { mode: 'EXISTING', giftCardId: 'gc1' } }),
    )
    expect(denied.status).toBe(403)
    expect(prisma.reviewRequest.create).not.toHaveBeenCalled()

    guardAccess.mockResolvedValue(null)
    prisma.giftCard.findFirst.mockResolvedValue({
      id: 'gc-draft',
      number: '20260002',
      amount: 50,
      status: 'DRAFT',
      customerName: null,
    })
    const draft = await POST(
      postReq({ ...BASE_POST, voucher: { mode: 'EXISTING', giftCardId: 'gc-draft' } }),
    )
    expect(draft.status).toBe(409)
    expect(prisma.reviewRequest.create).not.toHaveBeenCalled()
  })

  it('issues a new voucher only with the explicit confirm flag, gift-card issue grant and an unlinked request', async () => {
    const unconfirmed = await POST(
      postReq({ ...BASE_POST, voucher: { mode: 'ISSUE_NEW', amount: 50 } }),
    )
    expect(unconfirmed.status).toBe(400)
    expect(issuePremade).not.toHaveBeenCalled()
    expect(prisma.reviewRequest.create).not.toHaveBeenCalled()

    guardAccess.mockImplementation(async (_s: unknown, _r: unknown, key: string) =>
      key === 'performance.giftcards.issue'
        ? NextResponse.json({ error: 'Forbidden' }, { status: 403 })
        : null,
    )
    const denied = await POST(
      postReq({ ...BASE_POST, voucher: { mode: 'ISSUE_NEW', amount: 50, confirmIssue: true } }),
    )
    expect(denied.status).toBe(403)
    expect(issuePremade).not.toHaveBeenCalled()
    expect(prisma.reviewRequest.create).not.toHaveBeenCalled()

    guardAccess.mockResolvedValue(null)
    const res = await POST(
      postReq({
        ...BASE_POST,
        voucher: {
          mode: 'ISSUE_NEW',
          amount: 50,
          message: 'Thanks for visiting',
          confirmIssue: true,
        },
      }),
    )
    expect(res.status).toBe(201)
    expect(issuePremade).toHaveBeenCalledTimes(1)
    expect(issuePremade).toHaveBeenCalledWith('v1', {
      amount: 50,
      customerName: 'Jane Doe',
      customerEmail: 'jane@example.com',
      message: 'Thanks for visiting',
    })
    const update = prisma.reviewRequest.update.mock.calls[0][0].data
    expect(update.voucherGiftCardId).toBe('gc-new')
    expect(update.history).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'VOUCHER_ISSUED', voucherGiftCardId: 'gc-new' }),
      ]),
    )
    expect((await res.json()).request.voucher).toMatchObject({ id: 'gc-new', number: '20260009' })
  })

  it('soft-deletes the placeholder request when explicit voucher issuance fails', async () => {
    issuePremade.mockRejectedValue(new Error('Amount is required'))
    const res = await POST(
      postReq({ ...BASE_POST, voucher: { mode: 'ISSUE_NEW', amount: 50, confirmIssue: true } }),
    )
    expect(res.status).toBe(400)
    const update = prisma.reviewRequest.update.mock.calls[0][0].data
    expect(update.deletedAt).toBeInstanceOf(Date)
    expect(update.idempotencyKey).toBeNull()
    expect(update.history).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: 'VOUCHER_FAILED' })]),
    )
  })
})

describe('POST /api/admin/feedback/review-requests — suppression + idempotency', () => {
  it('blocks an opted-out recipient with 409 OPT_OUT', async () => {
    prisma.reviewRequestOptOut.findMany.mockResolvedValue([{ id: 'o1' }])
    const res = await POST(postReq(BASE_POST))
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({
      code: 'OPT_OUT',
      error: expect.stringContaining('OPTED OUT'),
    })
    expect(prisma.reviewRequest.create).not.toHaveBeenCalled()
  })

  it('blocks a second request within the cooldown window with 409 COOLDOWN', async () => {
    const until = new Date(Date.now() + 10 * 86_400_000)
    prisma.reviewRequest.findMany.mockResolvedValue([
      { status: 'SENT', createdAt: new Date(), cooldownUntil: until, deletedAt: null },
    ])
    const res = await POST(postReq(BASE_POST))
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.code).toBe('COOLDOWN')
    expect(body.cooldownUntil).toBe(until.toISOString())
    expect(prisma.reviewRequest.create).not.toHaveBeenCalled()
  })

  it('returns the existing request for a repeated idempotency key without issuing a second voucher', async () => {
    prisma.reviewRequest.findFirst.mockResolvedValue(makeRequestRow({ idempotencyKey: 'req-key-1' }))
    const res = await POST(
      postReq({
        ...BASE_POST,
        voucher: { mode: 'ISSUE_NEW', amount: 50, confirmIssue: true },
      }),
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ idempotent: true, request: { id: 'r1' } })
    expect(prisma.reviewRequest.create).not.toHaveBeenCalled()
    expect(issuePremade).not.toHaveBeenCalled()
  })
})
