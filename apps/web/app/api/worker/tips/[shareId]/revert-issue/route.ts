import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { workerTipsAccess } from '@/lib/worker-tips-access.server'
import { canRevertTipsShareIssue, TIPS_NOTE_MAX_LENGTH, type TipsShareStatusValue } from '@/lib/tips'
import { revertTipsShareIssue } from '@/lib/tips.server'

interface Params {
  params: { shareId: string }
}

/**
 * POST /api/worker/tips/[shareId]/revert-issue
 * { reason }
 *
 * Undo an accidental MARK ISSUED: an ISSUED / FULLY_ISSUED share goes back to
 * APPROVED. Requires `performance.tips.issue` (the same grant as marking paid);
 * a reason is mandatory and is written to the person's note thread. Only an
 * issued row can move (409 otherwise), the venue is checked, and a lost race /
 * double tap is a clean 409. When the period was fully issued every other
 * FULLY_ISSUED row is demoted back to ISSUED and `fullyIssuedAt` is cleared.
 */
export async function POST(req: NextRequest, { params }: Params) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.tips.issue')
  if (guardDenied) return guardDenied
  const access = await workerTipsAccess(session)
  if (!access.canIssue) {
    return NextResponse.json({ error: 'ACCESS DENIED' }, { status: 403 })
  }

  const share = await prisma.tipsShare.findFirst({
    where: { id: params.shareId, deletedAt: null },
    include: { tipsPeriod: { select: { id: true, venueId: true, deletedAt: true } } },
  })
  if (!share || share.tipsPeriod.deletedAt || share.tipsPeriod.venueId !== session!.venueId) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  const body = await req.json().catch(() => ({}))
  const reason =
    typeof body?.reason === 'string' && body.reason.trim()
      ? body.reason.trim().slice(0, TIPS_NOTE_MAX_LENGTH)
      : ''
  if (!reason) {
    return NextResponse.json({ error: 'A REASON IS REQUIRED' }, { status: 400 })
  }
  if (!canRevertTipsShareIssue(share.status as TipsShareStatusValue)) {
    return NextResponse.json({ error: 'SHARE IS NOT ISSUED' }, { status: 409 })
  }

  const outcome = await revertTipsShareIssue({
    tipsPeriodId: share.tipsPeriod.id,
    shareId: share.id,
    actionById: session!.staffId,
    reason,
  })
  if (outcome === 'NOT_ISSUED') {
    return NextResponse.json({ error: 'SHARE IS NOT ISSUED' }, { status: 409 })
  }

  const saved = await prisma.tipsShare.findUnique({ where: { id: share.id } })
  return NextResponse.json({ share: saved })
}
