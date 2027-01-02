/**
 * One-shot data backfill for #631: unify admin access onto Access Roles and
 * worker access onto Worker Profiles.
 *
 * Must run AFTER `prisma db push` and BEFORE the seed. The planner is pure and
 * store-driven (like the booking-customer backfill) so the mapping rules are
 * unit-testable against an in-memory store.
 *
 * Rules:
 *  - Every live venue gets an OWNER Access Role (all registry keys) and the
 *    default Worker Profiles. Existing rows (including a later edited OWNER or
 *    default profile) are never overwritten — removed keys stay removed.
 *  - Legacy ADMIN -> OWNER at every live venue.
 *  - Legacy unrestricted MANAGER -> FULL MANAGER (all keys except the new
 *    system-only keys that used to be hardcoded ADMIN checks) at each
 *    accessible venue.
 *  - Restricted MANAGER / custom Access Role + manual StaffPermission union ->
 *    the existing live role when it already matches, otherwise a materialised
 *    role carrying the exact effective key set.
 *  - Legacy floor STAFF get no Access Role (admin-panel access starts only once
 *    someone assigns one).
 *  - Operational staff get a Worker Profile carrying exactly today's effective
 *    worker key set (old baseline/profile + worker-facing admin grants); an
 *    equivalent live assignment is preserved. ADMIN_ONLY gets no profile by
 *    default. Soft-deleted staff are skipped.
 *  - Never overwrite later edits: existing access-role rows (live or removed)
 *    act as the one-time marker for admins/managers; consumed manual grants are
 *    folded into a live role and soft-deleted so a later role edit is stable.
 *  - Worker profiles use an explicit per-venue migration marker row: the FIRST
 *    run normalises every staff/venue assignment from the legacy effective
 *    keys (including any live-profile intersection), and later runs preserve
 *    every edit or removal.
 */

import type { PrismaClient } from '@prisma/client'
import {
  allPermissionKeys,
  completeGrantSet,
} from '../../../apps/web/lib/permissions/registry'
import { venueSharesScope } from '../../../apps/web/lib/venue-sharing'
import {
  normaliseWorkerPermissionKeys,
  WORKER_PERMISSION_KEYS,
  WORKER_PROFILE_PRESETS,
} from '../../../apps/web/lib/worker-permissions/registry'

function normaliseWorkerProfileName(input: string): string {
  return input.trim().replace(/\s+/g, ' ').toUpperCase().slice(0, 80).trim()
}

export const OWNER_ROLE_NAME = 'OWNER'
export const FULL_MANAGER_ROLE_NAME = 'FULL MANAGER'
export const MIGRATED_ROLE_DESCRIPTION = 'MIGRATED LEGACY ACCESS (#631)'
export const MIGRATED_PROFILE_DESCRIPTION = 'MIGRATED LEGACY WORKER ACCESS (#631)'
/** Reserved soft-deleted WorkerProfile row marking a venue's one-time backfill. */
export const PROFILE_MIGRATION_MARKER_NAME = 'ACCESS UNIFICATION MIGRATION MARKER (#631)'
export const PROFILE_MIGRATION_MARKER_DESCRIPTION = 'SYSTEM MIGRATION MARKER — NOT A WORKER PROFILE'

/**
 * Mark a venue's Worker Profile backfill complete. Called by the migration for
 * every live venue and by venue creation so a venue added after the migration
 * keeps its new-model profiles on later migration runs.
 */
export async function markWorkerProfileMigrationComplete(
  client: Pick<PrismaClient, 'workerProfile'>,
  venueId: string,
): Promise<void> {
  await client.workerProfile.upsert({
    where: { venueId_name: { venueId, name: PROFILE_MIGRATION_MARKER_NAME } },
    update: {
      description: PROFILE_MIGRATION_MARKER_DESCRIPTION,
      isActive: false,
      deletedAt: new Date(),
    },
    create: {
      venueId,
      name: PROFILE_MIGRATION_MARKER_NAME,
      description: PROFILE_MIGRATION_MARKER_DESCRIPTION,
      isActive: false,
      deletedAt: new Date(),
    },
    select: { id: true },
  })
}

const NEW_WORKER_KEYS = new Set([
  'worker.breaches.create',
  'worker.breaches.resolve',
  'worker.floorplan.manage',
  'worker.deliveries.contacts',
  'worker.team.contacts',
  'worker.team.call',
  'worker.inventory.view',
  'worker.inventory.edit',
])

const OLD_WORKER_KEYS = WORKER_PERMISSION_KEYS.filter((key) => !NEW_WORKER_KEYS.has(key))

/** New admin keys that map formerly hardcoded ADMIN-only checks. */
export const NEW_SYSTEM_ONLY_PERMISSION_KEYS: string[] = allPermissionKeys().filter(
  (key) =>
    key.startsWith('settings.') ||
    key === 'bookings.bookings.override' ||
    key === 'team.staff.purge' ||
    key === 'team.payroll.viewhidden' ||
    key === 'ops.inventory.credentials',
)

