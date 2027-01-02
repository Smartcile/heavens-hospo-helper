// Shared per-person staff update logic (#708). `PUT /api/admin/staff/[id]`
// and `POST /api/admin/staff/bulk` both call `updateStaffMember` so the
// permission, credential, venue-assignment and hidden-pay rules cannot drift.
import { NextRequest } from 'next/server'
import type { Session } from 'next-auth'
import { prisma } from '@hospo-ops/db'
import bcrypt from 'bcryptjs'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { getAccessibleVenueIds, resolveActiveVenueId } from '@/lib/venue-scope'
import { dismissPendingSectionWorkForGrant } from '@/lib/section-work.server'
import { parseHourTarget } from '@/lib/roster-hours'
import { isStaffReasonPolicy } from '@/lib/task-outcomes'
import { encryptSecret } from '@/lib/secret-encryption.server'
import {
  validateStaffVenueAssignments,
  syncStaffVenueAssignments,
  auditStaffVenueChanges,
  staffShareSourceVenueIds,
} from '@/lib/staff-venues.server'
import { staffScopeWhere } from '@/lib/staff-scope.server'
import { normaliseWorkProfile, validateStaffProfileChange } from '@/lib/staff-profile'
import { canViewHiddenPay } from '@/lib/pay-visibility.server'
import { isPayHiddenFromViewer, stripStaffPayFields } from '@/lib/pay-visibility'
import { isPrismaUniqueViolation, staffEmailClashBody } from '@/lib/staff-email'
import {
  applyStaffAccessAssignments,
  validateStaffAccessAssignments,
  type AssignedRoleGrant,
} from '@/lib/staff-access.server'
import type { RoleByVenueEntry } from '@/lib/access-roles'
import type { WorkerProfileByVenueEntry } from '@/lib/worker-profiles'
import {
  stripStaffContactFields,
  suppliedStaffContactFields,
  validateStaffContactFields,
} from '@/lib/staff-contact'

export const STAFF_UPDATE_TARGET_SELECT = {
  id: true,
  firstName: true,
  lastName: true,
  workProfile: true,
  email: true,
  password: true,
  pin: true,
  venueId: true,
  isActive: true,
  payHidden: true,
  positions: { select: { positionId: true, hourlyRate: true } },
  staffVenues: { where: { deletedAt: null }, select: { venueId: true } },
  accessRoles: {
    where: { deletedAt: null },
    select: {
      venueId: true,
      roleId: true,
      role: {
        select: {
          deletedAt: true,
          isActive: true,
          permissions: { select: { permissionKey: true } },
        },
      },
    },
  },
  workerProfileAssignments: {
    where: { deletedAt: null },
    select: {
      venueId: true,
      profileId: true,
      profile: { select: { deletedAt: true, isActive: true } },
    },
  },
} as const

export interface StaffUpdateTarget {
  id: string
  firstName: string
  lastName: string
  workProfile: string
  email: string | null
  password: string | null
  pin: string | null
  venueId: string
  isActive: boolean
  payHidden: boolean
  positions: { positionId: string; hourlyRate: number | null }[]
  staffVenues: { venueId: string }[]
  accessRoles: {
    venueId: string
    roleId: string
    role: {
      deletedAt: Date | null
      isActive: boolean
      permissions: { permissionKey: string }[]
    } | null
  }[]
  workerProfileAssignments: {
    venueId: string
    profileId: string
    profile: { deletedAt: Date | null; isActive: boolean } | null
  }[]
}

export interface StaffUpdateBulkContext {
  actingVenueId: string
  /** Access-role / worker-profile entries validated once by the bulk route. */
  roleEntries: RoleByVenueEntry[]
  profileEntries: WorkerProfileByVenueEntry[]
  roleGrants: AssignedRoleGrant[]
  /** Assignment venues where the actor holds `team.staff.access`. */
  actorAccessVenues: ReadonlySet<string>
  roleAssignmentsProvided: boolean
  profileAssignmentsProvided: boolean
}

