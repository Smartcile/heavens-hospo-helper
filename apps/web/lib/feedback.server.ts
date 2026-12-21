// Server-side helpers for the feedback inbox routes (#536). Not imported by
// client components: it touches Prisma and Node crypto. Pure rules live in
// lib/feedback.ts, lib/feedback-reports.ts, lib/feedback-themes.ts and
// lib/feedback-links.ts.

import { randomUUID } from 'node:crypto'
import type { Session } from 'next-auth'
import { prisma } from '@hospo-ops/db'
import { ALL_VENUES } from '@/lib/active-venue'
import {
  detectFeedbackRisk,
  feedbackDayKey,
  hasLoggedResponse,
  isFeedbackSource,
  normaliseFeedbackSourceUrl,
  openFollowUps,
  parseFeedbackDay,
  parseFeedbackHistory,
  parseFeedbackRating,
  parseFeedbackSubscores,
  type FeedbackHistoryType,
  type FeedbackSource,
} from '@/lib/feedback'
import { normaliseEmail, normalisePhone } from '@/lib/customer-match'
import { suggestFeedbackLinks, type LinkSuggestion } from '@/lib/feedback-links'
import {
  getAccessibleVenueIds,
  getManagerVenueId,
} from '@/lib/venue-scope'
import type { NextRequest } from 'next/server'

export const FEEDBACK_MAX_BODY = 20_000
export const FEEDBACK_MAX_ROWS = 500

export const FEEDBACK_ITEM_INCLUDE = {
  assignee: { select: { id: true, firstName: true, lastName: true } },
  customer: { select: { id: true, name: true, email: true } },
  booking: { select: { id: true, date: true, contactName: true } },
  event: { select: { id: true, name: true, eventDate: true } },
  wooOrder: { select: { id: true, orderNumber: true, customerName: true } },
} as const

export interface FeedbackActor {
  id: string
  name: string | null
}

export function feedbackActor(session: Session): FeedbackActor {
  return { id: session.user.id, name: session.user.name || null }
}

export function feedbackHistoryEntry(
  type: FeedbackHistoryType,
  actor: FeedbackActor,
  extra: {
    note?: string | null
    from?: string | null
    to?: string | null
    dueAt?: string | null
    followUpId?: string | null
  } = {},
) {
  return {
    at: new Date().toISOString(),
    type,
    by: actor.id,
    byName: actor.name,
    ...(extra.note ? { note: extra.note.slice(0, 4000) } : {}),
    ...(extra.from ? { from: extra.from } : {}),
    ...(extra.to ? { to: extra.to } : {}),
    ...(extra.dueAt ? { dueAt: extra.dueAt } : {}),
    ...(extra.followUpId ? { followUpId: extra.followUpId } : {}),
  }
}

export function newFollowUpId(): string {
  return randomUUID()
}

function isoOf(value: Date | string): string {
  if (value instanceof Date) return value.toISOString()
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString()
}

function plainRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

export interface FeedbackRowLike {
  id: string
  venueId: string
  source: string
  externalId?: string | null
  idempotencyKey?: string
  authorLabel?: string | null
  authorEmail?: string | null
  authorPhone?: string | null
  rating?: number | null
  ratingScale?: number | null
  subscores?: unknown
  body: string
  receivedAt: Date | string
  serviceDate?: Date | string | null
  sourceUrl?: string | null
  payload?: unknown
  status: string
  riskFlag?: boolean | null
  riskReason?: string | null
  assigneeId?: string | null
  dueAt?: Date | string | null
  history?: unknown
  customerId?: string | null
  bookingId?: string | null
  eventId?: string | null
  wooOrderId?: string | null
  linkMethod?: string | null
  createdAt: Date | string
  updatedAt: Date | string
  deletedAt?: Date | string | null
  assignee?: { id?: string; firstName?: string | null; lastName?: string | null } | null
  customer?: { id?: string; name?: string | null; email?: string | null } | null
  booking?: { id?: string; date?: Date | string | null; contactName?: string | null } | null
  event?: { id?: string; name?: string | null; eventDate?: Date | string | null } | null
  wooOrder?: { id?: string; orderNumber?: string | null; customerName?: string | null } | null
}

