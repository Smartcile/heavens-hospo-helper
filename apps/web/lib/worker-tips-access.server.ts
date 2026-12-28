import type { WorkerSession } from '@hospo-ops/types'
import { resolveWorkerAccessForSession } from '@/lib/worker-access.server'
import {
  EMPTY_WORKER_TIPS_ACCESS,
  resolveWorkerTipsAccess,
  type WorkerTipsAccess,
} from '@/lib/worker-tips-access'

/** Phone capabilities for the TIPS desk, from the assigned Worker Profile. */
export async function workerTipsAccess(session: WorkerSession | null): Promise<WorkerTipsAccess> {
  if (!session) return { ...EMPTY_WORKER_TIPS_ACCESS }
  const access = await resolveWorkerAccessForSession(session)
  return resolveWorkerTipsAccess(access.allowedKeys)
}
