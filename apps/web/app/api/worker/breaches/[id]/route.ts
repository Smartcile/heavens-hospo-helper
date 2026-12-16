import { NextRequest, NextResponse } from 'next/server'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import {
  acknowledgeStaffBreach,
  transitionStaffBreach,
} from '@/lib/staff-breach.server'
import { workerStaffBreachAccess } from '@/lib/worker-staff-breach-access.server'

/**
 * PATCH /api/worker/breaches/[id]
 *   { action: 'ACK' }              → the subject confirms their own record
 *   { action: 'RESOLVE', note }    → a manager closes it (note required)
 *   { action: 'REOPEN' }           → a manager reopens a resolved record
 *
 * The acknowledgement never changes the status, so a manager can resolve
 * without waiting for the person to tap ACK.
 */
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.breaches.view')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = (await req.json().catch(() => null)) as
    | { action?: unknown; note?: unknown }
    | null
  const action =
    typeof body?.action === 'string' ? body.action.trim().toUpperCase() : ''

  if (action === 'ACK') {
    const result = await acknowledgeStaffBreach({
      id: params.id,
      venueId: session.venueId,
      staffId: session.staffId,
    })
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
    return NextResponse.json({ breach: result.breach, already: result.already })
  }

  if (action !== 'RESOLVE' && action !== 'REOPEN') {
    return NextResponse.json({ error: 'CHOOSE ACK, RESOLVE OR REOPEN' }, { status: 400 })
  }

  const access = await workerStaffBreachAccess(session)
  if (!access.canResolve) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const result = await transitionStaffBreach({
    id: params.id,
    venueId: session.venueId,
    action,
    byId: session.staffId,
    note: typeof body?.note === 'string' ? body.note : null,
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ breach: result.breach })
}
