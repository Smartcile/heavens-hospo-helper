import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { prisma, getServerSession, guardAccess, createTransport, sendMail } = vi.hoisted(() => ({
  prisma: {
    reviewRequest: { findFirst: vi.fn(), update: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  createTransport: vi.fn(),
  sendMail: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/gift-cards', () => ({ issuePremade: vi.fn() }))
vi.mock('nodemailer', () => ({ default: { createTransport } }))

import { POST } from './route'

const ADMIN = {
  user: { id: 'u1', name: 'Admin User', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
}
const MANAGER = {
  user: { id: 'm1', name: 'Manager User', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
}

const params = { params: { id: 'r1' } }

function req(body?: unknown) {
  return new NextRequest('http://localhost/api/admin/feedback/review-requests/r1/send', {
    method: 'POST',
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
    body: 'Hi Jane Doe, thank you for visiting Harbour: https://g.page/r/harbour',
    channel: 'EMAIL',
    status: 'REQUESTED',
    suppressionKey: 'email:jane@example.com',
    cooldownUntil: new Date('2026-12-31T00:00:00.000Z'),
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
    createdBy: null,
    ...overrides,
  }
}

const SMTP = {
  smtpHost: 'smtp.example.com',
  smtpPort: 587,
  smtpUser: 'user',
  smtpPass: 'secret',
  smtpFrom: 'hello@venue.nz',
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  sendMail.mockResolvedValue({})
  createTransport.mockReturnValue({ sendMail })
  prisma.reviewRequest.findFirst.mockResolvedValue(makeRow())
  prisma.reviewRequest.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
    makeRow(data),
  )
})

describe('POST /api/admin/feedback/review-requests/[id]/send', () => {
  it('requires session, manage grant, existing request and venue scope', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await POST(req(SMTP), params)).status).toBe(401)

    getServerSession.mockResolvedValue(ADMIN)
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await POST(req(SMTP), params)).status).toBe(403)
    expect(guardAccess).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), 'feedback.requests.manage')

    guardAccess.mockResolvedValue(null)
    prisma.reviewRequest.findFirst.mockResolvedValue(null)
    expect((await POST(req(SMTP), params)).status).toBe(404)

    prisma.reviewRequest.findFirst.mockResolvedValue(makeRow({ venueId: 'v2' }))
    getServerSession.mockResolvedValue(MANAGER)
    expect((await POST(req(SMTP), params)).status).toBe(403)
    expect(sendMail).not.toHaveBeenCalled()
  })

  it('re-checks compliance and hard-blocks tampered copy with 422', async () => {
    prisma.reviewRequest.findFirst.mockResolvedValue(
      makeRow({ body: 'Please leave us a 5 star review' }),
    )
    const res = await POST(req(SMTP), params)
    expect(res.status).toBe(422)
    expect(await res.json()).toMatchObject({ error: expect.stringContaining('BLOCKED') })
    expect(sendMail).not.toHaveBeenCalled()
    expect(prisma.reviewRequest.update).not.toHaveBeenCalled()
  })

  it('requires SMTP credentials (per request) and a recipient email for EMAIL', async () => {
    const noSmtp = await POST(req({}), params)
    expect(noSmtp.status).toBe(400)
    expect(sendMail).not.toHaveBeenCalled()

    prisma.reviewRequest.findFirst.mockResolvedValue(makeRow({ recipientEmail: null }))
    const noEmail = await POST(req(SMTP), params)
    expect(noEmail.status).toBe(422)
    expect(sendMail).not.toHaveBeenCalled()
  })

  it('sends EMAIL and only marks SENT + sentAt after success (creds never stored)', async () => {
    const res = await POST(req(SMTP), params)
    expect(res.status).toBe(200)
    expect(createTransport).toHaveBeenCalledWith({
      host: 'smtp.example.com',
      port: 587,
      secure: false,
      auth: { user: 'user', pass: 'secret' },
    })
    expect(sendMail).toHaveBeenCalledWith({
      from: 'hello@venue.nz',
      to: 'jane@example.com',
      subject: 'Thank you for visiting Harbour',
      text: 'Hi Jane Doe, thank you for visiting Harbour: https://g.page/r/harbour',
    })
    const data = prisma.reviewRequest.update.mock.calls[0][0].data
    expect(data).toMatchObject({ status: 'SENT', sentAt: expect.any(Date) })
    expect(data.history).toEqual([
      expect.objectContaining({ type: 'SENT', note: 'EMAIL SENT TO jane@example.com' }),
    ])
    expect(JSON.stringify(data)).not.toContain('secret')
    expect(JSON.stringify(data)).not.toContain('smtp.example.com')
    const body = await res.json()
    expect(body.request).toMatchObject({ status: 'SENT' })
  })

  it('keeps the original sentAt and labels history as a resend when EMAIL is re-sent', async () => {
    const originalSentAt = new Date('2026-12-02T00:00:00.000Z')
    prisma.reviewRequest.findFirst.mockResolvedValue(
      makeRow({
        status: 'SENT',
        sentAt: originalSentAt,
        history: [{ at: '2026-12-02T00:00:00.000Z', type: 'SENT', note: 'EMAIL SENT TO jane@example.com' }],
      }),
    )
    const res = await POST(req(SMTP), params)
    expect(res.status).toBe(200)
    expect(sendMail).toHaveBeenCalledTimes(1)
    const data = prisma.reviewRequest.update.mock.calls[0][0].data
    expect(data.status).toBe('SENT')
    expect(data.sentAt).toBeUndefined()
    expect(data.history[data.history.length - 1]).toMatchObject({
      type: 'SENT',
      note: 'EMAIL RESENT TO jane@example.com',
    })
    const body = await res.json()
    expect(body.request.sentAt).toBe(originalSentAt.toISOString())
  })

  it('records EMAIL_FAILED history and stays REQUESTED when sending fails', async () => {
    sendMail.mockRejectedValue(new Error('535 authentication failed'))
    const res = await POST(req(SMTP), params)
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ error: 'EMAIL SEND FAILED' })
    const data = prisma.reviewRequest.update.mock.calls[0][0].data
    expect(data.status).toBeUndefined()
    expect(data.sentAt).toBeUndefined()
    expect(data.history).toEqual([
      expect.objectContaining({
        type: 'EMAIL_FAILED',
        note: expect.stringContaining('535 authentication failed'),
      }),
    ])
  })

  it('does not send a DECLINED request', async () => {
    prisma.reviewRequest.findFirst.mockResolvedValue(makeRow({ status: 'DECLINED', declinedAt: new Date() }))
    const res = await POST(req(SMTP), params)
    expect(res.status).toBe(409)
    expect(sendMail).not.toHaveBeenCalled()
  })

  it('marks PRINT/LINK sent without nodemailer and treats an already-sent request as a no-op', async () => {
    prisma.reviewRequest.findFirst.mockResolvedValue(makeRow({ channel: 'PRINT' }))
    const print = await POST(req(), params)
    expect(print.status).toBe(200)
    expect(createTransport).not.toHaveBeenCalled()
    expect(prisma.reviewRequest.update.mock.calls[0][0].data).toMatchObject({
      status: 'SENT',
      sentAt: expect.any(Date),
    })
    expect(prisma.reviewRequest.update.mock.calls[0][0].data.history).toEqual([
      expect.objectContaining({ type: 'SENT', note: 'MARKED SENT - PRINT / COPY SHEET HANDED OVER' }),
    ])

    vi.clearAllMocks()
    getServerSession.mockResolvedValue(ADMIN)
    guardAccess.mockResolvedValue(null)
    prisma.reviewRequest.findFirst.mockResolvedValue(makeRow({ channel: 'LINK', status: 'SENT' }))
    const noop = await POST(req(), params)
    expect(noop.status).toBe(200)
    expect(prisma.reviewRequest.update).not.toHaveBeenCalled()

    prisma.reviewRequest.findFirst.mockResolvedValue(makeRow({ channel: 'LINK', status: 'DECLINED' }))
    expect((await POST(req(), params)).status).toBe(409)
  })
})