/** All keys except the new system-only ones (legacy full manager). */
export function fullManagerPermissionKeys(): string[] {
  const excluded = new Set(NEW_SYSTEM_ONLY_PERMISSION_KEYS)
  return completeGrantSet(allPermissionKeys().filter((key) => !excluded.has(key)))
}

export interface DefaultWorkerProfilePlan {
  name: string
  description: string
  permissionKeys: string[]
}

/** Default worker profiles seeded/migrated per venue from the registry presets. */
export function defaultWorkerProfilesPlan(): DefaultWorkerProfilePlan[] {
  return WORKER_PROFILE_PRESETS.map((preset) => ({
    name: normaliseWorkerProfileName(preset.label),
    description: preset.label,
    permissionKeys: normaliseWorkerPermissionKeys(preset.keys),
  }))
}

export interface MigrationVenueRow {
  id: string
  name: string
  isActive: boolean
  deletedAt: Date | string | null
}

export interface MigrationAccessRoleRow {
  id: string
  venueId: string
  name: string
  isActive: boolean
  deletedAt: Date | string | null
  permissionKeys: string[]
}

export interface MigrationWorkerProfileRow {
  id: string
  venueId: string
  name: string
  isActive: boolean
  deletedAt: Date | string | null
  permissionKeys: string[]
}

export interface MigrationAccessRoleAssignment {
  venueId: string
  roleId: string
  deletedAt: Date | string | null
  role: {
    id: string
    isActive: boolean
    deletedAt: Date | string | null
    permissionKeys: string[]
  } | null
}

export interface MigrationWorkerProfileAssignment {
  venueId: string
  profileId: string
  deletedAt: Date | string | null
  profile: {
    id: string
    isActive: boolean
    deletedAt: Date | string | null
    permissionKeys: string[]
  } | null
}

export interface MigrationStaffRow {
  id: string
  firstName: string
  lastName: string
  role: string
  restricted: boolean
  workProfile: string
  venueId: string
  deletedAt: Date | string | null
  sharedVenueIds: string[]
  manualPermissions: Array<{
    venueId: string
    permissionKey: string
    deletedAt?: Date | string | null
  }>
  accessRoleAssignments: MigrationAccessRoleAssignment[]
  workerProfileAssignments: MigrationWorkerProfileAssignment[]
}

export interface AccessUnificationStore {
  listVenues(): Promise<MigrationVenueRow[]>
  listAccessRoles(venueId: string): Promise<MigrationAccessRoleRow[]>
  listWorkerProfiles(venueId: string): Promise<MigrationWorkerProfileRow[]>
  listStaff(): Promise<MigrationStaffRow[]>
  createAccessRole(
    venueId: string,
    name: string,
    description: string | null,
    permissionKeys: string[],
  ): Promise<MigrationAccessRoleRow>
  reviveAccessRole(roleId: string): Promise<void>
  createWorkerProfile(
    venueId: string,
    name: string,
    description: string | null,
    permissionKeys: string[],
  ): Promise<MigrationWorkerProfileRow>
  reviveWorkerProfile(profileId: string): Promise<void>
  hasWorkerProfileMigrationMarker(venueId: string): Promise<boolean>
  setWorkerProfileMigrationMarker(venueId: string): Promise<void>
  setStaffAccessRole(staffId: string, venueId: string, roleId: string): Promise<void>
  setStaffWorkerProfile(staffId: string, venueId: string, profileId: string): Promise<void>
  softDeleteManualPermissions(staffId: string, venueId: string): Promise<void>
}

export interface AccessUnificationReport {
  venuesProcessed: number
  ownerRolesCreated: number
  ownerRolesRevived: number
  defaultWorkerProfilesCreated: number
  defaultWorkerProfilesRevived: number
  accessRolesCreated: number
  accessRoleAssignmentsSet: number
  accessRoleAssignmentsPreserved: number
  manualPermissionsCleared: number
  workerProfilesCreated: number
  workerProfileAssignmentsSet: number
  workerProfileAssignmentsPreserved: number
  staffSkippedDeleted: number
  staffSkippedAdminOnly: number
}

function isLive(row: { deletedAt: Date | string | null; isActive?: boolean }): boolean {
  return !row.deletedAt && row.isActive !== false
}

function sameKeySet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  const sa = new Set(a)
  return b.every((key) => sa.has(key))
}

function uniqueKeys(keys: readonly string[]): string[] {
  return [...new Set(keys)]
}

