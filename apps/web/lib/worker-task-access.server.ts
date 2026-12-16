import type { WorkerSession } from '@hospo-ops/types'
import { effectiveGrants } from '@/lib/permissions'
import {
  EMPTY_WORKER_TASK_ACCESS,
  FULL_WORKER_TASK_ACCESS,
  resolveWorkerTaskAccess,
  type WorkerTaskAccess,
} from '@/lib/worker-task-access'

export async function workerTaskAccess(session: WorkerSession | null): Promise<WorkerTaskAccess> {
  if (!session) return { ...EMPTY_WORKER_TASK_ACCESS }
  if (session.role === 'ADMIN') return { ...FULL_WORKER_TASK_ACCESS }
  if (session.role !== 'MANAGER' && session.role !== 'STAFF') {
    return { ...EMPTY_WORKER_TASK_ACCESS }
  }

  const access = await effectiveGrants(session.staffId, session.venueId)
  return resolveWorkerTaskAccess(session.role, access.grants, access.restricted)
}
