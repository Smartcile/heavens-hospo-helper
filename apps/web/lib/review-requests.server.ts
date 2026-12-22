// Server-side helpers for review request templates, sending and history
// (#537). Not imported by client components: it touches Prisma and nodemailer.
// Pure rules live in lib/review-requests.ts, lib/review-request-compliance.ts
// and lib/review-requests-report.ts.

import type { Session } from 'next-auth'
import { prisma } from '@hospo-ops/db'
import { issuePremade } from '@/lib/gift-cards'
import { normaliseEmail } from '@/lib/customer-match'
import { cleanFeedbackLine, cleanFeedbackText } from '@/lib/feedback'
import { checkReviewRequestCopy } from '@/lib/review-request-compliance'
import {
  REVIEW_REQUEST_RECENCY_WINDOW_DAYS,
  clampReviewRequestCooldownDays,
  checkReviewRequestSuppression,
  isQualifyingBookingStatus,
  isQualifyingEventStatus,
  isQualifyingOrderStatus,
  isRecentReviewVisit,
  isReviewRequestChannel,
  parseReviewRequestHistory,
  reviewRecipientKeys,
  validateReviewRequestMergeFields,
  type ReviewRequestChannel,
  type ReviewRequestHistoryEntry,
  type ReviewRequestHistoryType,
  type ReviewRequestOptOutView,
  type ReviewRequestStatus,
  type ReviewRequestSuppressionResult,
  type ReviewRequestTemplateView,
  type ReviewRequestView,
} from '@/lib/review-requests'

export const REVIEW_REQUEST_INCLUDE = {
  customer: { select: { id: true, name: true, email: true } },
  event: { select: { id: true, name: true, eventDate: true } },
  booking: { select: { id: true, date: true, contactName: true } },
  feedbackItem: { select: { id: true, authorLabel: true, receivedAt: true } },
  voucherGiftCard: { select: { id: true, number: true, amount: true, status: true, customerName: true } },
  createdBy: { select: { id: true, firstName: true, lastName: true } },
} as const

export const REVIEW_REQUEST_OPT_OUT_INCLUDE = {
  customer: { select: { id: true, name: true } },
  createdBy: { select: { id: true, firstName: true, lastName: true } },
} as const

export interface ReviewRequestActor {
  id: string
  name: string | null
}

export function reviewRequestActor(session: Session): ReviewRequestActor {
  return { id: session.user.id, name: session.user.name || null }
}

export function reviewRequestHistoryEntry(
  type: ReviewRequestHistoryType,
  actor: ReviewRequestActor,
  extra: {
    note?: string | null
    from?: string | null
    to?: string | null
    voucherGiftCardId?: string | null
  } = {},
): ReviewRequestHistoryEntry {
  return {
    at: new Date().toISOString(),
    type,
    by: actor.id,
    byName: actor.name,
    ...(extra.note ? { note: extra.note.slice(0, 4000) } : {}),
    ...(extra.from ? { from: extra.from } : {}),
    ...(extra.to ? { to: extra.to } : {}),
    ...(extra.voucherGiftCardId ? { voucherGiftCardId: extra.voucherGiftCardId } : {}),
  }
}

function isoOf(value: Date | string | null | undefined): string | null {
  if (!value) return null
  if (value instanceof Date) return value.toISOString()
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString()
}

function dayOf(value: Date | string | null | undefined): string | null {
  const iso = isoOf(value)
  return iso ? iso.slice(0, 10) : null
}

function fullName(person: { firstName?: string | null; lastName?: string | null } | null | undefined): string | null {
  if (!person) return null
  return `${person.firstName ?? ''} ${person.lastName ?? ''}`.trim() || null
}

// ─── Template input parsing + copy validation ───────────────────────────────

export const REVIEW_REQUEST_TEMPLATE_NAME_MAX = 120
export const REVIEW_REQUEST_SUBJECT_MAX = 200
export const REVIEW_REQUEST_BODY_MAX = 8000

