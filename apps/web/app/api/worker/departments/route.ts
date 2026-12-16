import { NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { workerTaskAccess } from '@/lib/worker-task-access.server'

export async function GET() {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.tasks.author')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const access = await workerTaskAccess(session)
  if (!access.canAuthor) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const departments = await prisma.department.findMany({
    where: { venueId: session.venueId, deletedAt: null },
    select: { id: true, name: true, venueId: true, colour: true },
    orderBy: { name: 'asc' },
  })

  return NextResponse.json(departments)
}
