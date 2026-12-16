import type { WorkerSession } from '@hospo-ops/types'
import { effectiveGrants } from '@/lib/permissions'
import { resolveWorkerAccessForSession } from '@/lib/worker-access.server'
import {
  EMPTY_WORKER_STAFF_BREACH_ACCESS,
  resolveWorkerStaffBreachAccess,
  type WorkerStaffBreachAccess,
} from '@/lib/worker-staff-breach-access'
import { ownBreachSummary } from '@/lib/staff-breach.server'

/**
 * Phone capabilities for the staff CONDUCT breach register. The session venue
 * is the only venue; `hasOwnRecord` comes from the same table the "my record"
 * view reads, so the dashboard tile can never advertise an empty screen.
 */
export async function workerStaffBreachAccess(
  session: WorkerSession | null,
): Promise<WorkerStaffBreachAccess> {
  if (!session) return { ...EMPTY_WORKER_STAFF_BREACH_ACCESS }

  const own = await ownBreachSummary(session.venueId, session.staffId)
  const hasOwnRecord = own.total > 0

  if (session.role === 'ADMIN') {
    return resolveWorkerStaffBreachAccess({
      role: 'ADMIN',
      restricted: false,
      grants: [],
      hasOwnRecord,
    })
  }

  if (session.role === 'MANAGER') {
    const access = await effectiveGrants(session.staffId, session.venueId)
    const baseline = resolveWorkerStaffBreachAccess({
      role: 'MANAGER',
      restricted: access.restricted,
      grants: access.grants,
      hasOwnRecord,
    })
    if (!access.restricted) return baseline
    if (!baseline.allowed && !baseline.canViewAll && !baseline.canCreate && !baseline.canResolve) {
      return baseline
    }
    const profile = await resolveWorkerAccessForSession(session)
    if (!profile.allowedKeys.includes('worker.breaches.view')) {
      return { ...EMPTY_WORKER_STAFF_BREACH_ACCESS, hasOwnRecord }
    }
    return baseline
  }

  const baseline = resolveWorkerStaffBreachAccess({
    role: session.role,
    restricted: false,
    grants: [],
    hasOwnRecord,
  })
  if (!baseline.allowed) return baseline
  const profile = await resolveWorkerAccessForSession(session)
  if (!profile.allowedKeys.includes('worker.breaches.view')) {
    return { ...EMPTY_WORKER_STAFF_BREACH_ACCESS, hasOwnRecord }
  }
  return baseline
}
