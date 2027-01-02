import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { staffShareSourceVenueIds } from '@/lib/staff-venues.server'
import { staffScopeWhere } from '@/lib/staff-scope.server'
import { normaliseWorkProfile, validateStaffProfileChange } from '@/lib/staff-profile'
import { validateStaffAccessAssignments } from '@/lib/staff-access.server'
import {
  STAFF_UPDATE_TARGET_SELECT,
  isLiveRoleAssignment,
  updateStaffMember,
  type StaffUpdateTarget,
} from '@/lib/staff-update.server'

const BULK_MAX_STAFF = 50
const BULK_ALLOWED_FIELDS = new Set([
  'venueId',
  'staffIds',
  'departmentId',
  'workProfile',
  'employmentType',
  'isActive',
  'positionsAdd',
  'positionsRemove',
  'accessRoleByVenue',
  'workerProfileByVenue',
])
const EMPLOYMENT_TYPES = new Set(['FULL_TIME', 'PART_TIME', 'CASUAL'])

function parseIdList(value: unknown): { ok: true; ids: string[] } | { ok: false } {
  if (value === undefined) return { ok: true, ids: [] }
  if (!Array.isArray(value)) return { ok: false }
  const seen = new Set<string>()
  const ids: string[] = []
  for (const raw of value) {
    if (typeof raw !== 'string') return { ok: false }
    const id = raw.trim()
    if (!id) return { ok: false }
    if (seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return { ok: true, ids }
}

/**
 * POST /api/admin/staff/bulk (#708) — apply safe field changes to a selection
 * of staff at the acting venue. Mirrors PUT /api/admin/staff/[id] per person
 * (shared `updateStaffMember`) and reports per-person failures; one person's
 * failure never rolls back the others.
 */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.staff.edit')
  if (denied) return denied

  const rawBody = await req.json().catch(() => null)
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })
  }
  const body = rawBody as Record<string, unknown>

  for (const key of Object.keys(body)) {
    if (!BULK_ALLOWED_FIELDS.has(key)) {
      return NextResponse.json(
        { error: `FIELD NOT ALLOWED IN BULK EDIT: ${key.toUpperCase()}` },
        { status: 422 },
      )
    }
  }

  const scoped = requireScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  const actingVenueId = scoped.venueId
  if (!(await staffHasPermission(session.user.id, actingVenueId, 'team.staff.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const parsedStaffIds = parseIdList(body.staffIds)
  if (!parsedStaffIds.ok) {
    return NextResponse.json({ error: 'INVALID STAFF SELECTION' }, { status: 422 })
  }
  const staffIds = parsedStaffIds.ids
  if (staffIds.length === 0) {
    return NextResponse.json({ error: 'SELECT AT LEAST ONE STAFF MEMBER' }, { status: 422 })
  }
  if (staffIds.length > BULK_MAX_STAFF) {
    return NextResponse.json(
      { error: `TOO MANY STAFF SELECTED (MAX ${BULK_MAX_STAFF})` },
      { status: 422 },
    )
  }

  let departmentId: string | null | undefined
  if (body.departmentId !== undefined) {
    if (body.departmentId === null || body.departmentId === '') {
      departmentId = null
    } else if (typeof body.departmentId === 'string' && body.departmentId.trim()) {
      departmentId = body.departmentId.trim()
    } else {
      return NextResponse.json({ error: 'INVALID DEPARTMENT' }, { status: 422 })
    }
  }

  let workProfile: string | undefined
  if (body.workProfile !== undefined) {
    const check = validateStaffProfileChange({ workProfile: body.workProfile })
    if (!check.ok) return NextResponse.json({ error: check.error }, { status: 422 })
    workProfile = check.workProfile
  }

  let employmentType: string | null | undefined
  if (body.employmentType !== undefined) {
    if (body.employmentType === null || body.employmentType === '') {
      employmentType = null
    } else if (
      typeof body.employmentType === 'string' &&
      EMPLOYMENT_TYPES.has(body.employmentType)
    ) {
      employmentType = body.employmentType
    } else {
      return NextResponse.json({ error: 'INVALID EMPLOYMENT TYPE' }, { status: 422 })
    }
  }

  let isActive: boolean | undefined
  if (body.isActive !== undefined) {
    if (typeof body.isActive !== 'boolean') {
      return NextResponse.json({ error: 'INVALID STATUS' }, { status: 422 })
    }
    isActive = body.isActive
  }

  const parsedAdd = parseIdList(body.positionsAdd)
  const parsedRemove = parseIdList(body.positionsRemove)
  if (!parsedAdd.ok || !parsedRemove.ok) {
    return NextResponse.json({ error: 'INVALID POSITION SELECTION' }, { status: 422 })
  }
  const positionsAdd = parsedAdd.ids
  const positionsRemove = parsedRemove.ids
  if (positionsAdd.some((id) => positionsRemove.includes(id))) {
    return NextResponse.json(
      { error: 'A POSITION CANNOT BOTH BE ADDED AND REMOVED' },
      { status: 422 },
    )
  }

  const accessProvided = body.accessRoleByVenue !== undefined
  const profileProvided = body.workerProfileByVenue !== undefined
  if (accessProvided && !Array.isArray(body.accessRoleByVenue)) {
    return NextResponse.json({ error: 'INVALID ROLE ASSIGNMENTS' }, { status: 422 })
  }
  if (profileProvided && !Array.isArray(body.workerProfileByVenue)) {
    return NextResponse.json({ error: 'INVALID PROFILE ASSIGNMENTS' }, { status: 422 })
  }

  const hasAnyChange =
    departmentId !== undefined ||
    workProfile !== undefined ||
    employmentType !== undefined ||
    isActive !== undefined ||
    positionsAdd.length > 0 ||
    positionsRemove.length > 0 ||
    (accessProvided && (body.accessRoleByVenue as unknown[]).length > 0) ||
    (profileProvided && (body.workerProfileByVenue as unknown[]).length > 0)
  if (!hasAnyChange) {
    return NextResponse.json({ error: 'NO CHANGES SELECTED' }, { status: 422 })
  }

  const sourceVenueIds = await staffShareSourceVenueIds()
  const targets = (await prisma.staff.findMany({
    where: { id: { in: staffIds }, ...staffScopeWhere(session, sourceVenueIds) },
    select: STAFF_UPDATE_TARGET_SELECT,
  })) as unknown as StaffUpdateTarget[]
  const targetById = new Map(targets.map((target) => [target.id, target]))

  // Access-sensitive changes need the access grant at the acting home venue,
  // exactly like PUT /api/admin/staff/[id]. Only demand it when the batch
  // actually changes an access-related value (an unchanged work profile or an
  // empty assignment list is not an access change).
  const accessRoleEntriesChanged =
    accessProvided && (body.accessRoleByVenue as unknown[]).length > 0
  const workerProfileEntriesChanged =
    profileProvided && (body.workerProfileByVenue as unknown[]).length > 0
  const accessSensitive =
    (workProfile !== undefined &&
      targets.some((target) => normaliseWorkProfile(target.workProfile) !== workProfile)) ||
    accessRoleEntriesChanged ||
    workerProfileEntriesChanged ||
    (isActive !== undefined &&
      targets.some(
        (target) =>
          target.isActive !== isActive &&
          (target.accessRoles ?? []).some(isLiveRoleAssignment),
      ))
  if (accessSensitive) {
    const accessDenied = await guardAccess(session, req, 'team.staff.access')
    if (accessDenied) return accessDenied
    if (!(await staffHasPermission(session.user.id, actingVenueId, 'team.staff.access'))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
  }

  if (typeof departmentId === 'string') {
    const department = await prisma.department.findFirst({
      where: { id: departmentId, venueId: actingVenueId, deletedAt: null },
      select: { id: true },
    })
    if (!department) {
      return NextResponse.json({ error: 'UNKNOWN DEPARTMENT' }, { status: 422 })
    }
  }

  const positionIds = [...new Set([...positionsAdd, ...positionsRemove])]
  if (positionIds.length > 0) {
    const positions = await prisma.position.findMany({
      where: { id: { in: positionIds }, venueId: actingVenueId, deletedAt: null, isActive: true },
      select: {
        id: true,
        departmentId: true,
        departmentLinks: { select: { departmentId: true } },
      },
    })
    if (positions.length !== positionIds.length) {
      return NextResponse.json(
        { error: 'ONE OR MORE POSITIONS ARE UNKNOWN OR INACTIVE' },
        { status: 422 },
      )
    }
    if (typeof departmentId === 'string' && positionsAdd.length > 0) {
      const byId = new Map(positions.map((position) => [position.id, position]))
      const incompatible = positionsAdd.some((id) => {
        const position = byId.get(id)
        if (!position) return true
        const departmentIds = [
          ...(position.departmentLinks ?? []).map((link) => link.departmentId),
          ...(position.departmentId ? [position.departmentId] : []),
        ]
        return departmentIds.length > 0 && !departmentIds.includes(departmentId)
      })
      if (incompatible) {
        return NextResponse.json(
          { error: 'POSITION IS NOT IN THE SELECTED DEPARTMENT' },
          { status: 422 },
        )
      }
    }
  }

  // Validate access-role / worker-profile entries once against the venues the
  // selection belongs to; per-person applicability is checked by the helper.
  const unionAllowedVenues = new Set<string>([actingVenueId])
  for (const target of targets) {
    unionAllowedVenues.add(target.venueId)
    for (const venue of target.staffVenues ?? []) unionAllowedVenues.add(venue.venueId)
  }
  const assignmentCheck = await validateStaffAccessAssignments({
    accessRoleByVenue: accessProvided ? body.accessRoleByVenue : undefined,
    workerProfileByVenue: profileProvided ? body.workerProfileByVenue : undefined,
    allowedVenues: unionAllowedVenues,
  })
  if (!assignmentCheck.ok) {
    return NextResponse.json({ error: assignmentCheck.error }, { status: assignmentCheck.status })
  }
  const roleEntries = accessProvided ? assignmentCheck.roleEntries : []
  const profileEntries = profileProvided ? assignmentCheck.profileEntries : []
  const roleGrants = assignmentCheck.roleGrants

  const assignmentVenueIds = [
    ...new Set([
      ...roleEntries.map((entry) => entry.venueId),
      ...profileEntries.map((entry) => entry.venueId),
    ]),
  ]
  const actorAccessVenues = new Set<string>()
  for (const venueId of assignmentVenueIds) {
    if (await staffHasPermission(session.user.id, venueId, 'team.staff.access')) {
      actorAccessVenues.add(venueId)
    }
  }

  const perPersonBody: Record<string, unknown> = {}
  if (departmentId !== undefined) perPersonBody.departmentId = departmentId
  if (workProfile !== undefined) perPersonBody.workProfile = workProfile
  if (employmentType !== undefined) perPersonBody.employmentType = employmentType
  if (isActive !== undefined) perPersonBody.isActive = isActive
  if (positionsAdd.length > 0 || positionsRemove.length > 0) {
    perPersonBody.positionsAdd = positionsAdd
    perPersonBody.positionsRemove = positionsRemove
  }
  if (accessProvided) perPersonBody.accessRoleByVenue = body.accessRoleByVenue
  if (profileProvided) perPersonBody.workerProfileByVenue = body.workerProfileByVenue

  const results: {
    id: string
    name: string
    ok: boolean
    error?: string
    skippedVenues?: string[]
  }[] = []

  for (const id of staffIds) {
    const target = targetById.get(id)
    const name = target ? `${target.firstName} ${target.lastName}`.trim() : ''
    if (!target) {
      results.push({ id, name, ok: false, error: 'Not found' })
      continue
    }
    const outcome = await updateStaffMember({
      session,
      req,
      staffId: id,
      target,
      body: perPersonBody,
      bulk: {
        actingVenueId,
        roleEntries,
        profileEntries,
        roleGrants,
        actorAccessVenues,
        roleAssignmentsProvided: accessProvided,
        profileAssignmentsProvided: profileProvided,
      },
    })
    const skippedVenues = outcome.skippedVenues.length > 0 ? outcome.skippedVenues : undefined
    if (outcome.ok) {
      results.push({ id, name, ok: true, ...(skippedVenues ? { skippedVenues } : {}) })
    } else {
      const error =
        typeof outcome.body.error === 'string' ? outcome.body.error : 'SAVE FAILED'
      results.push({ id, name, ok: false, error, ...(skippedVenues ? { skippedVenues } : {}) })
    }
  }

  const applied = results.filter((result) => result.ok).length
  const failed = results.length - applied
  return NextResponse.json({ ok: failed === 0, applied, failed, results })
}
