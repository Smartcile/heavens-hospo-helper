import type { WorkerSession } from '@hospo-ops/types'
import { resolveWorkerAccessForSession } from '@/lib/worker-access.server'

// Worker-side breach-notice access (#631). Profile-only: `worker.breach-notices.view`
// lets a worker submit and view their own notices; `worker.breach-notices.review`
// grants the venue-wide queue and the WAIVE / DECLINE / MARK PAID / CLIENT
// notice actions.

export interface WorkerBreachAccess {
  allowed: boolean
  /** Whole-venue queue vs the person's own submissions. */
  venueWide: boolean
  /** May WAIVE / DECLINE / MARK PAID and record CLIENT notices. */
  canReview: boolean
  canSubmitClient: boolean
}

const DENIED: WorkerBreachAccess = {
  allowed: false,
  venueWide: false,
  canReview: false,
  canSubmitClient: false,
}

export function resolveWorkerBreachAccess(allowedKeys: readonly string[]): WorkerBreachAccess {
  const set = new Set(allowedKeys)
  if (!set.has('worker.breach-notices.view')) return DENIED
  const canReview = set.has('worker.breach-notices.review')
  return {
    allowed: true,
    venueWide: canReview,
    canReview,
    canSubmitClient: canReview,
  }
}

export async function workerBreachAccess(session: WorkerSession | null): Promise<WorkerBreachAccess> {
  if (!session) return DENIED
  const access = await resolveWorkerAccessForSession(session)
  return resolveWorkerBreachAccess(access.allowedKeys)
}