export interface ReviewRequestTemplateValues {
  name?: string
  channel?: ReviewRequestChannel
  subject?: string | null
  body?: string
  isActive?: boolean
}

export type ReviewRequestParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; status: number; error: string }

function hasValue(body: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(body, key) && body[key] !== undefined
}

export function parseReviewRequestTemplateInput(
  body: Record<string, unknown>,
  options: { partial?: boolean } = {},
): ReviewRequestParseResult<ReviewRequestTemplateValues> {
  const partial = options.partial === true
  const value: ReviewRequestTemplateValues = {}

  if (hasValue(body, 'name') || !partial) {
    const name = cleanFeedbackLine(body.name, REVIEW_REQUEST_TEMPLATE_NAME_MAX).toUpperCase()
    if (!name) {
      return { ok: false, status: 422, error: 'TEMPLATE NAME IS REQUIRED' }
    }
    value.name = name
  }

  if (hasValue(body, 'channel') || !partial) {
    const raw = String(body.channel ?? '').trim().toUpperCase()
    if (raw === 'SMS') {
      return { ok: false, status: 422, error: 'SMS IS NOT SUPPORTED IN THIS SLICE' }
    }
    if (!isReviewRequestChannel(raw)) {
      return { ok: false, status: 422, error: 'UNKNOWN REVIEW REQUEST CHANNEL' }
    }
    value.channel = raw
  }

  if (hasValue(body, 'subject') || !partial) {
    if (body.subject != null && typeof body.subject !== 'string') {
      return { ok: false, status: 422, error: 'TEMPLATE SUBJECT MUST BE TEXT' }
    }
    value.subject = cleanFeedbackLine(body.subject, REVIEW_REQUEST_SUBJECT_MAX) || null
  }

  if (hasValue(body, 'body') || !partial) {
    if (typeof body.body !== 'string') {
      return { ok: false, status: 422, error: 'TEMPLATE BODY IS REQUIRED' }
    }
    const text = cleanFeedbackText(body.body, REVIEW_REQUEST_BODY_MAX * 2)
    if (!text) return { ok: false, status: 422, error: 'TEMPLATE BODY IS REQUIRED' }
    if (text.length > REVIEW_REQUEST_BODY_MAX) {
      return {
        ok: false,
        status: 422,
        error: `TEMPLATE BODY IS LIMITED TO ${REVIEW_REQUEST_BODY_MAX} CHARACTERS`,
      }
    }
    value.body = text
  }

  if (hasValue(body, 'isActive')) {
    if (typeof body.isActive !== 'boolean') {
      return { ok: false, status: 422, error: 'IS ACTIVE MUST BE TRUE OR FALSE' }
    }
    value.isActive = body.isActive
  } else if (!partial) {
    value.isActive = true
  }

  return { ok: true, value }
}

/**
 * Enforce merge-field allowlist + neutrals-only compliance on the final copy.
 * Any violation is a hard 422 (no manager override).
 */
export function validateReviewRequestTemplateCopy(copy: {
  subject?: string | null
  body?: string | null
}): { ok: true } | { ok: false; status: number; error: string } {
  const merge = validateReviewRequestMergeFields(copy)
  if (!merge.ok) {
    return {
      ok: false,
      status: 422,
      error: `UNKNOWN MERGE FIELD(S): ${merge.unknownFields.map((field) => `{{${field}}}`).join(', ')}`,
    }
  }
  const compliance = checkReviewRequestCopy(copy)
  if (!compliance.ok) {
    return { ok: false, status: 422, error: compliance.message ?? 'REVIEW REQUEST COPY BLOCKED' }
  }
  return { ok: true }
}

export const REVIEW_REQUEST_TEMPLATE_INCLUDE = {} as const

export interface ReviewRequestTemplateRowLike {
  id: string
  venueId: string
  name: string
  channel: string
  subject?: string | null
  body: string
  isActive?: boolean | null
  history?: unknown
  createdAt: Date | string
  updatedAt: Date | string
  deletedAt?: Date | string | null
}

