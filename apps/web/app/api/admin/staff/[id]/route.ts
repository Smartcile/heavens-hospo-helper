import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import bcrypt from 'bcryptjs'
import { guardAccess } from '@/lib/permissions'
import { getAccessibleVenueIds, getManagerVenueId } from '@/lib/venue-scope'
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

export async function GET(_req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, _req, 'team.staff.view')
  if (denied) return denied

  const sourceVenueIds = await staffShareSourceVenueIds()
  const staff = await prisma.staff.findFirst({
    where: { id: params.id, ...staffScopeWhere(session, sourceVenueIds) },
    select: {
      id: true, firstName: true, lastName: true, email: true, role: true, workProfile: true, venueId: true,
      departmentId: true, isActive: true, hourlyRate: true, payHidden: true, employmentType: true,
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
    },
  })
  if (!staff) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const { pin: pinHash, ...rest } = staff
  const viewerVenueId =
    session.user.role === 'MANAGER'
      ? getManagerVenueId(session, _req) ?? staff.venueId
      : staff.venueId
  const canSeeHiddenPay = await canViewHiddenPay(session, viewerVenueId)
  const payHidden = rest.payHidden === true
  const visible = stripStaffPayFields(
    { ...rest, payHidden },
    isPayHiddenFromViewer(payHidden, canSeeHiddenPay),
  )
  return NextResponse.json({
    ...visible,
    canViewHiddenPay: canSeeHiddenPay,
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
      role: true,
      workProfile: true,
      email: true,
      venueId: true,
      isActive: true,
      payHidden: true,
      positions: { select: { positionId: true, hourlyRate: true } },
    },
  })
  if (!target) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const isAdmin = session.user.role === 'ADMIN'
  const actingVenueId = getManagerVenueId(session, req)
  // #423: receiving-venue edits to shared staff are read-only — only the home
  // venue (or an ADMIN) may change the profile.
  if (!isAdmin) {
    if (target.venueId !== actingVenueId) {
      return NextResponse.json(
        { error: 'SHARED STAFF CAN ONLY BE EDITED AT THEIR HOME VENUE OR BY AN ADMIN' },
        { status: 403 },
      )
    }
  }
  // #453: hidden-pay access is graded at the venue being acted on (ADMIN
  // always; a manager at their active/home venue).
  const canSeeHiddenPay = await canViewHiddenPay(
    session,
    isAdmin ? target.venueId : actingVenueId,
  )
  const targetPayHidden = target.payHidden === true
  const body = await req.json()
  const {
    firstName,
    lastName,
    pin,
    email,
    password,
    role,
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
  } = body

  const normalisedEmail = email !== undefined ? (email?.trim().toLowerCase() || null) : undefined

  // Credential, identity and venue moves are ADMIN-only. A manager may edit
  // the operational fields of their staff, but must never be able to take over
  // an account or grant venue access by id (#317).
  if (!isAdmin) {
    if (password) {
      return NextResponse.json({ error: 'ONLY AN ADMIN CAN RESET A PASSWORD' }, { status: 403 })
    }
    if (normalisedEmail !== undefined && normalisedEmail !== target.email) {
      return NextResponse.json({ error: 'ONLY AN ADMIN CAN CHANGE THE EMAIL' }, { status: 403 })
    }
    if (role !== undefined && role !== target.role) {
      return NextResponse.json({ error: 'ONLY AN ADMIN CAN CHANGE A ROLE' }, { status: 403 })
    }
    if (venueId !== undefined && venueId !== target.venueId) {
      return NextResponse.json({ error: 'ONLY AN ADMIN CAN MOVE A STAFF MEMBER' }, { status: 403 })
    }
    if (
      workProfile !== undefined &&
      normaliseWorkProfile(workProfile) !== normaliseWorkProfile(target.workProfile)
    ) {
      return NextResponse.json({ error: 'ONLY AN ADMIN CAN CHANGE THE WORK PROFILE' }, { status: 403 })
    }
    // A manager must not lock an admin/manager out of the worker app by
    // resetting their PIN or deactivating their profile.
    if (target.role !== 'STAFF') {
      if (pin) {
        return NextResponse.json({ error: 'ONLY AN ADMIN CAN CHANGE AN ADMIN OR MANAGER PIN' }, { status: 403 })
      }
      if (isActive !== undefined && isActive !== target.isActive) {
        return NextResponse.json({ error: 'ONLY AN ADMIN CAN CHANGE AN ADMIN OR MANAGER STATUS' }, { status: 403 })
      }
    }
  }

  const updates: Record<string, unknown> = {}

  // #453: only ADMIN or an explicit hidden-pay viewer may change pay visibility.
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
  // Only ADMIN can move a staff member to another venue — and only to a venue
  // they can access.
  if (venueId !== undefined && isAdmin) {
    if (!getAccessibleVenueIds(session).includes(venueId)) {
      return NextResponse.json({ error: 'VENUE NOT AVAILABLE TO THIS SESSION' }, { status: 403 })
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

  // Replace the staff member's section membership when provided.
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
          // MANAGER gets the generic message only — no cross-venue name leak.
          staffEmailClashBody(clash, { includeExisting: isAdmin }),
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

  if (role !== undefined && isAdmin) {
    updates.role = role
  }
  // #421: role + work profile must stay a valid pairing (ADMIN_ONLY needs
  // ADMIN or MANAGER). Validate the effective values even when only one moved.
  const effectiveRole = (updates.role as string | undefined) ?? target.role
  const effectiveWorkProfile = isAdmin && workProfile !== undefined
    ? normaliseWorkProfile(workProfile)
    : normaliseWorkProfile(target.workProfile)
  const profileCheck = validateStaffProfileChange({
    role: effectiveRole,
    workProfile: isAdmin && workProfile !== undefined ? workProfile : effectiveWorkProfile,
  })
  if (!profileCheck.ok) {
    return NextResponse.json({ error: profileCheck.error }, { status: 422 })
  }
  if (isAdmin && workProfile !== undefined) {
    updates.workProfile = profileCheck.workProfile
  }

  // #449: role ADMIN holds no positions or sections. Force-clear the relation
  // sets on every save of an ADMIN target (also cleans legacy rows on their
  // next save) and ignore any incoming relation payloads.
  if (effectiveRole === 'ADMIN') {
    updates.sections = { deleteMany: {}, create: [] }
    updates.positions = { deleteMany: {}, create: [] }
  }

  // Extra venue assignments are ADMIN-only and validated before anything is
  // written; a manager save leaves existing rows untouched (#317).
  let checkedVenueIds: string[] | null = null
  if (venueIds !== undefined && isAdmin) {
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
        role: true,
        workProfile: true,
        venueId: true,
        departmentId: true,
        profilePhotoUrl: true,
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
      },
    })
  } catch (err) {
    // #454: on Staff, `email` is the only unique scalar (id is a generated
    // uuid), so a P2002 here is the email clash — e.g. a concurrent save or a
    // legacy uppercase email that bypassed the pre-check. Nothing was written
    // when the update threw.
    if (isPrismaUniqueViolation(err)) {
      return NextResponse.json(
        staffEmailClashBody(null, { includeExisting: false }),
        { status: 409 },
      )
    }
    throw err
  }

  // A manual grant from the Staff modal supersedes a pending review. An ADMIN
  // target is force-cleared instead of granted (#449).
  if (body.sectionIds !== undefined && effectiveRole !== 'ADMIN') {
    const grantedIds: string[] = Array.isArray(body.sectionIds) ? body.sectionIds : []
    try {
      await dismissPendingSectionWorkForGrant(params.id, grantedIds, session.user.id)
    } catch { /* best-effort — the grant already succeeded */ }
  }

  // Extra venue assignments are ADMIN-only; the validation above ran before
  // the staff update so a rejected grant writes nothing (#317). Removed rows are
  // soft-deleted and a returning venue revives the same row (#322).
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

  return NextResponse.json(
    {
      ...stripStaffPayFields(
        staff,
        isPayHiddenFromViewer(staff.payHidden === true, canSeeHiddenPay),
      ),
      canViewHiddenPay: canSeeHiddenPay,
    },
  )
}

