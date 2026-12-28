import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { validateAccessRoleInput } from '@/lib/access-roles'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'

// Single custom access role (#451/#631) — venue-scoped `team.staff.access`.
// Deletes are soft: the role and its live staff assignments are archived,
// never hard-deleted.

const ROLE_SELECT = {
  id: true,
  venueId: true,
  name: true,
  description: true,
  isActive: true,
  sortOrder: true,
  venue: { select: { id: true, name: true } },
  permissions: { select: { permissionKey: true } },
  _count: { select: { assignments: { where: { deletedAt: null } } } },
} as const

interface RoleRow {
  id: string
  venueId: string
  name: string
  description: string | null
  isActive: boolean
  sortOrder: number
  venue?: { id: string; name: string } | null
  permissions: { permissionKey: string }[]
  _count?: { assignments: number }
}

function shapeRole(role: RoleRow) {
  return {
    id: role.id,
    venueId: role.venueId,
    venueName: role.venue?.name ?? null,
    name: role.name,
    description: role.description,
    isActive: role.isActive,
    sortOrder: role.sortOrder,
    permissionKeys: role.permissions.map((permission) => permission.permissionKey),
    holderCount: role._count?.assignments ?? 0,
  }
}

async function canGrantKeys(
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

async function roleInScope(
  session: { user: { id: string } },
  req: NextRequest,
  venueId: string,
): Promise<boolean> {
  const scoped = resolveScopedVenueId(session as never, req, venueId)
  if ('error' in scoped || scoped.venueId !== venueId) return false
  return staffHasPermission(session.user.id, venueId, 'team.staff.access')
}

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  {
    const denied = await guardAccess(session, req, 'team.staff.access')
    if (denied) return denied
  }

  const role = await prisma.accessRole.findUnique({
    where: { id: params.id },
    select: {
      id: true,
      venueId: true,
      name: true,
      description: true,
      isActive: true,
      sortOrder: true,
      deletedAt: true,
      permissions: { select: { permissionKey: true } },
    },
  })
  if (!role || role.deletedAt) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (role.venueId && !(await staffHasPermission(session.user.id, role.venueId, 'team.staff.access'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await roleInScope(session, req, role.venueId))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const raw = await req.json().catch(() => null)
  const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const { error, value } = validateAccessRoleInput({
    name: body.name !== undefined ? body.name : role.name,
    description: body.description !== undefined ? body.description : role.description,
    permissionKeys:
      body.permissionKeys !== undefined
        ? body.permissionKeys
        : role.permissions.map((permission) => permission.permissionKey),
  })
  if (error) return NextResponse.json({ error }, { status: 422 })
  if (!(await canGrantKeys(session, role.venueId, value.permissionKeys))) {
    return NextResponse.json(
      { error: 'CANNOT GRANT PERMISSIONS YOU DO NOT HOLD' },
      { status: 403 },
    )
  }

  if (value.name !== role.name) {
    const clash = await prisma.accessRole.findUnique({
      where: { venueId_name: { venueId: role.venueId, name: value.name } },
      select: { id: true },
    })
    if (clash && clash.id !== role.id) {
      return NextResponse.json({ error: 'ROLE NAME ALREADY EXISTS' }, { status: 409 })
    }
  }

  const isActive = typeof body.isActive === 'boolean' ? body.isActive : role.isActive
  const sortOrder =
    typeof body.sortOrder === 'number' && Number.isInteger(body.sortOrder)
      ? body.sortOrder
      : role.sortOrder

  try {
    const updated = await prisma.accessRole.update({
      where: { id: role.id },
      data: {
        name: value.name,
        description: value.description,
        isActive,
        sortOrder,
        permissions: {
          deleteMany: {},
          create: value.permissionKeys.map((permissionKey) => ({ permissionKey })),
        },
      },
      select: ROLE_SELECT,
    })
    return NextResponse.json(shapeRole(updated as RoleRow))
  } catch (err) {
    if ((err as { code?: string })?.code === 'P2002') {
      return NextResponse.json({ error: 'ROLE NAME ALREADY EXISTS' }, { status: 409 })
    }
    throw err
  }
}

export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  {
    const denied = await guardAccess(session, req, 'team.staff.access')
    if (denied) return denied
  }

  const role = await prisma.accessRole.findUnique({
    where: { id: params.id },
    select: {
      id: true,
      venueId: true,
      deletedAt: true,
      permissions: { select: { permissionKey: true } },
    },
  })
  if (!role || role.deletedAt) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (role.venueId && !(await staffHasPermission(session.user.id, role.venueId, 'team.staff.access'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await roleInScope(session, req, role.venueId))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (
    !(await canGrantKeys(
      session,
      role.venueId,
      role.permissions.map((permission) => permission.permissionKey),
    ))
  ) {
    return NextResponse.json(
      { error: 'CANNOT MANAGE A ROLE WITH PERMISSIONS YOU DO NOT HOLD' },
      { status: 403 },
    )
  }

  const now = new Date()
  await prisma.$transaction(async (tx) => {
    await tx.accessRole.update({
      where: { id: role.id },
      data: { deletedAt: now },
    })
    await tx.staffAccessRole.updateMany({
      where: { roleId: role.id, deletedAt: null },
      data: { deletedAt: now },
    })
  })

  return NextResponse.json({ success: true })
}