export function serialiseReviewRequestTemplate(row: ReviewRequestTemplateRowLike): ReviewRequestTemplateView {
  return {
    id: row.id,
    venueId: row.venueId,
    name: row.name,
    channel: row.channel as ReviewRequestChannel,
    subject: row.subject ?? null,
    body: row.body,
    isActive: Boolean(row.isActive),
    history: parseReviewRequestHistory(row.history),
    createdAt: isoOf(row.createdAt) ?? '',
    updatedAt: isoOf(row.updatedAt) ?? '',
    deletedAt: isoOf(row.deletedAt),
  }
}

export interface ReviewRequestRowLike {
  id: string
  venueId: string
  customerId?: string | null
  eventId?: string | null
  bookingId?: string | null
  feedbackItemId?: string | null
  templateId?: string | null
  templateName?: string | null
  recipientName?: string | null
  recipientEmail?: string | null
  recipientPhone?: string | null
  recipientKey: string
  subject?: string | null
  body?: string | null
  channel: string
  status: string
  suppressionKey: string
  cooldownUntil?: Date | string | null
  sentAt?: Date | string | null
  openedAt?: Date | string | null
  reviewedAt?: Date | string | null
  declinedAt?: Date | string | null
  voucherGiftCardId?: string | null
  remindersSent?: number | null
  createdById?: string | null
  history?: unknown
  createdAt: Date | string
  updatedAt: Date | string
  deletedAt?: Date | string | null
  customer?: { id?: string; name?: string | null; email?: string | null } | null
  event?: { id?: string; name?: string | null; eventDate?: Date | string | null } | null
  booking?: { id?: string; date?: Date | string | null; contactName?: string | null } | null
  feedbackItem?: { id?: string; authorLabel?: string | null; receivedAt?: Date | string | null } | null
  voucherGiftCard?: {
    id?: string
    number?: string | null
    amount?: number | null
    status?: string | null
    customerName?: string | null
  } | null
  createdBy?: { id?: string; firstName?: string | null; lastName?: string | null } | null
}

export function serialiseReviewRequest(row: ReviewRequestRowLike): ReviewRequestView {
  return {
    id: row.id,
    venueId: row.venueId,
    customerId: row.customerId ?? null,
    eventId: row.eventId ?? null,
    bookingId: row.bookingId ?? null,
    feedbackItemId: row.feedbackItemId ?? null,
    templateId: row.templateId ?? null,
    templateName: row.templateName ?? null,
    recipientName: row.recipientName ?? null,
    recipientEmail: row.recipientEmail ?? null,
    recipientPhone: row.recipientPhone ?? null,
    recipientKey: row.recipientKey,
    subject: row.subject ?? null,
    renderedSubject: row.subject ?? null,
    renderedBody: row.body ?? null,
    channel: row.channel as ReviewRequestChannel,
    status: row.status as ReviewRequestStatus,
    suppressionKey: row.suppressionKey,
    cooldownUntil: isoOf(row.cooldownUntil),
    sentAt: isoOf(row.sentAt),
    openedAt: isoOf(row.openedAt),
    reviewedAt: isoOf(row.reviewedAt),
    declinedAt: isoOf(row.declinedAt),
    voucherGiftCardId: row.voucherGiftCardId ?? null,
    voucher: row.voucherGiftCard?.id
      ? {
          id: row.voucherGiftCard.id,
          number: row.voucherGiftCard.number ?? '',
          amount: Number(row.voucherGiftCard.amount ?? 0),
          status: row.voucherGiftCard.status ?? '',
          customerName: row.voucherGiftCard.customerName ?? null,
        }
      : null,
    remindersSent: Number(row.remindersSent ?? 0),
    createdById: row.createdById ?? null,
    createdByName: fullName(row.createdBy),
    history: parseReviewRequestHistory(row.history),
    createdAt: isoOf(row.createdAt) ?? '',
    updatedAt: isoOf(row.updatedAt) ?? '',
    deletedAt: isoOf(row.deletedAt),
    links: {
      customer: row.customer?.id
        ? { id: row.customer.id, label: row.customer.name ?? 'CUSTOMER' }
        : null,
      event: row.event?.id
        ? {
            id: row.event.id,
            label: `${row.event.name ?? 'EVENT'}${row.event.eventDate ? ` · ${dayOf(row.event.eventDate) ?? ''}` : ''}`,
          }
        : null,
      booking: row.booking?.id
        ? {
            id: row.booking.id,
            label: `${dayOf(row.booking.date) ?? 'BOOKING'} · ${row.booking.contactName ?? 'GUEST'}`,
          }
        : null,
      feedbackItem: row.feedbackItem?.id
        ? {
            id: row.feedbackItem.id,
            label: `${row.feedbackItem.authorLabel ?? 'FEEDBACK'} · ${dayOf(row.feedbackItem.receivedAt) ?? 'NO DATE'}`,
          }
        : null,
    },
  }
}

