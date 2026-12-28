import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma, TipsShareStatus } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { sessionCanAccessVenue } from '@/lib/venue-scope'
import { canRevertTipsShareIssue, TIPS_NOTE_MAX_LENGTH, type TipsShareStatusValue } from '@/lib/tips'
import { approveTipsShareRow, revertTipsShareIssue } from '@/lib/tips.server'

interface Params {
  params: { id: string; shareId: string }
}

/**
 * PATCH /api/admin/tips/[id]/shares/[shareId]
 * { action: 'APPROVE', note? } | { action: 'REVERT_ISSUE', reason }
 *
 * Approval is per person. Issuance happens from the worker view (admin-as-
 * worker), and FULLY_ISSUED is automatic once every share is issued. The same
 * lock as the phone applies to APPROVE: once any share is paid out, approval is
 * a 409. REVERT_ISSUE is the deliberate exception — it moves an accidental
 * ISSUED / FULLY_ISSUED payout back to APPROVED with a mandatory reason, and is
 * guarded by the issue grant rather than the approve grant. Each action checks
 * its own permission so approve never authorises a revert (or the reverse).
 */
export async function PATCH(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json().catch(() => ({}))
  if (body?.action !== 'APPROVE' && body?.action !== 'REVERT_ISSUE') {
    return NextResponse.json({ error: 'Unsupported action' }, { status: 400 })
  }

  const guardKey =
    body.action === 'APPROVE' ? 'performance.tips.approve' : 'performance.tips.issue'
  const denied = await guardAccess(session, req, guardKey)
  if (denied) return denied

  const share = await prisma.tipsShare.findFirst({
    where: { id: params.shareId, tipsPeriodId: params.id, deletedAt: null },
    include: { tipsPeriod: { select: { venueId: true, deletedAt: true } } },
  })
  if (!share || share.tipsPeriod.deletedAt) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  if (!sessionCanAccessVenue(session, share.tipsPeriod.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, share.tipsPeriod.venueId, guardKey))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  if (body.action === 'REVERT_ISSUE') {
    const reason =
      typeof body.reason === 'string' && body.reason.trim()
        ? body.reason.trim().slice(0, TIPS_NOTE_MAX_LENGTH)
        : ''
    if (!reason) {
      return NextResponse.json({ error: 'A REASON IS REQUIRED' }, { status: 400 })
    }
    if (!canRevertTipsShareIssue(share.status as TipsShareStatusValue)) {
      return NextResponse.json({ error: 'SHARE IS NOT ISSUED' }, { status: 409 })
    }

    const outcome = await revertTipsShareIssue({
      tipsPeriodId: params.id,
      shareId: share.id,
      actionById: session.user.id,
      reason,
    })
    if (outcome === 'NOT_ISSUED') {
      return NextResponse.json({ error: 'SHARE IS NOT ISSUED' }, { status: 409 })
    }

    const saved = await prisma.tipsShare.findUnique({ where: { id: share.id } })
    return NextResponse.json(saved)
  }

  if (share.status !== TipsShareStatus.PLANNED) {
    return NextResponse.json({ error: 'SHARE IS NOT AWAITING APPROVAL' }, { status: 409 })
  }

  const note =
    typeof body.note === 'string' && body.note.trim() ? body.note.trim().slice(0, 500) : null

  const outcome = await approveTipsShareRow({
    tipsPeriodId: params.id,
    shareId: share.id,
    approvedById: session.user.id,
    note,
  })
  if (outcome === 'LOCKED') {
    return NextResponse.json({ error: 'PERIOD IS LOCKED' }, { status: 409 })
  }
  if (outcome === 'NOT_PLANNED') {
    return NextResponse.json({ error: 'SHARE IS NOT AWAITING APPROVAL' }, { status: 409 })
  }

  const saved = await prisma.tipsShare.findUnique({ where: { id: share.id } })
  return NextResponse.json(saved)
}
