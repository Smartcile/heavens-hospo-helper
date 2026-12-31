import { NextResponse } from 'next/server'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { resolveWorkerAccessForStaff } from '@/lib/worker-access.server'
import { staffSummaryForVenue } from '@/lib/staff-directory.server'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

// One person's summary for the worker staff directory. Sections the viewer may
// not see are stripped server-side and render as NO ACCESS; the session venue
// is the only venue. The viewer's resolved worker keys gate the contact box and
// LOG CALL (contact viewer vs call-only worker).
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.team.view')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const access = await resolveWorkerAccessForStaff(session.staffId, session.venueId)
  const summary = await staffSummaryForVenue(session.venueId, params.id, {
    staffId: session.staffId,
    viewerWorkerKeys: access.allowedKeys,
  })
  if (!summary) {
    return NextResponse.json({ error: 'STAFF NOT FOUND' }, { status: 404, headers: NO_STORE })
  }
  return NextResponse.json(summary, { headers: NO_STORE })
}
