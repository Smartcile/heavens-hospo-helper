import type { WorkerSession } from '@hospo-ops/types'
import { prisma } from '@hospo-ops/db'
import {
  EMPTY_WORKER_ACCESS,
  resolveWorkerAccess,
  workerAccessAllows,
  type WorkerAccess,
  type WorkerProfileAssignment,
} from '@/lib/worker-access'

async function loadWorkerAccessRow(staffId: string, venueId: string) {
  return prisma.staff.findUnique({
    where: { id: staffId },
    select: {
      deletedAt: true,
      isActive: true,
      workerProfileAssignments: {
        where: { venueId, deletedAt: null },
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
}

function accessFromRow(row: Awaited<ReturnType<typeof loadWorkerAccessRow>>): WorkerAccess {
  if (!row || row.deletedAt || !row.isActive) return { ...EMPTY_WORKER_ACCESS }

  const assignment = (row.workerProfileAssignments ?? [])[0] ?? null
  if (!assignment) return { ...EMPTY_WORKER_ACCESS }

  const profileRow = assignment.profile
  if (!profileRow || profileRow.deletedAt || !profileRow.isActive) return { ...EMPTY_WORKER_ACCESS }

  const profile: WorkerProfileAssignment = {
    name: profileRow.name,
    permissionKeys: profileRow.permissions.map((permission) => permission.permissionKey),
  }
  return resolveWorkerAccess({ profile })
}

/**
 * Resolve a staff member's effective worker-app access at ONE venue from the
 * live Worker Profile assigned there. Used by the session resolver and by the
 * shared staff summary (which reports the viewer's worker keys on the phone
 * route). No live assignment = deny all (#631).
 */
export async function resolveWorkerAccessForStaff(
  staffId: string,
  venueId: string,
): Promise<WorkerAccess> {
  if (!staffId || !venueId) return { ...EMPTY_WORKER_ACCESS }
  const row = await loadWorkerAccessRow(staffId, venueId)
  return accessFromRow(row)
}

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
  return resolveWorkerAccessForStaff(session.staffId, session.venueId)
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
