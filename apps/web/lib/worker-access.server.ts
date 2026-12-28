import type { WorkerSession } from '@hospo-ops/types'
import { prisma } from '@hospo-ops/db'
import {
  EMPTY_WORKER_ACCESS,
  resolveWorkerAccess,
  workerAccessAllows,
  type WorkerAccess,
  type WorkerProfileAssignment,
} from '@/lib/worker-access'

/**
 * Resolve a worker session's effective worker-app access from the database on
 * every request (no worker JWT shape change), so profile / assignment edits
 * apply on the next request. The live profile is looked up by
 * `(staffId, session.venueId)` — a shared staff member can have a different
 * profile at each venue. No live assignment = deny all (#631).
 */
export async function resolveWorkerAccessForSession(
  session: WorkerSession | null,
): Promise<WorkerAccess> {
  if (!session) return { ...EMPTY_WORKER_ACCESS }

  const staff = await prisma.staff.findUnique({
    where: { id: session.staffId },
    select: {
      deletedAt: true,
      isActive: true,
      workerProfileAssignments: {
        where: { venueId: session.venueId, deletedAt: null },
        select: {
          profile: {
            select: {
              id: true,
              name: true,
              isActive: true,
              deletedAt: true,
              permissions: {
                where: { deletedAt: null },
                select: { permissionKey: true },
              },
            },
          },
        },
      },
    },
  })
  if (!staff || staff.deletedAt || !staff.isActive) return { ...EMPTY_WORKER_ACCESS }

  const assignment = (staff.workerProfileAssignments ?? [])[0] ?? null
  if (!assignment) return { ...EMPTY_WORKER_ACCESS }

  const row = assignment.profile
  if (!row || row.deletedAt || !row.isActive) return { ...EMPTY_WORKER_ACCESS }

  const profile: WorkerProfileAssignment = {
    name: row.name,
    permissionKeys: row.permissions.map((permission) => permission.permissionKey),
  }
  return resolveWorkerAccess({ profile })
}

/** True when the assigned worker profile allows `key` for this session. */
export async function workerProfileAllows(
  session: WorkerSession | null,
  key: string,
): Promise<boolean> {
  if (!session) return false
  const access = await resolveWorkerAccessForSession(session)
  return workerAccessAllows(access, key)
}

/** Server-page helper: may this worker session open the page for `key`? */
export async function workerPageAllowed(
  session: WorkerSession | null,
  key: string,
): Promise<boolean> {
  return workerProfileAllows(session, key)
}

export { EMPTY_WORKER_ACCESS }
