import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { prisma, getServerSession, guardAccess, canAccess, issuePremade } = vi.hoisted(() => ({
  prisma: {
    reviewRequest: { findFirst: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    reviewRequestOptOut: { upsert: vi.fn() },
    giftCard: { findFirst: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canAccess: vi.fn(),
  issuePremade: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess, canAccess }))
vi.mock('@/lib/gift-cards', () => ({ issuePremade }))

import { DELETE, GET, PATCH } from './route'

const ADMIN = {
  user: { id: 'u1', name: 'Admin User', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
}
const MANAGER = {
  user: { id: 'm1', name: 'Manager User', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
}

const params = { params: { id: 'r1' } }

function req(method: string, body?: unknown) {
  return new NextRequest('http://localhost/api/admin/feedback/review-requests/r1', {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
}

function makeRow(overrides: Record<string, unknown> = {}) {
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
    recipientPhone: '021 555 1234',
    recipientKey: 'email:jane@example.com',
    subject: 'Thank you for visiting Harbour',
    body: 'Hi Jane Doe, see https://g.page/r/harbour',
    channel: 'EMAIL',
    status: 'REQUESTED',
    suppressionKey: 'email:jane@example.com',
    cooldownUntil: new Date('2026-12-31T00:00:00.000Z'),
    sentAt: null,
    openedAt: null,
    reviewedAt: null,
    declinedAt: null,
    voucherGiftCardId: null,
    voucherClaimedAt: null,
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
    createdBy: null,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  canAccess.mockResolvedValue(true)
  issuePremade.mockResolvedValue({ id: 'gc-new', number: '20260009', amount: 50, status: 'ISSUED' })
  prisma.reviewRequest.findFirst.mockResolvedValue(makeRow())
  prisma.reviewRequest.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
    makeRow(data),
  )
  prisma.reviewRequest.updateMany.mockResolvedValue({ count: 1 })
  prisma.reviewRequestOptOut.upsert.mockResolvedValue({ id: 'o1' })
  prisma.giftCard.findFirst.mockResolvedValue({
    id: 'gc1',
    number: '20260001',
    amount: 50,
    status: 'SENT',
    customerName: 'Jane Doe',
  })
})

describe('GET /api/admin/feedback/review-requests/[id]', () => {
  it('requires view, returns 404/403 correctly and exposes permissions', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(req('GET'), params)).status).toBe(401)

    getServerSession.mockResolvedValue(ADMIN)
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(req('GET'), params)).status).toBe(403)
    expect(guardAccess).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), 'feedback.requests.view')

    guardAccess.mockResolvedValue(null)
    prisma.reviewRequest.findFirst.mockResolvedValue(null)
    expect((await GET(req('GET'), params)).status).toBe(404)

    prisma.reviewRequest.findFirst.mockResolvedValue(makeRow({ venueId: 'v2' }))
    getServerSession.mockResolvedValue(MANAGER)
    expect((await GET(req('GET'), params)).status).toBe(403)

    getServerSession.mockResolvedValue(ADMIN)
    prisma.reviewRequest.findFirst.mockResolvedValue(makeRow())
    const res = await GET(req('GET'), params)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.request).toMatchObject({ id: 'r1', status: 'REQUESTED' })
    expect(body.permissions).toEqual({
      canManage: true,
      canViewGiftCards: true,
      canIssueGiftCards: true,
    })
  })
})

