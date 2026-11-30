import { NextRequest, NextResponse } from 'next/server'
import { getWorkerSession } from '@/lib/worker-session'
import { workerGuideAccess, workerMayAssignTraining } from '@/lib/worker-guide-access'
import { previewGuideRetrain, scheduleGuideRetrain } from '@/lib/guide-retrain.server'

interface Params {
  params: { id: string }
}

// Worker mirror of the admin retrain routes: the same preview and schedule, but
// only for managers/admins or someone with the ASSIGN grant. A floor editor can
// save content and is never shown a dead prompt.
export async function GET(_req: NextRequest, { params }: Params) {
  const session = await getWorkerSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const access = await workerGuideAccess(session)
  if (!access.canEdit) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const [preview, canAssign] = await Promise.all([
    previewGuideRetrain({ venueId: session.venueId, guideId: params.id }),
    workerMayAssignTraining(session),
  ])
  if (!preview) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return NextResponse.json({ ...preview, canAssign })
}

export async function POST(req: NextRequest, { params }: Params) {
  const session = await getWorkerSession()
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
