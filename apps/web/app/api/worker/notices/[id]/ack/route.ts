import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'

interface Params {
  params: { id: string }
}

export async function POST(_req: NextRequest, { params }: Params) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.notices.view')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const notice = await prisma.notice.findUnique({
    where: { id: params.id },
    select: { id: true, venueId: true, deletedAt: true },
  })
  if (!notice || notice.deletedAt || notice.venueId !== session.venueId) {
    return NextResponse.json({ error: 'NOTICE NOT FOUND' }, { status: 404 })
  }

  await prisma.noticeAck.upsert({
    where: { noticeId_staffId: { noticeId: params.id, staffId: session.staffId } },
    update: {},
    create: { noticeId: params.id, staffId: session.staffId },
  })

  return NextResponse.json({ success: true }, { status: 201 })
}
