import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma, issuePremade, createTransport, sendMail } = vi.hoisted(() => ({
  prisma: {
    giftCard: { findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    reviewRequest: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    reviewRequestOptOut: { findMany: vi.fn(), upsert: vi.fn() },
    venue: { findFirst: vi.fn() },
    booking: { findFirst: vi.fn() },
    event: { findFirst: vi.fn() },
    wooOrder: { findFirst: vi.fn() },
  },
  issuePremade: vi.fn(),
  createTransport: vi.fn(),
  sendMail: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/gift-cards', () => ({ issuePremade }))
vi.mock('nodemailer', () => ({ default: { createTransport } }))

import {
  evaluateBookingReviewEligibility,
  evaluateCustomerReviewEligibility,
  evaluateEventReviewEligibility,
  evaluateOrderReviewEligibility,
  loadReviewRequestVenueSettings,
  loadReviewRequestSuppression,
  loadVoucherForReviewRequest,
  loadVoucherOptionsForVenue,
  parseReviewRequestTemplateInput,
  reviewRequestHistoryEntry,
  sendReviewRequestEmail,
  serialiseReviewRequest,
  serialiseReviewRequestOptOut,
  serialiseReviewRequestTemplate,
  validateReviewRequestTemplateCopy,
  validateReviewRequestSmtp,
} from '@/lib/review-requests.server'
import { DEFAULT_REVIEW_REQUEST_BODY, DEFAULT_REVIEW_REQUEST_SUBJECT } from '@/lib/review-requests'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('parseReviewRequestTemplateInput', () => {
  it('requires name/channel/body, rejects SMS and cleans copy', () => {
    const ok = parseReviewRequestTemplateInput({
      name: '  thank you email ',
      channel: 'email',
      subject: ' Hi {{venue_name}} ',
      body: ' Hello {{customer_name}} ',
    })
    expect(ok).toEqual({
      ok: true,
      value: {
        name: 'THANK YOU EMAIL',
        channel: 'EMAIL',
        subject: 'Hi {{venue_name}}',
        body: 'Hello {{customer_name}}',
        isActive: true,
      },
    })
    expect(parseReviewRequestTemplateInput({ channel: 'EMAIL', body: 'x' }).ok).toBe(false)
    expect(parseReviewRequestTemplateInput({ name: 'X', channel: 'SMS', body: 'x' })).toMatchObject({
      ok: false,
      status: 422,
      error: 'SMS IS NOT SUPPORTED IN THIS SLICE',
    })
    expect(parseReviewRequestTemplateInput({ name: 'X', channel: 'EMAIL', body: '   ' }).ok).toBe(
      false,
    )
  })
})

describe('validateReviewRequestTemplateCopy', () => {
  it('accepts the neutral default and rejects unknown merge fields + gating copy (422)', () => {
    expect(
      validateReviewRequestTemplateCopy({
        subject: DEFAULT_REVIEW_REQUEST_SUBJECT,
        body: DEFAULT_REVIEW_REQUEST_BODY,
      }),
    ).toEqual({ ok: true })
    expect(validateReviewRequestTemplateCopy({ body: 'Hi {{rating}}' })).toMatchObject({
      ok: false,
      status: 422,
    })
    expect(validateReviewRequestTemplateCopy({ body: 'Leave us a 5 star review' })).toMatchObject({
      ok: false,
      status: 422,
    })
  })
})

describe('venue settings + voucher reads', () => {
  it('clamps the stored cooldown on read', async () => {
    prisma.venue.findFirst.mockResolvedValue({
      id: 'v1',
      name: 'Harbour',
      googleReviewUrl: 'https://g.page/r/abc',
      reviewRequestCooldownDays: 999,
    })
    expect(await loadReviewRequestVenueSettings('v1')).toEqual({
      id: 'v1',
      name: 'Harbour',
      googleReviewUrl: 'https://g.page/r/abc',
      cooldownDays: 365,
    })
  })

  it('links only same-venue ISSUED/SENT cards and never mutates a card', async () => {
    prisma.giftCard.findFirst.mockResolvedValue({
      id: 'gc1',
      number: '20260001',
      amount: 50,
      status: 'SENT',
      customerName: 'Jane',
    })
    expect(await loadVoucherForReviewRequest('v1', 'gc1')).toEqual({
      ok: true,
      card: { id: 'gc1', number: '20260001', amount: 50, status: 'SENT', customerName: 'Jane' },
    })
    expect(prisma.giftCard.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'gc1', venueId: 'v1', deletedAt: null } }),
    )
    expect(prisma.giftCard.update).not.toHaveBeenCalled()
    expect(prisma.giftCard.updateMany).not.toHaveBeenCalled()

    prisma.giftCard.findFirst.mockResolvedValue(null)
    expect(await loadVoucherForReviewRequest('v1', 'nope')).toMatchObject({ ok: false, status: 404 })

    prisma.giftCard.findFirst.mockResolvedValue({
      id: 'gc2',
      number: '20260002',
      amount: 50,
      status: 'DRAFT',
      customerName: null,
    })
    expect(await loadVoucherForReviewRequest('v1', 'gc2')).toMatchObject({ ok: false, status: 409 })
    expect(await loadVoucherForReviewRequest('v1', '')).toMatchObject({ ok: false, status: 400 })
  })

  it('loads voucher picker options for ISSUED/SENT cards only', async () => {
    prisma.giftCard.findMany.mockResolvedValue([
      { id: 'gc1', number: '20260001', amount: 25, status: 'ISSUED', customerName: null },
    ])
    expect(await loadVoucherOptionsForVenue(['v1'])).toEqual([
      { id: 'gc1', number: '20260001', amount: 25, status: 'ISSUED', customerName: null },
    ])
    expect(prisma.giftCard.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: { in: ['ISSUED', 'SENT'] } }),
      }),
    )
  })
})

