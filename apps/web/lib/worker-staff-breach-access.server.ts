import type { WorkerSession } from '@hospo-ops/types'
import { resolveWorkerAccessForSession } from '@/lib/worker-access.server'
import {
  resolveWorkerStaffBreachAccessFromKeys,
  type WorkerStaffBreachAccess,
} from '@/lib/worker-staff-breach-access'
import { ownBreachSummary } from '@/lib/staff-breach.server'

/**
 * Phone capabilities for the staff CONDUCT breach register, from the assigned
 * Worker Profile. The session venue is the only venue; `hasOwnRecord` comes
 * from the same table the "my record" view reads.
 */
export async function workerStaffBreachAccess(
  session: WorkerSession | null,
): Promise<WorkerStaffBreachAccess> {
  if (!session) {
    return resolveWorkerStaffBreachAccessFromKeys([], false)
  }

  const [own, access] = await Promise.all([
    ownBreachSummary(session.venueId, session.staffId),
    resolveWorkerAccessForSession(session),
  ])
  return resolveWorkerStaffBreachAccessFromKeys(access.allowedKeys, own.total > 0)
}
