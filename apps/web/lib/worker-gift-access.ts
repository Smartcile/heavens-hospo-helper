import type { WorkerSession } from '@hospo-ops/types'
import { workerProfileAllows } from '@/lib/worker-access.server'

// Worker gift-card issuing/reset (#631). Profile-only: the assigned Worker
// Profile's `worker.giftcards.issue` key grants issue, redeem and reset from
// the worker app.

export async function workerMayIssueGiftCards(session: WorkerSession | null): Promise<boolean> {
  if (!session) return false
  return workerProfileAllows(session, 'worker.giftcards.issue')
}

export async function workerMayManageGiftCards(session: WorkerSession | null): Promise<boolean> {
  if (!session) return false
  return workerProfileAllows(session, 'worker.giftcards.issue')
}
