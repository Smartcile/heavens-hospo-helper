import { NextResponse } from 'next/server'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { workerMayIssueGiftCards } from '@/lib/worker-gift-access'

/** GET /api/worker/giftcards/access — can this worker issue gift cards? */
export async function GET() {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.giftcards.view')
  if (guardDenied) return guardDenied
  const allowed = await workerMayIssueGiftCards(session)
  return NextResponse.json({ allowed })
}
