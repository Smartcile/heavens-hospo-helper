import type { WorkerSession } from '@hospo-ops/types'
import { resolveWorkerAccessForSession } from '@/lib/worker-access.server'
import {
  EMPTY_WORKER_NOTICE_ACCESS,
  resolveWorkerNoticeAccessFromKeys,
  type WorkerNoticeAccess,
} from '@/lib/worker-notice-access'

/** Resolve a worker's notice authoring flags from their assigned profile. */
export async function workerNoticeAccess(session: WorkerSession | null): Promise<WorkerNoticeAccess> {
  if (!session) return { ...EMPTY_WORKER_NOTICE_ACCESS }
  const access = await resolveWorkerAccessForSession(session)
  return resolveWorkerNoticeAccessFromKeys(access.allowedKeys)
}
