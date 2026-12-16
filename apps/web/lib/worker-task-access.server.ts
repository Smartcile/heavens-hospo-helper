import type { WorkerSession } from '@hospo-ops/types'
import { effectiveGrants } from '@/lib/permissions'
import { workerProfileAllows } from '@/lib/worker-access.server'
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
  // Unrestricted managers bypass worker profiles (literal override, #450).
  if (session.role === 'MANAGER' && !access.restricted) {
    return { ...FULL_WORKER_TASK_ACCESS }
  }
  const result = resolveWorkerTaskAccess(session.role, access.grants, access.restricted)
  if (!result.canAuthor) return result
  // Profiles only narrow the baseline: without the author key nothing is editable.
  if (!(await workerProfileAllows(session, 'worker.tasks.author'))) {
    return { ...EMPTY_WORKER_TASK_ACCESS }
  }
  return result
}