export async function DELETE(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.staff.delete')
  if (denied) return denied

  // #485: permanent delete is a deliberate hard-delete exception — ADMIN only,
  // only for an already soft-deleted row, and refused while history exists.
  if (req.nextUrl.searchParams.get('permanent') === '1') {
    if (session.user.role !== 'ADMIN') {
      return NextResponse.json({ error: 'ONLY AN ADMIN CAN PERMANENTLY DELETE STAFF' }, { status: 403 })
    }
    const sourceVenueIds = await staffShareSourceVenueIds()
    const target = await prisma.staff.findFirst({
      where: { id: params.id, ...staffScopeWhere(session, sourceVenueIds, { includeDeleted: true }) },
      select: { id: true, firstName: true, lastName: true, email: true, role: true, venueId: true, deletedAt: true },
    })
    if (!target) return NextResponse.json({ error: 'Not found' }, { status: 404 })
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
    select: { id: true, role: true, venueId: true },
  })
  if (!target) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (session.user.role !== 'ADMIN') {
    if (target.role !== 'STAFF') {
      return NextResponse.json({ error: 'ONLY AN ADMIN CAN DELETE AN ADMIN OR MANAGER' }, { status: 403 })
    }
    if (target.venueId !== getManagerVenueId(session, req)) {
      return NextResponse.json(
        { error: 'SHARED STAFF CAN ONLY BE DELETED AT THEIR HOME VENUE OR BY AN ADMIN' },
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