function legacyGrantsAtVenue(
  staff: MigrationStaffRow,
  venueId: string,
): { restricted: boolean; grants: string[] } {
  const liveAssignments = staff.accessRoleAssignments.filter(
    (assignment) =>
      !assignment.deletedAt &&
      assignment.role &&
      !assignment.role.deletedAt &&
      assignment.role.isActive,
  )
  const restricted = staff.restricted || liveAssignments.length > 0
  const roleKeys = liveAssignments
    .filter((assignment) => assignment.venueId === venueId)
    .flatMap((assignment) => assignment.role?.permissionKeys ?? [])
  const manualKeys = staff.manualPermissions
    .filter((permission) => !permission.deletedAt && permission.venueId === venueId)
    .map((permission) => permission.permissionKey)
  return {
    restricted,
    grants: uniqueKeys([...roleKeys, ...manualKeys]),
  }
}

/**
 * Today's effective worker key set under the legacy role/grant + profile
 * semantics. Keeps action keys tied to the admin grants the old worker helpers
 * required, so a floor worker profile cannot silently start granting manager
 * actions after profiles become the sole authority.
 */
export function legacyEffectiveWorkerKeys(
  staff: MigrationStaffRow,
  venueId: string,
): string[] {
  const role = staff.role
  if (role !== 'ADMIN' && role !== 'MANAGER' && role !== 'STAFF') return []

  const { restricted, grants } = legacyGrantsAtVenue(staff, venueId)
  const assignment = staff.workerProfileAssignments.find(
    (row) => row.venueId === venueId && !row.deletedAt,
  )

  if (role === 'ADMIN' || (role === 'MANAGER' && !restricted)) {
    return normaliseWorkerPermissionKeys(WORKER_PERMISSION_KEYS)
  }

  let baseline: string[]
  if (role === 'MANAGER') {
    const grantSet = new Set(grants)
    baseline = OLD_WORKER_KEYS.filter((key) => {
      if (!key.startsWith('worker.tips.')) return true
      if (!grantSet.has('performance.tips.view')) return false
      if (key === 'worker.tips.approve') return grantSet.has('performance.tips.approve')
      if (key === 'worker.tips.issue') return grantSet.has('performance.tips.issue')
      return true
    })
  } else {
    const blocked = new Set([
      'worker.tips.view',
      'worker.tips.approve',
      'worker.tips.issue',
      'worker.training-status.view',
      'worker.team.view',
    ])
    baseline = OLD_WORKER_KEYS.filter((key) => !blocked.has(key))
  }

  let allowed: string[]
  if (assignment) {
    const profile = assignment.profile
    if (!profile || profile.deletedAt || !profile.isActive) {
      allowed = []
    } else {
      const baselineSet = new Set(baseline)
      allowed = normaliseWorkerPermissionKeys(profile.permissionKeys).filter((key) =>
        baselineSet.has(key),
      )
    }
  } else {
    allowed = baseline
  }

  const grantSet = new Set(grants)
  const keep = new Set(allowed)
  const remove = (key: string) => keep.delete(key)

  // Admin-granted worker actions (the old worker helpers required these admin
  // grants in addition to the profile key).
  if (
    ![
      'execution.tasks.create',
      'execution.tasks.edit',
      'execution.tasks.delete',
    ].some((key) => grantSet.has(key))
  ) {
    remove('worker.tasks.author')
  }
  if (
    ![
      'training.playbook.create',
      'training.playbook.edit',
      'training.playbook.publish',
      'training.playbook.assign',
    ].some((key) => grantSet.has(key))
  ) {
    remove('worker.guides.author')
  }
  if (!['events.events.create', 'events.events.edit'].some((key) => grantSet.has(key))) {
    remove('worker.events.manage')
  }
  if (
    !(
      grantSet.has('performance.giftcards.issue') ||
      (role === 'MANAGER' && grantSet.has('performance.giftcards.redeem'))
    )
  ) {
    remove('worker.giftcards.issue')
  }
  if (
    !['notices.notices.post', 'notices.notices.delete'].some((key) => grantSet.has(key))
  ) {
    remove('worker.notices.manage')
  }
  if (!grantSet.has('team.breaches.review') || !allowed.includes('worker.breach-notices.view')) {
    remove('worker.breach-notices.review')
  }
  if (role !== 'MANAGER') {
    remove('worker.breach-notices.review')
    remove('worker.breaches.create')
    remove('worker.breaches.resolve')
    remove('worker.floorplan.manage')
  }

  // The staff-breach register: only a restricted manager with the matching
  // admin grant + the old register-view profile key could view/record/resolve.
  const hadRegisterView = allowed.includes('worker.breaches.view') || keep.has('worker.breaches.view')
  keep.delete('worker.breaches.view')
  keep.delete('worker.breaches.create')
  keep.delete('worker.breaches.resolve')
  if (role === 'MANAGER' && hadRegisterView) {
    if (grantSet.has('team.staffbreaches.view')) keep.add('worker.breaches.view')
    if (grantSet.has('team.staffbreaches.create')) keep.add('worker.breaches.create')
    if (grantSet.has('team.staffbreaches.resolve')) keep.add('worker.breaches.resolve')
  }

  // The worker floor-plan metadata edit was role-gated (ADMIN/MANAGER) plus
  // the floorplan view profile key.
  if (role === 'MANAGER' && allowed.includes('worker.floorplan.view')) {
    keep.add('worker.floorplan.manage')
  }

  return normaliseWorkerPermissionKeys([...keep])
}

