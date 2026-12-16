import type { WorkerSession } from '@hospo-ops/types'
import { effectiveGrants } from '@/lib/permissions'
import { resolveWorkerAccessForSession } from '@/lib/worker-access.server'
import {
  EMPTY_WORKER_NOTICE_ACCESS,
  FULL_WORKER_NOTICE_ACCESS,
  resolveWorkerNoticeAccess,
  type WorkerNoticeAccess,
} from '@/lib/worker-notice-access'

/** Resolve a worker's notice authoring flags from their effective grants. */
export async function workerNoticeAccess(session: WorkerSession | null): Promise<WorkerNoticeAccess> {
  if (!session) return { ...EMPTY_WORKER_NOTICE_ACCESS }
  if (session.role === 'ADMIN') return { ...FULL_WORKER_NOTICE_ACCESS }
  if (session.role !== 'MANAGER' && session.role !== 'STAFF') {
    return { ...EMPTY_WORKER_NOTICE_ACCESS }
  }

  const access = await effectiveGrants(session.staffId, session.venueId)
  const result = resolveWorkerNoticeAccess(session.role, access.restricted, access.grants)
  if (session.role === 'MANAGER' && !access.restricted) return result
  if (!result.canView && !result.canPost && !result.canDelete) return result
  // Profiles only narrow the baseline (#450).
  const profile = await resolveWorkerAccessForSession(session)
  const allowed = new Set(profile.allowedKeys)
  return {
    canView: result.canView && allowed.has('worker.notices.view'),
    canPost: result.canPost && allowed.has('worker.notices.manage'),
    canDelete: result.canDelete && allowed.has('worker.notices.manage'),
  }
}