export interface ReviewRequestOptOutRowLike {
  id: string
  venueId: string
  recipientKey: string
  customerId?: string | null
  reason?: string | null
  createdById?: string | null
  createdAt: Date | string
  updatedAt: Date | string
  customer?: { id?: string; name?: string | null } | null
  createdBy?: { id?: string; firstName?: string | null; lastName?: string | null } | null
}

export function serialiseReviewRequestOptOut(row: ReviewRequestOptOutRowLike): ReviewRequestOptOutView {
  return {
    id: row.id,
    venueId: row.venueId,
    recipientKey: row.recipientKey,
    customerId: row.customerId ?? null,
    customerName: row.customer?.name ?? null,
    reason: row.reason ?? null,
    createdById: row.createdById ?? null,
    createdByName: fullName(row.createdBy),
    createdAt: isoOf(row.createdAt) ?? '',
    updatedAt: isoOf(row.updatedAt) ?? '',
  }
}

export interface ReviewRequestVenueSettings {
  id: string
  name: string
  googleReviewUrl: string | null
  cooldownDays: number
}

/** Venue name, Google review URL and the clamped cooldown window. */
export async function loadReviewRequestVenueSettings(
  venueId: string,
): Promise<ReviewRequestVenueSettings | null> {
  const venue = await prisma.venue.findFirst({
    where: { id: venueId, deletedAt: null },
    select: { id: true, name: true, googleReviewUrl: true, reviewRequestCooldownDays: true },
  })
  if (!venue) return null
  return {
    id: venue.id,
    name: venue.name,
    googleReviewUrl: venue.googleReviewUrl ?? null,
    cooldownDays: clampReviewRequestCooldownDays(venue.reviewRequestCooldownDays),
  }
}

/**
 * Check opt-out + cooldown for a recipient at a venue. Matches either the
 * normalised email/phone keys or the linked customerId, so a request from an
 * event/booking contact still respects a customer-level opt-out.
 */
export async function loadReviewRequestSuppression(input: {
  venueId: string
  customerId?: string | null
  email?: string | null
  phone?: string | null
  cooldownDays: number
  now?: Date
}): Promise<ReviewRequestSuppressionResult> {
  const keys = reviewRecipientKeys({ email: input.email, phone: input.phone })
  if (keys.length === 0 && !input.customerId) {
    return { allowed: true, reason: null, cooldownUntil: null }
  }
  const matchOr: Record<string, unknown>[] = []
  if (keys.length > 0) matchOr.push({ recipientKey: { in: keys } })
  if (input.customerId) matchOr.push({ customerId: input.customerId })

  const [optOuts, requests] = await Promise.all([
    prisma.reviewRequestOptOut.findMany({
      where: { venueId: input.venueId, deletedAt: null, OR: matchOr },
      select: { id: true },
    }),
    prisma.reviewRequest.findMany({
      where: { venueId: input.venueId, deletedAt: null, OR: matchOr },
      select: { status: true, createdAt: true, cooldownUntil: true, deletedAt: true },
    }),
  ])
  return checkReviewRequestSuppression({
    now: input.now,
    cooldownDays: input.cooldownDays,
    optedOut: optOuts.length > 0,
    existingRequests: requests,
  })
}

