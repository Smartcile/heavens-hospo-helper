import { NextRequest, NextResponse } from 'next/server'
import { prisma, TipsShareStatus } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { workerTipsAccess } from '@/lib/worker-tips-access.server'
import { approveTipsShareRow } from '@/lib/tips.server'

interface Params {
  params: { shareId: string }
}

/**
 * POST /api/worker/tips/[shareId]/approve
 * { note? }
 *
 * A manager (PIN session or admin in worker view) moves one PLANNED share to
 * APPROVED from the phone. Requires `performance.tips.approve`; a restricted
 * manager without it gets a 403. Only PLANNED rows can transition, the lock is
 * re-checked server-side (any payout makes approval a 409) and a double tap is
 * a clean 409 rather than a second approval.
 */
export async function POST(req: NextRequest, { params }: Params) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.tips.approve')
  if (guardDenied) return guardDenied
  const access = await workerTipsAccess(session)
  if (!access.canApprove) {
    return NextResponse.json({ error: 'ACCESS DENIED' }, { status: 403 })
  }

  const share = await prisma.tipsShare.findFirst({
    where: { id: params.shareId, deletedAt: null },
    include: { tipsPeriod: { select: { id: true, venueId: true, deletedAt: true } } },
  })
  if (!share || share.tipsPeriod.deletedAt || share.tipsPeriod.venueId !== session!.venueId) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }
  if (share.status !== TipsShareStatus.PLANNED) {
    return NextResponse.json({ error: 'SHARE IS NOT AWAITING APPROVAL' }, { status: 409 })
  }

  const body = await req.json().catch(() => ({}))
  const note =
    typeof body?.note === 'string' && body.note.trim() ? body.note.trim().slice(0, 500) : null

  const outcome = await approveTipsShareRow({
    tipsPeriodId: share.tipsPeriod.id,
    shareId: share.id,
    approvedById: session!.staffId,
    note,
  })
  if (outcome === 'LOCKED') {
    return NextResponse.json({ error: 'PERIOD IS LOCKED' }, { status: 409 })
  }
  if (outcome === 'NOT_PLANNED') {
    return NextResponse.json({ error: 'SHARE IS NOT AWAITING APPROVAL' }, { status: 409 })
  }

  const saved = await prisma.tipsShare.findUnique({ where: { id: share.id } })
  return NextResponse.json({ share: saved })
}
