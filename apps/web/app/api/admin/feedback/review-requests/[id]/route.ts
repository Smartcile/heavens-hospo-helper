import { NextRequest, NextResponse } from 'next/server'
import type { Session } from 'next-auth'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma, Prisma } from '@hospo-ops/db'
import { canAccess, guardAccess, staffHasPermission } from '@/lib/permissions'
import { feedbackVenueAllowed } from '@/lib/feedback.server'
import { cleanFeedbackText } from '@/lib/feedback'
import {
  canTransitionReviewRequest,
  isReviewRequestStatus,
  isReviewRequestVoucherMode,
  parseReviewRequestHistory,
  reviewRecipientKeys,
  type ReviewRequestHistoryEntry,
  type ReviewRequestStatus,
} from '@/lib/review-requests'
import {
  REVIEW_REQUEST_INCLUDE,
  issueVoucherForReviewRequest,
  loadVoucherForReviewRequest,
  reviewRequestActor,
  reviewRequestHistoryEntry,
  serialiseReviewRequest,
  type ReviewRequestVoucherLink,
} from '@/lib/review-requests.server'

type LoadedRequest = NonNullable<Awaited<ReturnType<typeof findRequest>>>

async function findRequest(id: string) {
  return prisma.reviewRequest.findFirst({
    where: { id, deletedAt: null },
    include: REVIEW_REQUEST_INCLUDE,
  })
}

async function loadRequest(
  session: Session,
  req: NextRequest,
  id: string,
): Promise<{ ok: true; request: LoadedRequest } | { ok: false; error: NextResponse }> {
  const request = await findRequest(id)
  if (!request) return { ok: false, error: NextResponse.json({ error: 'NOT FOUND' }, { status: 404 }) }
  if (!feedbackVenueAllowed(session, req, request.venueId)) {
    return { ok: false, error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }
  return { ok: true, request }
}

function hasValue(body: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(body, key) && body[key] !== undefined
}

/** GET /api/admin/feedback/review-requests/[id] — detail, history + permissions. */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'feedback.requests.view')
  if (denied) return denied

  const loaded = await loadRequest(session, req, params.id)
  if (!loaded.ok) return loaded.error
  if (
    !(await staffHasPermission(session.user.id, loaded.request.venueId, 'feedback.requests.view'))
  ) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const [canManageAny, canViewGiftCardsAny, canIssueGiftCardsAny] = await Promise.all([
    canAccess(session, req, 'feedback.requests.manage'),
    canAccess(session, req, 'performance.giftcards.view'),
    canAccess(session, req, 'performance.giftcards.issue'),
  ])
  const [canManage, canViewGiftCards, canIssueGiftCards] = await Promise.all([
    canManageAny &&
      staffHasPermission(session.user.id, loaded.request.venueId, 'feedback.requests.manage'),
    canViewGiftCardsAny &&
      staffHasPermission(session.user.id, loaded.request.venueId, 'performance.giftcards.view'),
    canIssueGiftCardsAny &&
      staffHasPermission(session.user.id, loaded.request.venueId, 'performance.giftcards.issue'),
  ])

  return NextResponse.json({
    request: serialiseReviewRequest(loaded.request),
    permissions: { canManage, canViewGiftCards, canIssueGiftCards },
  })
}

