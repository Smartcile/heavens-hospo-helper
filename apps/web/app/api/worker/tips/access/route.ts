import { NextResponse } from 'next/server'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { workerTipsAccess } from '@/lib/worker-tips-access.server'

/**
 * GET /api/worker/tips/access — managers/admins only. Returns the three
 * additive capabilities: view (`allowed`), approve and issue.
 */
export async function GET() {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.tips.view')
  if (guardDenied) return guardDenied
  const access = await workerTipsAccess(session)
  return NextResponse.json(access)
}
