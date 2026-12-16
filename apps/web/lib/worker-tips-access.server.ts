import type { WorkerSession } from '@hospo-ops/types'
import { effectiveGrants } from '@/lib/permissions'
import {
  EMPTY_WORKER_TIPS_ACCESS,
  resolveWorkerTipsAccess,
  type WorkerTipsAccess,
} from '@/lib/worker-tips-access'

/**
 * Phone capabilities for the TIPS desk. The worker session venue is the only
 * venue; effective grants (custom role keys union manual StaffPermission rows)
 * come from the same resolver the admin guard uses, so the dashboard tile, the
 * page and every worker route agree.
 */
export async function workerTipsAccess(session: WorkerSession | null): Promise<WorkerTipsAccess> {
  if (!session) return { ...EMPTY_WORKER_TIPS_ACCESS }

  if (session.role === 'ADMIN') {
    return resolveWorkerTipsAccess({ role: 'ADMIN', restricted: false, grants: [] })
  }

  if (session.role === 'MANAGER') {
    const access = await effectiveGrants(session.staffId, session.venueId)
    return resolveWorkerTipsAccess({
      role: 'MANAGER',
      restricted: access.restricted,
      grants: access.grants,
    })
  }

  return { ...EMPTY_WORKER_TIPS_ACCESS }
}