function baseName(staff: MigrationStaffRow): string {
  const raw = `MIGRATED ${staff.firstName} ${staff.lastName}`.trim()
  return normaliseWorkerProfileName(raw) || 'MIGRATED PROFILE'
}

function uniqueName(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base
  for (let i = 2; i < 1000; i++) {
    const suffix = ` ${i}`
    const candidate = `${base.slice(0, 80 - suffix.length)}${suffix}`
    if (!taken.has(candidate)) return candidate
  }
  return base.slice(0, 70) + ' ' + Date.now()
}

export async function runAccessUnificationMigration(
  store: AccessUnificationStore,
): Promise<AccessUnificationReport> {
  const report: AccessUnificationReport = {
    venuesProcessed: 0,
    ownerRolesCreated: 0,
    ownerRolesRevived: 0,
    defaultWorkerProfilesCreated: 0,
    defaultWorkerProfilesRevived: 0,
    accessRolesCreated: 0,
    accessRoleAssignmentsSet: 0,
    accessRoleAssignmentsPreserved: 0,
    manualPermissionsCleared: 0,
    workerProfilesCreated: 0,
    workerProfileAssignmentsSet: 0,
    workerProfileAssignmentsPreserved: 0,
    staffSkippedDeleted: 0,
    staffSkippedAdminOnly: 0,
  }

  const venues = await store.listVenues()
  const liveVenues = venues.filter((venue) => isLive(venue))
  const liveVenueIds = new Set(liveVenues.map((venue) => venue.id))
  const migratedProfileVenues = new Set<string>()
  for (const venue of liveVenues) {
    if (await store.hasWorkerProfileMigrationMarker(venue.id)) {
      migratedProfileVenues.add(venue.id)
    }
  }

  const rolesByVenue = new Map<string, MigrationAccessRoleRow[]>()
  const profilesByVenue = new Map<string, MigrationWorkerProfileRow[]>()
  const ownerRoleByVenue = new Map<string, MigrationAccessRoleRow>()
  let fullManagerTemplate: MigrationAccessRoleRow | null = null

  async function loadRoles(venueId: string): Promise<MigrationAccessRoleRow[]> {
    let list = rolesByVenue.get(venueId)
    if (!list) {
      list = await store.listAccessRoles(venueId)
      rolesByVenue.set(venueId, list)
    }
    return list
  }

  async function loadProfiles(venueId: string): Promise<MigrationWorkerProfileRow[]> {
    let list = profilesByVenue.get(venueId)
    if (!list) {
      list = await store.listWorkerProfiles(venueId)
      profilesByVenue.set(venueId, list)
    }
    return list
  }

  async function ensureLiveRole(
    venueId: string,
    name: string,
    description: string,
    permissionKeys: string[],
  ): Promise<{ role: MigrationAccessRoleRow; created: boolean; revived: boolean }> {
    const list = await loadRoles(venueId)
    const existing = list.find((role) => role.name === name)
    if (existing) {
      if (!isLive(existing)) {
        await store.reviveAccessRole(existing.id)
        existing.isActive = true
        existing.deletedAt = null
        return { role: existing, created: false, revived: true }
      }
      return { role: existing, created: false, revived: false }
    }
    const created = await store.createAccessRole(venueId, name, description, permissionKeys)
    list.push(created)
    return { role: created, created: true, revived: false }
  }

  async function ensureLiveProfile(
    venueId: string,
    name: string,
    description: string,
    permissionKeys: string[],
  ): Promise<{ profile: MigrationWorkerProfileRow; created: boolean; revived: boolean }> {
    const list = await loadProfiles(venueId)
    const existing = list.find((profile) => profile.name === name)
    if (existing) {
      if (!isLive(existing)) {
        await store.reviveWorkerProfile(existing.id)
        existing.isActive = true
        existing.deletedAt = null
        return { profile: existing, created: false, revived: true }
      }
      return { profile: existing, created: false, revived: false }
    }
    const created = await store.createWorkerProfile(venueId, name, description, permissionKeys)
    list.push(created)
    return { profile: created, created: true, revived: false }
  }

  async function findOrCreateRoleForKeys(
    venueId: string,
    keys: string[],
    staff: MigrationStaffRow,
  ): Promise<MigrationAccessRoleRow> {
    const list = await loadRoles(venueId)
    const target = completeGrantSet(keys)
    const match = list.find(
      (role) => isLive(role) && sameKeySet(completeGrantSet(role.permissionKeys), target),
    )
    if (match) return match

    // Reuse the shared FULL MANAGER role when the key set matches.
    const isFullManager = sameKeySet(target, fullManagerPermissionKeys())
    let name = isFullManager ? FULL_MANAGER_ROLE_NAME : baseName(staff)
    const taken = new Set(list.map((role) => role.name))
    name = uniqueName(name, taken)
    const created = await store.createAccessRole(
      venueId,
      name,
      isFullManager ? 'FULL MANAGER ACCESS' : MIGRATED_ROLE_DESCRIPTION,
      target,
    )
    list.push(created)
    report.accessRolesCreated++
    if (isFullManager) fullManagerTemplate = created
    return created
  }

  async function findOrCreateProfileForKeys(
    venueId: string,
    keys: string[],
    staff: MigrationStaffRow,
  ): Promise<MigrationWorkerProfileRow> {
    const list = await loadProfiles(venueId)
    const target = normaliseWorkerPermissionKeys(keys)
    const match = list.find(
      (profile) => isLive(profile) && sameKeySet(normaliseWorkerPermissionKeys(profile.permissionKeys), target),
    )
    if (match) return match

    const taken = new Set(list.map((profile) => profile.name))
    const name = uniqueName(baseName(staff), taken)
    const created = await store.createWorkerProfile(
      venueId,
      name,
      MIGRATED_PROFILE_DESCRIPTION,
      target,
    )
    list.push(created)
    report.workerProfilesCreated++
    return created
  }

  // 1. Ensure every live venue has its OWNER role + default worker profiles.
  for (const venue of liveVenues) {
    report.venuesProcessed++
    const owner = await ensureLiveRole(
      venue.id,
      OWNER_ROLE_NAME,
      'VENUE OWNER — ALL ADMIN PERMISSIONS',
      allPermissionKeys(),
    )
    if (owner.created) report.ownerRolesCreated++
    if (owner.revived) report.ownerRolesRevived++
    ownerRoleByVenue.set(venue.id, owner.role)

    for (const preset of defaultWorkerProfilesPlan()) {
      const ensured = await ensureLiveProfile(
        venue.id,
        preset.name,
        preset.description,
        preset.permissionKeys,
      )
      if (ensured.created) report.defaultWorkerProfilesCreated++
      if (ensured.revived) report.defaultWorkerProfilesRevived++
    }
  }

  const staffRows = await store.listStaff()
  const liveRolesFor = (venueId: string): MigrationAccessRoleRow[] =>
    (rolesByVenue.get(venueId) ?? []).filter((role) => isLive(role))

  // Ensure FULL MANAGER exists at a venue only when an unrestricted manager
  // actually needs it.
  async function ensureFullManagerRole(venueId: string): Promise<MigrationAccessRoleRow> {
    if (fullManagerTemplate && fullManagerTemplate.venueId === venueId) return fullManagerTemplate
    const existing = liveRolesFor(venueId).find((role) => role.name === FULL_MANAGER_ROLE_NAME)
    if (existing) return existing
    const target = fullManagerPermissionKeys()
    const byKeys = liveRolesFor(venueId).find((role) =>
      sameKeySet(completeGrantSet(role.permissionKeys), target),
    )
    if (byKeys) return byKeys
    const created = await store.createAccessRole(
      venueId,
      FULL_MANAGER_ROLE_NAME,
      'FULL MANAGER ACCESS',
      target,
    )
    ;(rolesByVenue.get(venueId) ?? []).push(created)
    report.accessRolesCreated++
    fullManagerTemplate = created
    return created
  }

  const allLiveVenues = liveVenues.map((venue) => venue.id)

  for (const staff of staffRows) {
    if (staff.deletedAt) {
      report.staffSkippedDeleted++
      continue
    }
    const accessibleVenues =
      staff.role === 'ADMIN'
        ? allLiveVenues
        : uniqueKeys(
            [staff.venueId, ...(staff.sharedVenueIds ?? [])].filter((venueId) =>
              liveVenueIds.has(venueId),
            ),
          )

    // 2. Admin access roles.
    if (staff.role === 'ADMIN') {
      const owner = ownerRoleByVenue.get(staff.venueId) ?? null
      for (const venueId of allLiveVenues) {
        const existing = staff.accessRoleAssignments.filter(
          (assignment) => assignment.venueId === venueId,
        )
        if (existing.length > 0) {
          report.accessRoleAssignmentsPreserved++
          continue
        }
        const role = ownerRoleByVenue.get(venueId) ?? owner
        const resolved = role ?? (await ensureLiveRole(
          venueId,
          OWNER_ROLE_NAME,
          'VENUE OWNER — ALL ADMIN PERMISSIONS',
          allPermissionKeys(),
        )).role
        await store.setStaffAccessRole(staff.id, venueId, resolved.id)
        staff.accessRoleAssignments.push({
          venueId,
          roleId: resolved.id,
          deletedAt: null,
          role: {
            id: resolved.id,
            isActive: true,
            deletedAt: null,
            permissionKeys: resolved.permissionKeys,
          },
        })
        report.accessRoleAssignmentsSet++
      }
    } else if (staff.role === 'MANAGER') {
      const anyLiveRole = staff.accessRoleAssignments.some(
        (assignment) =>
          !assignment.deletedAt &&
          assignment.role &&
          !assignment.role.deletedAt &&
          assignment.role.isActive,
      )
      const restricted = staff.restricted || anyLiveRole
      if (!restricted) {
        for (const venueId of accessibleVenues) {
          const existing = staff.accessRoleAssignments.filter(
            (assignment) => assignment.venueId === venueId,
          )
          if (existing.length > 0) {
            report.accessRoleAssignmentsPreserved++
            continue
          }
          const role = await ensureFullManagerRole(venueId)
          await store.setStaffAccessRole(staff.id, venueId, role.id)
          staff.accessRoleAssignments.push({
            venueId,
            roleId: role.id,
            deletedAt: null,
            role: {
              id: role.id,
              isActive: true,
              deletedAt: null,
              permissionKeys: role.permissionKeys,
            },
          })
          report.accessRoleAssignmentsSet++
        }
      } else {
        for (const venueId of accessibleVenues) {
          const { grants } = legacyGrantsAtVenue(staff, venueId)
          const effectiveKeys = completeGrantSet(grants)
          const liveAssignment =
            staff.accessRoleAssignments.find(
              (assignment) => assignment.venueId === venueId && !assignment.deletedAt,
            ) ?? null
          const hasAnyRoleRow = staff.accessRoleAssignments.some(
            (assignment) => assignment.venueId === venueId,
          )
          const currentRole =
            liveAssignment &&
            liveAssignment.role &&
            !liveAssignment.role.deletedAt &&
            liveAssignment.role.isActive
              ? liveAssignment.role
              : null

          if (liveAssignment && currentRole) {
            if (sameKeySet(completeGrantSet(currentRole.permissionKeys), effectiveKeys)) {
              report.accessRoleAssignmentsPreserved++
              const manual = staff.manualPermissions.filter(
                (permission) => !permission.deletedAt && permission.venueId === venueId,
              )
              if (manual.length > 0) {
                await store.softDeleteManualPermissions(staff.id, venueId)
                for (const permission of manual) permission.deletedAt = new Date()
                report.manualPermissionsCleared += manual.length
              }
              continue
            }
          }

          if (effectiveKeys.length === 0) {
            // No grants: preserve an existing live assignment (if any) and
            // don't create a zero-permission role; a removed assignment stays
            // removed.
            if (liveAssignment) {
              report.accessRoleAssignmentsPreserved++
            } else if (hasAnyRoleRow) {
              report.accessRoleAssignmentsPreserved++
            }
            continue
          }

          // If only a soft-deleted assignment row exists (and no live grants
          // from an assignment — manual grants may still exist), a restricted
          // manager with manual grants gets the merged role. A post-migration
          // removal has no manual grants left, so it stays removed.
          const manualLive = staff.manualPermissions.filter(
            (permission) => !permission.deletedAt && permission.venueId === venueId,
          )
          if (!liveAssignment && manualLive.length === 0) {
            report.accessRoleAssignmentsPreserved++
            continue
          }

          const role = await findOrCreateRoleForKeys(venueId, effectiveKeys, staff)
          await store.setStaffAccessRole(staff.id, venueId, role.id)
          if (liveAssignment) {
            liveAssignment.roleId = role.id
            liveAssignment.role = {
              id: role.id,
              isActive: true,
              deletedAt: null,
              permissionKeys: role.permissionKeys,
            }
          } else {
            staff.accessRoleAssignments.push({
              venueId,
              roleId: role.id,
              deletedAt: null,
              role: {
                id: role.id,
                isActive: true,
                deletedAt: null,
                permissionKeys: role.permissionKeys,
              },
            })
          }
          report.accessRoleAssignmentsSet++
          if (manualLive.length > 0) {
            await store.softDeleteManualPermissions(staff.id, venueId)
            for (const permission of manualLive) permission.deletedAt = new Date()
            report.manualPermissionsCleared += manualLive.length
          }
        }
      }
    }

    // 3. Worker profiles.
    if (staff.workProfile === 'ADMIN_ONLY') {
      report.staffSkippedAdminOnly++
      continue
    }
    if (staff.role !== 'ADMIN' && staff.role !== 'MANAGER' && staff.role !== 'STAFF') {
      continue
    }

    const workerVenues =
      staff.role === 'ADMIN'
        ? allLiveVenues
        : accessibleVenues.filter((venueId) => liveVenueIds.has(venueId))

    for (const venueId of workerVenues) {
      // Later runs preserve every edit/removal once the venue's one-time
      // marker exists. The first run always normalises: legacy effective keys
      // already include the live-profile intersection for restricted/floor
      // staff, and ADMIN/unrestricted managers widen back to all worker keys
      // (profiles no longer have an admin bypass).
      if (migratedProfileVenues.has(venueId)) {
        report.workerProfileAssignmentsPreserved++
        continue
      }

      const desired = legacyEffectiveWorkerKeys(staff, venueId)
      const liveAssignment = staff.workerProfileAssignments.find(
        (assignment) =>
          assignment.venueId === venueId &&
          !assignment.deletedAt &&
          assignment.profile &&
          !assignment.profile.deletedAt &&
          assignment.profile.isActive,
      )
      if (
        liveAssignment &&
        sameKeySet(
          normaliseWorkerPermissionKeys(liveAssignment.profile?.permissionKeys ?? []),
          desired,
        )
      ) {
        report.workerProfileAssignmentsPreserved++
        continue
      }

      const profile = await findOrCreateProfileForKeys(venueId, desired, staff)
      await store.setStaffWorkerProfile(staff.id, venueId, profile.id)
      if (liveAssignment) {
        liveAssignment.profileId = profile.id
        liveAssignment.deletedAt = null
        liveAssignment.profile = {
          id: profile.id,
          isActive: true,
          deletedAt: null,
          permissionKeys: profile.permissionKeys,
        }
      } else {
        const existing = staff.workerProfileAssignments.find(
          (assignment) => assignment.venueId === venueId,
        )
        if (existing) {
          existing.profileId = profile.id
          existing.deletedAt = null
          existing.profile = {
            id: profile.id,
            isActive: true,
            deletedAt: null,
            permissionKeys: profile.permissionKeys,
          }
        } else {
          staff.workerProfileAssignments.push({
            venueId,
            profileId: profile.id,
            deletedAt: null,
            profile: {
              id: profile.id,
              isActive: true,
              deletedAt: null,
              permissionKeys: profile.permissionKeys,
            },
          })
        }
      }
      report.workerProfileAssignmentsSet++
    }
  }

  for (const venue of liveVenues) {
    if (!migratedProfileVenues.has(venue.id)) {
      await store.setWorkerProfileMigrationMarker(venue.id)
      migratedProfileVenues.add(venue.id)
    }
  }

  return report
}

