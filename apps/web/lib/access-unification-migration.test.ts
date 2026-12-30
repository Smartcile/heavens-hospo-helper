import { describe, expect, it } from 'vitest'
import {
  defaultWorkerProfilesPlan,
  fullManagerPermissionKeys,
  legacyEffectiveWorkerKeys,
  NEW_SYSTEM_ONLY_PERMISSION_KEYS,
  OWNER_ROLE_NAME,
  FULL_MANAGER_ROLE_NAME,
  runAccessUnificationMigration,
  type AccessUnificationStore,
  type MigrationAccessRoleRow,
  type MigrationStaffRow,
  type MigrationVenueRow,
  type MigrationWorkerProfileRow,
} from '../../../packages/db/prisma/access-unification-migration'
import { allPermissionKeys } from '@/lib/permissions/registry'
import { WORKER_PERMISSION_KEYS } from '@/lib/worker-permissions/registry'

function makeStore(input: {
  venues: MigrationVenueRow[]
  staff: MigrationStaffRow[]
  roles?: MigrationAccessRoleRow[]
  profiles?: MigrationWorkerProfileRow[]
}) {
  const venues = input.venues.map((venue) => ({ ...venue }))
  const staff = input.staff.map((row) => ({
    ...row,
    manualPermissions: row.manualPermissions.map((permission) => ({ ...permission })),
    accessRoleAssignments: row.accessRoleAssignments.map((assignment) => ({
      ...assignment,
      role: assignment.role ? { ...assignment.role, permissionKeys: [...assignment.role.permissionKeys] } : null,
    })),
    workerProfileAssignments: row.workerProfileAssignments.map((assignment) => ({
      ...assignment,
      profile: assignment.profile
        ? { ...assignment.profile, permissionKeys: [...assignment.profile.permissionKeys] }
        : null,
    })),
  }))
  const roles = (input.roles ?? []).map((role) => ({ ...role, permissionKeys: [...role.permissionKeys] }))
  const profiles = (input.profiles ?? []).map((profile) => ({
    ...profile,
    permissionKeys: [...profile.permissionKeys],
  }))
  const migratedVenues = new Set<string>()
  const calls = { rolesCreated: 0, profilesCreated: 0, assignments: 0, workerAssignments: 0, manualCleared: 0 }
  let seq = 0
  const nextId = (prefix: string) => `${prefix}-${++seq}`

  const store: AccessUnificationStore = {
    async listVenues() {
      return venues.map((venue) => ({ ...venue }))
    },
    async listAccessRoles(venueId) {
      return roles.filter((role) => role.venueId === venueId).map((role) => ({ ...role }))
    },
    async listWorkerProfiles(venueId) {
      return profiles
        .filter((profile) => profile.venueId === venueId)
        .map((profile) => ({ ...profile }))
    },
    async listStaff() {
      return structuredClone(staff)
    },
    async createAccessRole(venueId, name, _description, permissionKeys) {
      const row: MigrationAccessRoleRow = {
        id: nextId('role'),
        venueId,
        name,
        isActive: true,
        deletedAt: null,
        permissionKeys: [...permissionKeys],
      }
      roles.push(row)
      calls.rolesCreated++
      return { ...row }
    },
    async reviveAccessRole(roleId) {
      const row = roles.find((role) => role.id === roleId)
      if (row) {
        row.deletedAt = null
        row.isActive = true
      }
    },
    async createWorkerProfile(venueId, name, _description, permissionKeys) {
      const row: MigrationWorkerProfileRow = {
        id: nextId('profile'),
        venueId,
        name,
        isActive: true,
        deletedAt: null,
        permissionKeys: [...permissionKeys],
      }
      profiles.push(row)
      calls.profilesCreated++
      return { ...row }
    },
    async reviveWorkerProfile(profileId) {
      const row = profiles.find((profile) => profile.id === profileId)
      if (row) {
        row.deletedAt = null
        row.isActive = true
      }
    },
    async hasWorkerProfileMigrationMarker(venueId) {
      return migratedVenues.has(venueId)
    },
    async setWorkerProfileMigrationMarker(venueId) {
      migratedVenues.add(venueId)
    },
    async setStaffAccessRole(staffId, venueId, roleId) {
      const member = staff.find((row) => row.id === staffId)!
      const role = roles.find((row) => row.id === roleId)!
      const existing = member.accessRoleAssignments.find((row) => row.venueId === venueId)
      const roleSnap = {
        id: role.id,
        isActive: role.isActive,
        deletedAt: role.deletedAt,
        permissionKeys: [...role.permissionKeys],
      }
      if (existing) {
        existing.roleId = roleId
        existing.deletedAt = null
        existing.role = roleSnap
      } else {
        member.accessRoleAssignments.push({ venueId, roleId, deletedAt: null, role: roleSnap })
      }
      calls.assignments++
    },
    async setStaffWorkerProfile(staffId, venueId, profileId) {
      const member = staff.find((row) => row.id === staffId)!
      const profile = profiles.find((row) => row.id === profileId)!
      const existing = member.workerProfileAssignments.find((row) => row.venueId === venueId)
      const profileSnap = {
        id: profile.id,
        isActive: profile.isActive,
        deletedAt: profile.deletedAt,
        permissionKeys: [...profile.permissionKeys],
      }
      if (existing) {
        existing.profileId = profileId
        existing.deletedAt = null
        existing.profile = profileSnap
      } else {
        member.workerProfileAssignments.push({ venueId, profileId, deletedAt: null, profile: profileSnap })
      }
      calls.workerAssignments++
    },
    async softDeleteManualPermissions(staffId, venueId) {
      const member = staff.find((row) => row.id === staffId)!
      let count = 0
      for (const permission of member.manualPermissions) {
        if (!permission.deletedAt && permission.venueId === venueId) {
          permission.deletedAt = new Date()
          count++
        }
      }
      calls.manualCleared += count
    },
  }

  return { store, venues, staff, roles, profiles, calls, migratedVenues }
}

