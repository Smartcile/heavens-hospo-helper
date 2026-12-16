import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { workerTipsAccess } from '@/lib/worker-tips-access.server'
import { approveAllTipsShares } from '@/lib/tips.server'

interface Params {
  params: { periodId: string }
}

/**
 * POST /api/worker/tips/periods/[periodId]/approve-all
 * { note? }
 *
 * The phone's APPROVE ALL: moves every PLANNED share in the period to APPROVED
 * in one conditional write. Requires `performance.tips.approve`. A period with
 * any payout is LOCKED (409) and issued rows are never touched. A double tap is
 * idempotent — `{ approved: 0, skipped: n }` with a 200.
 */
export async function POST(req: NextRequest, { params }: Params) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.tips.approve')
  if (guardDenied) return guardDenied
  const access = await workerTipsAccess(session)
  if (!access.canApprove) {
    return NextResponse.json({ error: 'ACCESS DENIED' }, { status: 403 })
  }

  const period = await prisma.tipsPeriod.findFirst({
    where: { id: params.periodId, deletedAt: null },
    select: { id: true, venueId: true },
  })
  if (!period || period.venueId !== session!.venueId) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  const body = await req.json().catch(() => ({}))
  const note =
    typeof body?.note === 'string' && body.note.trim() ? body.note.trim().slice(0, 500) : null

  const result = await approveAllTipsShares({
    tipsPeriodId: period.id,
    approvedById: session!.staffId,
    note,
  })
  if (result.locked) {
    return NextResponse.json({ error: 'PERIOD IS LOCKED' }, { status: 409 })
  }

  return NextResponse.json({ approved: result.approved, skipped: result.skipped })
}