const ROLE_SELECT = {
  id: true,
  venueId: true,
  name: true,
  isActive: true,
  deletedAt: true,
  permissions: { select: { permissionKey: true } },
} as const

const PROFILE_SELECT = {
  id: true,
  venueId: true,
  name: true,
  isActive: true,
  deletedAt: true,
  permissions: { where: { deletedAt: null }, select: { permissionKey: true } },
} as const

interface RoleDbRow {
  id: string
  venueId: string
  name: string
  isActive: boolean
  deletedAt: Date | null
  permissions: Array<{ permissionKey: string }>
}

interface ProfileDbRow {
  id: string
  venueId: string
  name: string
  isActive: boolean
  deletedAt: Date | null
  permissions: Array<{ permissionKey: string }>
}

function mapRoleRow(row: RoleDbRow): MigrationAccessRoleRow {
  return {
    id: row.id,
    venueId: row.venueId,
    name: row.name,
    isActive: row.isActive,
    deletedAt: row.deletedAt,
    permissionKeys: row.permissions.map((permission) => permission.permissionKey),
  }
}

function mapProfileRow(row: ProfileDbRow): MigrationWorkerProfileRow {
  return {
    id: row.id,
    venueId: row.venueId,
    name: row.name,
    isActive: row.isActive,
    deletedAt: row.deletedAt,
    permissionKeys: row.permissions.map((permission) => permission.permissionKey),
  }
}

