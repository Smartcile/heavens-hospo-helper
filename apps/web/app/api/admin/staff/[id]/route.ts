import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import bcrypt from 'bcryptjs'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import {
  getAccessibleVenueIds,
  getManagerVenueId,
  isVenueLocked,
  resolveActiveVenueId,
} from '@/lib/venue-scope'
import { dismissPendingSectionWorkForGrant } from '@/lib/section-work.server'
import { parseHourTarget } from '@/lib/roster-hours'
import { isStaffReasonPolicy } from '@/lib/task-outcomes'
import { encryptSecret } from '@/lib/secret-encryption.server'
import { validateStaffVenueAssignments, syncStaffVenueAssignments, auditStaffVenueChanges, staffShareSourceVenueIds } from '@/lib/staff-venues.server'
import { staffScopeWhere } from '@/lib/staff-scope.server'
import { findStaffBlockers } from '@/lib/staff-usage.server'
import { STAFF_IN_USE_ERROR } from '@/lib/staff-usage'
import { normaliseWorkProfile, validateStaffProfileChange } from '@/lib/staff-profile'
import { canViewHiddenPay } from '@/lib/pay-visibility.server'
import { isPayHiddenFromViewer, stripStaffPayFields } from '@/lib/pay-visibility'
import { isPrismaUniqueViolation, staffEmailClashBody } from '@/lib/staff-email'
import {
  applyStaffAccessAssignments,
  validateStaffAccessAssignments,
} from '@/lib/staff-access.server'
import {
  stripStaffContactFields,
  suppliedStaffContactFields,
  validateStaffContactFields,
} from '@/lib/staff-contact'

interface Params {
  params: { id: string }
}

function isPrismaForeignKeyViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'P2003'
  )
}

