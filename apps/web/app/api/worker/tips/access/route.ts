import { NextResponse } from 'next/server'
import { getWorkerSession } from '@/lib/worker-session'
import { workerTipsAccess } from '@/lib/worker-tips-access.server'

/**
 * GET /api/worker/tips/access — managers/admins only. Returns the three
 * additive capabilities: view (`allowed`), approve and issue.
 */
export async function GET() {
  const access = await workerTipsAccess(await getWorkerSession())
  return NextResponse.json(access)
}