export type StaffUpdateOutcome =
  | { ok: true; body: Record<string, unknown>; skippedVenues: string[] }
  | { ok: false; status: number; body: Record<string, unknown>; skippedVenues: string[] }

interface StaffUpdateBodyFields {
  firstName?: unknown
  lastName?: unknown
  pin?: unknown
  email?: string | null
  password?: unknown
  workProfile?: unknown
  venueId?: string
  departmentId?: string | null
  isActive?: boolean
  hourlyRate?: unknown
  payHidden?: unknown
  employmentType?: string | null
  defaultVenueId?: string | null
  swiftPosId?: string | null
  employeeNumber?: string | null
  myHrId?: string | null
  loadedReportsId?: string | null
  venueIds?: unknown
  accessRoleByVenue?: unknown
  workerProfileByVenue?: unknown
  sectionIds?: unknown
  positions?: unknown
  positionIds?: unknown
  positionsAdd?: unknown
  positionsRemove?: unknown
  minHoursPerWeek?: unknown
  wantedHoursPerWeek?: unknown
  targetHoursPerWeek?: unknown
  taxCode?: unknown
  kiwiSaverRate?: unknown
  studentLoan?: unknown
  outcomeReasonPolicy?: unknown
}

export function isLiveRoleAssignment(assignment: {
  role?: {
    deletedAt: Date | null
    isActive: boolean
    permissions?: { permissionKey: string }[]
  } | null
}): boolean {
  return Boolean(
    assignment.role && assignment.role.deletedAt === null && assignment.role.isActive !== false,
  )
}