describe('suppression helper', () => {
  it('flags opt-out and cooldown via recipient keys or customerId', async () => {
    prisma.reviewRequestOptOut.findMany.mockResolvedValue([{ id: 'o1' }])
    prisma.reviewRequest.findMany.mockResolvedValue([])
    const optOut = await loadReviewRequestSuppression({
      venueId: 'v1',
      email: 'Jane@Example.com',
      cooldownDays: 30,
    })
    expect(optOut).toEqual({ allowed: false, reason: 'OPT_OUT', cooldownUntil: null })

    prisma.reviewRequestOptOut.findMany.mockResolvedValue([])
    prisma.reviewRequest.findMany.mockResolvedValue([
      {
        status: 'SENT',
        createdAt: new Date('2026-12-01T00:00:00.000Z'),
        cooldownUntil: new Date('2026-12-31T00:00:00.000Z'),
        deletedAt: null,
      },
    ])
    const cooldown = await loadReviewRequestSuppression({
      venueId: 'v1',
      customerId: 'c1',
      cooldownDays: 30,
      now: new Date('2026-12-15T00:00:00.000Z'),
    })
    expect(cooldown).toMatchObject({ allowed: false, reason: 'COOLDOWN' })
  })
})

describe('SMTP send helper', () => {
  it('validates SMTP config and never persists credentials', () => {
    expect(validateReviewRequestSmtp({})).toMatchObject({ ok: false })
    expect(
      validateReviewRequestSmtp({ smtpHost: 'smtp.example.com', smtpFrom: 'a@b.co', smtpPort: 465 }),
    ).toEqual({
      ok: true,
      config: {
        host: 'smtp.example.com',
        port: 465,
        secure: true,
        user: null,
        pass: null,
        from: 'a@b.co',
      },
    })
    expect(
      validateReviewRequestSmtp({ smtpHost: 'smtp.example.com', smtpFrom: 'a@b.co', smtpPort: 'junk' }),
    ).toMatchObject({ ok: true, config: { port: 587, secure: false } })
  })

  it('sends through nodemailer with per-request credentials', async () => {
    sendMail.mockResolvedValue({})
    createTransport.mockReturnValue({ sendMail })
    await sendReviewRequestEmail({
      smtp: {
        host: 'smtp.example.com',
        port: 465,
        secure: true,
        user: 'user',
        pass: 'secret',
        from: 'hello@venue.nz',
      },
      to: 'guest@example.com',
      subject: 'Thank you',
      body: 'Neutral body',
    })
    expect(createTransport).toHaveBeenCalledWith({
      host: 'smtp.example.com',
      port: 465,
      secure: true,
      auth: { user: 'user', pass: 'secret' },
    })
    expect(sendMail).toHaveBeenCalledWith({
      from: 'hello@venue.nz',
      to: 'guest@example.com',
      subject: 'Thank you',
      text: 'Neutral body',
    })
  })
})