// ─── Eligibility (completed record + recency window; NEVER rating/sentiment) ─

function eligibilityDay(value: Date | string | null | undefined): string | null {
  if (!value) return null
  const parsed = value instanceof Date ? value : new Date(value)
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10)
}

export type ReviewVisitEligibility =
  | {
      eligible: true
      visitDay: string
      sourceKind: 'BOOKING' | 'EVENT' | 'WOO_ORDER'
      sourceId: string
    }
  | { eligible: false; code: 'NOT_ELIGIBLE' | 'OUT_OF_WINDOW' | 'VISIT_DATE_REQUIRED' }

/** A linked booking must be COMPLETED and inside the recency window. */
export function evaluateBookingReviewEligibility(
  booking: { id?: string; status: string; date: Date | string },
  now: Date = new Date(),
  windowDays: number = REVIEW_REQUEST_RECENCY_WINDOW_DAYS,
): ReviewVisitEligibility {
  if (!isQualifyingBookingStatus(booking.status)) return { eligible: false, code: 'NOT_ELIGIBLE' }
  const visitDay = eligibilityDay(booking.date)
  if (!visitDay) return { eligible: false, code: 'VISIT_DATE_REQUIRED' }
  if (!isRecentReviewVisit(visitDay, now, windowDays)) {
    return { eligible: false, code: 'OUT_OF_WINDOW' }
  }
  return { eligible: true, visitDay, sourceKind: 'BOOKING', sourceId: booking.id ?? '' }
}

/** A linked event must be COMPLETED and inside the recency window. */
export function evaluateEventReviewEligibility(
  event: { id?: string; status: string; eventDate: Date | string },
  now: Date = new Date(),
  windowDays: number = REVIEW_REQUEST_RECENCY_WINDOW_DAYS,
): ReviewVisitEligibility {
  if (!isQualifyingEventStatus(event.status)) return { eligible: false, code: 'NOT_ELIGIBLE' }
  const visitDay = eligibilityDay(event.eventDate)
  if (!visitDay) return { eligible: false, code: 'VISIT_DATE_REQUIRED' }
  if (!isRecentReviewVisit(visitDay, now, windowDays)) {
    return { eligible: false, code: 'OUT_OF_WINDOW' }
  }
  return { eligible: true, visitDay, sourceKind: 'EVENT', sourceId: event.id ?? '' }
}

/** A linked WooOrder must be COMPLETED or FINALISED and inside the window. */
export function evaluateOrderReviewEligibility(
  order: {
    id?: string
    status: string
    opStatus?: string | null
    serviceDate?: Date | string | null
    createdAt: Date | string
  },
  now: Date = new Date(),
  windowDays: number = REVIEW_REQUEST_RECENCY_WINDOW_DAYS,
): ReviewVisitEligibility {
  if (!isQualifyingOrderStatus(order.status, order.opStatus)) {
    return { eligible: false, code: 'NOT_ELIGIBLE' }
  }
  const visitDay = eligibilityDay(order.serviceDate ?? order.createdAt)
  if (!visitDay) return { eligible: false, code: 'VISIT_DATE_REQUIRED' }
  if (!isRecentReviewVisit(visitDay, now, windowDays)) {
    return { eligible: false, code: 'OUT_OF_WINDOW' }
  }
  return { eligible: true, visitDay, sourceKind: 'WOO_ORDER', sourceId: order.id ?? '' }
}

/**
 * A customer-only request is eligible only when they have a qualifying
 * completed booking / COMPLETED event / completed-or-finalised WooOrder inside
 * the recency window. Returns the latest qualifying visit day (never today's
 * date unless a real qualifying record is dated today).
 */