function venue(id: string, over: Partial<MigrationVenueRow> = {}): MigrationVenueRow {
  return { id, name: id.toUpperCase(), isActive: true, deletedAt: null, ...over }
}

function staffRow(over: Partial<MigrationStaffRow> = {}): MigrationStaffRow {
  return {
    id: 's1',
    firstName: 'TEST',
    lastName: 'PERSON',
    role: 'STAFF',
    restricted: false,
    workProfile: 'OPERATIONAL',
    venueId: 'v1',
    deletedAt: null,
    sharedVenueIds: [],
    manualPermissions: [],
    accessRoleAssignments: [],
    workerProfileAssignments: [],
    ...over,
  }
}

function roleRow(over: Partial<MigrationAccessRoleRow> = {}): MigrationAccessRoleRow {
  return {
    id: 'r1',
    venueId: 'v1',
    name: 'CUSTOM',
    isActive: true,
    deletedAt: null,
    permissionKeys: [],
    ...over,
  }
}

function profileRow(over: Partial<MigrationWorkerProfileRow> = {}): MigrationWorkerProfileRow {
  return {
    id: 'p1',
    venueId: 'v1',
    name: 'CUSTOM PROFILE',
    isActive: true,
    deletedAt: null,
    permissionKeys: [],
    ...over,
  }
}

const ALL = allPermissionKeys()
const ALL_SET = new Set(ALL)
const FULL_MANAGER = fullManagerPermissionKeys()