export function serialiseFeedbackItem(row: FeedbackRowLike) {
  const history = parseFeedbackHistory(row.history)
  const day = (value: Date | string | null | undefined) => feedbackDayKey(value ?? null) || null
  return {
    id: row.id,
    venueId: row.venueId,
    source: row.source,
    externalId: row.externalId ?? null,
    idempotencyKey: row.idempotencyKey ?? '',
    authorLabel: row.authorLabel ?? null,
    authorEmail: row.authorEmail ?? null,
    authorPhone: row.authorPhone ?? null,
    rating: row.rating ?? null,
    ratingScale: row.ratingScale ?? null,
    subscores: parseFeedbackSubscores(row.subscores),
    body: row.body,
    receivedAt: isoOf(row.receivedAt),
    receivedDay: day(row.receivedAt),
    serviceDate: day(row.serviceDate),
    sourceUrl: row.sourceUrl ?? null,
    payload: plainRecord(row.payload),
    status: row.status,
    riskFlag: Boolean(row.riskFlag),
    riskReason: row.riskReason ?? null,
    assigneeId: row.assigneeId ?? null,
    assigneeName: row.assignee
      ? `${row.assignee.firstName ?? ''} ${row.assignee.lastName ?? ''}`.trim() || null
      : null,
    dueAt: day(row.dueAt),
    history,
    openFollowUps: openFollowUps(history),
    hasResponse: hasLoggedResponse({ status: row.status, history }),
    customerId: row.customerId ?? null,
    bookingId: row.bookingId ?? null,
    eventId: row.eventId ?? null,
    wooOrderId: row.wooOrderId ?? null,
    linkMethod: row.linkMethod ?? null,
    links: {
      customer: row.customer?.id
        ? { id: row.customer.id, label: row.customer.name ?? 'CUSTOMER' }
        : null,
      booking: row.booking?.id
        ? {
            id: row.booking.id,
            label: `${day(row.booking.date) ?? 'BOOKING'} · ${row.booking.contactName ?? 'GUEST'}`,
          }
        : null,
      event: row.event?.id
        ? { id: row.event.id, label: `${row.event.name ?? 'EVENT'} · ${day(row.event.eventDate) ?? 'NO DATE'}` }
        : null,
      wooOrder: row.wooOrder?.id
        ? {
            id: row.wooOrder.id,
            label: `${row.wooOrder.orderNumber ? `#${row.wooOrder.orderNumber}` : 'ORDER'} · ${row.wooOrder.customerName ?? 'GUEST'}`,
          }
        : null,
    },
    createdAt: isoOf(row.createdAt),
    updatedAt: isoOf(row.updatedAt),
  }
}

export type SerialisedFeedbackItem = ReturnType<typeof serialiseFeedbackItem>

/** Load confirmable link suggestions for one item (reads only the venue). */
export async function loadFeedbackLinkSuggestions(
  item: {
    authorEmail?: string | null
    authorPhone?: string | null
    customerId?: string | null
    bookingId?: string | null
    eventId?: string | null
    wooOrderId?: string | null
  },
  venueId: string,
): Promise<LinkSuggestion[]> {
  const emailKey = normaliseEmail(item.authorEmail)
  const phoneKey = normalisePhone(item.authorPhone)
  if (!emailKey && !phoneKey) return []

  const or = []
  if (emailKey) or.push({ emailKey })
  if (phoneKey) or.push({ phoneKey })

  const [customers, bookings, events, orders] = await Promise.all([
    prisma.customer.findMany({
      where: { venueId, deletedAt: null, OR: or },
      select: { id: true, name: true, email: true, phone: true, emailKey: true, phoneKey: true },
      take: 10,
    }),
    prisma.booking.findMany({
      where: { venueId, deletedAt: null },
      select: { id: true, date: true, contactName: true, contactEmail: true, contactPhone: true },
      orderBy: { date: 'desc' },
      take: 150,
    }),
    prisma.event.findMany({
      where: { venueId, deletedAt: null },
      select: { id: true, name: true, eventDate: true, contactName: true, contactEmail: true, contactPhone: true },
      orderBy: { eventDate: 'desc' },
      take: 150,
    }),
    prisma.wooOrder.findMany({
      where: { venueId, deletedAt: null },
      select: {
        id: true,
        orderNumber: true,
        customerName: true,
        serviceDate: true,
        createdAt: true,
        customerEmail: true,
        customerPhone: true,
      },
      orderBy: [{ serviceDate: 'desc' }, { createdAt: 'desc' }],
      take: 150,
    }),
  ])

  // Map each record's contact columns onto the pure matcher's email/phone
  // keys; the author label is never passed as a matching key.
  return suggestFeedbackLinks({
    current: item,
    customers,
    bookings: bookings.map((row) => ({
      id: row.id,
      date: row.date,
      contactName: row.contactName,
      email: row.contactEmail,
      phone: row.contactPhone,
    })),
    events: events.map((row) => ({
      id: row.id,
      name: row.name,
      eventDate: row.eventDate,
      contactName: row.contactName,
      email: row.contactEmail,
      phone: row.contactPhone,
    })),
    orders: orders.map((row) => ({
      id: row.id,
      orderNumber: row.orderNumber,
      customerName: row.customerName,
      serviceDate: row.serviceDate,
      createdAt: row.createdAt,
      email: row.customerEmail,
      phone: row.customerPhone,
    })),
  })
}

