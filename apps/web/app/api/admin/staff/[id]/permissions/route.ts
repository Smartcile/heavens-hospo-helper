import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { completeGrantSet, registryErrors } from '@/lib/permissions/registry'
import { parseRoleByVenue } from '@/lib/access-roles'
import { baselineWorkerKeys } from '@/lib/worker-access'
import { parseWorkerProfileByVenue } from '@/lib/worker-profiles'

// Access-control management — ADMIN only. Grants are per venue; the `restricted`
// flag is per staff member (when false the staff member keeps legacy full access).
// A custom access role (#451) can be assigned per venue alongside manual grants.

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (session.user.role !== 'ADMIN') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const staff = await prisma.staff.findUnique({
    where: { id: params.id, deletedAt: null },
    select: {
      role: true,
      restricted: true,
      workProfile: true,
      venueId: true,
      staffVenues: { where: { deletedAt: null }, select: { venueId: true } },
      permissions: {
        where: { deletedAt: null },
        select: { venueId: true, permissionKey: true },
      },
      accessRoles: {
        where: { deletedAt: null },
        select: {
          venueId: true,
          roleId: true,
          role: { select: { deletedAt: true, isActive: true } },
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
      // Default grants from the staff member's roles, offered as a one-click
      // "apply role defaults" in the drawer.
      positions: {
        select: {
          position: {
            select: { permissions: { select: { venueId: true, permissionKey: true } } },
          },
        },
      },
    },
  })
  if (!staff) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const {
    positions,
    accessRoles,
    workerProfileAssignments,
    role: staffRole,
    ...rest
  } = staff as typeof staff & { role?: string | null; workerProfileAssignments?: unknown[] }
  const venueIds = [...new Set([staff.venueId, ...staff.staffVenues.map((venue) => venue.venueId)])]
  const roles = venueIds.length
    ? await prisma.accessRole.findMany({
        where: { venueId: { in: venueIds }, deletedAt: null, isActive: true },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        select: {
          id: true,
          venueId: true,
          name: true,
          description: true,
          permissions: { select: { permissionKey: true } },
        },
      })
    : []
  const workerProfiles = venueIds.length
    ? await prisma.workerProfile.findMany({
        where: { venueId: { in: venueIds }, deletedAt: null, isActive: true },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        select: {
          id: true,
          venueId: true,
          name: true,
          description: true,
          permissions: {
            where: { deletedAt: null },
            select: { permissionKey: true },
          },
        },
      })
    : []
  const liveRoleAssignments = (accessRoles ?? []).filter(
    (assignment) => assignment.role && assignment.role.deletedAt === null && assignment.role.isActive,
  )
  const roleKeysById = new Map(
    roles.map((role) => [role.id, role.permissions.map((permission) => permission.permissionKey)]),
  )
  const effectiveRestricted =
    staff.restricted || (staffRole !== 'STAFF' && liveRoleAssignments.length > 0)
  const workerBaselineKeysByVenue = venueIds.map((venueId) => {
    const manual = (staff.permissions ?? [])
      .filter((permission) => permission.venueId === venueId)
      .map((permission) => permission.permissionKey)
    const roleKeys = liveRoleAssignments
      .filter((assignment) => assignment.venueId === venueId)
      .flatMap((assignment) => roleKeysById.get(assignment.roleId) ?? [])
    return {
      venueId,
      keys: baselineWorkerKeys({
        role: staffRole,
        restricted: effectiveRestricted,
        grants: [...new Set([...roleKeys, ...manual])],
      }),
    }
  })
  return NextResponse.json({
    ...rest,
    roleDefaults: positions.flatMap((p) => p.position.permissions),
    roleByVenue: liveRoleAssignments.map((assignment) => ({
      venueId: assignment.venueId,
      roleId: assignment.roleId,
    })),
    roles: roles.map((role) => ({
      id: role.id,
      venueId: role.venueId,
      name: role.name,
      description: role.description,
      permissionKeys: role.permissions.map((permission) => permission.permissionKey),
    })),
    workerProfiles: workerProfiles.map((profile) => ({
      id: profile.id,
      venueId: profile.venueId,
      name: profile.name,
      description: profile.description,
      permissionKeys: profile.permissions.map((permission) => permission.permissionKey),
    })),
    workerProfileByVenue: ((workerProfileAssignments ?? []) as {
      venueId: string
      profileId: string
      profile?: { deletedAt: Date | null; isActive: boolean } | null
    }[])
      .filter(
        (assignment) =>
          assignment.profile &&
          assignment.profile.deletedAt === null &&
          assignment.profile.isActive !== false,
      )
      .map((assignment) => ({ venueId: assignment.venueId, profileId: assignment.profileId })),
    workerBaselineKeysByVenue,
  })
}

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (session.user.role !== 'ADMIN') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const errors = registryErrors()
  if (errors.length > 0) {
    return NextResponse.json({ error: `Permission registry invalid: ${errors.join('; ')}` }, { status: 500 })
  }

  const raw = await req.json().catch(() => null)
  if (!raw || typeof raw !== 'object') {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
  }
  const body = raw as {
    restricted?: boolean
    grants?: { venueId: string; keys: string[] }[]
    roleByVenue?: { venueId: string; roleId: string | null }[]
    workerProfileByVenue?: unknown
  }

  const target = await prisma.staff.findUnique({
    where: { id: params.id, deletedAt: null },
    select: {
      id: true,
      role: true,
      restricted: true,
      venueId: true,
      staffVenues: { where: { deletedAt: null }, select: { venueId: true } },
    },
  })
  if (!target) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  // Venue scoping: a target's grants and roles must stay within its own venues.
  const allowedVenues = new Set([
    target.venueId,
    ...target.staffVenues.map((venue) => venue.venueId),
  ])

  // Optional per-venue role assignments. Validate everything BEFORE writing so
  // an invalid assignment never partially applies.
  let roleEntries: { venueId: string; roleId: string | null }[] = []
  if (body.roleByVenue !== undefined) {
    const parsed = parseRoleByVenue(body.roleByVenue)
    if (parsed.error) return NextResponse.json({ error: parsed.error }, { status: 422 })
    roleEntries = parsed.entries
    const chosen = roleEntries.filter((entry) => entry.roleId !== null)
    if (chosen.length > 0 && target.role !== 'ADMIN' && target.role !== 'MANAGER') {
      return NextResponse.json(
        { error: 'CUSTOM ROLES ARE FOR ADMIN / MANAGER ACCOUNTS ONLY' },
        { status: 422 },
      )
    }
    for (const entry of roleEntries) {
      if (entry.roleId && !allowedVenues.has(entry.venueId)) {
        return NextResponse.json(
          { error: "ROLE VENUE IS NOT THIS STAFF MEMBER'S VENUE" },
          { status: 422 },
        )
      }
    }
    const roleIds = [...new Set(chosen.map((entry) => entry.roleId as string))]
    const roleRows = roleIds.length
      ? await prisma.accessRole.findMany({
          where: { id: { in: roleIds }, deletedAt: null, isActive: true },
          select: { id: true, venueId: true },
        })
      : []
    const roleVenues = new Map(roleRows.map((role) => [role.id, role.venueId]))
    for (const entry of chosen) {
      const roleId = entry.roleId as string
      const roleVenueId = roleVenues.get(roleId)
      if (!roleVenueId) {
        return NextResponse.json({ error: 'UNKNOWN ROLE' }, { status: 422 })
      }
      if (roleVenueId !== entry.venueId) {
        return NextResponse.json({ error: 'ROLE DOES NOT BELONG TO THIS VENUE' }, { status: 422 })
      }
    }
  }

  // Optional per-venue worker profile assignments (#450). Validate everything
  // BEFORE writing so an invalid assignment never partially applies.
  let workerProfileEntries: { venueId: string; profileId: string | null }[] = []
  if (body.workerProfileByVenue !== undefined) {
    const parsed = parseWorkerProfileByVenue(body.workerProfileByVenue)
    if (parsed.error) return NextResponse.json({ error: parsed.error }, { status: 422 })
    workerProfileEntries = parsed.entries
    for (const entry of workerProfileEntries) {
      if (entry.profileId && !allowedVenues.has(entry.venueId)) {
        return NextResponse.json(
          { error: "PROFILE VENUE IS NOT THIS STAFF MEMBER'S VENUE" },
          { status: 422 },
        )
      }
    }
    const profileIds = [
      ...new Set(
        workerProfileEntries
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
    for (const entry of workerProfileEntries) {
      if (!entry.profileId) continue
      const profileVenueId = profileVenues.get(entry.profileId)
      if (!profileVenueId) {
        return NextResponse.json({ error: 'UNKNOWN PROFILE' }, { status: 422 })
      }
      if (profileVenueId !== entry.venueId) {
        return NextResponse.json(
          { error: 'PROFILE DOES NOT BELONG TO THIS VENUE' },
          { status: 422 },
        )
      }
    }
  }

  const now = new Date()
  await prisma.$transaction(async (tx) => {
    await tx.staff.update({
      where: { id: params.id },
      data: { restricted: body.restricted ?? target.restricted },
    })
    await tx.staffPermission.deleteMany({ where: { staffId: params.id } })
    const rows: { staffId: string; venueId: string; permissionKey: string }[] = []
    for (const g of body.grants ?? []) {
      if (!allowedVenues.has(g.venueId)) continue
      for (const key of completeGrantSet(g.keys)) {
        rows.push({ staffId: params.id, venueId: g.venueId, permissionKey: key })
      }
    }
    if (rows.length > 0) await tx.staffPermission.createMany({ data: rows })

    for (const entry of roleEntries) {
      if (!allowedVenues.has(entry.venueId)) continue
      if (entry.roleId) {
        await tx.staffAccessRole.upsert({
          where: { staffId_venueId: { staffId: params.id, venueId: entry.venueId } },
          create: { staffId: params.id, venueId: entry.venueId, roleId: entry.roleId },
          update: { roleId: entry.roleId, deletedAt: null },
        })
      } else {
        await tx.staffAccessRole.updateMany({
          where: { staffId: params.id, venueId: entry.venueId, deletedAt: null },
          data: { deletedAt: now },
        })
      }
    }

    for (const entry of workerProfileEntries) {
      if (!allowedVenues.has(entry.venueId)) continue
      if (entry.profileId) {
        await tx.staffWorkerProfile.upsert({
          where: { staffId_venueId: { staffId: params.id, venueId: entry.venueId } },
          create: { staffId: params.id, venueId: entry.venueId, profileId: entry.profileId },
          update: { profileId: entry.profileId, deletedAt: null },
        })
      } else {
        await tx.staffWorkerProfile.updateMany({
          where: { staffId: params.id, venueId: entry.venueId, deletedAt: null },
          data: { deletedAt: now },
        })
      }
    }
  })

  return NextResponse.json({ success: true })
}