describe('eligibility evaluators (completed record + recency window)', () => {
  const now = new Date('2026-12-20T00:00:00.000Z')
  const recent = new Date('2026-12-10T00:00:00.000Z')
  const old = new Date('2026-10-01T00:00:00.000Z')

  it('validates bookings, events and orders by completed status + 30-day recency', () => {
    expect(evaluateBookingReviewEligibility({ id: 'b1', status: 'COMPLETED', date: recent }, now)).toEqual({
      eligible: true,
      visitDay: '2026-12-10',
      sourceKind: 'BOOKING',
      sourceId: 'b1',
    })
    expect(evaluateBookingReviewEligibility({ id: 'b1', status: 'CANCELLED', date: recent }, now)).toEqual({
      eligible: false,
      code: 'NOT_ELIGIBLE',
    })
    expect(evaluateBookingReviewEligibility({ id: 'b1', status: 'COMPLETED', date: old }, now)).toEqual({
      eligible: false,
      code: 'OUT_OF_WINDOW',
    })
    expect(
      evaluateBookingReviewEligibility(
        { id: 'b1', status: 'COMPLETED', date: null as unknown as Date },
        now,
      ),
    ).toEqual({ eligible: false, code: 'VISIT_DATE_REQUIRED' })

    expect(evaluateEventReviewEligibility({ id: 'e1', status: 'COMPLETED', eventDate: recent }, now)).toMatchObject({
      eligible: true,
      sourceKind: 'EVENT',
    })
    expect(evaluateEventReviewEligibility({ id: 'e1', status: 'DRAFT', eventDate: recent }, now)).toEqual({
      eligible: false,
      code: 'NOT_ELIGIBLE',
    })
    expect(evaluateEventReviewEligibility({ id: 'e1', status: 'COMPLETED', eventDate: old }, now)).toEqual({
      eligible: false,
      code: 'OUT_OF_WINDOW',
    })

    expect(
      evaluateOrderReviewEligibility(
        { id: 'o1', status: 'PROCESSING', opStatus: 'FINALISED', serviceDate: recent, createdAt: recent },
        now,
      ),
    ).toMatchObject({ eligible: true, sourceKind: 'WOO_ORDER', visitDay: '2026-12-10' })
    expect(
      evaluateOrderReviewEligibility(
        { id: 'o1', status: 'COMPLETED', serviceDate: null, createdAt: recent },
        now,
      ),
    ).toMatchObject({ eligible: true })
    expect(
      evaluateOrderReviewEligibility(
        { id: 'o1', status: 'PENDING', opStatus: 'NEW', serviceDate: recent, createdAt: recent },
        now,
      ),
    ).toEqual({ eligible: false, code: 'NOT_ELIGIBLE' })
    expect(
      evaluateOrderReviewEligibility(
        { id: 'o1', status: 'COMPLETED', serviceDate: old, createdAt: old },
        now,
      ),
    ).toEqual({ eligible: false, code: 'OUT_OF_WINDOW' })
  })

  it('finds the latest qualifying completed visit for a customer and distinguishes no record vs old', async () => {
    prisma.booking.findFirst.mockResolvedValue({
      id: 'b1',
      status: 'COMPLETED',
      date: new Date('2026-12-05T00:00:00.000Z'),
    })
    prisma.event.findFirst.mockResolvedValue(null)
    prisma.wooOrder.findFirst.mockResolvedValue({
      id: 'o1',
      status: 'PROCESSING',
      opStatus: 'FINALISED',
      serviceDate: new Date('2026-12-15T00:00:00.000Z'),
      createdAt: new Date('2026-12-14T00:00:00.000Z'),
    })
    expect(await evaluateCustomerReviewEligibility('v1', 'c1', now)).toEqual({
      eligible: true,
      visitDay: '2026-12-15',
      sourceKind: 'WOO_ORDER',
      sourceId: 'o1',
    })

    prisma.booking.findFirst.mockResolvedValue({ id: 'b-old', status: 'COMPLETED', date: old })
    prisma.wooOrder.findFirst.mockResolvedValue(null)
    expect(await evaluateCustomerReviewEligibility('v1', 'c1', now)).toEqual({
      eligible: false,
      code: 'OUT_OF_WINDOW',
    })

    prisma.booking.findFirst.mockResolvedValue(null)
    expect(await evaluateCustomerReviewEligibility('v1', 'c1', now)).toEqual({
      eligible: false,
      code: 'NOT_ELIGIBLE',
    })
  })
})

