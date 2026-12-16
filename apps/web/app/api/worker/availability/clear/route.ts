import { NextResponse } from 'next/server'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'

// Clearing a day is a manager action. Workers edit the day (available /
// unavailable) instead; the admin clear route remains the only delete path.
export async function POST() {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.availability.view')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  return NextResponse.json(
    { error: 'CLEARING IS A MANAGER ACTION — EDIT THE DAY INSTEAD' },
    { status: 403 },
  )
}