/** Active staff of the venue for the assignee picker. */
export async function loadFeedbackAssignees(venueId: string): Promise<{ id: string; name: string }[]> {
  const rows = await prisma.staff.findMany({
    where: { venueId, deletedAt: null, isActive: true },
    select: { id: true, firstName: true, lastName: true },
    orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
    take: 150,
  })
  return rows.map((row) => ({
    id: row.id,
    name: `${row.firstName} ${row.lastName}`.trim(),
  }))
}

/**
 * Read scope for inbox/report listings: a MANAGER is locked to their active
 * venue; an ADMIN may pick one accessible venue, or omit it (or pass `all`) to
 * aggregate every accessible venue. Never returns an arbitrary venue id.
 */
export function resolveFeedbackReadVenueIds(
  session: Session,
  req: NextRequest,
  requested?: string | null,
): { venueIds: string[]; venueId: string | null } | { error: 'FORBIDDEN' } {
  if (session.user.role === 'MANAGER') {
    const effective = getManagerVenueId(session, req)
    if (!effective) return { error: 'FORBIDDEN' }
    return { venueIds: [effective], venueId: effective }
  }
  const accessible = getAccessibleVenueIds(session)
  const raw = String(
    requested ?? req.nextUrl?.searchParams?.get('venueId') ?? '',
  ).trim()
  // `all` is an explicit aggregate read for an ADMIN. It bypasses a specific
  // active-venue cookie so the venue filter in the inbox can show everything.
  if (raw === ALL_VENUES || raw.toLowerCase() === 'all') {
    return { venueIds: accessible, venueId: null }
  }
  if (raw) {
    if (!accessible.includes(raw)) return { error: 'FORBIDDEN' }
    return { venueIds: [raw], venueId: raw }
  }
  const cookieVenue = req.cookies?.get?.('admin-active-venue')?.value
  if (cookieVenue === ALL_VENUES || cookieVenue === '') {
    return { venueIds: accessible, venueId: null }
  }
  if (cookieVenue && accessible.includes(cookieVenue)) {
    return { venueIds: [cookieVenue], venueId: cookieVenue }
  }
  return { venueIds: accessible, venueId: null }
}

/** True when the session may read/write an item at this specific venue. */
export function feedbackVenueAllowed(
  session: Session,
  req: NextRequest,
  venueId: string | null | undefined,
): boolean {
  if (!session || !venueId) return false
  if (session.user.role === 'ADMIN') {
    return getAccessibleVenueIds(session).includes(venueId)
  }
  if (session.user.role === 'MANAGER') {
    const effective = getManagerVenueId(session, req)
    return Boolean(effective && effective === venueId)
  }
  return false
}

export function cleanFeedbackText(value: unknown, max: number): string {
  if (typeof value !== 'string' && typeof value !== 'number') return ''
  return String(value).replace(/\r\n?/g, '\n').trim().slice(0, max)
}

export function cleanFeedbackLine(value: unknown, max: number): string {
  return cleanFeedbackText(value, max * 4).replace(/\s+/g, ' ').trim().slice(0, max)
}

export interface FeedbackCreateValues {
  source: FeedbackSource
  externalId: string | null
  authorLabel: string | null
  authorEmail: string | null
  authorPhone: string | null
  rating: number | null
  ratingScale: number | null
  subscores: Record<string, number> | null
  body: string
  receivedDay: string
  serviceDate: string | null
  sourceUrl: string | null
  payload: Record<string, unknown> | null
  riskFlag: boolean
  riskReason: string | null
}

type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string }

