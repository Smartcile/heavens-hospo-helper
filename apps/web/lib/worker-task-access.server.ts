import type { WorkerSession } from '@hospo-ops/types'
import { resolveWorkerAccessForSession } from '@/lib/worker-access.server'
import {
  EMPTY_WORKER_TASK_ACCESS,
  resolveWorkerTaskAccess,
  type WorkerTaskAccess,
} from '@/lib/worker-task-access'

export async function workerTaskAccess(session: WorkerSession | null): Promise<WorkerTaskAccess> {
  if (!session) return { ...EMPTY_WORKER_TASK_ACCESS }
  const access = await resolveWorkerAccessForSession(session)
  return resolveWorkerTaskAccess(access.allowedKeys)
}
