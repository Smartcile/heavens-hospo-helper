import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import bcrypt from 'bcryptjs'
import {
  getAccessibleVenueIds,
  getManagerVenueId,
  isVenueLocked,
  resolveScopedVenueId,
} from '@/lib/venue-scope'
import {
  guardAccess,
  sessionHasPermissionAnywhere,
  staffHasPermission,
} from '@/lib/permissions'
import { parseHourTarget } from '@/lib/roster-hours'
import { isStaffReasonPolicy } from '@/lib/task-outcomes'
import { encryptSecret } from '@/lib/secret-encryption.server'
import {
  validateStaffVenueAssignments,
  syncStaffVenueAssignments,
  auditStaffVenueChanges,
  staffShareSourceVenueIds,
  staffVenueAccessWhere,
} from '@/lib/staff-venues.server'
import { normaliseWorkProfile, validateStaffProfileChange } from '@/lib/staff-profile'
import { canViewHiddenPay } from '@/lib/pay-visibility.server'
import { isPayHiddenFromViewer, stripStaffPayFields } from '@/lib/pay-visibility'
import { isPrismaUniqueViolation, staffEmailClashBody } from '@/lib/staff-email'
import {
  applyStaffAccessAssignments,
  validateStaffAccessAssignments,
} from '@/lib/staff-access.server'
import { accessTierFromRoleAssignments } from '@/lib/access-tier.server'
import {
  stripStaffContactFields,
  suppliedStaffContactFields,
  validateStaffContactFields,
} from '@/lib/staff-contact'

