// Staff access-role + worker-profile assignment helpers (#631). Shared by the
// staff POST/PUT routes and the data migration so the two cannot drift.
import { prisma } from '@hospo-ops/db'
import { parseRoleByVenue, type RoleByVenueEntry } from '@/lib/access-roles'
import {
  parseWorkerProfileByVenue,
  type WorkerProfileByVenueEntry,
} from '@/lib/worker-profiles'

export interface AssignedRoleGrant {
  venueId: string
  roleId: string
  permissionKeys: string[]
}

export type StaffAccessValidation =
  | {
      ok: true
      roleEntries: RoleByVenueEntry[]
      profileEntries: WorkerProfileByVenueEntry[]
      /** Permission keys carried by the roles being assigned, grouped by venue. */
      roleGrants: AssignedRoleGrant[]
    }
  | { ok: false; status: number; error: string }

/**
 * Validate per-venue access-role and worker-profile assignment lists before
 * anything is written. Roles/profiles must be live and belong to the venue;
 * venues must be ones this staff member belongs to (home + shared/live links).
 */
export async function validateStaffAccessAssignments(input: {
  accessRoleByVenue?: unknown
  workerProfileByVenue?: unknown
  allowedVenues: ReadonlySet<string>
}): Promise<StaffAccessValidation> {
  let roleEntries: RoleByVenueEntry[] = []
  const roleGrants: AssignedRoleGrant[] = []
  if (input.accessRoleByVenue !== undefined) {
    const parsed = parseRoleByVenue(input.accessRoleByVenue)
    if (parsed.error) return { ok: false, status: 422, error: parsed.error }
    roleEntries = parsed.entries
    for (const entry of roleEntries) {
      if (entry.roleId && !input.allowedVenues.has(entry.venueId)) {
        return { ok: false, status: 422, error: "ROLE VENUE IS NOT THIS STAFF MEMBER'S VENUE" }
      }
    }
    const roleIds = [...new Set(roleEntries.map((entry) => entry.roleId).filter((id): id is string => Boolean(id)))]
    const roleRows = roleIds.length
      ? await prisma.accessRole.findMany({
          where: { id: { in: roleIds }, deletedAt: null, isActive: true },
          select: {
            id: true,
            venueId: true,
            permissions: { select: { permissionKey: true } },
          },
        })
      : []
    const roleVenues = new Map(roleRows.map((role) => [role.id, role.venueId]))
    const roleKeys = new Map(
      roleRows.map((role) => [
        role.id,
        (role.permissions ?? []).map((permission) => permission.permissionKey),
      ]),
    )
    for (const entry of roleEntries) {
      if (!entry.roleId) continue
      const roleVenueId = roleVenues.get(entry.roleId)
      if (!roleVenueId) return { ok: false, status: 422, error: 'UNKNOWN ROLE' }
      if (roleVenueId !== entry.venueId) {
        return { ok: false, status: 422, error: 'ROLE DOES NOT BELONG TO THIS VENUE' }
      }
      const keys = roleKeys.get(entry.roleId) ?? []
      if (keys.length > 0) {
        roleGrants.push({ venueId: entry.venueId, roleId: entry.roleId, permissionKeys: keys })
      }
    }
  }

  let profileEntries: WorkerProfileByVenueEntry[] = []
  if (input.workerProfileByVenue !== undefined) {
    const parsed = parseWorkerProfileByVenue(input.workerProfileByVenue)
    if (parsed.error) return { ok: false, status: 422, error: parsed.error }
    profileEntries = parsed.entries
    for (const entry of profileEntries) {
      if (entry.profileId && !input.allowedVenues.has(entry.venueId)) {
        return { ok: false, status: 422, error: "PROFILE VENUE IS NOT THIS STAFF MEMBER'S VENUE" }
      }
    }
    const profileIds = [
      ...new Set(
        profileEntries
          .map((entry) => entry.profileId)
          .filter((id): id is string => Boolean(id)),
      ),
    ]
    const profileRows = profileIds.length
      ? await prisma.workerProfile.findMany({
          where: { id: { in: profileIds }, deletedAt: null, isActive: true },
          select: { id: true, venueId: true },
        })
      : []
    const profileVenues = new Map(profileRows.map((profile) => [profile.id, profile.venueId]))
    for (const entry of profileEntries) {
      if (!entry.profileId) continue
      const profileVenueId = profileVenues.get(entry.profileId)
      if (!profileVenueId) return { ok: false, status: 422, error: 'UNKNOWN PROFILE' }
      if (profileVenueId !== entry.venueId) {
        return { ok: false, status: 422, error: 'PROFILE DOES NOT BELONG TO THIS VENUE' }
      }
    }
  }

  return { ok: true, roleEntries, profileEntries, roleGrants }
}

/** Apply validated per-venue assignments in one transaction. */
export async function applyStaffAccessAssignments(input: {
  staffId: string
  roleEntries: RoleByVenueEntry[]
  profileEntries: WorkerProfileByVenueEntry[]
}): Promise<void> {
  if (input.roleEntries.length === 0 && input.profileEntries.length === 0) return
  const now = new Date()
  await prisma.$transaction(async (tx) => {
    for (const entry of input.roleEntries) {
      if (entry.roleId) {
        await tx.staffAccessRole.upsert({
          where: { staffId_venueId: { staffId: input.staffId, venueId: entry.venueId } },
          create: { staffId: input.staffId, venueId: entry.venueId, roleId: entry.roleId },
          update: { roleId: entry.roleId, deletedAt: null },
        })
      } else {
        await tx.staffAccessRole.updateMany({
          where: { staffId: input.staffId, venueId: entry.venueId, deletedAt: null },
          data: { deletedAt: now },
        })
      }
    }
    for (const entry of input.profileEntries) {
      if (entry.profileId) {
        await tx.staffWorkerProfile.upsert({
          where: { staffId_venueId: { staffId: input.staffId, venueId: entry.venueId } },
          create: { staffId: input.staffId, venueId: entry.venueId, profileId: entry.profileId },
          update: { profileId: entry.profileId, deletedAt: null },
        })
      } else {
        await tx.staffWorkerProfile.updateMany({
          where: { staffId: input.staffId, venueId: entry.venueId, deletedAt: null },
          data: { deletedAt: now },
        })
      }
    }
  })
}
