import type { WorkerSession } from '@hospo-ops/types'
import { prisma } from '@hospo-ops/db'
import { effectiveGrants } from '@/lib/permissions'
import {
  baselineWorkerKeys,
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
 * profile at each venue.
 */
export async function resolveWorkerAccessForSession(
  session: WorkerSession | null,
): Promise<WorkerAccess> {
  if (!session) return { ...EMPTY_WORKER_ACCESS }

  const staff = await prisma.staff.findUnique({
    where: { id: session.staffId },
    select: {
      role: true,
      restricted: true,
      workProfile: true,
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

  if (staff.workProfile === 'ADMIN_ONLY') {
    return resolveWorkerAccess({
      role: staff.role,
      restricted: true,
      workProfile: staff.workProfile,
      profile: null,
    })
  }

  const grants =
    staff.role === 'ADMIN'
      ? { restricted: false, grants: [] as string[] }
      : await effectiveGrants(session.staffId, session.venueId)

  const assignment = (staff.workerProfileAssignments ?? [])[0] ?? null
  let profile: WorkerProfileAssignment | null = null
  if (assignment) {
    const row = assignment.profile
    if (!row || row.deletedAt || !row.isActive) {
      // An assignment pointing at a missing/deleted profile fails closed rather
      // than silently restoring default access.
      return { allowedKeys: [], profileName: null, isDefault: false, isAdminOverride: false }
    }
    profile = {
      name: row.name,
      permissionKeys: row.permissions.map((permission) => permission.permissionKey),
    }
  }

  return resolveWorkerAccess({
    role: staff.role,
    restricted: grants.restricted,
    workProfile: staff.workProfile,
    grants: grants.grants,
    profile,
  })
}

/** True when the worker profile layer allows `key` for this session. */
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

/**
 * The baseline worker keys for a staff member at a venue (used by the admin
 * Access drawer to preview effective keys when a profile is selected).
 */
export async function workerBaselineKeysForStaff(
  staffId: string,
  venueId: string,
  role?: string | null,
): Promise<string[]> {
  let staffRole = role ?? null
  let staffRestricted: boolean | undefined
  if (!staffRole) {
    const staff = await prisma.staff.findUnique({
      where: { id: staffId },
      select: { role: true, restricted: true },
    })
    staffRole = staff?.role ?? null
    staffRestricted = staff?.restricted
  }
  if (staffRole === 'ADMIN') return baselineWorkerKeys({ role: 'ADMIN', restricted: false })
  const grants = await effectiveGrants(staffId, venueId)
  return baselineWorkerKeys({
    role: staffRole,
    restricted: staffRestricted ?? grants.restricted,
    grants: grants.grants,
  })
}

export { baselineWorkerKeys }