const STAFF_SELECT = {
  accessRoles: {
    where: { deletedAt: null },
    select: {
      venueId: true,
      roleId: true,
      role: {
        select: {
          id: true,
          name: true,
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
      profile: { select: { id: true, name: true, deletedAt: true, isActive: true } },
    },
  },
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
  outcomeReasonPolicy: true,
  hourlyRate: true,
  payHidden: true,
  employmentType: true,
  minHoursPerWeek: true,
  wantedHoursPerWeek: true,
  targetHoursPerWeek: true,
  swiftPosId: true,
  employeeNumber: true,
  myHrId: true,
  loadedReportsId: true,
  sortOrder: true,
  createdAt: true,
  deletedAt: true,
  venue: { select: { id: true, name: true } },
  department: { select: { id: true, name: true } },
  sections: { select: { sectionId: true } },
  positions: {
    select: {
      positionId: true,
      hourlyRate: true,
      position: { select: { id: true, name: true, hourlyRate: true, colour: true } },
    },
  },
  staffVenues: {
    where: { deletedAt: null },
    select: { venueId: true, venue: { select: { id: true, name: true } } },
  },
} as const

function shapeAccess(row: {
  accessRoles?: {
    venueId: string
    roleId: string
    role?: {
      id: string
      name: string
      deletedAt: Date | null
      isActive: boolean
      permissions?: { permissionKey: string }[]
    } | null
  }[]
  workerProfileAssignments?: {
    venueId: string
    profileId: string
    profile?: { id: string; name: string; deletedAt: Date | null; isActive: boolean } | null
  }[]
}) {
  const liveRoles = (row.accessRoles ?? []).filter(
    (assignment) =>
      assignment.role &&
      assignment.role.deletedAt === null &&
      assignment.role.isActive !== false,
  )
  const liveProfiles = (row.workerProfileAssignments ?? []).filter(
    (assignment) =>
      assignment.profile &&
      assignment.profile.deletedAt === null &&
      assignment.profile.isActive !== false,
  )
  return {
    accessRoleByVenue: liveRoles.map((assignment) => ({
      venueId: assignment.venueId,
      roleId: assignment.roleId,
      roleName: assignment.role?.name ?? null,
    })),
    accessTier: accessTierFromRoleAssignments(
      liveRoles.map((assignment) => ({
        deletedAt: null,
        role: assignment.role ?? null,
      })),
    ),
    workerProfileByVenue: liveProfiles.map((assignment) => ({
      venueId: assignment.venueId,
      profileId: assignment.profileId,
      profileName: assignment.profile?.name ?? null,
    })),
  }
}

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.staff.view')
  if (denied) return denied

  const { searchParams } = new URL(req.url)
  const venueId = searchParams.get('venueId')
  const deletedOnly = searchParams.get('deleted') === '1'
  const accessibleVenueIds = getAccessibleVenueIds(session)
  if (venueId && !accessibleVenueIds.includes(venueId)) {
    return NextResponse.json({ error: 'VENUE NOT AVAILABLE TO THIS SESSION' }, { status: 403 })
  }
  const permittedVenueIds: string[] = []
  for (const id of venueId ? [venueId] : accessibleVenueIds) {
    if (await staffHasPermission(session.user.id, id, 'team.staff.view')) {
      permittedVenueIds.push(id)
    }
  }
  if (permittedVenueIds.length === 0) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const sourceVenueIds = await staffShareSourceVenueIds()

  // #423: a venue-scoped list includes live shared staff (home venue shares
  // STAFF and a StaffVenue link points at the requested venue). One row per
  // person; `homeVenueId` / `shared` let the UI label borrowed records.
  // #485: `?deleted=1` shows only soft-deleted staff in the same venue scope.
  const where: Record<string, unknown> = { deletedAt: deletedOnly ? { not: null } : null }
  if (venueId) {
    Object.assign(where, staffVenueAccessWhere([venueId], sourceVenueIds))
  } else if (!isVenueLocked(session)) {
    Object.assign(where, staffVenueAccessWhere(permittedVenueIds, sourceVenueIds))
    where.venue = { NOT: { isDemo: true, isActive: false } }
  } else {
    Object.assign(where, staffVenueAccessWhere(permittedVenueIds, sourceVenueIds))
  }

  const staff = await prisma.staff.findMany({
    where,
    select: { ...STAFF_SELECT, pin: true },
    // #452: custom order first (null = unranked, sorts last), then first name.
    orderBy: [
      { sortOrder: { sort: 'asc', nulls: 'last' } },
      { firstName: 'asc' },
      { lastName: 'asc' },
    ],
  })

  const scopeVenueId = venueId ?? (isVenueLocked(session) ? session.user.venueId : null)
  const scopedVenue = resolveScopedVenueId(session, req, venueId ?? null)
  const viewerVenueId = 'error' in scopedVenue ? session.user.venueId : scopedVenue.venueId
  const canSeeHiddenPay = await canViewHiddenPay(session, viewerVenueId)

  // Contact fields are only included for a viewer holding
  // team.staff.contacts. An explicit ?venueId gates on that venue; without one
  // each row is gated on its home venue.
  const contactVenueIds = venueId
    ? [venueId]
    : [...new Set(staff.map((row) => row.venueId).filter((id): id is string => Boolean(id)))]
  const contactAllowed = new Map<string, boolean>()
  await Promise.all(
    contactVenueIds.map(async (id) => {
      contactAllowed.set(
        id,
        await staffHasPermission(session.user.id, id, 'team.staff.contacts'),
      )
    }),
  )

  // Never return the PIN hash; the UI only needs to know whether one is set
  // (and therefore whether REVEAL can be offered). A hidden person's rate and
  // per-position overrides are stripped unless the viewer may see hidden pay.
  return NextResponse.json(
    staff.map(({ pin, accessRoles, workerProfileAssignments, ...row }) => {
      const payHidden = row.payHidden === true
      const stripped = stripStaffPayFields(
        row,
        isPayHiddenFromViewer(payHidden, canSeeHiddenPay),
      )
      const canViewContacts = Boolean(
        venueId ? contactAllowed.get(venueId) : row.venueId && contactAllowed.get(row.venueId),
      )
      const visible = canViewContacts ? stripped : stripStaffContactFields(stripped)
      return {
        ...visible,
        ...shapeAccess({ accessRoles, workerProfileAssignments }),
        payHidden,
        canViewHiddenPay: canSeeHiddenPay,
        pinSet: Boolean(pin),
        homeVenueId: row.venueId,
        shared: Boolean(scopeVenueId && row.venueId !== scopeVenueId),
      }
    }),
  )
}

async function syncStaffVenues(staffId: string, venueIds: string[]) {
  return syncStaffVenueAssignments(staffId, venueIds)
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

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.staff.create')
  if (denied) return denied

  const body = await req.json()
  const {
    firstName,
    lastName,
    pin,
    email,
    password,
    workProfile,
    venueId,
    departmentId,
    hourlyRate,
    payHidden,
    employmentType,
    outcomeReasonPolicy,
    minHoursPerWeek,
    wantedHoursPerWeek,
    targetHoursPerWeek,
    swiftPosId,
    employeeNumber,
    myHrId,
    loadedReportsId,
    sectionIds,
    positionIds,
    positions,
    venueIds,
    accessRoleByVenue,
    workerProfileByVenue,
  } = body

  if (!firstName?.trim() || !lastName?.trim() || !venueId) {
    return NextResponse.json({ error: 'First name, last name and venue are required' }, { status: 400 })
  }

  // #631: work profile is a roster-visibility option (no software role gate);
  // changing it still needs the access-control grant.
  if (workProfile !== undefined && normaliseWorkProfile(workProfile) !== 'OPERATIONAL') {
    const workDenied = await guardAccess(session, req, 'team.staff.access')
    if (workDenied) return workDenied
  }
  const profileCheck = validateStaffProfileChange({ workProfile })
  if (!profileCheck.ok) {
    return NextResponse.json({ error: profileCheck.error }, { status: 422 })
  }
  const finalWorkProfile = profileCheck.workProfile

  if (isVenueLocked(session)) {
    // A single-venue session creates staff at its validated active venue only —
    // a stale home-venue check would ignore the left-panel selection (#317).
    if ((getManagerVenueId(session, req) ?? session.user.venueId) !== venueId) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
  }

  if (!getAccessibleVenueIds(session).includes(venueId)) {
    return NextResponse.json({ error: 'VENUE NOT AVAILABLE TO THIS SESSION' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, venueId, 'team.staff.create'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (
    finalWorkProfile !== 'OPERATIONAL' &&
    !(await staffHasPermission(session.user.id, venueId, 'team.staff.access'))
  ) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const homeVenue = await prisma.venue.findFirst({
    where: { id: venueId, deletedAt: null, isActive: true },
    select: { id: true },
  })
  if (!homeVenue) {
    return NextResponse.json({ error: 'VENUE IS UNKNOWN OR INACTIVE' }, { status: 422 })
  }

  // #665: contact/emergency fields are gated by team.staff.contacts at the
  // create venue. Omitted fields stay untouched (null on create); '' clears.
  const canViewContacts = await staffHasPermission(session.user.id, venueId, 'team.staff.contacts')
  const contactFieldKeys = suppliedStaffContactFields(body)
  if (contactFieldKeys.length > 0 && !canViewContacts) {
    return NextResponse.json(
      { error: 'STAFF CONTACT DETAILS PERMISSION REQUIRED' },
      { status: 403 },
    )
  }
  const contact = validateStaffContactFields(body)
  if (!contact.ok) {
    return NextResponse.json({ error: contact.error }, { status: 422 })
  }

  // #453: payHidden defaults false. Only a hidden-pay viewer may create a
  // person with pay hidden.
  if (payHidden !== undefined && typeof payHidden !== 'boolean') {
    return NextResponse.json({ error: 'INVALID PAY VISIBILITY' }, { status: 422 })
  }
  const canSeeHiddenPay = await canViewHiddenPay(session, venueId)
  if (payHidden === true && !canSeeHiddenPay) {
    return NextResponse.json(
      { error: 'ONLY AN ADMIN OR A HIDDEN-PAY VIEWER CAN HIDE PAY' },
      { status: 403 },
    )
  }
  const finalPayHidden = payHidden === true

  // Extra venue assignments need the access-control grant and are validated
  // (exists, active, accessible, source venue sharing enabled) before create (#317).
  let checkedVenueIds: string[] | null = null
  if (venueIds !== undefined) {
    const venueDenied = await guardAccess(session, req, 'team.staff.access')
    if (venueDenied) return venueDenied
    const checked = await validateStaffVenueAssignments({
      session,
      requestedVenueIds: venueIds,
      homeVenueId: venueId,
      workProfile: finalWorkProfile,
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

  // Per-venue Access Role + Worker Profile assignments (#631).
  if (accessRoleByVenue !== undefined || workerProfileByVenue !== undefined) {
    const accessDenied = await guardAccess(session, req, 'team.staff.access')
    if (accessDenied) return accessDenied
  }
  const allowedVenues = new Set([venueId, ...(checkedVenueIds ?? [])])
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
      ...roleEntries.filter((entry) => entry.roleId).map((entry) => entry.venueId),
      ...profileEntries.filter((entry) => entry.profileId).map((entry) => entry.venueId),
    ]),
  ]
  for (const assignmentVenueId of assignmentVenueIds) {
    if (!(await staffHasPermission(session.user.id, assignmentVenueId, 'team.staff.access'))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
  }
  for (const grant of assignmentCheck.roleGrants) {
    if (!(await actorCanGrantKeys(session, grant.venueId, grant.permissionKeys))) {
      return NextResponse.json(
        { error: 'CANNOT GRANT PERMISSIONS YOU DO NOT HOLD' },
        { status: 403 },
      )
    }
  }
  const hasAccessRole = roleEntries.some((entry) => entry.roleId !== null)

  // #631: an Access Role needs email + password for admin-panel login; a
  // worker account needs a PIN for QR login (an access-role account can use
  // WORKER VIEW without one).
  if (hasAccessRole) {
    if (!email?.trim() || !password) {
      return NextResponse.json({ error: 'Email and password are required for an access role' }, { status: 400 })
    }
    if (String(password).length < 8) {
      return NextResponse.json({ error: 'Password must be at least 8 characters' }, { status: 400 })
    }
  }
  if (pin && !/^\d{2,4}$/.test(String(pin))) {
    return NextResponse.json({ error: 'PIN must be 2-4 digits' }, { status: 400 })
  }
  if (!hasAccessRole && !pin) {
    return NextResponse.json({ error: 'A PIN is required for floor staff' }, { status: 400 })
  }

  // Roles + optional per-role rates. `positions` (objects) supersedes `positionIds`.
  // #631: admins may hold positions and sections too (the #449 block is removed).
  const positionRows: { positionId: string; hourlyRate: number | null }[] = []
  if (Array.isArray(positions)) {
    const seen = new Set<string>()
    for (const p of positions) {
      const positionId = typeof p?.positionId === 'string' ? p.positionId : null
      if (!positionId || seen.has(positionId)) continue
      seen.add(positionId)
      positionRows.push({ positionId, hourlyRate: typeof p?.hourlyRate === 'number' ? p.hourlyRate : null })
    }
  } else if (Array.isArray(positionIds)) {
    for (const positionId of [...new Set(positionIds as string[])]) {
      if (positionId) positionRows.push({ positionId, hourlyRate: null })
    }
  }

  const minHours = parseHourTarget(minHoursPerWeek)
  const wantedHours = parseHourTarget(wantedHoursPerWeek)
  const targetHours = parseHourTarget(targetHoursPerWeek)
  if (!minHours.ok || !wantedHours.ok || !targetHours.ok) {
    return NextResponse.json({ error: 'HOUR TARGETS MUST BE NON-NEGATIVE NUMBERS' }, { status: 400 })
  }
  if (outcomeReasonPolicy !== undefined && !isStaffReasonPolicy(outcomeReasonPolicy)) {
    return NextResponse.json({ error: 'INVALID REASON POLICY' }, { status: 400 })
  }

  const normalisedEmail = email?.trim().toLowerCase() || null
  if (normalisedEmail) {
    // #454: align the pre-check with the global unique index — soft-deleted
    // rows keep blocking the email too (no `deletedAt: null` filter here).
    const clash = await prisma.staff.findFirst({
      where: { email: normalisedEmail },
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
      const includeExisting = await sessionHasPermissionAnywhere(session, 'team.staff.access')
      return NextResponse.json(
        // Single-venue sessions get the generic message only — no cross-venue name leak.
        staffEmailClashBody(clash, { includeExisting }),
        { status: 409 },
      )
    }
  }

  let staff
  try {
    staff = await prisma.staff.create({
      data: {
        firstName: String(firstName).toUpperCase().trim(),
        lastName: String(lastName).toUpperCase().trim(),
        pin: pin ? await bcrypt.hash(String(pin), 10) : null,
        pinEncrypted: pin ? encryptSecret(String(pin)) : null,
        email: normalisedEmail,
        password: password ? await bcrypt.hash(String(password), 10) : null,
        workProfile: finalWorkProfile,
        venueId,
        departmentId: departmentId ?? null,
        hourlyRate: hourlyRate != null ? Number(hourlyRate) : null,
        payHidden: finalPayHidden,
        employmentType: employmentType || null,
        ...contact.values,
        outcomeReasonPolicy: outcomeReasonPolicy ?? 'INHERIT',
        minHoursPerWeek: minHours.value,
        wantedHoursPerWeek: wantedHours.value,
        targetHoursPerWeek: targetHours.value,
        swiftPosId: swiftPosId?.trim() || null,
        employeeNumber: employeeNumber?.trim() || null,
        myHrId: myHrId?.trim() || null,
        loadedReportsId: loadedReportsId?.trim() || null,
        sections: Array.isArray(sectionIds) && sectionIds.length
          ? { create: sectionIds.map((sectionId: string) => ({ sectionId })) }
          : undefined,
        positions: positionRows.length ? { create: positionRows } : undefined,
      },
      select: STAFF_SELECT,
    })
  } catch (err) {
    // #454: on Staff, `email` is the only unique scalar (id is a generated
    // uuid), so a P2002 here is the email clash — e.g. a concurrent double
    // submit or a legacy uppercase email that bypassed the pre-check. Nothing
    // was written before the create threw, so no partial row exists.
    if (isPrismaUniqueViolation(err)) {
      return NextResponse.json(
        staffEmailClashBody(null, { includeExisting: false }),
        { status: 409 },
      )
    }
    throw err
  }

  await applyStaffAccessAssignments({ staffId: staff.id, roleEntries, profileEntries })

  // Sync additional venue assignments (already validated above).
  if (checkedVenueIds && checkedVenueIds.length > 0) {
    const changes = await syncStaffVenues(staff.id, checkedVenueIds)
    if (changes?.grantedVenueIds?.length || changes?.revokedVenueIds?.length) {
      await auditStaffVenueChanges({ session, homeVenueId: venueId, changes, workProfile: finalWorkProfile })
    }
  }

  const createdVisible = stripStaffPayFields(
    staff,
    isPayHiddenFromViewer(staff.payHidden === true, canSeeHiddenPay),
  )
  return NextResponse.json(
    {
      ...(canViewContacts ? createdVisible : stripStaffContactFields(createdVisible)),
      ...shapeAccess(staff),
      canViewHiddenPay: canSeeHiddenPay,
    },
    { status: 201 },
  )
}
