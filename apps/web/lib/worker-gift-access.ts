import type { WorkerSession } from '@hospo-ops/types'
import { effectiveGrants } from './permissions'
import { workerProfileAllows } from './worker-access.server'

// Worker gift-card issuing is gated by the SAME access-control grants an
// admin sets on the Staff page (ACCESS → PERFORMANCE → GIFT CARDS → ISSUE).
// Managers/admins may use it from the worker app too; a restricted manager
// (including one holding a custom access role) and floor STAFF need the
// explicit grant.

export async function workerMayIssueGiftCards(session: WorkerSession | null): Promise<boolean> {
  if (!session) return false
  if (session.role === 'ADMIN') return true
  if (session.role !== 'MANAGER' && session.role !== 'STAFF') return false

  const access = await effectiveGrants(session.staffId, session.venueId)
  if (session.role === 'MANAGER' && !access.restricted) return true
  const allowed = access.grants.includes('performance.giftcards.issue')
  if (!allowed) return false
  // Profiles only narrow the baseline (#450).
  return workerProfileAllows(session, 'worker.giftcards.issue')
}

/**
 * Managers/admins may do everything on the phone (look up, redeem, reset a
 * card back to DRAFT for reuse). A restricted manager (including a custom
 * access role) must hold the explicit `performance.giftcards.redeem` grant
 * (same permission the admin reset route requires). ADMIN always bypasses and
 * an unrestricted MANAGER keeps the legacy full-access rule.
 */
export async function workerMayManageGiftCards(session: WorkerSession | null): Promise<boolean> {
  if (!session) return false
  if (session.role === 'ADMIN') return true
  if (session.role !== 'MANAGER') return false

  const access = await effectiveGrants(session.staffId, session.venueId)
  if (!access.restricted) return true
  const allowed = access.grants.includes('performance.giftcards.redeem')
  if (!allowed) return false
  // Profiles only narrow the baseline (#450).
  return workerProfileAllows(session, 'worker.giftcards.issue')
}
