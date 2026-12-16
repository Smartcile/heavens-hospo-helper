import { NextResponse } from 'next/server'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { workerStaffBreachAccess } from '@/lib/worker-staff-breach-access.server'

/** GET /api/worker/breaches/access — dashboard tile + screen capabilities. */
export async function GET() {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.breaches.view')
  if (guardDenied) return guardDenied
  const access = await workerStaffBreachAccess(session)
  return NextResponse.json(access)
}
