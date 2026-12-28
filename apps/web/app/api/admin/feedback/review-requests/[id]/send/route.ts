import { NextRequest, NextResponse } from 'next/server'
import type { Session } from 'next-auth'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma, Prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { feedbackVenueAllowed } from '@/lib/feedback.server'
import { canTransitionReviewRequest, parseReviewRequestHistory } from '@/lib/review-requests'
import {
  REVIEW_REQUEST_INCLUDE,
  reviewRequestActor,
  reviewRequestHistoryEntry,
  sendReviewRequestEmail,
  serialiseReviewRequest,
  validateReviewRequestSmtp,
  validateReviewRequestTemplateCopy,
} from '@/lib/review-requests.server'

async function loadRequest(
  session: Session,
  req: NextRequest,
  id: string,
): Promise<
  | { ok: true; request: NonNullable<Awaited<ReturnType<typeof findRequest>>> }
  | { ok: false; error: NextResponse }
> {
  const request = await findRequest(id)
  if (!request) return { ok: false, error: NextResponse.json({ error: 'NOT FOUND' }, { status: 404 }) }
  if (!feedbackVenueAllowed(session, req, request.venueId)) {
    return { ok: false, error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }
  return { ok: true, request }
}

function findRequest(id: string) {
  return prisma.reviewRequest.findFirst({
    where: { id, deletedAt: null },
    include: REVIEW_REQUEST_INCLUDE,
  })
}

/**
 * POST /api/admin/feedback/review-requests/[id]/send
 *
 * - EMAIL: sends via nodemailer with SMTP credentials supplied in this request
 *   (never stored/logged). Sets SENT + sentAt ONLY after send succeeds; a
 *   failure appends EMAIL_FAILED history and leaves the status unchanged.
 * - PRINT / LINK: confirms the manual print/share and marks SENT + sentAt.
 *
 * Copy is compliance re-checked server-side (hard 422).
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'feedback.requests.manage')
  if (denied) return denied

  const loaded = await loadRequest(session, req, params.id)
  if (!loaded.ok) return loaded.error
  const request = loaded.request
  if (
    !(await staffHasPermission(session.user.id, request.venueId, 'feedback.requests.manage'))
  ) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = ((await req.json().catch(() => null)) ?? {}) as Record<string, unknown>
  if (typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })
  }

  const checked = validateReviewRequestTemplateCopy({
    subject: request.subject,
    body: request.body,
  })
  if (!checked.ok) return NextResponse.json({ error: checked.error }, { status: checked.status })

  const actor = reviewRequestActor(session)
  const now = new Date()
  const status = request.status

  if (request.channel === 'EMAIL') {
    if (status === 'DECLINED') {
      return NextResponse.json(
        { error: 'CANNOT SEND A DECLINED REVIEW REQUEST' },
        { status: 409 },
      )
    }
    if (!canTransitionReviewRequest(status, 'SENT')) {
      return NextResponse.json(
        { error: `CANNOT SEND A REVIEW REQUEST IN STATUS ${status}` },
        { status: 409 },
      )
    }
    const to = (request.recipientEmail ?? '').trim()
    if (!to) {
      return NextResponse.json(
        { error: 'RECIPIENT EMAIL IS REQUIRED FOR THE EMAIL CHANNEL' },
        { status: 422 },
      )
    }
    const subject = (request.subject ?? '').trim()
    if (!subject) {
      return NextResponse.json({ error: 'EMAIL SUBJECT IS REQUIRED' }, { status: 422 })
    }
    const smtp = validateReviewRequestSmtp({
      smtpHost: body.smtpHost,
      smtpPort: body.smtpPort,
      smtpUser: body.smtpUser,
      smtpPass: body.smtpPass,
      smtpFrom: body.smtpFrom,
    })
    if (!smtp.ok) {
      return NextResponse.json({ error: smtp.error }, { status: 400 })
    }

    try {
      await sendReviewRequestEmail({
        smtp: smtp.config,
        to,
        subject,
        body: request.body ?? '',
      })
    } catch (error) {
      const message = (error instanceof Error ? error.message : 'EMAIL SEND FAILED')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 300)
      const history = [
        ...parseReviewRequestHistory(request.history),
        reviewRequestHistoryEntry('EMAIL_FAILED', actor, {
          note: message ? `EMAIL SEND FAILED: ${message}` : 'EMAIL SEND FAILED',
        }),
      ]
      await prisma.reviewRequest.update({
        where: { id: request.id },
        data: { history: history as unknown as Prisma.InputJsonValue },
      })
      return NextResponse.json({ error: 'EMAIL SEND FAILED' }, { status: 502 })
    }

    const alreadySent = Boolean(request.sentAt) || status === 'SENT'
    const history = [
      ...parseReviewRequestHistory(request.history),
      reviewRequestHistoryEntry('SENT', actor, {
        note: alreadySent ? `EMAIL RESENT TO ${to}` : `EMAIL SENT TO ${to}`,
      }),
    ]
    // A resend keeps the original sentAt; only the first send stamps it.
    const sentAt = request.sentAt ?? now
    await prisma.reviewRequest.update({
      where: { id: request.id },
      data: {
        status: 'SENT',
        ...(request.sentAt ? {} : { sentAt: now }),
        history: history as unknown as Prisma.InputJsonValue,
      },
    })
    return NextResponse.json({
      request: serialiseReviewRequest({
        ...request,
        status: 'SENT',
        sentAt,
        history,
      }),
    })
  }

  // PRINT / LINK — manual delivery confirmation (no tracked redirect, no email).
  if (status === 'SENT') {
    return NextResponse.json({ request: serialiseReviewRequest(request) })
  }
  if (!canTransitionReviewRequest(status, 'SENT')) {
    return NextResponse.json(
      { error: `CANNOT MARK SENT FROM STATUS ${status}` },
      { status: 409 },
    )
  }
  const history = [
    ...parseReviewRequestHistory(request.history),
    reviewRequestHistoryEntry('SENT', actor, {
      note:
        request.channel === 'PRINT'
          ? 'MARKED SENT - PRINT / COPY SHEET HANDED OVER'
          : 'MARKED SENT - SHARE LINK SENT MANUALLY',
    }),
  ]
  await prisma.reviewRequest.update({
    where: { id: request.id },
    data: {
      status: 'SENT',
      sentAt: now,
      history: history as unknown as Prisma.InputJsonValue,
    },
  })
  return NextResponse.json({
    request: serialiseReviewRequest({
      ...request,
      status: 'SENT',
      sentAt: now,
      history,
    }),
  })
}
