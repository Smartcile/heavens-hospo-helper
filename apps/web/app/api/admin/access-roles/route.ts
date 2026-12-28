import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { validateAccessRoleInput } from '@/lib/access-roles'
import { guardAccess } from '@/lib/permissions'

// Custom admin access roles (#451) — ADMIN-only, same level as the staff
// permissions route. Roles are per venue and built from registry permission
// keys; edits take effect on the holder's next request (no caching).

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

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  {
    const denied = await guardAccess(session, req, 'team.staff.access')
    if (denied) return denied
  }

  const venueId = new URL(req.url).searchParams.get('venueId')?.trim() || null
  const roles = await prisma.accessRole.findMany({
    where: { deletedAt: null, ...(venueId ? { venueId } : {}) },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    select: ROLE_SELECT,
  })
  return NextResponse.json(roles.map((role) => shapeRole(role as RoleRow)))
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  {
    const denied = await guardAccess(session, req, 'team.staff.access')
    if (denied) return denied
  }

  const raw = await req.json().catch(() => null)
  const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const venueId = typeof body.venueId === 'string' ? body.venueId.trim() : ''
  if (!venueId) return NextResponse.json({ error: 'VENUE IS REQUIRED' }, { status: 400 })

  const { error, value } = validateAccessRoleInput(body)
  if (error) return NextResponse.json({ error }, { status: 422 })

  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: { id: true, deletedAt: true },
  })
  if (!venue || venue.deletedAt) {
    return NextResponse.json({ error: 'UNKNOWN VENUE' }, { status: 400 })
  }

  const existing = await prisma.accessRole.findUnique({
    where: { venueId_name: { venueId, name: value.name } },
    select: { id: true, deletedAt: true },
  })
  if (existing && existing.deletedAt === null) {
    return NextResponse.json({ error: 'ROLE NAME ALREADY EXISTS' }, { status: 409 })
  }

  const sortOrder =
    typeof body.sortOrder === 'number' && Number.isInteger(body.sortOrder) ? body.sortOrder : 0

  try {
    const role = await prisma.$transaction(async (tx) => {
      if (existing) {
        // Recreating a deleted name revives the existing row in place.
        await tx.accessRole.update({
          where: { id: existing.id },
          data: {
            name: value.name,
            description: value.description,
            isActive: true,
            sortOrder,
            deletedAt: null,
          },
        })
        await tx.accessRolePermission.deleteMany({ where: { roleId: existing.id } })
        if (value.permissionKeys.length > 0) {
          await tx.accessRolePermission.createMany({
            data: value.permissionKeys.map((permissionKey) => ({
              roleId: existing.id,
              permissionKey,
            })),
          })
        }
        return tx.accessRole.findUnique({ where: { id: existing.id }, select: ROLE_SELECT })
      }
      return tx.accessRole.create({
        data: {
          venueId,
          name: value.name,
          description: value.description,
          sortOrder,
          permissions: {
            create: value.permissionKeys.map((permissionKey) => ({ permissionKey })),
          },
        },
        select: ROLE_SELECT,
      })
    })
    if (!role) return NextResponse.json({ error: 'CREATE FAILED' }, { status: 500 })
    return NextResponse.json(shapeRole(role as RoleRow), { status: 201 })
  } catch (err) {
    if ((err as { code?: string })?.code === 'P2002') {
      return NextResponse.json({ error: 'ROLE NAME ALREADY EXISTS' }, { status: 409 })
    }
    throw err
  }
}