export async function actorCanGrantKeys(
  session: { user: { id: string } },
  venueId: string,
  permissionKeys: readonly string[],
): Promise<boolean> {
  if (permissionKeys.length === 0) return true
  if (await staffHasPermission(session.user.id, venueId, 'settings.system.manage')) return true
  for (const key of permissionKeys) {
    if (!(await staffHasPermission(session.user.id, venueId, key))) return false
  }
  return true
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of value) {
    if (typeof raw !== 'string') continue
    const id = raw.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

export async function updateStaffMember(input: {
  session: Session
  req: NextRequest
  staffId: string
  body: Record<string, unknown>
  /** Preloaded target (bulk). When omitted the helper loads it via staffScopeWhere. */
  target?: StaffUpdateTarget
  /** Present when called from POST /api/admin/staff/bulk. */
  bulk?: StaffUpdateBulkContext
}): Promise<StaffUpdateOutcome> {
  const { session, req, staffId, body, bulk } = input
  // Populated by the bulk applicability filter below; failures raised after
  // that point still report the venues that were skipped for this person.
  const skippedVenues: string[] = []
  const fail = (
    status: number,
    error: string,
    extra?: Record<string, unknown>,
  ): StaffUpdateOutcome => ({
    ok: false,
    status,
    body: { error, ...extra },
    skippedVenues: [...skippedVenues],
  })

  let target: StaffUpdateTarget | null = input.target ?? null
  if (!target) {
    const sourceVenueIds = await staffShareSourceVenueIds()
    target = await prisma.staff.findFirst({
      where: { id: staffId, ...staffScopeWhere(session, sourceVenueIds) },
      select: STAFF_UPDATE_TARGET_SELECT,
    })
  }
  if (!target) return fail(404, 'Not found')

  const actingVenueId =
    bulk?.actingVenueId ?? resolveActiveVenueId(session, req) ?? session.user.venueId
  // #423: receiving-venue edits to shared staff are read-only — the active
  // venue must be the person's home venue.
  if (target.venueId !== actingVenueId) {
    return fail(403, 'SHARED STAFF CAN ONLY BE EDITED AT THEIR HOME VENUE')
  }
  if (!(await staffHasPermission(session.user.id, target.venueId, 'team.staff.edit'))) {
    return fail(403, 'Forbidden')
  }
  // #665: viewing contact details needs team.staff.contacts; writing them also
  // needs the edit grant above (already checked at the home venue).
  const canViewContacts = await staffHasPermission(
    session.user.id,
    target.venueId,
    'team.staff.contacts',
  )
  // #453: hidden-pay access is graded at the venue being acted on.
  const canSeeHiddenPay = await canViewHiddenPay(session, actingVenueId)
  const targetPayHidden = target.payHidden === true
  const contactFieldKeys = suppliedStaffContactFields(body)
  if (contactFieldKeys.length > 0 && !canViewContacts) {
    return fail(403, 'STAFF CONTACT DETAILS PERMISSION REQUIRED')
  }
  const b = body as StaffUpdateBodyFields
  const {
    firstName,
    lastName,
    pin,
    email,
    password,
    workProfile,
    venueId,
    departmentId,
    isActive,
    hourlyRate,
    payHidden,
    employmentType,
    defaultVenueId,
    swiftPosId,
    employeeNumber,
    myHrId,
    loadedReportsId,
    venueIds,
    accessRoleByVenue,
    workerProfileByVenue,
  } = b

  const normalisedEmail = email !== undefined ? (email?.trim().toLowerCase() || null) : undefined
  const existingLiveRoles = (target.accessRoles ?? []).filter(isLiveRoleAssignment)
  const targetHasAccessRole = existingLiveRoles.length > 0
  const existingLiveProfiles = (target.workerProfileAssignments ?? []).filter(
    (assignment) =>
      assignment.profile &&
      assignment.profile.deletedAt === null &&
      assignment.profile.isActive !== false,
  )
  const targetHasWorkerProfile = existingLiveProfiles.length > 0

  // Access-sensitive changes need the access-control grant. Org edits stay on
  // team.staff.edit (the route guard above). The bulk route prechecks the
  // grant once for the whole batch before calling this helper.
  const actorId = session.user.id
  const targetHomeVenueId = target.venueId
  let accessGrantChecked: StaffUpdateOutcome | null = null
  let accessGranted = false
  async function requireAccessGrant(): Promise<StaffUpdateOutcome | null> {
    if (bulk) return null
    if (!accessGrantChecked) {
      const denied = await guardAccess(session, req, 'team.staff.access')
      if (denied) {
        const deniedBody = await denied.json().catch(() => ({ error: 'Forbidden' }))
        accessGrantChecked = {
          ok: false,
          status: denied.status,
          body: (deniedBody ?? { error: 'Forbidden' }) as Record<string, unknown>,
          skippedVenues: [],
        }
      } else if (
        !(await staffHasPermission(actorId, targetHomeVenueId, 'team.staff.access'))
      ) {
        accessGrantChecked = fail(403, 'Forbidden')
      }
      accessGranted = accessGrantChecked === null
    }
    return accessGrantChecked
  }

  if (password) {
    const gate = await requireAccessGrant()
    if (gate) return gate
  }
  if (normalisedEmail !== undefined && normalisedEmail !== target.email) {
    const gate = await requireAccessGrant()
    if (gate) return gate
  }
  if (venueId !== undefined && venueId !== target.venueId) {
    const gate = await requireAccessGrant()
    if (gate) return gate
  }
  const workProfileChanged =
    workProfile !== undefined &&
    normaliseWorkProfile(workProfile) !== normaliseWorkProfile(target.workProfile)
  if (workProfileChanged) {
    const gate = await requireAccessGrant()
    if (gate) return gate
  }
  const statusChanged = isActive !== undefined && isActive !== target.isActive
  if (venueIds !== undefined) {
    const gate = await requireAccessGrant()
    if (gate) return gate
  }
  if (accessRoleByVenue !== undefined || workerProfileByVenue !== undefined) {
    const gate = await requireAccessGrant()
    if (gate) return gate
  }
  if (targetHasAccessRole) {
    if (pin) {
      const gate = await requireAccessGrant()
      if (gate) return gate
    }
    if (statusChanged) {
      const gate = await requireAccessGrant()
      if (gate) return gate
    }
  }

  const updates: Record<string, unknown> = {}

  // #665: validate and stage supplied contact fields ('' clears to null;
  // omitted fields stay untouched). A supplied field needs team.staff.contacts
  // (checked above) in addition to the route/edit grant.
  if (contactFieldKeys.length > 0) {
    const contact = validateStaffContactFields(body)
    if (!contact.ok) return fail(422, contact.error)
    Object.assign(updates, contact.values)
  }

  // #453: only a hidden-pay viewer may change pay visibility.
  if (payHidden !== undefined) {
    if (typeof payHidden !== 'boolean') return fail(422, 'INVALID PAY VISIBILITY')
    if (payHidden !== targetPayHidden) {
      if (!canSeeHiddenPay) {
        return fail(403, 'ONLY AN ADMIN OR A HIDDEN-PAY VIEWER CAN CHANGE PAY VISIBILITY')
      }
      updates.payHidden = payHidden
    }
  }

  if (firstName !== undefined) updates.firstName = String(firstName).toUpperCase().trim()
  if (lastName !== undefined) updates.lastName = String(lastName).toUpperCase().trim()
  if (venueId !== undefined && venueId !== target.venueId) {
    if (!getAccessibleVenueIds(session).includes(venueId)) {
      return fail(403, 'VENUE NOT AVAILABLE TO THIS SESSION')
    }
    if (!(await staffHasPermission(session.user.id, venueId, 'team.staff.access'))) {
      return fail(403, 'Forbidden')
    }
    updates.venueId = venueId
  }
  if (departmentId !== undefined) updates.departmentId = departmentId ?? null
  if (isActive !== undefined) updates.isActive = isActive
  // #453 PUT-wipe guard: an actor who cannot see a hidden person's pay must
  // not overwrite the stored base rate with a null/blank form value.
  if (hourlyRate !== undefined && !(targetPayHidden && !canSeeHiddenPay)) {
    updates.hourlyRate = hourlyRate != null ? Number(hourlyRate) : null
  }
  if (employmentType !== undefined) updates.employmentType = employmentType || null
  for (const field of ['minHoursPerWeek', 'wantedHoursPerWeek', 'targetHoursPerWeek'] as const) {
    if (b[field] !== undefined) {
      const parsed = parseHourTarget(b[field])
      if (!parsed.ok) return fail(400, 'HOUR TARGETS MUST BE NON-NEGATIVE NUMBERS')
      updates[field] = parsed.value
    }
  }
  if (b.taxCode !== undefined) {
    updates.taxCode = typeof b.taxCode === 'string' ? b.taxCode.trim() || null : null
  }
  if (b.kiwiSaverRate !== undefined) {
    updates.kiwiSaverRate = b.kiwiSaverRate != null ? Number(b.kiwiSaverRate) : null
  }
  if (b.studentLoan !== undefined) updates.studentLoan = !!b.studentLoan
  if (b.outcomeReasonPolicy !== undefined) {
    if (!isStaffReasonPolicy(b.outcomeReasonPolicy)) return fail(400, 'INVALID REASON POLICY')
    updates.outcomeReasonPolicy = b.outcomeReasonPolicy
  }
  if (defaultVenueId !== undefined) updates.defaultVenueId = defaultVenueId || null
  if (swiftPosId !== undefined) updates.swiftPosId = swiftPosId?.trim() || null
  if (employeeNumber !== undefined) updates.employeeNumber = employeeNumber?.trim() || null
  if (myHrId !== undefined) updates.myHrId = myHrId?.trim() || null
  if (loadedReportsId !== undefined) updates.loadedReportsId = loadedReportsId?.trim() || null

  // Replace the staff member's section membership when provided (#631: admins
  // may hold sections too — no #449 block).
  if (b.sectionIds !== undefined) {
    const ids: string[] = Array.isArray(b.sectionIds) ? (b.sectionIds as string[]) : []
    updates.sections = { deleteMany: {}, create: ids.map((sectionId: string) => ({ sectionId })) }
  }

  // Roles — a person can hold several, each with an optional per-role rate.
  // `positions` (objects) supersedes `positionIds`. For a hidden person the
  // actor who cannot see hidden pay cannot change (or wipe) any existing
  // per-position override: memberships may change, stored rates are preserved.
  // Bulk (#708) merges `positionsAdd` / `positionsRemove` into the stored rows
  // so existing rates (and hidden pay) are never rewritten.
  // `positionsAdd` / `positionsRemove` are bulk-only: PUT keeps full-replace
  // semantics and ignores them.
  const positionsMergeProvided =
    Boolean(bulk) && (b.positionsAdd !== undefined || b.positionsRemove !== undefined)
  const positionsReplaceProvided = b.positions !== undefined || b.positionIds !== undefined
  if (positionsMergeProvided || positionsReplaceProvided) {
    const preserveStoredRates = targetPayHidden && !canSeeHiddenPay
    const existingRates = new Map(
      (target.positions ?? []).map((position) => [position.positionId, position.hourlyRate]),
    )
    const rateFor = (positionId: string, incoming?: unknown): number | null => {
      if (preserveStoredRates) return existingRates.get(positionId) ?? null
      return typeof incoming === 'number' ? incoming : null
    }
    if (positionsMergeProvided) {
      const removeSet = new Set(stringList(b.positionsRemove))
      const rows: { positionId: string; hourlyRate: number | null }[] = []
      const seen = new Set<string>()
      for (const row of target.positions ?? []) {
        if (removeSet.has(row.positionId) || seen.has(row.positionId)) continue
        seen.add(row.positionId)
        rows.push({ positionId: row.positionId, hourlyRate: row.hourlyRate ?? null })
      }
      for (const positionId of stringList(b.positionsAdd)) {
        if (removeSet.has(positionId) || seen.has(positionId)) continue
        seen.add(positionId)
        rows.push({ positionId, hourlyRate: null })
      }
      updates.positions = { deleteMany: {}, create: rows }
    } else {
      const rows: { positionId: string; hourlyRate: number | null }[] = []
      if (Array.isArray(b.positions)) {
        const seen = new Set<string>()
        for (const p of b.positions) {
          const item = (p ?? {}) as { positionId?: unknown; hourlyRate?: unknown }
          const positionId = typeof item.positionId === 'string' ? item.positionId : null
          if (!positionId || seen.has(positionId)) continue
          seen.add(positionId)
          rows.push({ positionId, hourlyRate: rateFor(positionId, item.hourlyRate) })
        }
      } else if (Array.isArray(b.positionIds)) {
        for (const positionId of [...new Set(b.positionIds as string[])]) {
          if (positionId) rows.push({ positionId, hourlyRate: rateFor(positionId) })
        }
      }
      updates.positions = { deleteMany: {}, create: rows }
    }
  }

  // PIN: empty/undefined leaves it unchanged; empty string clears it.
  if (pin) {
    if (!/^\d{2,4}$/.test(String(pin))) {
      return fail(400, 'PIN must be 2-4 digits')
    }
    updates.pin = await bcrypt.hash(String(pin), 10)
    updates.pinEncrypted = encryptSecret(String(pin))
  }

  if (normalisedEmail !== undefined) {
    if (normalisedEmail) {
      // #454: align the pre-check with the global unique index — soft-deleted
      // rows keep blocking the email too (no `deletedAt: null` filter here).
      const clash = await prisma.staff.findFirst({
        where: { email: normalisedEmail, NOT: { id: staffId } },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          venueId: true,
          deletedAt: true,
          venue: { select: { id: true, name: true } },
        },
      })
      if (clash) {
        // Single-venue sessions get the generic message only — no cross-venue name leak.
        return {
          ok: false,
          status: 409,
          body: staffEmailClashBody(clash, { includeExisting: accessGranted }) as unknown as Record<
            string,
            unknown
          >,
          skippedVenues: [],
        }
      }
    }
    updates.email = normalisedEmail
  }

  if (password) {
    if (String(password).length < 8) return fail(400, 'Password must be at least 8 characters')
    updates.password = await bcrypt.hash(String(password), 10)
  }

  // #631: work profile is a roster-visibility flag only (no software role).
  const profileCheck = validateStaffProfileChange({
    workProfile: workProfile !== undefined ? workProfile : normaliseWorkProfile(target.workProfile),
  })
  if (!profileCheck.ok) return fail(422, profileCheck.error)
  if (workProfile !== undefined) updates.workProfile = profileCheck.workProfile

  // Extra venue assignments need the access grant and are validated before
  // anything is written; a manager save leaves existing rows untouched (#317).
  let checkedVenueIds: string[] | null = null
  if (venueIds !== undefined) {
    const checked = await validateStaffVenueAssignments({
      session,
      requestedVenueIds: venueIds,
      homeVenueId: (updates.venueId as string | undefined) ?? target.venueId,
      workProfile: profileCheck.workProfile,
    })
    if (!checked.ok) return fail(checked.status, checked.error)
    checkedVenueIds = checked.venueIds
    for (const targetVenueId of checkedVenueIds) {
      if (!(await staffHasPermission(session.user.id, targetVenueId, 'team.staff.access'))) {
        return fail(403, 'Forbidden')
      }
    }
  }

  // Per-venue Access Role + Worker Profile assignments (#631). Validate before
  // writing anything so an invalid assignment never partially applies.
  // Bulk (#708): the batch validated the entries once and reports per-person
  // `skippedVenues` for entries that do not apply to that person.
  let allowedVenues: Set<string>
  let roleEntries: RoleByVenueEntry[] = []
  let profileEntries: WorkerProfileByVenueEntry[] = []
  let roleGrants: AssignedRoleGrant[] = []

  if (bulk) {
    allowedVenues = new Set([
      (updates.venueId as string | undefined) ?? target.venueId,
      ...(target.staffVenues ?? []).map((venue) => venue.venueId),
    ])
    const skipped = new Set<string>()
    const markSkipped = (venueId: string) => {
      if (skipped.has(venueId)) return
      skipped.add(venueId)
      skippedVenues.push(venueId)
    }
    const applicable = <T extends { venueId: string }>(entries: T[]): T[] =>
      entries.filter((entry) => {
        const ok = allowedVenues.has(entry.venueId) && bulk.actorAccessVenues.has(entry.venueId)
        if (!ok) markSkipped(entry.venueId)
        return ok
      })
    if (bulk.roleAssignmentsProvided) roleEntries = applicable(bulk.roleEntries)
    if (bulk.profileAssignmentsProvided) profileEntries = applicable(bulk.profileEntries)
    roleGrants = bulk.roleGrants.filter((grant) =>
      roleEntries.some((entry) => entry.venueId === grant.venueId && entry.roleId === grant.roleId),
    )
    const unchangedRoleGrants = new Set(
      existingLiveRoles.map((assignment) => `${assignment.venueId}:${assignment.roleId}`),
    )
    for (const grant of roleGrants) {
      if (unchangedRoleGrants.has(`${grant.venueId}:${grant.roleId}`)) continue
      if (!(await actorCanGrantKeys(session, grant.venueId, grant.permissionKeys))) {
        return fail(403, 'CANNOT GRANT PERMISSIONS YOU DO NOT HOLD')
      }
    }
  } else {
    allowedVenues = new Set([
      (updates.venueId as string | undefined) ?? target.venueId,
      ...(target.staffVenues ?? []).map((venue) => venue.venueId),
      ...(checkedVenueIds ?? []),
    ])
    const assignmentCheck = await validateStaffAccessAssignments({
      accessRoleByVenue,
      workerProfileByVenue,
      allowedVenues,
    })
    if (!assignmentCheck.ok) return fail(assignmentCheck.status, assignmentCheck.error)
    roleEntries = assignmentCheck.roleEntries
    profileEntries = assignmentCheck.profileEntries
    roleGrants = assignmentCheck.roleGrants
    const assignmentVenueIds = [
      ...new Set([
        ...roleEntries.map((entry) => entry.venueId),
        ...profileEntries.map((entry) => entry.venueId),
      ]),
    ]
    for (const assignmentVenueId of assignmentVenueIds) {
      if (!(await staffHasPermission(session.user.id, assignmentVenueId, 'team.staff.access'))) {
        return fail(403, 'Forbidden')
      }
    }
    const unchangedRoleGrants = new Set(
      existingLiveRoles.map((assignment) => `${assignment.venueId}:${assignment.roleId}`),
    )
    for (const grant of roleGrants) {
      if (unchangedRoleGrants.has(`${grant.venueId}:${grant.roleId}`)) continue
      if (!(await actorCanGrantKeys(session, grant.venueId, grant.permissionKeys))) {
        return fail(403, 'CANNOT GRANT PERMISSIONS YOU DO NOT HOLD')
      }
    }
  }

  // Effective access/profile state after this save (used for credential rules).
  let finalHasAccessRole = targetHasAccessRole
  if (accessRoleByVenue !== undefined) {
    const byVenue = new Map(existingLiveRoles.map((a) => [a.venueId, true]))
    for (const entry of roleEntries) {
      if (entry.roleId) byVenue.set(entry.venueId, true)
      else byVenue.delete(entry.venueId)
    }
    finalHasAccessRole = byVenue.size > 0
  }
  let finalHasWorkerProfile = targetHasWorkerProfile
  if (workerProfileByVenue !== undefined) {
    const byVenue = new Map(existingLiveProfiles.map((a) => [a.venueId, true]))
    for (const entry of profileEntries) {
      if (entry.profileId) byVenue.set(entry.venueId, true)
      else byVenue.delete(entry.venueId)
    }
    finalHasWorkerProfile = byVenue.size > 0
  }

  const finalEmail = updates.email !== undefined ? (updates.email as string | null) : target.email
  if (finalHasAccessRole) {
    if (!finalEmail) return fail(400, 'Email is required for an access role')
    if (!target.password && !password) return fail(400, 'Password is required for an access role')
  }
  if (finalHasWorkerProfile && !finalHasAccessRole && !target.pin && !pin) {
    return fail(400, 'A PIN is required for a worker profile')
  }

  // Credential changes must not let an actor take over an account whose live
  // access role(s) carry permission keys the actor does not hold, unless the
  // actor holds settings.system.manage at that venue.
  const credentialsChanging =
    Boolean(password) ||
    (normalisedEmail !== undefined && normalisedEmail !== target.email) ||
    Boolean(pin)
  if (credentialsChanging || statusChanged || workProfileChanged) {
    const finalRoleKeys = new Map<string, Set<string>>()
    for (const assignment of existingLiveRoles) {
      const keys = finalRoleKeys.get(assignment.venueId) ?? new Set<string>()
      for (const permission of assignment.role?.permissions ?? []) keys.add(permission.permissionKey)
      finalRoleKeys.set(assignment.venueId, keys)
    }
    if (accessRoleByVenue !== undefined) {
      const newKeysByVenue = new Map(
        roleGrants.map((grant) => [grant.venueId, grant.permissionKeys]),
      )
      for (const entry of roleEntries) {
        if (entry.roleId) {
          finalRoleKeys.set(entry.venueId, new Set(newKeysByVenue.get(entry.venueId) ?? []))
        } else {
          finalRoleKeys.delete(entry.venueId)
        }
      }
    }
    for (const [roleVenueId, keys] of finalRoleKeys) {
      if (!(await actorCanGrantKeys(session, roleVenueId, [...keys]))) {
        return fail(
          403,
          credentialsChanging
            ? 'CANNOT CHANGE CREDENTIALS FOR AN ACCOUNT WITH PERMISSIONS YOU DO NOT HOLD'
            : 'CANNOT CHANGE ACCESS FOR AN ACCOUNT WITH PERMISSIONS YOU DO NOT HOLD',
        )
      }
    }
  }

  let staff
  try {
    staff = await prisma.staff.update({
      where: { id: staffId },
      data: updates,
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        workProfile: true,
        venueId: true,
        departmentId: true,
        profilePhotoUrl: true,
        phone: true,
        contactEmail: true,
        address: true,
        emergencyContactName: true,
        emergencyContactPhone: true,
        emergencyContactRelationship: true,
        isActive: true,
        swiftPosId: true,
        employeeNumber: true,
        myHrId: true,
        loadedReportsId: true,
        hourlyRate: true,
        payHidden: true,
        employmentType: true,
        outcomeReasonPolicy: true,
        minHoursPerWeek: true,
        wantedHoursPerWeek: true,
        targetHoursPerWeek: true,
        defaultVenueId: true,
        staffVenues: { where: { deletedAt: null }, select: { venueId: true } },
        accessRoles: {
          where: { deletedAt: null },
          select: {
            venueId: true,
            roleId: true,
            role: { select: { id: true, name: true, deletedAt: true, isActive: true } },
          },
        },
        workerProfileAssignments: {
          where: { deletedAt: null },
          select: {
            venueId: true,
            profileId: true,
            profile: { select: { id: true, name: true, deletedAt: true, isActive: true } },
          },
        },
      },
    })
  } catch (err) {
    if (isPrismaUniqueViolation(err)) {
      return {
        ok: false,
        status: 409,
        body: staffEmailClashBody(null, { includeExisting: false }) as unknown as Record<
          string,
          unknown
        >,
        skippedVenues: [...skippedVenues],
      }
    }
    throw err
  }

  await applyStaffAccessAssignments({
    staffId,
    roleEntries: roleEntries.filter((entry) => allowedVenues.has(entry.venueId)),
    profileEntries: profileEntries.filter((entry) => allowedVenues.has(entry.venueId)),
  })

  // A manual grant from the Staff modal supersedes a pending review (#631:
  // admins with positions/sections are included).
  if (b.sectionIds !== undefined) {
    const grantedIds: string[] = Array.isArray(b.sectionIds) ? (b.sectionIds as string[]) : []
    try {
      await dismissPendingSectionWorkForGrant(staffId, grantedIds, session.user.id)
    } catch { /* best-effort — the grant already succeeded */ }
  }

  // Extra venue assignments: the validation above ran before the staff update
  // so a rejected grant writes nothing (#317). Removed rows are soft-deleted
  // and a returning venue revives the same row (#322).
  if (checkedVenueIds !== null) {
    const changes = await syncStaffVenueAssignments(staffId, checkedVenueIds)
    if (changes?.grantedVenueIds?.length || changes?.revokedVenueIds?.length) {
      await auditStaffVenueChanges({
        session,
        homeVenueId: (updates.venueId as string | undefined) ?? target.venueId,
        changes,
        workProfile: profileCheck.workProfile,
      })
    }
  }

  const updatedVisible = stripStaffPayFields(
    staff,
    isPayHiddenFromViewer(staff.payHidden === true, canSeeHiddenPay),
  )
  return {
    ok: true,
    body: {
      ...(canViewContacts ? updatedVisible : stripStaffContactFields(updatedVisible)),
      canViewHiddenPay: canSeeHiddenPay,
    },
    skippedVenues,
  }
}
