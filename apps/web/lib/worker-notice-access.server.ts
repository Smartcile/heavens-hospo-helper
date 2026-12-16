import type { WorkerSession } from '@hospo-ops/types'
import { effectiveGrants } from '@/lib/permissions'
import {
  EMPTY_WORKER_NOTICE_ACCESS,
  FULL_WORKER_NOTICE_ACCESS,
  resolveWorkerNoticeAccess,
  type WorkerNoticeAccess,
} from '@/lib/worker-notice-access'

/** Resolve a worker's notice authoring flags from their effective grants. */
export async function workerNoticeAccess(session: WorkerSession | null): Promise<WorkerNoticeAccess> {
  if (!session) return { ...EMPTY_WORKER_NOTICE_ACCESS }
  if (session.role === 'ADMIN') return { ...FULL_WORKER_NOTICE_ACCESS }
  if (session.role !== 'MANAGER' && session.role !== 'STAFF') {
    return { ...EMPTY_WORKER_NOTICE_ACCESS }
  }

  const access = await effectiveGrants(session.staffId, session.venueId)
  return resolveWorkerNoticeAccess(session.role, access.restricted, access.grants)
}