function isLiveRoleAssignment(assignment: {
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

async function actorCanGrantKeys(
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

export async function GET(_req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, _req, 'team.staff.view')
  if (denied) return denied

  const sourceVenueIds = await staffShareSourceVenueIds()
  const staff = await prisma.staff.findFirst({
    where: { id: params.id, ...staffScopeWhere(session, sourceVenueIds) },
    select: {
      id: true, firstName: true, lastName: true, email: true, workProfile: true, venueId: true,
      departmentId: true, isActive: true, hourlyRate: true, payHidden: true, employmentType: true,
      phone: true, contactEmail: true, address: true,
      emergencyContactName: true, emergencyContactPhone: true, emergencyContactRelationship: true,
      outcomeReasonPolicy: true,
      minHoursPerWeek: true, wantedHoursPerWeek: true, targetHoursPerWeek: true,
      taxCode: true, kiwiSaverRate: true, studentLoan: true,
      swiftPosId: true, employeeNumber: true, myHrId: true, loadedReportsId: true,
      pin: true,
      sections: { select: { sectionId: true } },
      sectionWorkReviews: {
        where: { deletedAt: null, status: 'PENDING' },
        select: { sectionId: true },
      },
      positions: { select: { positionId: true, hourlyRate: true } },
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
  if (!staff) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (staff.venueId && !(await staffHasPermission(session.user.id, staff.venueId, 'team.staff.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const { pin: pinHash, accessRoles, workerProfileAssignments, ...rest } = staff
  const viewerVenueId = isVenueLocked(session)
    ? getManagerVenueId(session, _req) ?? staff.venueId
    : staff.venueId
  const canViewContacts = staff.venueId
    ? await staffHasPermission(session.user.id, staff.venueId, 'team.staff.contacts')
    : false
  const canEditContacts =
    canViewContacts &&
    (await staffHasPermission(session.user.id, staff.venueId, 'team.staff.edit'))
  const canSeeHiddenPay = await canViewHiddenPay(session, viewerVenueId)
  const payHidden = rest.payHidden === true
  const payVisible = stripStaffPayFields(
    { ...rest, payHidden },
    isPayHiddenFromViewer(payHidden, canSeeHiddenPay),
  )
  const visible = canViewContacts ? payVisible : stripStaffContactFields(payVisible)
  const liveRoles = (accessRoles ?? []).filter(isLiveRoleAssignment)
  const liveProfiles = (workerProfileAssignments ?? []).filter(
    (assignment) =>
      assignment.profile &&
      assignment.profile.deletedAt === null &&
      assignment.profile.isActive !== false,
  )
  return NextResponse.json({
    ...visible,
    accessRoleByVenue: liveRoles.map((assignment) => ({
      venueId: assignment.venueId,
      roleId: assignment.roleId,
      roleName: assignment.role?.name ?? null,
    })),
    workerProfileByVenue: liveProfiles.map((assignment) => ({
      venueId: assignment.venueId,
      profileId: assignment.profileId,
      profileName: assignment.profile?.name ?? null,
    })),
    canViewHiddenPay: canSeeHiddenPay,
    canViewContacts,
    canEditContacts,
    pinSet: Boolean(pinHash),
  })
}

export async function PUT(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.staff.edit')
  if (denied) return denied

  const sourceVenueIds = await staffShareSourceVenueIds()
  const target = await prisma.staff.findFirst({
    where: { id: params.id, ...staffScopeWhere(session, sourceVenueIds) },
    select: {
      id: true,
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
    },
  })
  if (!target) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const actingVenueId = resolveActiveVenueId(session, req) ?? session.user.venueId
  // #423: receiving-venue edits to shared staff are read-only — the active
  // venue must be the person's home venue.
  if (target.venueId !== actingVenueId) {
    return NextResponse.json(
      { error: 'SHARED STAFF CAN ONLY BE EDITED AT THEIR HOME VENUE' },
      { status: 403 },
    )
  }
  if (!(await staffHasPermission(session.user.id, target.venueId, 'team.staff.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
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
  const body = await req.json()
  const contactFieldKeys = suppliedStaffContactFields(body)
  if (contactFieldKeys.length > 0 && !canViewContacts) {
    return NextResponse.json(
      { error: 'STAFF CONTACT DETAILS PERMISSION REQUIRED' },
      { status: 403 },
    )
  }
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
  } = body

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
  // team.staff.edit (the route guard above).
  const actorId = session.user.id
  const targetHomeVenueId = target.venueId
  let accessGrantChecked: NextResponse | null = null
  let accessGranted = false
  async function requireAccessGrant(): Promise<NextResponse | null> {
    if (!accessGrantChecked) {
      const denied = await guardAccess(session, req, 'team.staff.access')
      if (denied) {
        accessGrantChecked = denied
      } else if (
        !(await staffHasPermission(actorId, targetHomeVenueId, 'team.staff.access'))
      ) {
        accessGrantChecked = NextResponse.json({ error: 'Forbidden' }, { status: 403 })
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
    if (!contact.ok) {
      return NextResponse.json({ error: contact.error }, { status: 422 })
    }
    Object.assign(updates, contact.values)
  }

  // #453: only a hidden-pay viewer may change pay visibility.
  if (payHidden !== undefined) {
    if (typeof payHidden !== 'boolean') {
      return NextResponse.json({ error: 'INVALID PAY VISIBILITY' }, { status: 422 })
    }
    if (payHidden !== targetPayHidden) {
      if (!canSeeHiddenPay) {
        return NextResponse.json(
          { error: 'ONLY AN ADMIN OR A HIDDEN-PAY VIEWER CAN CHANGE PAY VISIBILITY' },
          { status: 403 },
        )
      }
      updates.payHidden = payHidden
    }
  }

  if (firstName !== undefined) updates.firstName = String(firstName).toUpperCase().trim()
  if (lastName !== undefined) updates.lastName = String(lastName).toUpperCase().trim()
  if (venueId !== undefined && venueId !== target.venueId) {
    if (!getAccessibleVenueIds(session).includes(venueId)) {
      return NextResponse.json({ error: 'VENUE NOT AVAILABLE TO THIS SESSION' }, { status: 403 })
    }
    if (!(await staffHasPermission(session.user.id, venueId, 'team.staff.access'))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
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
    if (body[field] !== undefined) {
      const parsed = parseHourTarget(body[field])
      if (!parsed.ok) {
        return NextResponse.json({ error: 'HOUR TARGETS MUST BE NON-NEGATIVE NUMBERS' }, { status: 400 })
      }
      updates[field] = parsed.value
    }
  }
  if (body.taxCode !== undefined) updates.taxCode = body.taxCode?.trim() || null
  if (body.kiwiSaverRate !== undefined) updates.kiwiSaverRate = body.kiwiSaverRate != null ? Number(body.kiwiSaverRate) : null
  if (body.studentLoan !== undefined) updates.studentLoan = !!body.studentLoan
  if (body.outcomeReasonPolicy !== undefined) {
    if (!isStaffReasonPolicy(body.outcomeReasonPolicy)) {
      return NextResponse.json({ error: 'INVALID REASON POLICY' }, { status: 400 })
    }
    updates.outcomeReasonPolicy = body.outcomeReasonPolicy
  }
  if (defaultVenueId !== undefined) updates.defaultVenueId = defaultVenueId || null
  if (swiftPosId !== undefined) updates.swiftPosId = swiftPosId?.trim() || null
  if (employeeNumber !== undefined) updates.employeeNumber = employeeNumber?.trim() || null
  if (myHrId !== undefined) updates.myHrId = myHrId?.trim() || null
  if (loadedReportsId !== undefined) updates.loadedReportsId = loadedReportsId?.trim() || null

  // Replace the staff member's section membership when provided (#631: admins
  // may hold sections too — no #449 block).
  if (body.sectionIds !== undefined) {
    const ids: string[] = Array.isArray(body.sectionIds) ? body.sectionIds : []
    updates.sections = { deleteMany: {}, create: ids.map((sectionId: string) => ({ sectionId })) }
  }

  // Roles — a person can hold several, each with an optional per-role rate.
  // `positions` (objects) supersedes `positionIds`. For a hidden person the
  // actor who cannot see hidden pay cannot change (or wipe) any existing
  // per-position override: memberships may change, stored rates are preserved.
  if (body.positions !== undefined || body.positionIds !== undefined) {
    const preserveStoredRates = targetPayHidden && !canSeeHiddenPay
    const existingRates = new Map(
      (target.positions ?? []).map((position) => [position.positionId, position.hourlyRate]),
    )
    const rateFor = (positionId: string, incoming?: unknown): number | null => {
      if (preserveStoredRates) return existingRates.get(positionId) ?? null
      return typeof incoming === 'number' ? incoming : null
    }
    const rows: { positionId: string; hourlyRate: number | null }[] = []
    if (Array.isArray(body.positions)) {
      const seen = new Set<string>()
      for (const p of body.positions) {
        const positionId = typeof p?.positionId === 'string' ? p.positionId : null
        if (!positionId || seen.has(positionId)) continue
        seen.add(positionId)
        rows.push({ positionId, hourlyRate: rateFor(positionId, p?.hourlyRate) })
      }
    } else if (Array.isArray(body.positionIds)) {
      for (const positionId of [...new Set(body.positionIds as string[])]) {
        if (positionId) rows.push({ positionId, hourlyRate: rateFor(positionId) })
      }
    }
    updates.positions = { deleteMany: {}, create: rows }
  }

  // PIN: empty/undefined leaves it unchanged; empty string clears it.
  if (pin) {
    if (!/^\d{2,4}$/.test(String(pin))) {
      return NextResponse.json({ error: 'PIN must be 2-4 digits' }, { status: 400 })
    }
    updates.pin = await bcrypt.hash(String(pin), 10)
    updates.pinEncrypted = encryptSecret(String(pin))
  }

  if (normalisedEmail !== undefined) {
    if (normalisedEmail) {
      // #454: align the pre-check with the global unique index — soft-deleted
      // rows keep blocking the email too (no `deletedAt: null` filter here).
      const clash = await prisma.staff.findFirst({
        where: { email: normalisedEmail, NOT: { id: params.id } },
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
        return NextResponse.json(
          // Single-venue sessions get the generic message only — no cross-venue name leak.
          staffEmailClashBody(clash, { includeExisting: accessGranted }),
          { status: 409 },
        )
      }
    }
    updates.email = normalisedEmail
  }

  if (password) {
    if (String(password).length < 8) {
      return NextResponse.json({ error: 'Password must be at least 8 characters' }, { status: 400 })
    }
    updates.password = await bcrypt.hash(String(password), 10)
  }

  // #631: work profile is a roster-visibility flag only (no software role).
  const profileCheck = validateStaffProfileChange({
    workProfile: workProfile !== undefined ? workProfile : normaliseWorkProfile(target.workProfile),
  })
  if (!profileCheck.ok) {
    return NextResponse.json({ error: profileCheck.error }, { status: 422 })
  }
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
    if (!checked.ok) {
      return NextResponse.json({ error: checked.error }, { status: checked.status })
    }
    checkedVenueIds = checked.venueIds
    for (const targetVenueId of checkedVenueIds) {
      if (!(await staffHasPermission(session.user.id, targetVenueId, 'team.staff.access'))) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
      }
    }
  }

  // Per-venue Access Role + Worker Profile assignments (#631). Validate before
  // writing anything so an invalid assignment never partially applies.
  const allowedVenues = new Set([
    (updates.venueId as string | undefined) ?? target.venueId,
    ...(target.staffVenues ?? []).map((venue) => venue.venueId),
    ...(checkedVenueIds ?? []),
  ])
  const assignmentCheck = await validateStaffAccessAssignments({
    accessRoleByVenue,
    workerProfileByVenue,
    allowedVenues,
  })
  if (!assignmentCheck.ok) {
    return NextResponse.json({ error: assignmentCheck.error }, { status: assignmentCheck.status })
  }
  const roleEntries = assignmentCheck.roleEntries
  const profileEntries = assignmentCheck.profileEntries
  const assignmentVenueIds = [
    ...new Set([
      ...roleEntries.map((entry) => entry.venueId),
      ...profileEntries.map((entry) => entry.venueId),
    ]),
  ]
  for (const assignmentVenueId of assignmentVenueIds) {
    if (!(await staffHasPermission(session.user.id, assignmentVenueId, 'team.staff.access'))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
  }
  const unchangedRoleGrants = new Set(
    existingLiveRoles.map((assignment) => `${assignment.venueId}:${assignment.roleId}`),
  )
  for (const grant of assignmentCheck.roleGrants) {
    if (unchangedRoleGrants.has(`${grant.venueId}:${grant.roleId}`)) continue
    if (!(await actorCanGrantKeys(session, grant.venueId, grant.permissionKeys))) {
      return NextResponse.json(
        { error: 'CANNOT GRANT PERMISSIONS YOU DO NOT HOLD' },
        { status: 403 },
      )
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
    if (!finalEmail) {
      return NextResponse.json({ error: 'Email is required for an access role' }, { status: 400 })
    }
    if (!target.password && !password) {
      return NextResponse.json({ error: 'Password is required for an access role' }, { status: 400 })
    }
  }
  if (finalHasWorkerProfile && !finalHasAccessRole && !target.pin && !pin) {
    return NextResponse.json({ error: 'A PIN is required for a worker profile' }, { status: 400 })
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
        assignmentCheck.roleGrants.map((grant) => [grant.venueId, grant.permissionKeys]),
      )
      for (const entry of roleEntries) {
        if (entry.roleId) {
          finalRoleKeys.set(entry.venueId, new Set(newKeysByVenue.get(entry.venueId) ?? []))
        } else {
          finalRoleKeys.delete(entry.venueId)
        }
      }
    }
    for (const [venueId, keys] of finalRoleKeys) {
      if (!(await actorCanGrantKeys(session, venueId, [...keys]))) {
        return NextResponse.json(
          {
            error: credentialsChanging
              ? 'CANNOT CHANGE CREDENTIALS FOR AN ACCOUNT WITH PERMISSIONS YOU DO NOT HOLD'
              : 'CANNOT CHANGE ACCESS FOR AN ACCOUNT WITH PERMISSIONS YOU DO NOT HOLD',
          },
          { status: 403 },
        )
      }
    }
  }

  let staff
  try {
    staff = await prisma.staff.update({
      where: { id: params.id },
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
      return NextResponse.json(
        staffEmailClashBody(null, { includeExisting: false }),
        { status: 409 },
      )
    }
    throw err
  }

  await applyStaffAccessAssignments({
    staffId: params.id,
    roleEntries: roleEntries.filter((entry) => allowedVenues.has(entry.venueId)),
    profileEntries: profileEntries.filter((entry) => allowedVenues.has(entry.venueId)),
  })

  // A manual grant from the Staff modal supersedes a pending review (#631:
  // admins with positions/sections are included).
  if (body.sectionIds !== undefined) {
    const grantedIds: string[] = Array.isArray(body.sectionIds) ? body.sectionIds : []
    try {
      await dismissPendingSectionWorkForGrant(params.id, grantedIds, session.user.id)
    } catch { /* best-effort — the grant already succeeded */ }
  }

  // Extra venue assignments: the validation above ran before the staff update
  // so a rejected grant writes nothing (#317). Removed rows are soft-deleted
  // and a returning venue revives the same row (#322).
  if (checkedVenueIds !== null) {
    const changes = await syncStaffVenueAssignments(params.id, checkedVenueIds)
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
  return NextResponse.json({
    ...(canViewContacts ? updatedVisible : stripStaffContactFields(updatedVisible)),
    canViewHiddenPay: canSeeHiddenPay,
  })
}

export async function DELETE(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.staff.delete')
  if (denied) return denied

  // #485: permanent delete is a deliberate hard-delete exception — the purge
  // key is required, only for an already soft-deleted row, and refused while
  // history exists.
  if (req.nextUrl.searchParams.get('permanent') === '1') {
    const purgeDenied = await guardAccess(session, req, 'team.staff.purge')
    if (purgeDenied) {
      return NextResponse.json({ error: 'ONLY A STAFF PURGE MANAGER CAN PERMANENTLY DELETE STAFF' }, { status: 403 })
    }
    const sourceVenueIds = await staffShareSourceVenueIds()
    const target = await prisma.staff.findFirst({
      where: { id: params.id, ...staffScopeWhere(session, sourceVenueIds, { includeDeleted: true }) },
      select: { id: true, firstName: true, lastName: true, email: true, role: true, venueId: true, deletedAt: true },
    })
    if (!target) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    if (!(await staffHasPermission(session.user.id, target.venueId, 'team.staff.purge'))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    if (!target.deletedAt) {
      return NextResponse.json({ error: 'SOFT-DELETE THIS STAFF MEMBER FIRST' }, { status: 409 })
    }

    const blockers = await findStaffBlockers(params.id)
    if (blockers.length > 0) {
      return NextResponse.json({ error: STAFF_IN_USE_ERROR, blockers }, { status: 409 })
    }

    const actorName = session.user.name || session.user.email || session.user.id
    try {
      await prisma.$transaction(async (tx) => {
        const [staffSections, staffPositions, staffVenues] = await Promise.all([
          tx.staffSection.count({ where: { staffId: params.id } }),
          tx.staffPosition.count({ where: { staffId: params.id } }),
          tx.staffVenue.count({ where: { staffId: params.id } }),
        ])
        await tx.staff.delete({ where: { id: params.id } })
        await tx.staffPurgeEvent.create({
          data: {
            venueId: target.venueId,
            staffId: target.id,
            staffName: `${target.firstName} ${target.lastName}`.trim(),
            staffEmail: target.email,
            staffRole: target.role,
            actorId: session.user.id,
            actorName,
            removed: { staffSections, staffPositions, staffVenues },
          },
        })
      })
    } catch (err) {
      // A referenced row added between the check and delete still blocks.
      if (isPrismaForeignKeyViolation(err)) {
        return NextResponse.json({ error: STAFF_IN_USE_ERROR, blockers: [] }, { status: 409 })
      }
      throw err
    }
    return NextResponse.json({ ok: true })
  }

  const sourceVenueIds = await staffShareSourceVenueIds()
  const target = await prisma.staff.findFirst({
    where: { id: params.id, ...staffScopeWhere(session, sourceVenueIds) },
    select: {
      id: true,
      venueId: true,
      accessRoles: {
        where: { deletedAt: null },
        select: {
          venueId: true,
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
  if (!target) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const actingVenueId = resolveActiveVenueId(session, req) ?? session.user.venueId
  if (target.venueId !== actingVenueId) {
    return NextResponse.json(
      { error: 'SHARED STAFF CAN ONLY BE DELETED AT THEIR HOME VENUE' },
      { status: 403 },
    )
  }
  if (!(await staffHasPermission(session.user.id, target.venueId, 'team.staff.delete'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const targetHasAccessRole = (target.accessRoles ?? []).some(isLiveRoleAssignment)
  if (targetHasAccessRole) {
    const accessDenied = await guardAccess(session, req, 'team.staff.access')
    if (accessDenied) {
      return NextResponse.json({ error: 'ONLY AN ACCESS MANAGER CAN DELETE AN ACCESS ACCOUNT' }, { status: 403 })
    }
    if (!(await staffHasPermission(session.user.id, target.venueId, 'team.staff.access'))) {
      return NextResponse.json({ error: 'ONLY AN ACCESS MANAGER CAN DELETE AN ACCESS ACCOUNT' }, { status: 403 })
    }
  }
  const roleKeysByVenue = new Map<string, Set<string>>()
  for (const assignment of target.accessRoles ?? []) {
    if (!isLiveRoleAssignment(assignment)) continue
    const keys = roleKeysByVenue.get(assignment.venueId) ?? new Set<string>()
    for (const permission of assignment.role?.permissions ?? []) keys.add(permission.permissionKey)
    roleKeysByVenue.set(assignment.venueId, keys)
  }
  for (const [venueId, keys] of roleKeysByVenue) {
    if (!(await actorCanGrantKeys(session, venueId, [...keys]))) {
      return NextResponse.json(
        { error: 'CANNOT DELETE AN ACCOUNT WITH PERMISSIONS YOU DO NOT HOLD' },
        { status: 403 },
      )
    }
  }

  await prisma.staff.update({
    where: { id: params.id },
    data: { deletedAt: new Date(), isActive: false },
  })

  return NextResponse.json({ success: true })
}
