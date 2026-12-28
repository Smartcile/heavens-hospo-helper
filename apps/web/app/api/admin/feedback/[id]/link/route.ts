import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import type { Prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { feedbackDayKey, parseFeedbackHistory, type FeedbackHistoryEntry } from '@/lib/feedback'
import {
  FEEDBACK_LINK_FIELDS,
  isFeedbackLinkMethod,
  type FeedbackLinkKind,
} from '@/lib/feedback-links'
import {
  FEEDBACK_ITEM_INCLUDE,
  feedbackActor,
  feedbackHistoryEntry,
  feedbackVenueAllowed,
  serialiseFeedbackItem,
} from '@/lib/feedback.server'

function hasValue(body: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(body, key) && body[key] !== undefined
}

function idOrNull(value: unknown): string | null | 'INVALID' {
  if (value === null) return null
  if (typeof value !== 'string') return 'INVALID'
  const trimmed = value.trim()
  return trimmed || null
}

/**
 * POST /api/admin/feedback/[id]/link
 *
 * Confirms (or clears) links to a Customer / Booking / Event / WooOrder. A
 * suggestion is only a hint: the client must explicitly name the target id and
 * method here, and the target is re-validated as a live record in the same
 * venue before anything is written. Never matches on the author's name.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'feedback.inbox.triage')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })
  }

  const hasAnyLinkField = Object.values(FEEDBACK_LINK_FIELDS).some((field) => hasValue(body, field))
  if (!hasAnyLinkField) {
    return NextResponse.json({ error: 'NO LINK CHANGES PROVIDED' }, { status: 400 })
  }

  const rawMethod = hasValue(body, 'method') ? body.method : body.linkMethod
  let method: string | null = null
  if (rawMethod !== undefined && rawMethod !== null && rawMethod !== '') {
    if (!isFeedbackLinkMethod(rawMethod)) {
      return NextResponse.json({ error: 'LINK METHOD MUST BE EMAIL, PHONE OR MANUAL' }, { status: 400 })
    }
    method = rawMethod
  }

  const item = await prisma.feedbackItem.findFirst({
    where: { id: params.id, deletedAt: null },
    include: FEEDBACK_ITEM_INCLUDE,
  })
  if (!item) return NextResponse.json({ error: 'NOT FOUND' }, { status: 404 })
  if (!feedbackVenueAllowed(session, req, item.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, item.venueId, 'feedback.inbox.triage'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const actor = feedbackActor(session)
  const data: Prisma.FeedbackItemUncheckedUpdateInput = {}
  const entries: FeedbackHistoryEntry[] = []
  const nextLinks: Record<FeedbackLinkKind, string | null> = {
    CUSTOMER: item.customerId ?? null,
    BOOKING: item.bookingId ?? null,
    EVENT: item.eventId ?? null,
    WOO_ORDER: item.wooOrderId ?? null,
  }

  const kindLabel: Record<FeedbackLinkKind, string> = {
    CUSTOMER: 'CUSTOMER',
    BOOKING: 'BOOKING',
    EVENT: 'EVENT',
    WOO_ORDER: 'WOO ORDER',
  }

  for (const kind of Object.keys(FEEDBACK_LINK_FIELDS) as FeedbackLinkKind[]) {
    const field = FEEDBACK_LINK_FIELDS[kind]
    if (!hasValue(body, field)) continue
    const nextId = idOrNull(body[field])
    if (nextId === 'INVALID') {
      return NextResponse.json({ error: `${kindLabel[kind]} LINK ID MUST BE TEXT OR NULL` }, { status: 400 })
    }
    if (nextId === nextLinks[kind]) continue

    if (nextId) {
      let label = ''
      if (kind === 'CUSTOMER') {
        const target = await prisma.customer.findFirst({
          where: { id: nextId, venueId: item.venueId, deletedAt: null },
          select: { id: true, name: true },
        })
        if (!target) return NextResponse.json({ error: 'UNKNOWN CUSTOMER FOR THIS VENUE' }, { status: 400 })
        label = target.name || 'CUSTOMER'
      } else if (kind === 'BOOKING') {
        const target = await prisma.booking.findFirst({
          where: { id: nextId, venueId: item.venueId, deletedAt: null },
          select: { id: true, date: true, contactName: true },
        })
        if (!target) return NextResponse.json({ error: 'UNKNOWN BOOKING FOR THIS VENUE' }, { status: 400 })
        label = `${feedbackDayKey(target.date) || 'BOOKING'} - ${target.contactName || 'GUEST'}`
      } else if (kind === 'EVENT') {
        const target = await prisma.event.findFirst({
          where: { id: nextId, venueId: item.venueId, deletedAt: null },
          select: { id: true, name: true, eventDate: true },
        })
        if (!target) return NextResponse.json({ error: 'UNKNOWN EVENT FOR THIS VENUE' }, { status: 400 })
        label = `${target.name || 'EVENT'} - ${feedbackDayKey(target.eventDate) || 'NO DATE'}`
      } else {
        const target = await prisma.wooOrder.findFirst({
          where: { id: nextId, venueId: item.venueId, deletedAt: null },
          select: { id: true, orderNumber: true, customerName: true },
        })
        if (!target) return NextResponse.json({ error: 'UNKNOWN ORDER FOR THIS VENUE' }, { status: 400 })
        label = `${target.orderNumber ? `#${target.orderNumber}` : 'ORDER'} - ${target.customerName || 'GUEST'}`
      }
      nextLinks[kind] = nextId
      data[field] = nextId
      entries.push(feedbackHistoryEntry('LINK', actor, { note: `LINKED ${kindLabel[kind]}: ${label}` }))
    } else {
      nextLinks[kind] = null
      data[field] = null
      entries.push(feedbackHistoryEntry('LINK', actor, { note: `UNLINKED ${kindLabel[kind]}` }))
    }
  }

  const anyLinked = Object.values(nextLinks).some(Boolean)
  if (!anyLinked) {
    if (item.linkMethod != null) data.linkMethod = null
  } else {
    const nextMethod = method ?? (item.linkMethod && isFeedbackLinkMethod(item.linkMethod) ? item.linkMethod : 'MANUAL')
    if (nextMethod !== item.linkMethod) data.linkMethod = nextMethod
  }

  if (entries.length === 0 && !data.linkMethod) {
    return NextResponse.json({ item: serialiseFeedbackItem(item) })
  }

  if (entries.length > 0) {
    const nextHistory = [...parseFeedbackHistory(item.history), ...entries]
    data.history = nextHistory as unknown as Prisma.InputJsonValue
  }

  try {
    const updated = await prisma.feedbackItem.update({
      where: { id: item.id },
      data,
      include: FEEDBACK_ITEM_INCLUDE,
    })
    return NextResponse.json({ item: serialiseFeedbackItem(updated) })
  } catch {
    return NextResponse.json({ error: 'COULD NOT SAVE LINK' }, { status: 500 })
  }
}
