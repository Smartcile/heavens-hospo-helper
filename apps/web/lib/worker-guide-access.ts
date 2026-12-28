import type { WorkerSession } from '@hospo-ops/types'
import { workerProfileAllows } from '@/lib/worker-access.server'

// Worker-side Playbook authoring (#631). Profile-only: the assigned Worker
// Profile's `worker.guides.author` key grants create/edit/publish/assign, and
// `worker.guides.view` lets the holder see the whole venue's warnings.

export interface WorkerGuideAccess {
  canEdit: boolean
  canPublish: boolean
}

export async function workerGuideAccess(session: WorkerSession | null): Promise<WorkerGuideAccess> {
  if (!session) return { canEdit: false, canPublish: false }
  const canEdit = await workerProfileAllows(session, 'worker.guides.author')
  return { canEdit, canPublish: canEdit }
}

/** Marking SOMEONE ELSE for retraining needs the author key. */
export async function workerMayAssignTraining(session: WorkerSession | null): Promise<boolean> {
  if (!session) return false
  return workerProfileAllows(session, 'worker.guides.author')
}

/** Seeing the whole venue's warnings needs the guides view key. */
export async function workerMayViewAllTraining(session: WorkerSession | null): Promise<boolean> {
  if (!session) return false
  return workerProfileAllows(session, 'worker.guides.view')
}