export async function evaluateCustomerReviewEligibility(
  venueId: string,
  customerId: string,
  now: Date = new Date(),
  windowDays: number = REVIEW_REQUEST_RECENCY_WINDOW_DAYS,
): Promise<ReviewVisitEligibility> {
  const [booking, event, order] = await Promise.all([
    prisma.booking.findFirst({
      where: { venueId, customerId, deletedAt: null, status: 'COMPLETED' },
      orderBy: { date: 'desc' },
      select: { id: true, date: true, status: true },
    }),
    prisma.event.findFirst({
      where: { venueId, customerId, deletedAt: null, status: 'COMPLETED' },
      orderBy: { eventDate: 'desc' },
      select: { id: true, eventDate: true, status: true },
    }),
    prisma.wooOrder.findFirst({
      where: {
        venueId,
        customerId,
        deletedAt: null,
        OR: [{ status: 'COMPLETED' }, { opStatus: 'FINALISED' }],
      },
      orderBy: [{ serviceDate: 'desc' }, { createdAt: 'desc' }],
      select: { id: true, serviceDate: true, createdAt: true, status: true, opStatus: true },
    }),
  ])

  const evaluated = [
    booking ? evaluateBookingReviewEligibility(booking, now, windowDays) : null,
    event ? evaluateEventReviewEligibility(event, now, windowDays) : null,
    order ? evaluateOrderReviewEligibility(order, now, windowDays) : null,
  ].filter((result): result is ReviewVisitEligibility => result !== null)

  const eligible = evaluated.filter(
    (result): result is Extract<ReviewVisitEligibility, { eligible: true }> => result.eligible,
  )
  if (eligible.length > 0) {
    eligible.sort((a, b) => b.visitDay.localeCompare(a.visitDay))
    return eligible[0]
  }
  if (evaluated.some((result) => !result.eligible && result.code === 'OUT_OF_WINDOW')) {
    return { eligible: false, code: 'OUT_OF_WINDOW' }
  }
  if (evaluated.some((result) => !result.eligible && result.code === 'VISIT_DATE_REQUIRED')) {
    return { eligible: false, code: 'VISIT_DATE_REQUIRED' }
  }
  return { eligible: false, code: 'NOT_ELIGIBLE' }
}

// ─── Voucher selection / explicit issuance ──────────────────────────────────

export interface ReviewRequestVoucherLink {
  id: string
  number: string
  amount: number
  status: string
  customerName: string | null
}

export type VoucherLoadResult =
  | { ok: true; card: ReviewRequestVoucherLink }
  | { ok: false; status: number; error: string }

/**
 * Read-only load of a same-venue ISSUED/SENT gift card for linking. Never
 * writes or mutates the card.
 */
export async function loadVoucherForReviewRequest(
  venueId: string,
  giftCardId: unknown,
): Promise<VoucherLoadResult> {
  const id = typeof giftCardId === 'string' ? giftCardId.trim() : ''
  if (!id) return { ok: false, status: 400, error: 'SELECT A VOUCHER TO LINK' }
  const card = await prisma.giftCard.findFirst({
    where: { id, venueId, deletedAt: null },
    select: { id: true, number: true, amount: true, status: true, customerName: true },
  })
  if (!card) return { ok: false, status: 404, error: 'VOUCHER NOT FOUND' }
  if (card.status !== 'ISSUED' && card.status !== 'SENT') {
    return {
      ok: false,
      status: 409,
      error: `ONLY AN ISSUED OR SENT VOUCHER CAN BE LINKED (THIS CARD IS ${card.status})`,
    }
  }
  return {
    ok: true,
    card: {
      id: card.id,
      number: card.number,
      amount: Number(card.amount ?? 0),
      status: card.status,
      customerName: card.customerName ?? null,
    },
  }
}

export type VoucherIssueResult =
  | { ok: true; card: ReviewRequestVoucherLink }
  | { ok: false; status: number; error: string }

/**
 * Explicit new-voucher issuance. Only called on the explicit confirm click
 * (mode ISSUE_NEW + confirmIssue true, guarded by the route). Reuses the
 * existing premade-card issue flow — never invents a number or edits a card.
 */
