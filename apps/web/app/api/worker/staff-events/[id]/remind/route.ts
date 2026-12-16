import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { workerNoticeAccess } from '@/lib/worker-notice-access.server'

interface Params {
  params: { id: string }
}

// In-app reminder only: stamp the event and every still-pending invite, exactly
// like the admin route. `notices.notices.post` is the gate; the venue is forced.
export async function POST(_req: NextRequest, { params }: Params) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.notices.manage')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const access = await workerNoticeAccess(session)
  if (!access.canPost) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const event = await prisma.staffEvent.findFirst({
    where: { id: params.id, deletedAt: null, venueId: session.venueId },
    select: { id: true, status: true },
  })
  if (!event) return NextResponse.json({ error: 'NOT FOUND' }, { status: 404 })
  if (event.status !== 'PUBLISHED') {
    return NextResponse.json({ error: 'PUBLISH THE EVENT BEFORE REMINDING STAFF' }, { status: 409 })
  }

  const now = new Date()
  const updated = await prisma.staffEventInvite.updateMany({
    where: { staffEventId: event.id, deletedAt: null, response: 'PENDING' },
    data: { reminderSentAt: now },
  })
  await prisma.staffEvent.update({ where: { id: event.id }, data: { reminderSentAt: now } })

  return NextResponse.json({ success: true, reminded: updated.count })
}
