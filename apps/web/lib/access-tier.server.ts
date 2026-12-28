// Derived access tier for legacy role-string consumers (calendar notification
// visibility, notice response visibility, summaries). #631 removed the
// software role; the tier is derived from the staff member's live Access Roles
// at a venue so the existing audience settings keep a meaning:
//   ADMIN   = a live role carries the system-level `settings.system.manage` key
//   MANAGER = any other live Access Role holder
//   STAFF   = no live Access Role (worker-app only)
import { prisma } from '@hospo-ops/db'

export type AccessTier = 'ADMIN' | 'MANAGER' | 'STAFF'

export interface AccessRoleTierAssignment {
  deletedAt?: Date | null
  role?: {
    deletedAt?: Date | null
    isActive?: boolean | null
    permissions?: ReadonlyArray<{ permissionKey?: string | null }> | null
  } | null
}

/** Derive the legacy tier from live Access Role assignments at one venue. */
export function accessTierFromRoleAssignments(
  assignments: ReadonlyArray<AccessRoleTierAssignment | null> | null | undefined,
): AccessTier {
  const live = (assignments ?? []).filter(
    (assignment): assignment is AccessRoleTierAssignment =>
      Boolean(assignment) &&
      assignment!.deletedAt == null &&
      Boolean(assignment!.role) &&
      assignment!.role!.deletedAt == null &&
      assignment!.role!.isActive !== false,
  )
  if (live.length === 0) return 'STAFF'
  if (
    live.some((assignment) =>
      (assignment.role!.permissions ?? []).some(
        (permission) => permission.permissionKey === 'settings.system.manage',
      ),
    )
  ) {
    return 'ADMIN'
  }
  return 'MANAGER'
}

/** UI-only tier derived from the login token's system-access capability. */
export function uiAccessRole(session: { user?: { systemAccess?: boolean } } | null | undefined): 'ADMIN' | 'MANAGER' {
  return session?.user?.systemAccess ? 'ADMIN' : 'MANAGER'
}

export async function staffAccessTier(
  staffId: string,
  venueId: string | null | undefined,
): Promise<AccessTier> {
  if (!staffId || !venueId) return 'STAFF'
  const staff = await prisma.staff.findUnique({
    where: { id: staffId },
    select: {
      deletedAt: true,
      isActive: true,
      accessRoles: {
        where: { deletedAt: null, venueId },
        select: {
          role: {
            select: {
              deletedAt: true,
              isActive: true,
              permissions: { select: { permissionKey: true } },
            },
          },
        },
      },
    },
  })
  if (!staff || staff.deletedAt || !staff.isActive) return 'STAFF'
  return accessTierFromRoleAssignments(staff.accessRoles)
}
