import type { WorkerSession } from '@hospo-ops/types'
import { effectiveGrants } from './permissions'
import { resolveWorkerAccessForSession } from './worker-access.server'

// Worker-side breach-notice access. ANY worker may submit their own STAFF
// notice. Managers/admins see the venue queue and may record CLIENT notices;
// a restricted manager (or one holding a custom access role) needs the
// explicit `team.breaches.review` grant before they can decide a notice.

export interface WorkerBreachAccess {
  allowed: boolean
  /** Whole-venue queue (ADMIN/MANAGER) vs the person's own submissions. */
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

export async function workerBreachAccess(session: WorkerSession | null): Promise<WorkerBreachAccess> {
  if (!session) return DENIED

  if (session.role === 'ADMIN') {
    return { allowed: true, venueWide: true, canReview: true, canSubmitClient: true }
  }

  if (session.role === 'MANAGER') {
    const access = await effectiveGrants(session.staffId, session.venueId)
    const canReview =
      !access.restricted || access.grants.includes('team.breaches.review')
    if (!access.restricted) {
      return { allowed: true, venueWide: true, canReview, canSubmitClient: canReview }
    }
    // Profiles only narrow the baseline (#450).
    const profile = await resolveWorkerAccessForSession(session)
    const keys = new Set(profile.allowedKeys)
    if (!keys.has('worker.breach-notices.view')) return DENIED
    const review = canReview && keys.has('worker.breach-notices.review')
    return { allowed: true, venueWide: true, canReview: review, canSubmitClient: review }
  }

  // Any floor staff member may hand in their own notice (narrowed by profile).
  const profile = await resolveWorkerAccessForSession(session)
  if (!profile.allowedKeys.includes('worker.breach-notices.view')) return DENIED
  return { allowed: true, venueWide: false, canReview: false, canSubmitClient: false }
}
