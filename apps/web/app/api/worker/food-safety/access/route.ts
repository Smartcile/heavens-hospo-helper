import { NextResponse } from 'next/server'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { workerFoodSafetyAccessForVenue } from '@/lib/food-safety-records.server'

// Dashboard gate (#406): the FOOD SAFETY tile appears only when the venue has
// turned the worker records screen on. Off by default.
export async function GET() {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.food-safety.view')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const access = await workerFoodSafetyAccessForVenue(session.venueId)
  return NextResponse.json({ enabled: access.enabled })
}
