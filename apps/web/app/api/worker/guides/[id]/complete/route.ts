import { NextRequest, NextResponse } from 'next/server'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { prisma } from '@hospo-ops/db'
import { reconcileSectionWork } from '@/lib/section-work.server'

export async function POST(_req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.guides.view')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const guide = await prisma.guide.findUnique({
    where: { id: params.id },
    select: { id: true, venueId: true, requiresSignOff: true, status: true, isTracked: true, deletedAt: true },
  })
  if (!guide || guide.deletedAt || guide.status !== 'PUBLISHED') {
    return NextResponse.json({ error: 'GUIDE NOT FOUND' }, { status: 404 })
  }
  if (guide.venueId !== session.venueId) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!guide.isTracked) {
    return NextResponse.json({ error: 'THIS GUIDE IS REFERENCE-ONLY' }, { status: 400 })
  }
  if (guide.requiresSignOff) {
    return NextResponse.json(
      { error: 'THIS GUIDE NEEDS A MANAGER TO SIGN OFF' },
      { status: 400 },
    )
  }

  const completion = await prisma.guideCompletion.upsert({
    where: { guideId_staffId: { guideId: params.id, staffId: session.staffId } },
    update: {},
    create: {
      guideId: params.id,
      staffId: session.staffId,
      selfCompleted: true,
    },
  })

  // Finishing a section's last guide raises a review for a manager — it never
  // grants the section automatically. Best-effort, never blocks the completion.
  try {
    await reconcileSectionWork(session.staffId)
  } catch { /* ignore */ }

  return NextResponse.json(completion, { status: 201 })
}