describe('access unification migration (#631)', () => {
  it('full-manager keys exclude the new system-only keys', () => {
    expect(FULL_MANAGER).toContain('team.staff.edit')
    expect(FULL_MANAGER).toContain('team.staff.access')
    for (const key of NEW_SYSTEM_ONLY_PERMISSION_KEYS) {
      expect(FULL_MANAGER).not.toContain(key)
    }
    expect(NEW_SYSTEM_ONLY_PERMISSION_KEYS).toContain('settings.backups.manage')
    expect(NEW_SYSTEM_ONLY_PERMISSION_KEYS).toContain('bookings.bookings.override')
    expect(NEW_SYSTEM_ONLY_PERMISSION_KEYS).toContain('team.staff.purge')
    expect(NEW_SYSTEM_ONLY_PERMISSION_KEYS).toContain('team.payroll.viewhidden')
    expect(FULL_MANAGER).not.toContain('team.payroll.viewhidden')
    expect(ALL).toContain('team.payroll.viewhidden')
    // Supplier ordering-portal passwords (#679) are excluded from full managers.
    expect(NEW_SYSTEM_ONLY_PERMISSION_KEYS).toContain('ops.inventory.credentials')
    expect(FULL_MANAGER).not.toContain('ops.inventory.credentials')
    expect(ALL).toContain('ops.inventory.credentials')
  })

  it('maps ADMIN to OWNER at every live venue and skips soft-deleted staff', async () => {
    const fake = makeStore({
      venues: [venue('v1'), venue('v2'), venue('v3', { deletedAt: new Date() })],
      staff: [
        staffRow({ id: 'admin1', role: 'ADMIN', venueId: 'v1' }),
        staffRow({ id: 'gone', role: 'ADMIN', venueId: 'v2', deletedAt: new Date() }),
      ],
    })

    const result = await runAccessUnificationMigration(fake.store)

    expect(result.ownerRolesCreated).toBe(2)
    expect(result.staffSkippedDeleted).toBe(1)
    const admin = fake.staff.find((row) => row.id === 'admin1')!
    expect(admin.accessRoleAssignments.map((a) => a.venueId).sort()).toEqual(['v1', 'v2'])
    for (const assignment of admin.accessRoleAssignments) {
      const role = fake.roles.find((row) => row.id === assignment.roleId)!
      expect(role.name).toBe(OWNER_ROLE_NAME)
      expect(new Set(role.permissionKeys)).toEqual(ALL_SET)
    }
    const gone = fake.staff.find((row) => row.id === 'gone')!
    expect(gone.accessRoleAssignments).toHaveLength(0)
    // default worker profiles created per live venue
    expect(fake.profiles.filter((p) => p.venueId === 'v1').length).toBeGreaterThanOrEqual(
      defaultWorkerProfilesPlan().length,
    )
    expect(fake.profiles.some((p) => p.venueId === 'v3')).toBe(false)
  })

  it('maps unrestricted MANAGER to FULL MANAGER at accessible venues only', async () => {
    const fake = makeStore({
      venues: [venue('v1'), venue('v2'), venue('v3')],
      staff: [
        staffRow({
          id: 'm1',
          role: 'MANAGER',
          venueId: 'v1',
          sharedVenueIds: ['v2'],
        }),
      ],
    })

    const result = await runAccessUnificationMigration(fake.store)
    expect(result.accessRoleAssignmentsSet).toBe(2)
    const manager = fake.staff.find((row) => row.id === 'm1')!
    expect(manager.accessRoleAssignments.map((a) => a.venueId).sort()).toEqual(['v1', 'v2'])
    for (const assignment of manager.accessRoleAssignments) {
      const role = fake.roles.find((row) => row.id === assignment.roleId)!
      expect(role.name).toBe(FULL_MANAGER_ROLE_NAME)
      expect(new Set(role.permissionKeys)).toEqual(new Set(FULL_MANAGER))
    }
  })

  it('folds a restricted manager custom role + manual grants into one materialised role', async () => {
    const existingRole = roleRow({
      id: 'custom',
      name: 'CALENDAR DESK',
      permissionKeys: ['calendar.calendar.view'],
    })
    const fake = makeStore({
      venues: [venue('v1')],
      roles: [existingRole],
      staff: [
        staffRow({
          id: 'm1',
          role: 'MANAGER',
          restricted: true,
          manualPermissions: [
            { venueId: 'v1', permissionKey: 'calendar.calendar.notify', deletedAt: null },
          ],
          accessRoleAssignments: [
            {
              venueId: 'v1',
              roleId: 'custom',
              deletedAt: null,
              role: {
                id: 'custom',
                isActive: true,
                deletedAt: null,
                permissionKeys: ['calendar.calendar.view'],
              },
            },
          ],
        }),
      ],
    })

    await runAccessUnificationMigration(fake.store)
    const manager = fake.staff.find((row) => row.id === 'm1')!
    const assignment = manager.accessRoleAssignments[0]
    const role = fake.roles.find((row) => row.id === assignment.roleId)!
    expect(role.id).not.toBe('custom')
    expect(new Set(role.permissionKeys)).toEqual(
      new Set(['calendar.calendar.view', 'calendar.calendar.notify']),
    )
    expect(fake.staff[0].manualPermissions.every((p) => p.deletedAt)).toBe(true)
    expect(fake.calls.manualCleared).toBe(1)
  })

  it('reuses an existing role when it already matches, and preserves existing live assignments', async () => {
    const existingRole = roleRow({
      id: 'custom',
      name: 'CALENDAR DESK',
      permissionKeys: ['calendar.calendar.view', 'calendar.calendar.notify'],
    })
    const fake = makeStore({
      venues: [venue('v1'), venue('v2')],
      roles: [existingRole],
      staff: [
        staffRow({
          id: 'm1',
          role: 'MANAGER',
          restricted: true,
          manualPermissions: [
            { venueId: 'v1', permissionKey: 'calendar.calendar.notify', deletedAt: null },
          ],
          accessRoleAssignments: [
            {
              venueId: 'v1',
              roleId: 'custom',
              deletedAt: null,
              role: {
                id: 'custom',
                isActive: true,
                deletedAt: null,
                permissionKeys: existingRole.permissionKeys,
              },
            },
          ],
        }),
        staffRow({
          id: 'admin1',
          role: 'ADMIN',
          venueId: 'v2',
          accessRoleAssignments: [
            {
              venueId: 'v1',
              roleId: 'custom',
              deletedAt: null,
              role: {
                id: 'custom',
                isActive: true,
                deletedAt: null,
                permissionKeys: existingRole.permissionKeys,
              },
            },
          ],
        }),
      ],
    })

    const result = await runAccessUnificationMigration(fake.store)
    const manager = fake.staff.find((row) => row.id === 'm1')!
    expect(manager.accessRoleAssignments[0].roleId).toBe('custom')
    expect(manager.accessRoleAssignments).toHaveLength(1)
    // ADMIN keeps pre-existing custom assignment at v1; OWNER is only added at
    // venues without any existing assignment row.
    const admin = fake.staff.find((row) => row.id === 'admin1')!
    expect(admin.accessRoleAssignments.find((a) => a.venueId === 'v1')!.roleId).toBe('custom')
    expect(admin.accessRoleAssignments.some((a) => a.venueId === 'v2')).toBe(true)
    expect(result.accessRoleAssignmentsSet).toBe(1)
  })

  it('gives floor STAFF no access role and a profile matching today’s effective worker keys', async () => {
    const fake = makeStore({
      venues: [venue('v1')],
      staff: [staffRow({ id: 'staff1', role: 'STAFF', venueId: 'v1', firstName: 'ALEX', lastName: 'CHEN' })],
    })

    const result = await runAccessUnificationMigration(fake.store)
    const member = fake.staff.find((row) => row.id === 'staff1')!
    expect(member.accessRoleAssignments).toHaveLength(0)
    expect(result.workerProfileAssignmentsSet).toBe(1)
    const assignment = member.workerProfileAssignments[0]
    const profile = fake.profiles.find((row) => row.id === assignment.profileId)!
    expect(profile.permissionKeys).not.toContain('worker.tips.view')
    expect(profile.permissionKeys).not.toContain('worker.training-status.view')
    expect(profile.permissionKeys).not.toContain('worker.team.view')
    expect(profile.permissionKeys).not.toContain('worker.tasks.author')
    expect(profile.permissionKeys).not.toContain('worker.breaches.view')
    expect(profile.permissionKeys).not.toContain('worker.deliveries.contacts')
    expect(profile.permissionKeys).toContain('worker.tasks.view')
    expect(profile.permissionKeys).toContain('worker.calendar.view')
  })

  it('never grants the new delivery-contacts key to floor legacy keys, but full managers keep it', () => {
    const floor = legacyEffectiveWorkerKeys(staffRow({ role: 'STAFF' }), 'v1')
    const admin = legacyEffectiveWorkerKeys(staffRow({ role: 'ADMIN' }), 'v1')
    expect(floor).not.toContain('worker.deliveries.contacts')
    expect(admin).toContain('worker.deliveries.contacts')
    expect(admin).toContain('worker.deliveries.view')
  })

  it('honours worker-facing admin grants for action keys', () => {
    const fake = makeStore({
      venues: [venue('v1')],
      staff: [
        staffRow({
          id: 'staff1',
          role: 'STAFF',
          manualPermissions: [
            { venueId: 'v1', permissionKey: 'execution.tasks.create', deletedAt: null },
            { venueId: 'v1', permissionKey: 'events.events.edit', deletedAt: null },
            { venueId: 'v1', permissionKey: 'notices.notices.post', deletedAt: null },
            { venueId: 'v1', permissionKey: 'floorplans.plans.edit', deletedAt: null },
          ],
        }),
      ],
    })
    const keys = legacyEffectiveWorkerKeys(fake.staff[0], 'v1')
    expect(keys).toContain('worker.tasks.author')
    expect(keys).toContain('worker.events.manage')
    expect(keys).toContain('worker.notices.manage')
    // Floorplan edit from the worker app was manager-only, not floor STAFF.
    expect(keys).not.toContain('worker.floorplan.manage')
    expect(keys).not.toContain('worker.giftcards.issue')
  })

  it('normalises pre-existing profiles on the first run (floor narrows, admin widens)', async () => {
    const equivalentProfile = profileRow({
      id: 'p-eq',
      name: 'FLOOR EXACT',
      permissionKeys: ['worker.tasks.view', 'worker.calendar.view', 'worker.help.view'],
    })
    const broadProfile = profileRow({
      id: 'p-broad',
      name: 'EDITED BEFORE MIGRATION',
      permissionKeys: [
        'worker.tasks.view',
        'worker.tasks.author',
        'worker.tips.view',
        'worker.breaches.view',
        'worker.calendar.view',
      ],
    })
    const narrowProfile = profileRow({
      id: 'p-narrow',
      name: 'NARROW ADMIN',
      permissionKeys: ['worker.tasks.view'],
    })
    const fake = makeStore({
      venues: [venue('v1')],
      profiles: [equivalentProfile, broadProfile, narrowProfile],
      staff: [
        staffRow({
          id: 'keep',
          role: 'STAFF',
          firstName: 'KEEP',
          lastName: 'ME',
          workerProfileAssignments: [
            {
              venueId: 'v1',
              profileId: 'p-eq',
              deletedAt: null,
              profile: {
                id: 'p-eq',
                isActive: true,
                deletedAt: null,
                permissionKeys: equivalentProfile.permissionKeys,
              },
            },
          ],
        }),
        staffRow({
          id: 'floor',
          role: 'STAFF',
          firstName: 'FLOOR',
          lastName: 'EDITED',
          workerProfileAssignments: [
            {
              venueId: 'v1',
              profileId: 'p-broad',
              deletedAt: null,
              profile: {
                id: 'p-broad',
                isActive: true,
                deletedAt: null,
                permissionKeys: broadProfile.permissionKeys,
              },
            },
          ],
        }),
        staffRow({
          id: 'admin1',
          role: 'ADMIN',
          firstName: 'ADMIN',
          lastName: 'LOCKED',
          workerProfileAssignments: [
            {
              venueId: 'v1',
              profileId: 'p-narrow',
              deletedAt: null,
              profile: {
                id: 'p-narrow',
                isActive: true,
                deletedAt: null,
                permissionKeys: narrowProfile.permissionKeys,
              },
            },
          ],
        }),
      ],
    })

    const expectedFloor = legacyEffectiveWorkerKeys(
      fake.staff.find((row) => row.id === 'floor')!,
      'v1',
    )
    const expectedAdmin = legacyEffectiveWorkerKeys(
      fake.staff.find((row) => row.id === 'admin1')!,
      'v1',
    )
    expect(expectedFloor).not.toContain('worker.tips.view')
    expect(expectedFloor).not.toContain('worker.breaches.view')
    expect(expectedFloor).not.toContain('worker.tasks.author')
    expect(expectedAdmin).toContain('worker.tips.view')
    expect(expectedAdmin).toContain('worker.breaches.view')

    const result = await runAccessUnificationMigration(fake.store)
    const keep = fake.staff.find((row) => row.id === 'keep')!
    expect(keep.workerProfileAssignments[0].profileId).toBe('p-eq')
    const floor = fake.staff.find((row) => row.id === 'floor')!
    const floorProfile = fake.profiles.find(
      (row) => row.id === floor.workerProfileAssignments[0].profileId,
    )!
    expect(floorProfile.permissionKeys).toEqual(expectedFloor)
    const admin = fake.staff.find((row) => row.id === 'admin1')!
    const adminProfile = fake.profiles.find(
      (row) => row.id === admin.workerProfileAssignments[0].profileId,
    )!
    expect(adminProfile.permissionKeys).toEqual(expectedAdmin)
    expect(result.workerProfileAssignmentsPreserved).toBe(1)
    expect(result.workerProfileAssignmentsSet).toBe(2)
    expect(fake.migratedVenues.has('v1')).toBe(true)
  })

  it('first run re-grants a pre-existing soft-deleted assignment, later runs preserve removals', async () => {
    const broadProfile = profileRow({
      id: 'p-broad',
      name: 'DELETED ASSIGNMENT PROFILE',
      permissionKeys: ['worker.tasks.view', 'worker.tips.view', 'worker.calendar.view'],
    })
    const fake = makeStore({
      venues: [venue('v1')],
      profiles: [broadProfile],
      staff: [
        staffRow({
          id: 'floor',
          role: 'STAFF',
          workerProfileAssignments: [
            {
              venueId: 'v1',
              profileId: 'p-broad',
              deletedAt: new Date('2026-01-01T00:00:00Z'),
              profile: {
                id: 'p-broad',
                isActive: true,
                deletedAt: null,
                permissionKeys: broadProfile.permissionKeys,
              },
            },
          ],
        }),
      ],
    })
    const expected = legacyEffectiveWorkerKeys(fake.staff[0], 'v1')
    const first = await runAccessUnificationMigration(fake.store)
    const member = fake.staff.find((row) => row.id === 'floor')!
    expect(first.workerProfileAssignmentsSet).toBe(1)
    expect(first.workerProfileAssignmentsPreserved).toBe(0)
    expect(member.workerProfileAssignments).toHaveLength(1)
    expect(member.workerProfileAssignments[0].deletedAt).toBeNull()
    expect(
      fake.profiles.find((row) => row.id === member.workerProfileAssignments[0].profileId)!
        .permissionKeys,
    ).toEqual(expected)

    // A later owner removes the assignment; a re-run must not re-grant it.
    member.workerProfileAssignments[0].deletedAt = new Date()
    const second = await runAccessUnificationMigration(fake.store)
    expect(second.workerProfileAssignmentsSet).toBe(0)
    expect(second.workerProfileAssignmentsPreserved).toBe(1)
    expect(member.workerProfileAssignments).toHaveLength(1)
    expect(member.workerProfileAssignments[0].deletedAt).toBeTruthy()
  })

  it('a seeded H&S-style restricted manager drops tips even with ALL WORKER SCREENS assigned', async () => {
    const allProfile = profileRow({
      id: 'p-full',
      name: 'ALL WORKER SCREENS',
      permissionKeys: [...WORKER_PERMISSION_KEYS],
    })
    const hs = staffRow({
      id: 'hs',
      role: 'MANAGER',
      restricted: true,
      manualPermissions: [
        { venueId: 'v1', permissionKey: 'compliance.tasks.view', deletedAt: null },
        { venueId: 'v1', permissionKey: 'compliance.tasks.create', deletedAt: null },
        { venueId: 'v1', permissionKey: 'compliance.tasks.edit', deletedAt: null },
        { venueId: 'v1', permissionKey: 'ops.inventory.view', deletedAt: null },
      ],
      workerProfileAssignments: [
        {
          venueId: 'v1',
          profileId: 'p-full',
          deletedAt: null,
          profile: {
            id: 'p-full',
            isActive: true,
            deletedAt: null,
            permissionKeys: [...WORKER_PERMISSION_KEYS],
          },
        },
      ],
    })
    const keys = legacyEffectiveWorkerKeys(hs, 'v1')
    expect(keys).not.toContain('worker.tips.view')
    expect(keys).not.toContain('worker.tips.approve')
    expect(keys).not.toContain('worker.tips.issue')
    expect(keys).not.toContain('worker.tasks.author')
    expect(keys).not.toContain('worker.breaches.view')

    const fake = makeStore({ venues: [venue('v1')], profiles: [allProfile], staff: [hs] })
    await runAccessUnificationMigration(fake.store)
    const member = fake.staff[0]
    const assigned = fake.profiles.find(
      (row) => row.id === member.workerProfileAssignments[0].profileId,
    )!
    expect(assigned.permissionKeys).toEqual(keys)
    expect(assigned.permissionKeys).not.toContain('worker.tips.view')
  })

  it('does not re-grant a removed worker profile or overwrite owner-edited keys on a re-run', async () => {
    const fake = makeStore({
      venues: [venue('v1')],
      staff: [staffRow({ id: 'admin1', role: 'ADMIN', venueId: 'v1' })],
    })

    await runAccessUnificationMigration(fake.store)
    const member = fake.staff.find((row) => row.id === 'admin1')!
    const assignment = member.workerProfileAssignments[0]
    const profile = fake.profiles.find((row) => row.id === assignment.profileId)!
    const editedKeys = [
      'worker.tasks.view',
      'worker.tasks.author',
      'worker.guides.author',
      'worker.events.manage',
      'worker.notices.manage',
      'worker.giftcards.issue',
      'worker.breaches.create',
      'worker.breaches.resolve',
      'worker.floorplan.manage',
    ]
    profile.permissionKeys = [...editedKeys]

    const afterEdit = await runAccessUnificationMigration(fake.store)
    expect(afterEdit.workerProfileAssignmentsSet).toBe(0)
    expect(member.workerProfileAssignments[0].profileId).toBe(profile.id)
    expect(profile.permissionKeys).toEqual(editedKeys)

    // A later owner removes the assignment (soft-deleted row stays in the table).
    assignment.deletedAt = new Date()
    const afterRemove = await runAccessUnificationMigration(fake.store)
    expect(afterRemove.workerProfileAssignmentsSet).toBe(0)
    expect(afterRemove.workerProfilesCreated).toBe(0)
    expect(member.workerProfileAssignments).toHaveLength(1)
    expect(member.workerProfileAssignments[0].deletedAt).toBeTruthy()
  })

  it('does not grant ADMIN_ONLY a worker profile by default', async () => {
    const fake = makeStore({
      venues: [venue('v1')],
      staff: [
        staffRow({ id: 'adminonly', role: 'MANAGER', restricted: true, workProfile: 'ADMIN_ONLY' }),
      ],
    })
    const result = await runAccessUnificationMigration(fake.store)
    expect(result.staffSkippedAdminOnly).toBe(1)
    const member = fake.staff.find((row) => row.id === 'adminonly')!
    expect(member.workerProfileAssignments).toHaveLength(0)
  })

  it('never re-adds keys removed from OWNER or overwrites default profiles on a re-run', async () => {
    const owner = roleRow({
      id: 'owner',
      name: OWNER_ROLE_NAME,
      permissionKeys: ['calendar.calendar.view'],
    })
    const fake = makeStore({
      venues: [venue('v1')],
      roles: [owner],
      staff: [staffRow({ id: 'admin1', role: 'ADMIN' })],
    })

    const first = await runAccessUnificationMigration(fake.store)
    expect(first.ownerRolesCreated).toBe(0)
    const ownerAfter = fake.roles.find((row) => row.id === 'owner')!
    expect(ownerAfter.permissionKeys).toEqual(['calendar.calendar.view'])
    const admin = fake.staff.find((row) => row.id === 'admin1')!
    expect(admin.accessRoleAssignments[0].roleId).toBe('owner')

    const second = await runAccessUnificationMigration(fake.store)
    expect(second.ownerRolesCreated).toBe(0)
    expect(second.accessRolesCreated).toBe(0)
    expect(second.workerProfilesCreated).toBe(0)
    expect(second.accessRoleAssignmentsSet).toBe(0)
    expect(second.workerProfileAssignmentsSet).toBe(0)
    expect(second.defaultWorkerProfilesCreated).toBe(0)
    expect(second.workerProfileAssignmentsPreserved).toBeGreaterThan(0)
    expect(fake.roles.find((row) => row.id === 'owner')!.permissionKeys).toEqual([
      'calendar.calendar.view',
    ])
  })

  it('preserves profiles in a venue created after the migration marker exists', async () => {
    const fake = makeStore({
      venues: [venue('v1')],
      staff: [staffRow({ id: 'staff1', role: 'STAFF', venueId: 'v1' })],
    })
    await runAccessUnificationMigration(fake.store)
    expect(fake.migratedVenues.has('v1')).toBe(true)

    // A venue created later gets its marker at creation time and starts with
    // new-model staff who deliberately hold a narrow profile under STAFF.role.
    fake.venues.push(venue('v2'))
    fake.migratedVenues.add('v2')
    const deliberate = profileRow({
      id: 'p-new',
      venueId: 'v2',
      name: 'ONBOARDING ONLY',
      permissionKeys: ['worker.tasks.view', 'worker.guides.view'],
    })
    fake.profiles.push(deliberate)
    fake.staff.push(
      staffRow({
        id: 'new-staff',
        role: 'STAFF',
        venueId: 'v2',
        workerProfileAssignments: [
          {
            venueId: 'v2',
            profileId: deliberate.id,
            deletedAt: null,
            profile: {
              id: deliberate.id,
              isActive: true,
              deletedAt: null,
              permissionKeys: deliberate.permissionKeys,
            },
          },
        ],
      }),
    )

    const rerun = await runAccessUnificationMigration(fake.store)
    const member = fake.staff.find((row) => row.id === 'new-staff')!
    expect(rerun.workerProfileAssignmentsSet).toBe(0)
    expect(member.workerProfileAssignments).toHaveLength(1)
    expect(member.workerProfileAssignments[0].profileId).toBe(deliberate.id)
    expect(fake.profiles.find((row) => row.id === deliberate.id)!.permissionKeys).toEqual(
      deliberate.permissionKeys,
    )
  })

  it('is idempotent on a second run', async () => {
    const fake = makeStore({
      venues: [venue('v1'), venue('v2')],
      staff: [
        staffRow({ id: 'admin1', role: 'ADMIN', venueId: 'v1' }),
        staffRow({ id: 'm1', role: 'MANAGER', venueId: 'v1', sharedVenueIds: ['v2'] }),
        staffRow({
          id: 'rm1',
          role: 'MANAGER',
          restricted: true,
          venueId: 'v1',
          manualPermissions: [
            { venueId: 'v1', permissionKey: 'compliance.tasks.view', deletedAt: null },
          ],
        }),
        staffRow({ id: 'staff1', role: 'STAFF', venueId: 'v1' }),
        staffRow({ id: 'adminonly', role: 'MANAGER', workProfile: 'ADMIN_ONLY', venueId: 'v1' }),
      ],
    })

    const first = await runAccessUnificationMigration(fake.store)
    expect(first.accessRolesCreated + first.accessRoleAssignmentsSet + first.workerProfilesCreated + first.workerProfileAssignmentsSet).toBeGreaterThan(0)
    const second = await runAccessUnificationMigration(fake.store)
    expect(second.accessRolesCreated).toBe(0)
    expect(second.accessRoleAssignmentsSet).toBe(0)
    expect(second.workerProfilesCreated).toBe(0)
    expect(second.workerProfileAssignmentsSet).toBe(0)
    expect(second.manualPermissionsCleared).toBe(0)
    expect(second.ownerRolesCreated).toBe(0)
    expect(second.accessRoleAssignmentsPreserved).toBeGreaterThan(0)
    expect(second.workerProfileAssignmentsPreserved).toBeGreaterThan(0)
  })
})