export async function issueVoucherForReviewRequest(input: {
  venueId: string
  amount: unknown
  customerName?: string | null
  customerEmail?: string | null
  message?: string | null
}): Promise<VoucherIssueResult> {
  const amount = typeof input.amount === 'number' ? input.amount : Number(input.amount)
  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false, status: 400, error: 'VOUCHER AMOUNT IS REQUIRED' }
  }
  try {
    const issued = await issuePremade(input.venueId, {
      amount,
      customerName: input.customerName ?? null,
      customerEmail: input.customerEmail ?? null,
      message: input.message ?? null,
    })
    return {
      ok: true,
      card: {
        id: issued.id,
        number: issued.number,
        amount: issued.amount,
        status: issued.status,
        customerName: input.customerName ?? null,
      },
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'COULD NOT ISSUE VOUCHER'
    return { ok: false, status: 400, error: message.toUpperCase() }
  }
}

/** Existing ISSUED/SENT vouchers for this venue (picker options; read-only). */
export async function loadVoucherOptionsForVenue(venueIds: string[]): Promise<ReviewRequestVoucherLink[]> {
  if (venueIds.length === 0) return []
  const rows = await prisma.giftCard.findMany({
    where: {
      venueId: { in: venueIds },
      deletedAt: null,
      status: { in: ['ISSUED', 'SENT'] },
    },
    select: { id: true, number: true, amount: true, status: true, customerName: true },
    orderBy: { createdAt: 'desc' },
    take: 200,
  })
  return rows.map((row) => ({
    id: row.id,
    number: row.number,
    amount: Number(row.amount ?? 0),
    status: row.status,
    customerName: row.customerName ?? null,
  }))
}

// ─── Email sending (SMTP credentials supplied per request, never stored) ────

export interface ReviewRequestSmtpConfig {
  host: string
  port: number
  secure: boolean
  user: string | null
  pass: string | null
  from: string
}

export function validateReviewRequestSmtp(input: {
  smtpHost?: unknown
  smtpPort?: unknown
  smtpUser?: unknown
  smtpPass?: unknown
  smtpFrom?: unknown
}): { ok: true; config: ReviewRequestSmtpConfig } | { ok: false; error: string } {
  const host = typeof input.smtpHost === 'string' ? input.smtpHost.trim() : ''
  const from = typeof input.smtpFrom === 'string' ? input.smtpFrom.trim() : ''
  if (!host || !from) {
    return { ok: false, error: 'SMTP CONFIGURATION AND RECIPIENT EMAIL ARE REQUIRED' }
  }
  const portRaw = Number(input.smtpPort)
  const port = Number.isFinite(portRaw) && portRaw > 0 ? Math.round(portRaw) : 587
  const user = typeof input.smtpUser === 'string' && input.smtpUser.trim() ? input.smtpUser.trim() : null
  const pass = typeof input.smtpPass === 'string' && input.smtpPass ? input.smtpPass : null
  return { ok: true, config: { host, port, secure: port === 465, user, pass, from } }
}

/**
 * Send one plain-text review request email. SMTP credentials are per request
 * and never persisted or logged (same pattern as the gift-card send route).
 */
export async function sendReviewRequestEmail(input: {
  smtp: ReviewRequestSmtpConfig
  to: string
  subject: string
  body: string
}): Promise<void> {
  const nodemailer = await import('nodemailer')
  const transporter = nodemailer.default.createTransport({
    host: input.smtp.host,
    port: input.smtp.port,
    secure: input.smtp.secure,
    ...(input.smtp.user ? { auth: { user: input.smtp.user, pass: input.smtp.pass ?? '' } } : {}),
  })
  await transporter.sendMail({
    from: input.smtp.from,
    to: input.to,
    subject: input.subject,
    text: input.body,
  })
}

/** Normalised email or null (used by routes to validate recipient email). */
export function reviewRecipientEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!normaliseEmail(trimmed)) return null
  return trimmed
}
