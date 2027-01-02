import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import {
  getManagerVenueId,
  isVenueLocked,
  resolveActiveVenueId,
} from '@/lib/venue-scope'
import { staffShareSourceVenueIds } from '@/lib/staff-venues.server'
import { staffScopeWhere } from '@/lib/staff-scope.server'
import { findStaffBlockers } from '@/lib/staff-usage.server'
import { STAFF_IN_USE_ERROR } from '@/lib/staff-usage'
import { canViewHiddenPay } from '@/lib/pay-visibility.server'
import { isPayHiddenFromViewer, stripStaffPayFields } from '@/lib/pay-visibility'
import { stripStaffContactFields } from '@/lib/staff-contact'
import {
  actorCanGrantKeys,
  isLiveRoleAssignment,
  updateStaffMember,
} from '@/lib/staff-update.server'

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

  const body = await req.json()
  const result = await updateStaffMember({
    session,
    req,
    staffId: params.id,
    body,
  })
  if (!result.ok) return NextResponse.json(result.body, { status: result.status })
  return NextResponse.json(result.body)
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
