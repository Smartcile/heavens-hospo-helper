import type { WorkerSession } from '@hospo-ops/types'
import { effectiveGrants } from './permissions'
import { workerProfileAllows } from './worker-access.server'

// Worker-side Playbook authoring mirrors the EVENTS/GIFT CARD pattern: the same
// effective grants an admin sets on the Staff page (ACCESS → TRAINING /
// PLAYBOOK). ADMIN and an unrestricted MANAGER always pass; a restricted
// manager (including one holding a custom access role) and floor STAFF need an
// explicit grant.

const EDIT_KEYS = ['training.playbook.create', 'training.playbook.edit']
const PUBLISH_KEYS = ['training.playbook.publish']
const VIEW_KEYS = ['training.playbook.view']
const ASSIGN_KEYS = ['training.playbook.assign']

export interface WorkerGuideAccess {
  canEdit: boolean
  canPublish: boolean
}

export async function workerGuideAccess(session: WorkerSession | null): Promise<WorkerGuideAccess> {
  if (!session) return { canEdit: false, canPublish: false }
  if (session.role === 'ADMIN') return { canEdit: true, canPublish: true }
  if (session.role !== 'MANAGER' && session.role !== 'STAFF') {
    return { canEdit: false, canPublish: false }
  }
  const access = await effectiveGrants(session.staffId, session.venueId)
  if (session.role === 'MANAGER' && !access.restricted) {
    return { canEdit: true, canPublish: true }
  }
  const set = new Set(access.grants)
  const canEdit = EDIT_KEYS.some((key) => set.has(key))
  const canPublish = PUBLISH_KEYS.some((key) => set.has(key))
  if (!canEdit && !canPublish) return { canEdit: false, canPublish: false }
  // Profiles only narrow the baseline (#450).
  if (!(await workerProfileAllows(session, 'worker.guides.author'))) {
    return { canEdit: false, canPublish: false }
  }
  return { canEdit, canPublish }
}

/**
 * Marking SOMEONE ELSE for retraining needs the ASSIGN / SIGN-OFF grant (the
 * same one the admin sign-off route uses). Managers/admins with full access
 * always pass.
 */
export async function workerMayAssignTraining(session: WorkerSession | null): Promise<boolean> {
  if (!session) return false
  if (session.role === 'ADMIN') return true
  if (session.role !== 'MANAGER' && session.role !== 'STAFF') return false
  const access = await effectiveGrants(session.staffId, session.venueId)
  if (session.role === 'MANAGER' && !access.restricted) return true
  const set = new Set(access.grants)
  const allowed = ASSIGN_KEYS.some((key) => set.has(key))
  if (!allowed) return false
  return workerProfileAllows(session, 'worker.guides.author')
}

/**
 * Seeing the whole venue's warnings needs the PLAYBOOK VIEW grant; everyone
 * else may only see their own warnings. Managers/admins with full access
 * always pass.
 */
export async function workerMayViewAllTraining(session: WorkerSession | null): Promise<boolean> {
  if (!session) return false
  if (session.role === 'ADMIN') return true
  if (session.role !== 'MANAGER' && session.role !== 'STAFF') return false
  const access = await effectiveGrants(session.staffId, session.venueId)
  if (session.role === 'MANAGER' && !access.restricted) return true
  const set = new Set(access.grants)
  const allowed = VIEW_KEYS.some((key) => set.has(key))
  if (!allowed) return false
  return workerProfileAllows(session, 'worker.guides.view')
}
