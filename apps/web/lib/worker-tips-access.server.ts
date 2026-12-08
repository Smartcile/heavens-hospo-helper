import { prisma } from '@hospo-ops/db'
import type { WorkerSession } from '@hospo-ops/types'
import {
  EMPTY_WORKER_TIPS_ACCESS,
  resolveWorkerTipsAccess,
  type WorkerTipsAccess,
} from '@/lib/worker-tips-access'

/**
 * Phone capabilities for the TIPS desk. The worker session venue is the only
 * venue; a restricted manager's grants are read from the same table the admin
 * guard uses, so the dashboard tile, the page and every worker route agree.
 */
export async function workerTipsAccess(session: WorkerSession | null): Promise<WorkerTipsAccess> {
  if (!session) return { ...EMPTY_WORKER_TIPS_ACCESS }

  if (session.role === 'ADMIN') {
    return resolveWorkerTipsAccess({ role: 'ADMIN', restricted: false, grants: [] })
  }

  if (session.role === 'MANAGER') {
    const staff = await prisma.staff.findUnique({
      where: { id: session.staffId },
      select: { restricted: true },
    })
    const restricted = !!staff?.restricted
    const grants = restricted
      ? await prisma.staffPermission.findMany({
          where: { staffId: session.staffId, venueId: session.venueId, deletedAt: null },
          select: { permissionKey: true },
        })
      : []
    return resolveWorkerTipsAccess({
      role: 'MANAGER',
      restricted,
      grants: grants.map((grant) => grant.permissionKey),
    })
  }

  return { ...EMPTY_WORKER_TIPS_ACCESS }
}
