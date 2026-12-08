import { prisma } from '@hospo-ops/db'
import type { WorkerSession } from '@hospo-ops/types'
import {
  EMPTY_WORKER_NOTICE_ACCESS,
  resolveWorkerNoticeAccess,
  type WorkerNoticeAccess,
} from '@/lib/worker-notice-access'

/** Resolve a worker's notice authoring flags from their role + `Staff.restricted` + grants. */
export async function workerNoticeAccess(session: WorkerSession | null): Promise<WorkerNoticeAccess> {
  if (!session) return { ...EMPTY_WORKER_NOTICE_ACCESS }
  if (session.role === 'ADMIN') return resolveWorkerNoticeAccess(session.role, false, [])

  const staff = await prisma.staff.findUnique({
    where: { id: session.staffId },
    select: { restricted: true },
  })
  if (!staff) return { ...EMPTY_WORKER_NOTICE_ACCESS }

  if (session.role === 'MANAGER' && !staff.restricted) {
    return resolveWorkerNoticeAccess(session.role, false, [])
  }

  const grants = await prisma.staffPermission.findMany({
    where: { staffId: session.staffId, venueId: session.venueId, deletedAt: null },
    select: { permissionKey: true },
  })
  return resolveWorkerNoticeAccess(
    session.role,
    staff.restricted,
    grants.map((g) => g.permissionKey),
  )
}
