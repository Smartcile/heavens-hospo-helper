import type { WorkerSession } from '@hospo-ops/types'
import { effectiveGrants } from './permissions'
import { workerProfileAllows } from './worker-access.server'

// Worker event management is gated by the SAME effective grants an admin sets
// on the Staff page (ACCESS → EVENTS / BEO). Managers/admins with full access
// may create and edit events from the worker app; a restricted manager
// (including one holding a custom access role) and floor STAFF need an explicit
// grant of either CREATE or EDIT.

const EVENT_MANAGE_KEYS = ['events.events.create', 'events.events.edit']

export async function workerMayManageEvents(session: WorkerSession | null): Promise<boolean> {
  if (!session) return false
  if (session.role === 'ADMIN') return true
  if (session.role !== 'MANAGER' && session.role !== 'STAFF') return false

  const access = await effectiveGrants(session.staffId, session.venueId)
  if (session.role === 'MANAGER' && !access.restricted) return true
  const allowed = EVENT_MANAGE_KEYS.some((key) => access.grants.includes(key))
  if (!allowed) return false
  // Profiles only narrow the baseline (#450).
  return workerProfileAllows(session, 'worker.events.manage')
}
