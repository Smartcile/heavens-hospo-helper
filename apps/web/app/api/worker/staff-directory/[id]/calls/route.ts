import { NextResponse } from 'next/server'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { createStaffCall } from '@/lib/staff-calls.server'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

// Log a staff call from the worker staff directory. Venue and caller always
// come from the worker session; the target must be in the session-venue
// directory scope (operational, not ADMIN_ONLY, not self). Calls are
// venue-scoped and never listed across venues.
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.team.call')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  let parsed: unknown
  try {
    parsed = await req.json()
  } catch {
    return NextResponse.json({ error: 'INVALID REQUEST BODY' }, { status: 422, headers: NO_STORE })
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return NextResponse.json({ error: 'INVALID REQUEST BODY' }, { status: 422, headers: NO_STORE })
  }
  const body = parsed as Record<string, unknown>

  const result = await createStaffCall({
    venueId: session.venueId,
    calledById: session.staffId,
    staffId: params.id,
    calledAt: body.calledAt,
    note: body.note,
  })
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error },
      { status: result.status, headers: NO_STORE },
    )
  }
  return NextResponse.json(result.call, { status: 201, headers: NO_STORE })
}