export function createAccessUnificationStore(
  prisma: PrismaClient,
): AccessUnificationStore {
  return {
    async listVenues() {
      const rows = await prisma.venue.findMany({
        select: { id: true, name: true, isActive: true, deletedAt: true },
      })
      return rows
    },
    async listAccessRoles(venueId) {
      const rows = await prisma.accessRole.findMany({
        where: { venueId },
        select: ROLE_SELECT,
      })
      return rows.map(mapRoleRow)
    },
    async listWorkerProfiles(venueId) {
      const rows = await prisma.workerProfile.findMany({
        where: { venueId, name: { not: PROFILE_MIGRATION_MARKER_NAME } },
        select: PROFILE_SELECT,
      })
      return rows.map(mapProfileRow)
    },
    async listStaff() {
      const rows = await prisma.staff.findMany({
        select: {
          id: true,
          firstName: true,
          lastName: true,
          role: true,
          restricted: true,
          workProfile: true,
          venueId: true,
          deletedAt: true,
          venue: {
            select: {
              isActive: true,
              deletedAt: true,
              sharingEnabled: true,
              sharingScopes: true,
            },
          },
          staffVenues: {
            where: { deletedAt: null },
            select: {
              venueId: true,
              venue: { select: { deletedAt: true, isActive: true } },
            },
          },
          permissions: {
            where: { deletedAt: null },
            select: { venueId: true, permissionKey: true, deletedAt: true },
          },
          accessRoles: {
            select: {
              venueId: true,
              roleId: true,
              deletedAt: true,
              role: {
                select: {
                  id: true,
                  isActive: true,
                  deletedAt: true,
                  permissions: { select: { permissionKey: true } },
                },
              },
            },
          },
          workerProfileAssignments: {
            select: {
              venueId: true,
              profileId: true,
              deletedAt: true,
              profile: {
                select: {
                  id: true,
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

      return rows.map((row) => {
        const homeSharesStaff =
          row.workProfile === 'ADMIN_ONLY' ||
          (row.venue ? venueSharesScope(row.venue, 'STAFF') : false)
        const sharedVenueIds = homeSharesStaff
          ? rowsSharedIds(row)
          : []
        return {
          id: row.id,
          firstName: row.firstName,
          lastName: row.lastName,
          role: row.role,
          restricted: row.restricted,
          workProfile: row.workProfile,
          venueId: row.venueId,
          deletedAt: row.deletedAt,
          sharedVenueIds,
          manualPermissions: row.permissions.map((permission) => ({
            venueId: permission.venueId,
            permissionKey: permission.permissionKey,
            deletedAt: permission.deletedAt,
          })),
          accessRoleAssignments: row.accessRoles.map((assignment) => ({
            venueId: assignment.venueId,
            roleId: assignment.roleId,
            deletedAt: assignment.deletedAt,
            role: assignment.role
              ? {
                  id: assignment.role.id,
                  isActive: assignment.role.isActive,
                  deletedAt: assignment.role.deletedAt,
                  permissionKeys: assignment.role.permissions.map(
                    (permission) => permission.permissionKey,
                  ),
                }
              : null,
          })),
          workerProfileAssignments: row.workerProfileAssignments.map((assignment) => ({
            venueId: assignment.venueId,
            profileId: assignment.profileId,
            deletedAt: assignment.deletedAt,
            profile: assignment.profile
              ? {
                  id: assignment.profile.id,
                  isActive: assignment.profile.isActive,
                  deletedAt: assignment.profile.deletedAt,
                  permissionKeys: assignment.profile.permissions.map(
                    (permission) => permission.permissionKey,
                  ),
                }
              : null,
          })),
        }
      })
    },
    async createAccessRole(venueId, name, description, permissionKeys) {
      const row = await prisma.accessRole.create({
        data: {
          venueId,
          name,
          description,
          permissions: {
            create: permissionKeys.map((permissionKey) => ({ permissionKey })),
          },
        },
        select: ROLE_SELECT,
      })
      return mapRoleRow(row)
    },
    async reviveAccessRole(roleId) {
      await prisma.accessRole.update({
        where: { id: roleId },
        data: { deletedAt: null, isActive: true },
      })
    },
    async createWorkerProfile(venueId, name, description, permissionKeys) {
      const row = await prisma.workerProfile.create({
        data: {
          venueId,
          name,
          description,
          permissions: {
            create: permissionKeys.map((permissionKey) => ({ permissionKey })),
          },
        },
        select: PROFILE_SELECT,
      })
      return mapProfileRow(row)
    },
    async reviveWorkerProfile(profileId) {
      await prisma.workerProfile.update({
        where: { id: profileId },
        data: { deletedAt: null, isActive: true },
      })
    },
    async hasWorkerProfileMigrationMarker(venueId) {
      const row = await prisma.workerProfile.findUnique({
        where: { venueId_name: { venueId, name: PROFILE_MIGRATION_MARKER_NAME } },
        select: { id: true },
      })
      return Boolean(row)
    },
    async setWorkerProfileMigrationMarker(venueId) {
      await markWorkerProfileMigrationComplete(prisma, venueId)
    },
    async setStaffAccessRole(staffId, venueId, roleId) {
      await prisma.staffAccessRole.upsert({
        where: { staffId_venueId: { staffId, venueId } },
        update: { roleId, deletedAt: null },
        create: { staffId, venueId, roleId },
      })
    },
    async setStaffWorkerProfile(staffId, venueId, profileId) {
      await prisma.staffWorkerProfile.upsert({
        where: { staffId_venueId: { staffId, venueId } },
        update: { profileId, deletedAt: null },
        create: { staffId, venueId, profileId },
      })
    },
    async softDeleteManualPermissions(staffId, venueId) {
      await prisma.staffPermission.updateMany({
        where: { staffId, venueId, deletedAt: null },
        data: { deletedAt: new Date() },
      })
    },
  }
}

function rowsSharedIds(row: {
  venueId: string
  staffVenues: Array<{
    venueId: string
    venue: { deletedAt: Date | null; isActive: boolean } | null
  }>
}): string[] {
  return [
    ...new Set(
      row.staffVenues
        .filter(
          (link) =>
            link.venueId !== row.venueId &&
            link.venue &&
            !link.venue.deletedAt &&
            link.venue.isActive,
        )
        .map((link) => link.venueId),
    ),
  ]
}
