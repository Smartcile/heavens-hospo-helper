import { NextRequest, NextResponse } from 'next/server'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { reopenNotRequiredGroup } from '@/lib/task-groups.server'

interface Params {
  params: { id: string }
}

// Reopen the rows a bulk "mark group NOT REQUIRED" action wrote for one group,
// today only. Only rows carrying that action's groupActionId are retracted, so
// a normally-completed task in the same group is never touched.
export async function POST(req: NextRequest, { params }: Params) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.tasks.view')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json().catch(() => ({}))
  const result = await reopenNotRequiredGroup({
    staffId: session.staffId,
    venueId: session.venueId,
    departmentId: session.departmentId,
    checklistId: params.id,
    groupLabel: typeof body.groupLabel === 'string' ? body.groupLabel : '',
  })

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status })
  }

  return NextResponse.json({ reopened: result.reopened, untouched: result.untouched })
}