describe('serialisers + history', () => {
  it('builds history entries and serialises templates, requests and opt-outs', () => {
    const entry = reviewRequestHistoryEntry(
      'SENT',
      { id: 'u1', name: 'Admin' },
      { note: 'SENT', from: 'REQUESTED', to: 'SENT' },
    )
    expect(entry).toMatchObject({ type: 'SENT', by: 'u1', byName: 'Admin', note: 'SENT' })

    const template = serialiseReviewRequestTemplate({
      id: 't1',
      venueId: 'v1',
      name: 'NEUTRAL',
      channel: 'EMAIL',
      subject: 'Hello',
      body: 'Body',
      isActive: true,
      history: [],
      createdAt: new Date('2026-12-01T00:00:00.000Z'),
      updatedAt: new Date('2026-12-01T00:00:00.000Z'),
      deletedAt: null,
    })
    expect(template).toMatchObject({ id: 't1', channel: 'EMAIL', isActive: true })

    const request = serialiseReviewRequest({
      id: 'r1',
      venueId: 'v1',
      recipientKey: 'email:jane@example.com',
      recipientName: 'Jane',
      recipientEmail: 'jane@example.com',
      channel: 'EMAIL',
      status: 'REQUESTED',
      suppressionKey: 'email:jane@example.com',
      subject: 'Thank you',
      body: 'Hello',
      history: [],
      createdAt: new Date('2026-12-01T00:00:00.000Z'),
      updatedAt: new Date('2026-12-01T00:00:00.000Z'),
      customer: { id: 'c1', name: 'Jane', email: 'jane@example.com' },
      voucherGiftCard: { id: 'gc1', number: '20260001', amount: 25, status: 'ISSUED', customerName: 'Jane' },
      createdBy: { id: 'u1', firstName: 'Ada', lastName: 'Lee' },
    })
    expect(request).toMatchObject({
      renderedSubject: 'Thank you',
      renderedBody: 'Hello',
      remindersSent: 0,
      voucher: { id: 'gc1', number: '20260001' },
      links: { customer: { id: 'c1', label: 'Jane' } },
      createdByName: 'Ada Lee',
    })

    const optOut = serialiseReviewRequestOptOut({
      id: 'o1',
      venueId: 'v1',
      recipientKey: 'email:jane@example.com',
      customerId: 'c1',
      reason: 'REQUESTED',
      createdAt: new Date('2026-12-01T00:00:00.000Z'),
      updatedAt: new Date('2026-12-01T00:00:00.000Z'),
      customer: { id: 'c1', name: 'Jane' },
    })
    expect(optOut).toMatchObject({ recipientKey: 'email:jane@example.com', customerName: 'Jane' })
  })
})
