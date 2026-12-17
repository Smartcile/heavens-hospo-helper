import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import bcrypt from 'bcryptjs'
import { getAccessibleVenueIds, getManagerVenueId } from '@/lib/venue-scope'
import { guardAccess } from '@/lib/permissions'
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
import {
  normaliseWorkProfile,
  validateStaffProfileChange,
} from '@/lib/staff-profile'
import { canViewHiddenPay } from '@/lib/pay-visibility.server'
import { isPayHiddenFromViewer, stripStaffPayFields } from '@/lib/pay-visibility'
import { isPrismaUniqueViolation, staffEmailClashBody } from '@/lib/staff-email'

const STAFF_SELECT = {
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
  restricted: true,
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
      position: { select: { id: true, name: true, hourlyRate: true } },
    },
  },
  staffVenues: {
    where: { deletedAt: null },
    select: { venueId: true, venue: { select: { id: true, name: true } } },
  },
} as const

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.staff.view')
  if (denied) return denied

  const { searchParams } = new URL(req.url)
  const venueId = searchParams.get('venueId')
  const deletedOnly = searchParams.get('deleted') === '1'
  const accessibleVenueIds = getAccessibleVenueIds(session)
  const sourceVenueIds = await staffShareSourceVenueIds()

  // #423: a venue-scoped list includes live shared staff (home venue shares
  // STAFF and a StaffVenue link points at the requested venue). One row per
  // person; `homeVenueId` / `shared` let the UI label borrowed records.
  // #485: `?deleted=1` shows only soft-deleted staff in the same venue scope.
  const where: Record<string, unknown> = { deletedAt: deletedOnly ? { not: null } : null }
  if (session.user.role === 'MANAGER') {
    Object.assign(where, staffVenueAccessWhere(accessibleVenueIds, sourceVenueIds))
  } else if (venueId) {
    Object.assign(where, staffVenueAccessWhere([venueId], sourceVenueIds))
  } else {
    where.venue = { NOT: { isDemo: true, isActive: false } }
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

  const scopeVenueId = venueId ?? (session.user.role === 'MANAGER' ? session.user.venueId : null)
  const viewerVenueId =
    session.user.role === 'MANAGER'
      ? getManagerVenueId(session, req) ?? session.user.venueId
      : venueId
  const canSeeHiddenPay = await canViewHiddenPay(session, viewerVenueId)

  // Never return the PIN hash; the UI only needs to know whether one is set
  // (and therefore whether REVEAL can be offered). A hidden person's rate and
  // per-position overrides are stripped unless the viewer may see hidden pay.
  return NextResponse.json(
    staff.map(({ pin, ...row }) => {
      const payHidden = row.payHidden === true
      const stripped = stripStaffPayFields(
        row,
        isPayHiddenFromViewer(payHidden, canSeeHiddenPay),
      )
      return {
        ...stripped,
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
    role,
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
  } = body

  const finalRole = role ?? 'STAFF'

  if (!firstName?.trim() || !lastName?.trim() || !venueId) {
    return NextResponse.json({ error: 'First name, last name and venue are required' }, { status: 400 })
  }

  // #421: the work profile is an ADMIN-only write. A manager can only create
  // floor STAFF (checked below), so any explicit non-operational profile is
  // refused before validation.
  if (workProfile !== undefined && session.user.role !== 'ADMIN') {
    if (normaliseWorkProfile(workProfile) !== 'OPERATIONAL') {
      return NextResponse.json({ error: 'ONLY AN ADMIN CAN CHANGE THE WORK PROFILE' }, { status: 403 })
    }
  }
  const profileCheck = validateStaffProfileChange({ role: finalRole, workProfile })
  if (!profileCheck.ok) {
    return NextResponse.json({ error: profileCheck.error }, { status: 422 })
  }
  const finalWorkProfile = profileCheck.workProfile

  // Admin/manager profiles log into the web panel → need email + password.
  // Floor staff log in via QR + PIN → need a PIN.
  const isWebUser = finalRole === 'ADMIN' || finalRole === 'MANAGER'
  if (isWebUser) {
    if (!email?.trim() || !password) {
      return NextResponse.json({ error: 'Email and password are required for admin/manager' }, { status: 400 })
    }
    if (String(password).length < 8) {
      return NextResponse.json({ error: 'Password must be at least 8 characters' }, { status: 400 })
    }
  }
  if (pin && !/^\d{2,4}$/.test(String(pin))) {
    return NextResponse.json({ error: 'PIN must be 2-4 digits' }, { status: 400 })
  }
  if (!isWebUser && !pin) {
    return NextResponse.json({ error: 'A PIN is required for floor staff' }, { status: 400 })
  }

  if (session.user.role === 'MANAGER') {
    // A manager creates floor staff at their validated active venue only — a
    // stale home-venue check would ignore the left-panel selection and let a
    // manager reach another venue (#317).
    if (getManagerVenueId(session, req) !== venueId || finalRole !== 'STAFF') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
  }

  if (!getAccessibleVenueIds(session).includes(venueId)) {
    return NextResponse.json({ error: 'VENUE NOT AVAILABLE TO THIS SESSION' }, { status: 403 })
  }
  const homeVenue = await prisma.venue.findFirst({
    where: { id: venueId, deletedAt: null, isActive: true },
    select: { id: true },
  })
  if (!homeVenue) {
    return NextResponse.json({ error: 'VENUE IS UNKNOWN OR INACTIVE' }, { status: 422 })
  }

  // #453: payHidden defaults false. Only ADMIN / explicit hidden-pay viewers
  // may create a person with pay hidden.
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

  // Extra venue assignments are ADMIN-only and validated (exists, active,
  // accessible, source venue sharing enabled) before the create (#317).
  let checkedVenueIds: string[] | null = null
  if (venueIds !== undefined && session.user.role === 'ADMIN') {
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
  }

  // Roles + optional per-role rates. `positions` (objects) supersedes `positionIds`.
  // #449: an ADMIN holds no positions or sections — ignore relation payloads.
  const positionRows: { positionId: string; hourlyRate: number | null }[] = []
  if (finalRole !== 'ADMIN') {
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
      return NextResponse.json(
        // MANAGER gets the generic message only — no cross-venue name leak.
        staffEmailClashBody(clash, { includeExisting: session.user.role === 'ADMIN' }),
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
        role: finalRole,
        workProfile: finalWorkProfile,
        venueId,
        departmentId: departmentId ?? null,
        hourlyRate: hourlyRate != null ? Number(hourlyRate) : null,
        payHidden: finalPayHidden,
        employmentType: employmentType || null,
        outcomeReasonPolicy: outcomeReasonPolicy ?? 'INHERIT',
        minHoursPerWeek: minHours.value,
        wantedHoursPerWeek: wantedHours.value,
        targetHoursPerWeek: targetHours.value,
        swiftPosId: swiftPosId?.trim() || null,
        employeeNumber: employeeNumber?.trim() || null,
        myHrId: myHrId?.trim() || null,
        loadedReportsId: loadedReportsId?.trim() || null,
        sections: finalRole !== 'ADMIN' && Array.isArray(sectionIds) && sectionIds.length
          ? { create: sectionIds.map((sectionId: string) => ({ sectionId })) }
          : undefined,
        positions: finalRole !== 'ADMIN' && positionRows.length ? { create: positionRows } : undefined,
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

  // Sync additional venue assignments (already validated above).
  if (checkedVenueIds && checkedVenueIds.length > 0) {
    const changes = await syncStaffVenues(staff.id, checkedVenueIds)
    if (changes?.grantedVenueIds?.length || changes?.revokedVenueIds?.length) {
      await auditStaffVenueChanges({ session, homeVenueId: venueId, changes, workProfile: finalWorkProfile })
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
    { status: 201 },
  )
}
