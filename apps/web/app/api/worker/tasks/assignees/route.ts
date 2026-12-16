import { NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { workerTaskAccess } from '@/lib/worker-task-access.server'
import { operationalStaffWhere } from '@/lib/staff-profile'

// Searchable "assigned to" options for the worker task editor (authoring-gated).
export async function GET() {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.tasks.author')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const access = await workerTaskAccess(session)
  if (!access.canAuthor) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const staff = await prisma.staff.findMany({
    where: { venueId: session.venueId, deletedAt: null, isActive: true, ...operationalStaffWhere() },
    select: { id: true, firstName: true, lastName: true, role: true },
    orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
  })

  return NextResponse.json(
    staff.map((s) => ({ id: s.id, name: `${s.firstName} ${s.lastName}`.trim(), role: s.role })),
  )
}