/**
 * PATCH /api/admin/feedback/review-requests/[id]
 *
 * - Manual status transitions (PRINT/LINK statuses, REVIEWED/DECLINED) append
 *   history and stamp the matching timestamp.
 * - DECLINED automatically upserts a venue-scoped opt-out for the recipient.
 * - A voucher can be linked LATER (EXISTING read-only, or an explicit-confirm
 *   ISSUE_NEW) only while no voucher is linked yet; status changes never touch
 *   an existing card.
 */
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'feedback.requests.manage')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })
  }
  const recognized = ['status', 'note', 'voucher']
  if (!recognized.some((key) => hasValue(body, key))) {
    return NextResponse.json({ error: 'NO CHANGES PROVIDED' }, { status: 400 })
  }

  const loaded = await loadRequest(session, req, params.id)
  if (!loaded.ok) return loaded.error
  const request = loaded.request
  if (
    !(await staffHasPermission(session.user.id, request.venueId, 'feedback.requests.manage'))
  ) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const actor = reviewRequestActor(session)
  const now = new Date()
  const data: Prisma.ReviewRequestUncheckedUpdateInput = {}
  const entries: ReviewRequestHistoryEntry[] = []
  let linkedVoucher: ReviewRequestVoucherLink | null = null
  let voucherClaimToken: Date | null = null

  // ── Status transition ─────────────────────────────────────────────────────
  if (hasValue(body, 'status')) {
    const raw = String(body.status ?? '').trim().toUpperCase()
    if (!isReviewRequestStatus(raw)) {
      return NextResponse.json({ error: 'UNKNOWN REVIEW REQUEST STATUS' }, { status: 400 })
    }
    const next = raw as ReviewRequestStatus
    const current = request.status as ReviewRequestStatus
    if (next !== current) {
      if (!canTransitionReviewRequest(current, next)) {
        return NextResponse.json(
          { error: `CANNOT MOVE REVIEW REQUEST FROM ${current} TO ${next}` },
          { status: 409 },
        )
      }
      data.status = next
      if (next === 'SENT' && !request.sentAt) data.sentAt = now
      if (next === 'OPENED' && !request.openedAt) data.openedAt = now
      if (next === 'REVIEWED' && !request.reviewedAt) data.reviewedAt = now
      if (next === 'DECLINED' && !request.declinedAt) data.declinedAt = now
      entries.push(reviewRequestHistoryEntry('STATUS', actor, { from: current, to: next }))

      if (next === 'DECLINED') {
        // Customer declined → auto opt-out for EVERY known recipient key
        // (normalised email + phone when present). The unique key spans
        // soft-deleted rows; re-declining revives the existing row. Never
        // touches a voucher.
        const derivedKeys = reviewRecipientKeys({
          email: request.recipientEmail,
          phone: request.recipientPhone,
        })
        const optOutKeys = derivedKeys.length > 0 ? derivedKeys : [request.recipientKey]
        for (const recipientKey of optOutKeys) {
          await prisma.reviewRequestOptOut.upsert({
            where: {
              venueId_recipientKey: {
                venueId: request.venueId,
                recipientKey,
              },
            },
            create: {
              venueId: request.venueId,
              recipientKey,
              customerId: request.customerId ?? null,
              reason: 'CUSTOMER DECLINED REVIEW REQUEST',
              createdById: actor.id,
              deletedAt: null,
            },
            update: {
              deletedAt: null,
              reason: 'CUSTOMER DECLINED REVIEW REQUEST',
              customerId: request.customerId ?? null,
              createdById: actor.id,
            },
          })
        }
        entries.push(
          reviewRequestHistoryEntry('OPT_OUT', actor, {
            note: 'CUSTOMER DECLINED - OPT-OUT RECORDED',
          }),
        )
      }
    }
  }

  // ── Optional voucher link / explicit issue (only while none is linked) ────
  if (hasValue(body, 'voucher')) {
    const voucherRaw = body.voucher
    if (!voucherRaw || typeof voucherRaw !== 'object' || Array.isArray(voucherRaw)) {
      return NextResponse.json({ error: 'VOUCHER CHOICE MUST BE AN OBJECT' }, { status: 400 })
    }
    const voucher = voucherRaw as Record<string, unknown>
    const modeRaw = String(voucher.mode ?? '').trim().toUpperCase()
    if (!isReviewRequestVoucherMode(modeRaw) || modeRaw === 'NONE') {
      return NextResponse.json(
        { error: 'VOUCHER MODE MUST BE EXISTING OR ISSUE_NEW' },
        { status: 400 },
      )
    }
    if (request.voucherGiftCardId || request.voucherClaimedAt) {
      return NextResponse.json(
        { error: 'A VOUCHER IS ALREADY LINKED OR BEING ISSUED FOR THIS REQUEST' },
        { status: 409 },
      )
    }

    if (modeRaw === 'EXISTING') {
      const voucherDenied = await guardAccess(session, req, 'performance.giftcards.view')
      if (voucherDenied) return voucherDenied
      if (
        !(await staffHasPermission(
          session.user.id,
          request.venueId,
          'performance.giftcards.view',
        ))
      ) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
      }
      const found = await loadVoucherForReviewRequest(request.venueId, voucher.giftCardId)
      if (!found.ok) return NextResponse.json({ error: found.error }, { status: found.status })
      linkedVoucher = found.card
      data.voucherGiftCardId = found.card.id
      entries.push(
        reviewRequestHistoryEntry('VOUCHER_LINKED', actor, {
          note: `VOUCHER #${found.card.number} LINKED - UNCONDITIONAL THANK-YOU (CARD NOT MODIFIED)`,
          voucherGiftCardId: found.card.id,
        }),
      )
    } else {
      const issueDenied = await guardAccess(session, req, 'performance.giftcards.issue')
      if (issueDenied) return issueDenied
      if (
        !(await staffHasPermission(
          session.user.id,
          request.venueId,
          'performance.giftcards.issue',
        ))
      ) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
      }
      if (voucher.confirmIssue !== true) {
        return NextResponse.json(
          { error: 'EXPLICIT CONFIRMATION IS REQUIRED TO ISSUE A NEW VOUCHER' },
          { status: 400 },
        )
      }
      const amount = Number(voucher.amount)
      if (!Number.isFinite(amount) || amount <= 0) {
        return NextResponse.json({ error: 'VOUCHER AMOUNT IS REQUIRED' }, { status: 400 })
      }
      // Atomic claim BEFORE issuing so two concurrent PATCHes cannot both call
      // issuePremade for this request.
      const claimAt = new Date()
      const claimed = await prisma.reviewRequest.updateMany({
        where: {
          id: request.id,
          venueId: request.venueId,
          deletedAt: null,
          voucherGiftCardId: null,
          voucherClaimedAt: null,
        },
        data: { voucherClaimedAt: claimAt },
      })
      if (claimed.count !== 1) {
        return NextResponse.json(
          { error: 'A VOUCHER IS ALREADY LINKED OR BEING ISSUED FOR THIS REQUEST' },
          { status: 409 },
        )
      }
      voucherClaimToken = claimAt
      const issued = await issueVoucherForReviewRequest({
        venueId: request.venueId,
        amount: voucher.amount,
        customerName: request.recipientName ?? null,
        customerEmail: request.recipientEmail ?? null,
        message:
          typeof voucher.message === 'string' ? cleanFeedbackText(voucher.message, 500) : null,
      })
      if (!issued.ok) {
        // Release the claim so the manager can retry.
        await prisma.reviewRequest.updateMany({
          where: { id: request.id, voucherClaimedAt: claimAt },
          data: { voucherClaimedAt: null },
        })
        return NextResponse.json({ error: issued.error }, { status: issued.status })
      }
      linkedVoucher = issued.card
      data.voucherGiftCardId = issued.card.id
      data.voucherClaimedAt = null
      entries.push(
        reviewRequestHistoryEntry('VOUCHER_ISSUED', actor, {
          note: `VOUCHER #${issued.card.number} ISSUED - UNCONDITIONAL THANK-YOU`,
          voucherGiftCardId: issued.card.id,
        }),
      )
    }
  }

  // ── Note ──────────────────────────────────────────────────────────────────
  if (hasValue(body, 'note')) {
    if (typeof body.note !== 'string') {
      return NextResponse.json({ error: 'NOTE MUST BE TEXT' }, { status: 400 })
    }
    const note = cleanFeedbackText(body.note, 4000)
    if (!note) return NextResponse.json({ error: 'NOTE TEXT IS REQUIRED' }, { status: 400 })
    entries.push(reviewRequestHistoryEntry('NOTE', actor, { note }))
  }

  if (entries.length === 0) {
    return NextResponse.json({ request: serialiseReviewRequest(request) })
  }

  const nextHistory = [...parseReviewRequestHistory(request.history), ...entries]
  data.history = nextHistory as unknown as Prisma.InputJsonValue

  try {
    if (linkedVoucher) {
      // Conditional claim: only one concurrent PATCH can link/issue a voucher.
      const linked = await prisma.reviewRequest.updateMany({
        where: {
          id: request.id,
          venueId: request.venueId,
          deletedAt: null,
          voucherGiftCardId: null,
          voucherClaimedAt: voucherClaimToken ? voucherClaimToken : null,
        },
        data,
      })
      if (linked.count !== 1) {
        return NextResponse.json(
          { error: 'A VOUCHER IS ALREADY LINKED TO THIS REQUEST' },
          { status: 409 },
        )
      }
      const responseRow = {
        ...request,
        ...(typeof data.status === 'string' ? { status: data.status } : {}),
        ...(data.sentAt instanceof Date ? { sentAt: data.sentAt } : {}),
        ...(data.openedAt instanceof Date ? { openedAt: data.openedAt } : {}),
        ...(data.reviewedAt instanceof Date ? { reviewedAt: data.reviewedAt } : {}),
        ...(data.declinedAt instanceof Date ? { declinedAt: data.declinedAt } : {}),
        history: nextHistory,
        voucherGiftCardId: linkedVoucher.id,
        voucherGiftCard: {
          id: linkedVoucher.id,
          number: linkedVoucher.number,
          amount: linkedVoucher.amount,
          status: linkedVoucher.status,
          customerName: linkedVoucher.customerName,
        },
      }
      return NextResponse.json({ request: serialiseReviewRequest(responseRow) })
    }

    const updated = await prisma.reviewRequest.update({
      where: { id: request.id },
      data,
      include: REVIEW_REQUEST_INCLUDE,
    })
    return NextResponse.json({ request: serialiseReviewRequest(updated) })
  } catch {
    return NextResponse.json({ error: 'COULD NOT UPDATE REVIEW REQUEST' }, { status: 500 })
  }
}

/** DELETE /api/admin/feedback/review-requests/[id] — soft delete, history kept. */
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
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

  const actor = reviewRequestActor(session)
  const history = [
    ...parseReviewRequestHistory(request.history),
    reviewRequestHistoryEntry('DELETED', actor, { note: 'SOFT DELETED' }),
  ]
  await prisma.reviewRequest.update({
    where: { id: request.id },
    data: { deletedAt: new Date(), history: history as unknown as Prisma.InputJsonValue },
  })
  return NextResponse.json({ ok: true, id: request.id })
}
