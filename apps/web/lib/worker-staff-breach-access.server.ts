import { prisma } from '@hospo-ops/db'
import type { WorkerSession } from '@hospo-ops/types'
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
    return resolveWorkerStaffBreachAccess({
      role: 'MANAGER',
      restricted,
      grants: grants.map((grant) => grant.permissionKey),
      hasOwnRecord,
    })
  }

  return resolveWorkerStaffBreachAccess({
    role: session.role,
    restricted: false,
    grants: [],
    hasOwnRecord,
  })
}
