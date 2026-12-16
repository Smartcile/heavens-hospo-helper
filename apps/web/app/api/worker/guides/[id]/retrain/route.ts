import { NextRequest, NextResponse } from 'next/server'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { workerMayAssignTraining } from '@/lib/worker-guide-access'
import { previewGuideRetrain, scheduleGuideRetrain } from '@/lib/guide-retrain.server'

interface Params {
  params: { id: string }
}

// Worker mirror of the admin retrain routes: the same preview and schedule, but
// only for managers/admins or someone with the ASSIGN grant. The preview names
// people and their completion dates, so it uses the SAME gate as scheduling — a
// floor editor can save content and is never shown a dead prompt or this list.
export async function GET(_req: NextRequest, { params }: Params) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.guides.author')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!(await workerMayAssignTraining(session))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const preview = await previewGuideRetrain({ venueId: session.venueId, guideId: params.id })
  if (!preview) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return NextResponse.json({ ...preview, canAssign: true })
}

export async function POST(req: NextRequest, { params }: Params) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.guides.author')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!(await workerMayAssignTraining(session))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = await req.json().catch(() => ({}))
  const result = await scheduleGuideRetrain({
    venueId: session.venueId,
    guideId: params.id,
    requestedById: session.staffId,
    summary: typeof body?.summary === 'string' ? body.summary : null,
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json(result)
}