describe('PATCH /api/admin/feedback/review-requests/[id]', () => {
  it('requires manage, a recognised change and venue scope', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await PATCH(req('PATCH', { status: 'SENT' }), params)).status).toBe(401)

    getServerSession.mockResolvedValue(ADMIN)
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await PATCH(req('PATCH', { status: 'SENT' }), params)).status).toBe(403)
    expect(guardAccess).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), 'feedback.requests.manage')

    guardAccess.mockResolvedValue(null)
    expect((await PATCH(req('PATCH', {}), params)).status).toBe(400)
    expect((await PATCH(req('PATCH', { status: 'NOPE' }), params)).status).toBe(400)
    expect((await PATCH(req('PATCH', { status: 'SENT', note: 12 }), params)).status).toBe(400)

    prisma.reviewRequest.findFirst.mockResolvedValue(makeRow({ venueId: 'v2' }))
    getServerSession.mockResolvedValue(MANAGER)
    expect((await PATCH(req('PATCH', { status: 'SENT' }), params)).status).toBe(403)
    expect(prisma.reviewRequest.update).not.toHaveBeenCalled()
  })

  it('refuses invalid status transitions with 409 and treats a same-status patch as a no-op', async () => {
    prisma.reviewRequest.findFirst.mockResolvedValue(makeRow({ status: 'REVIEWED' }))
    const invalid = await PATCH(req('PATCH', { status: 'DECLINED' }), params)
    expect(invalid.status).toBe(409)
    expect((await invalid.json()).error).toContain('CANNOT MOVE REVIEW REQUEST FROM REVIEWED TO DECLINED')
    expect(prisma.reviewRequest.update).not.toHaveBeenCalled()

    prisma.reviewRequest.findFirst.mockResolvedValue(makeRow({ status: 'REQUESTED' }))
    const noop = await PATCH(req('PATCH', { status: 'REQUESTED' }), params)
    expect(noop.status).toBe(200)
    expect(prisma.reviewRequest.update).not.toHaveBeenCalled()
  })

  it('advances statuses, stamps timestamps and appends history without touching any voucher', async () => {
    const res = await PATCH(req('PATCH', { status: 'SENT', note: 'Handed over' }), params)
    expect(res.status).toBe(200)
    const data = prisma.reviewRequest.update.mock.calls[0][0].data
    expect(data).toMatchObject({ status: 'SENT', sentAt: expect.any(Date) })
    expect(data.history).toEqual([
      expect.objectContaining({ type: 'STATUS', from: 'REQUESTED', to: 'SENT' }),
      expect.objectContaining({ type: 'NOTE', note: 'Handed over' }),
    ])
    expect(prisma.giftCard.update).not.toHaveBeenCalled()
    expect(prisma.giftCard.updateMany).not.toHaveBeenCalled()
    expect(issuePremade).not.toHaveBeenCalled()
  })

  it('auto-creates venue-scoped opt-outs for BOTH email and phone keys when a customer DECLINES', async () => {
    const res = await PATCH(req('PATCH', { status: 'DECLINED' }), params)
    expect(res.status).toBe(200)
    expect(prisma.reviewRequestOptOut.upsert).toHaveBeenCalledTimes(2)
    expect(prisma.reviewRequestOptOut.upsert).toHaveBeenNthCalledWith(1, {
      where: { venueId_recipientKey: { venueId: 'v1', recipientKey: 'email:jane@example.com' } },
      create: {
        venueId: 'v1',
        recipientKey: 'email:jane@example.com',
        customerId: 'c1',
        reason: 'CUSTOMER DECLINED REVIEW REQUEST',
        createdById: 'u1',
        deletedAt: null,
      },
      update: {
        deletedAt: null,
        reason: 'CUSTOMER DECLINED REVIEW REQUEST',
        customerId: 'c1',
        createdById: 'u1',
      },
    })
    expect(prisma.reviewRequestOptOut.upsert).toHaveBeenNthCalledWith(2, {
      where: { venueId_recipientKey: { venueId: 'v1', recipientKey: 'phone:0215551234' } },
      create: {
        venueId: 'v1',
        recipientKey: 'phone:0215551234',
        customerId: 'c1',
        reason: 'CUSTOMER DECLINED REVIEW REQUEST',
        createdById: 'u1',
        deletedAt: null,
      },
      update: {
        deletedAt: null,
        reason: 'CUSTOMER DECLINED REVIEW REQUEST',
        customerId: 'c1',
        createdById: 'u1',
      },
    })
    const data = prisma.reviewRequest.update.mock.calls[0][0].data
    expect(data).toMatchObject({ status: 'DECLINED', declinedAt: expect.any(Date) })
    expect(data.history).toEqual([
      expect.objectContaining({ type: 'STATUS', from: 'REQUESTED', to: 'DECLINED' }),
      expect.objectContaining({ type: 'OPT_OUT', note: 'CUSTOMER DECLINED - OPT-OUT RECORDED' }),
    ])
    // Declining never issues, voids or edits a gift card.
    expect(prisma.giftCard.update).not.toHaveBeenCalled()
    expect(prisma.giftCard.updateMany).not.toHaveBeenCalled()
    expect(issuePremade).not.toHaveBeenCalled()
  })

  it('links an existing ISSUED/SENT voucher later read-only when none is linked yet', async () => {
    const res = await PATCH(
      req('PATCH', { voucher: { mode: 'EXISTING', giftCardId: 'gc1' } }),
      params,
    )
    expect(res.status).toBe(200)
    expect(prisma.giftCard.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'gc1', venueId: 'v1', deletedAt: null } }),
    )
    expect(prisma.giftCard.update).not.toHaveBeenCalled()
    expect(prisma.giftCard.updateMany).not.toHaveBeenCalled()
    expect(prisma.reviewRequest.update).not.toHaveBeenCalled()
    expect(prisma.reviewRequest.updateMany).toHaveBeenCalledTimes(1)
    const linkCall = prisma.reviewRequest.updateMany.mock.calls[0][0]
    expect(linkCall.where).toMatchObject({
      id: 'r1',
      venueId: 'v1',
      deletedAt: null,
      voucherGiftCardId: null,
      voucherClaimedAt: null,
    })
    expect(linkCall.data.voucherGiftCardId).toBe('gc1')
    expect(linkCall.data.history).toEqual([
      expect.objectContaining({ type: 'VOUCHER_LINKED', voucherGiftCardId: 'gc1' }),
    ])
    expect((await res.json()).request.voucher).toMatchObject({ id: 'gc1', number: '20260001' })
  })

  it('refuses a later voucher link when one is already linked or claimed (no double issue)', async () => {
    prisma.reviewRequest.findFirst.mockResolvedValue(makeRow({ voucherGiftCardId: 'gc1' }))
    const res = await PATCH(
      req('PATCH', { voucher: { mode: 'ISSUE_NEW', amount: 50, confirmIssue: true } }),
      params,
    )
    expect(res.status).toBe(409)
    expect(issuePremade).not.toHaveBeenCalled()
    expect(prisma.reviewRequest.update).not.toHaveBeenCalled()
    expect(prisma.reviewRequest.updateMany).not.toHaveBeenCalled()

    const res2 = await PATCH(
      req('PATCH', { voucher: { mode: 'EXISTING', giftCardId: 'gc2' } }),
      params,
    )
    expect(res2.status).toBe(409)

    prisma.reviewRequest.findFirst.mockResolvedValue(makeRow({ voucherClaimedAt: new Date() }))
    const claimed = await PATCH(
      req('PATCH', { voucher: { mode: 'ISSUE_NEW', amount: 50, confirmIssue: true } }),
      params,
    )
    expect(claimed.status).toBe(409)
    expect(issuePremade).not.toHaveBeenCalled()
  })

  it('requires explicit confirmation + gift-card permission to issue a new voucher later', async () => {
    const unconfirmed = await PATCH(
      req('PATCH', { voucher: { mode: 'ISSUE_NEW', amount: 50 } }),
      params,
    )
    expect(unconfirmed.status).toBe(400)
    expect(issuePremade).not.toHaveBeenCalled()

    guardAccess.mockImplementation(async (_s: unknown, _r: unknown, key: string) =>
      key === 'performance.giftcards.issue'
        ? NextResponse.json({ error: 'Forbidden' }, { status: 403 })
        : null,
    )
    const denied = await PATCH(
      req('PATCH', { voucher: { mode: 'ISSUE_NEW', amount: 50, confirmIssue: true } }),
      params,
    )
    expect(denied.status).toBe(403)
    expect(issuePremade).not.toHaveBeenCalled()

    guardAccess.mockResolvedValue(null)
    const ok = await PATCH(
      req('PATCH', {
        voucher: { mode: 'ISSUE_NEW', amount: 50, confirmIssue: true, message: 'Thanks' },
      }),
      params,
    )
    expect(ok.status).toBe(200)
    expect(issuePremade).toHaveBeenCalledTimes(1)
    expect(issuePremade).toHaveBeenCalledWith('v1', {
      amount: 50,
      customerName: 'Jane Doe',
      customerEmail: 'jane@example.com',
      message: 'Thanks',
    })
    expect(prisma.reviewRequest.update).not.toHaveBeenCalled()
    expect(prisma.reviewRequest.updateMany).toHaveBeenCalledTimes(2)
    const claimCall = prisma.reviewRequest.updateMany.mock.calls[0][0]
    expect(claimCall.where).toMatchObject({
      id: 'r1',
      venueId: 'v1',
      deletedAt: null,
      voucherGiftCardId: null,
      voucherClaimedAt: null,
    })
    expect(claimCall.data.voucherClaimedAt).toBeInstanceOf(Date)
    const linkCall = prisma.reviewRequest.updateMany.mock.calls[1][0]
    expect(linkCall.where).toMatchObject({
      id: 'r1',
      venueId: 'v1',
      deletedAt: null,
      voucherGiftCardId: null,
      voucherClaimedAt: claimCall.data.voucherClaimedAt,
    })
    expect(linkCall.data).toMatchObject({
      voucherGiftCardId: 'gc-new',
      voucherClaimedAt: null,
    })
    expect(linkCall.data.history).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: 'VOUCHER_ISSUED' })]),
    )
  })

  it('does not call issuePremade when the atomic claim is lost to a concurrent PATCH', async () => {
    prisma.reviewRequest.updateMany.mockResolvedValueOnce({ count: 0 })
    const res = await PATCH(
      req('PATCH', { voucher: { mode: 'ISSUE_NEW', amount: 50, confirmIssue: true } }),
      params,
    )
    expect(res.status).toBe(409)
    expect(issuePremade).not.toHaveBeenCalled()
    expect(prisma.reviewRequest.updateMany).toHaveBeenCalledTimes(1)
    expect(prisma.reviewRequest.update).not.toHaveBeenCalled()
  })

  it('releases the claim and returns the error when explicit issuance fails', async () => {
    issuePremade.mockRejectedValue(new Error('Amount is required'))
    prisma.reviewRequest.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 })
    const res = await PATCH(
      req('PATCH', { voucher: { mode: 'ISSUE_NEW', amount: 50, confirmIssue: true } }),
      params,
    )
    expect(res.status).toBe(400)
    const claimCall = prisma.reviewRequest.updateMany.mock.calls[0][0]
    const releaseCall = prisma.reviewRequest.updateMany.mock.calls[1][0]
    expect(releaseCall.where).toEqual({ id: 'r1', voucherClaimedAt: claimCall.data.voucherClaimedAt })
    expect(releaseCall.data).toEqual({ voucherClaimedAt: null })
    expect(prisma.reviewRequest.update).not.toHaveBeenCalled()
  })

  it('returns 409 if the conditional link loses a race after issuing', async () => {
    prisma.reviewRequest.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 })
    const res = await PATCH(
      req('PATCH', { voucher: { mode: 'ISSUE_NEW', amount: 50, confirmIssue: true } }),
      params,
    )
    expect(res.status).toBe(409)
    expect(issuePremade).toHaveBeenCalledTimes(1)
    expect(prisma.reviewRequest.updateMany).toHaveBeenCalledTimes(2)
    expect(prisma.reviewRequest.update).not.toHaveBeenCalled()
  })
})

describe('DELETE /api/admin/feedback/review-requests/[id]', () => {
  it('requires manage, venue scope and soft-deletes with history', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await DELETE(req('DELETE'), params)).status).toBe(401)

    getServerSession.mockResolvedValue(ADMIN)
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await DELETE(req('DELETE'), params)).status).toBe(403)

    guardAccess.mockResolvedValue(null)
    prisma.reviewRequest.findFirst.mockResolvedValue(null)
    expect((await DELETE(req('DELETE'), params)).status).toBe(404)

    prisma.reviewRequest.findFirst.mockResolvedValue(makeRow({ venueId: 'v2' }))
    getServerSession.mockResolvedValue(MANAGER)
    expect((await DELETE(req('DELETE'), params)).status).toBe(403)

    getServerSession.mockResolvedValue(ADMIN)
    prisma.reviewRequest.findFirst.mockResolvedValue(makeRow())
    const res = await DELETE(req('DELETE'), params)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, id: 'r1' })
    const data = prisma.reviewRequest.update.mock.calls[0][0].data
    expect(data.deletedAt).toBeInstanceOf(Date)
    expect(data.history[0]).toMatchObject({ type: 'DELETED', by: 'u1' })
  })
})