/** Validate a manual/email capture POST body. Never invents rating or date. */
export function parseFeedbackCreateInput(body: Record<string, unknown>): ParseResult<FeedbackCreateValues> {
  const text = cleanFeedbackText(body.body, FEEDBACK_MAX_BODY * 2)
  if (!text) return { ok: false, error: 'REVIEW TEXT IS REQUIRED' }
  if (text.length > FEEDBACK_MAX_BODY) {
    return { ok: false, error: `REVIEW TEXT IS LIMITED TO ${FEEDBACK_MAX_BODY} CHARACTERS` }
  }

  const sourceRaw = String(body.source ?? 'MANUAL').trim().toUpperCase()
  if (!isFeedbackSource(sourceRaw)) return { ok: false, error: 'UNKNOWN FEEDBACK SOURCE' }
  if (sourceRaw === 'CSV') return { ok: false, error: 'CSV ROWS MUST USE THE CSV IMPORT' }
  const source = sourceRaw

  const rawDay = body.receivedAt ?? body.receivedDay
  if (rawDay == null || String(rawDay).trim() === '') {
    return { ok: false, error: 'REVIEW DATE IS REQUIRED (YYYY-MM-DD)' }
  }
  const receivedDay = parseFeedbackDay(rawDay)
  if (!receivedDay) return { ok: false, error: 'REVIEW DATE MUST BE A VALID YYYY-MM-DD DAY' }

  let rating: number | null = null
  let ratingScale: number | null = null
  const ratingRaw = body.rating
  if (ratingRaw != null && String(ratingRaw).trim() !== '') {
    const scaleNumber = Number(body.ratingScale)
    if (!Number.isFinite(scaleNumber) || scaleNumber < 1 || scaleNumber > 100) {
      return { ok: false, error: 'RATING SCALE IS REQUIRED (1-100)' }
    }
    const parsed = parseFeedbackRating(ratingRaw, Math.round(scaleNumber))
    if (parsed.warning || parsed.rating == null) {
      return { ok: false, error: parsed.warning ?? 'RATING IS INVALID' }
    }
    rating = parsed.rating
    ratingScale = parsed.scale
  }

  let subscores: Record<string, number> | null = null
  if (body.subscores != null) {
    if (typeof body.subscores !== 'object' || Array.isArray(body.subscores)) {
      return { ok: false, error: 'SUBSCORES MUST BE AN OBJECT OF NUMBERS' }
    }
    subscores = parseFeedbackSubscores(body.subscores)
  }

  let serviceDate: string | null = null
  const serviceRaw = body.serviceDate
  if (serviceRaw != null && String(serviceRaw).trim() !== '') {
    serviceDate = parseFeedbackDay(serviceRaw)
    if (!serviceDate) return { ok: false, error: 'SERVICE DATE MUST BE A VALID YYYY-MM-DD DAY' }
  }

  const sourceUrl = normaliseFeedbackSourceUrl(body.sourceUrl)
  if (sourceUrl === undefined) {
    return { ok: false, error: 'SOURCE URL MUST START WITH HTTP:// OR HTTPS://' }
  }

  let authorEmail: string | null = null
  const emailRaw = cleanFeedbackLine(body.authorEmail, 254).toLowerCase()
  if (emailRaw) {
    if (!normaliseEmail(emailRaw)) return { ok: false, error: 'AUTHOR EMAIL IS NOT A VALID EMAIL ADDRESS' }
    authorEmail = emailRaw
  }

  const authorPhone = cleanFeedbackLine(body.authorPhone, 40) || null
  const authorLabel = cleanFeedbackLine(body.authorLabel, 200) || null
  const externalId = cleanFeedbackLine(body.externalId, 200) || null

  let payload: Record<string, unknown> | null = plainRecord(body.payload)
  if (payload) {
    try {
      if (JSON.stringify(payload).length > 50_000) {
        return { ok: false, error: 'PAYLOAD IS TOO LARGE' }
      }
    } catch {
      payload = null
    }
  }

  const detected = detectFeedbackRisk(text)
  let riskFlag = detected.riskFlag
  let riskReason = detected.riskReason
  if (!riskFlag && body.riskFlag === true) {
    riskFlag = true
    riskReason = 'CUSTOMER ALLEGATION - MANUALLY FLAGGED (NOT CONFIRMED)'
  }

  return {
    ok: true,
    value: {
      source,
      externalId,
      authorLabel,
      authorEmail,
      authorPhone,
      rating,
      ratingScale,
      subscores,
      body: text,
      receivedDay,
      serviceDate,
      sourceUrl,
      payload,
      riskFlag,
      riskReason,
    },
  }
}
