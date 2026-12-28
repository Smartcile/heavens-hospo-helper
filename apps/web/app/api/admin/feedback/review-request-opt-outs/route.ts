import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { canAccess, guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { resolveFeedbackReadVenueIds, feedbackVenueAllowed } from '@/lib/feedback.server'
import { cleanFeedbackLine, cleanFeedbackText } from '@/lib/feedback'
import { normaliseEmail } from '@/lib/customer-match'
import { reviewRecipientKeys } from '@/lib/review-requests'
import {
  REVIEW_REQUEST_OPT_OUT_INCLUDE,
  reviewRequestActor,
  serialiseReviewRequestOptOut,
} from '@/lib/review-requests.server'

const OPT_OUT_ACTOR_SELECT = { select: { id: true, firstName: true, lastName: true } }

/** GET /api/admin/feedback/review-request-opt-outs?venueId= — suppression list. */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'feedback.requests.view')
  if (denied) return denied

  const scope = resolveFeedbackReadVenueIds(session, req)
  if ('error' in scope) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const allowedScopeVenueIds: string[] = []
  for (const scopeVenueId of scope.venueIds) {
    if (await staffHasPermission(session.user.id, scopeVenueId, 'feedback.requests.view')) {
      allowedScopeVenueIds.push(scopeVenueId)
    }
  }
  if (allowedScopeVenueIds.length === 0) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  scope.venueIds = allowedScopeVenueIds

  const [rows, canManage] = await Promise.all([
    prisma.reviewRequestOptOut.findMany({
      where: { venueId: { in: scope.venueIds }, deletedAt: null },
      include: REVIEW_REQUEST_OPT_OUT_INCLUDE,
      orderBy: [{ createdAt: 'desc' }],
      take: 1000,
    }),
    canAccess(session, req, 'feedback.requests.manage'),
  ])

  return NextResponse.json({
    venueId: scope.venueId,
    venueIds: scope.venueIds,
    optOuts: rows.map(serialiseReviewRequestOptOut),
    permissions: { canManage },
  })
}

/**
 * POST /api/admin/feedback/review-request-opt-outs — add suppression.
 * Accepts `{ venueId, email?, phone?, customerId?, recipientKey?, reason? }`.
 * Email/phone are normalised into venue-scoped keys; re-adding revives a
 * previously soft-deleted key in place.
 */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'feedback.requests.manage')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })
  }

  const scoped = requireScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'feedback.requests.manage'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  let customerId =
    typeof body.customerId === 'string' && body.customerId.trim() ? body.customerId.trim() : null
  let customerEmail: string | null = null
  let customerPhone: string | null = null
  if (customerId) {
    const customer = await prisma.customer.findFirst({
      where: { id: customerId, venueId, deletedAt: null },
      select: { id: true, email: true, phone: true },
    })
    if (!customer) return NextResponse.json({ error: 'CUSTOMER NOT FOUND' }, { status: 404 })
    customerEmail = customer.email
    customerPhone = customer.phone
  }

  const rawEmail = cleanFeedbackLine(body.email ?? body.recipientEmail ?? '', 254).toLowerCase()
  const rawPhone = cleanFeedbackLine(body.phone ?? body.recipientPhone ?? '', 40)
  if (rawEmail && !normaliseEmail(rawEmail)) {
    return NextResponse.json(
      { error: 'EMAIL IS NOT A VALID EMAIL ADDRESS' },
      { status: 422 },
    )
  }

  let keys = reviewRecipientKeys({
    email: rawEmail || customerEmail,
    phone: rawPhone || customerPhone,
  })
  if (keys.length === 0 && typeof body.recipientKey === 'string' && body.recipientKey.trim()) {
    const explicit = body.recipientKey.trim().slice(0, 200)
    if (/^(email|phone):.+$/.test(explicit)) keys = [explicit]
  }
  if (keys.length === 0) {
    return NextResponse.json(
      { error: 'EMAIL OR PHONE IS REQUIRED FOR AN OPT-OUT' },
      { status: 422 },
    )
  }

  const reason = cleanFeedbackText(body.reason, 500) || null
  const actor = reviewRequestActor(session)

  try {
    const rows = []
    for (const recipientKey of keys) {
      const row = await prisma.reviewRequestOptOut.upsert({
        where: { venueId_recipientKey: { venueId, recipientKey } },
        create: {
          venueId,
          recipientKey,
          customerId,
          reason,
          createdById: actor.id,
          deletedAt: null,
        },
        update: {
          deletedAt: null,
          customerId,
          reason,
          createdById: actor.id,
        },
        include: {
          customer: { select: { id: true, name: true } },
          createdBy: OPT_OUT_ACTOR_SELECT,
        },
      })
      rows.push(row)
    }
    return NextResponse.json(
      { optOuts: rows.map(serialiseReviewRequestOptOut) },
      { status: 201 },
    )
  } catch {
    return NextResponse.json({ error: 'COULD NOT SAVE OPT-OUT' }, { status: 500 })
  }
}

/**
 * DELETE /api/admin/feedback/review-request-opt-outs
 * Body (or query): `{ id }` or `{ venueId, recipientKey }`. Soft delete.
 */
export async function DELETE(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'feedback.requests.manage')
  if (denied) return denied

  const { searchParams } = new URL(req.url)
  const body = ((await req.json().catch(() => null)) ?? {}) as Record<string, unknown>
  if (typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })
  }

  const id =
    (typeof body.id === 'string' && body.id.trim()) || (searchParams.get('id') ?? '').trim()
  const recipientKey =
    (typeof body.recipientKey === 'string' && body.recipientKey.trim()) ||
    (searchParams.get('recipientKey') ?? '').trim()
  const requestedVenue =
    (typeof body.venueId === 'string' && body.venueId.trim()) ||
    (searchParams.get('venueId') ?? '').trim() ||
    null

  let row: { id: string; venueId: string } | null = null
  if (id) {
    row = await prisma.reviewRequestOptOut.findFirst({
      where: { id, deletedAt: null },
      select: { id: true, venueId: true },
    })
  } else if (recipientKey) {
    const scoped = requireScopedVenueId(session, req, requestedVenue)
    if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
    if (!(await staffHasPermission(session.user.id, scoped.venueId, 'feedback.requests.manage'))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    row = await prisma.reviewRequestOptOut.findFirst({
      where: { venueId: scoped.venueId, recipientKey, deletedAt: null },
      select: { id: true, venueId: true },
    })
  } else {
    return NextResponse.json(
      { error: 'OPT-OUT ID OR RECIPIENT KEY IS REQUIRED' },
      { status: 400 },
    )
  }

  if (!row) return NextResponse.json({ error: 'NOT FOUND' }, { status: 404 })
  if (!feedbackVenueAllowed(session, req, row.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  await prisma.reviewRequestOptOut.update({
    where: { id: row.id },
    data: { deletedAt: new Date() },
  })
  return NextResponse.json({ ok: true, id: row.id })
}
