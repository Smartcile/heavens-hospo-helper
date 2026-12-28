import type { WorkerSession } from '@hospo-ops/types'
import { workerProfileAllows } from '@/lib/worker-access.server'

// Worker event management (#631). Profile-only: the assigned Worker Profile's
// `worker.events.manage` key grants creating and editing events from the
// worker app.

export async function workerMayManageEvents(session: WorkerSession | null): Promise<boolean> {
  if (!session) return false
  return workerProfileAllows(session, 'worker.events.manage')
}
