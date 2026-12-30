import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { isVenueLocked, requireScopedVenueId, sessionCanAccessVenue } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { normaliseSupplierGroupName, parseGroupSortOrder, shapeSupplierGroup } from '@/lib/supplier-groups'

const GROUP_SELECT = {
  id: true,
  name: true,
  departmentId: true,
  sortOrder: true,
  isActive: true,
  department: { select: { name: true } },
  _count: { select: { members: { where: { supplier: { deletedAt: null } } } } },
} as const

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.view')
  if (denied) return denied

  const venueId = isVenueLocked(session)
    ? session.user.venueId
    : req.nextUrl.searchParams.get('venueId') || session.user.venueId

  if (!sessionCanAccessVenue(session, venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, venueId, 'ops.inventory.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const groups = await prisma.supplierGroup.findMany({
    where: { venueId, deletedAt: null },
    select: GROUP_SELECT,
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
  })
  return NextResponse.json(groups.map((group) => shapeSupplierGroup(group)))
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.create')
  if (denied) return denied

  const raw = await req.json().catch(() => null)
  const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}

  const name = normaliseSupplierGroupName(body.name)
  if (!name) return NextResponse.json({ error: 'NAME IS REQUIRED' }, { status: 400 })
  const departmentId = typeof body.departmentId === 'string' ? body.departmentId.trim() : ''
  if (!departmentId) return NextResponse.json({ error: 'DEPARTMENT IS REQUIRED' }, { status: 400 })
  const parsedSortOrder = parseGroupSortOrder(body.sortOrder)
  if (!parsedSortOrder.ok) return NextResponse.json({ error: parsedSortOrder.error }, { status: 400 })
  let isActive = true
  if (body.isActive !== undefined) {
    if (typeof body.isActive !== 'boolean') {
      return NextResponse.json({ error: 'ACTIVE MUST BE TRUE OR FALSE' }, { status: 400 })
    }
    isActive = body.isActive
  }

  const scoped = requireScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  const venueId = scoped.venueId
  if (!(await staffHasPermission(session.user.id, venueId, 'ops.inventory.create'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const department = await prisma.department.findFirst({
    where: { id: departmentId, venueId, deletedAt: null },
    select: { id: true },
  })
  if (!department) {
    return NextResponse.json(
      { error: 'OWNING DEPARTMENT MUST BE A LIVE DEPARTMENT IN THIS VENUE' },
      { status: 400 },
    )
  }

  const existing = await prisma.supplierGroup.findUnique({
    where: { venueId_name: { venueId, name } },
    select: { id: true, deletedAt: true },
  })
  if (existing && existing.deletedAt === null) {
    return NextResponse.json({ error: 'MASTER GROUP NAME ALREADY EXISTS' }, { status: 409 })
  }

  let sortOrder = parsedSortOrder.value
  if (sortOrder == null) {
    const siblings = await prisma.supplierGroup.findMany({
      where: { venueId },
      select: { sortOrder: true },
    })
    sortOrder = siblings.reduce((max, row) => Math.max(max, row.sortOrder), -1) + 1
  }

  try {
    const saved = existing
      ? await prisma.supplierGroup.update({
          where: { id: existing.id },
          data: { name, departmentId, sortOrder, isActive, deletedAt: null },
          select: GROUP_SELECT,
        })
      : await prisma.supplierGroup.create({
          data: { venueId, name, departmentId, sortOrder, isActive },
          select: GROUP_SELECT,
        })
    return NextResponse.json(shapeSupplierGroup(saved), { status: 201 })
  } catch (err) {
    if ((err as { code?: string })?.code === 'P2002') {
      return NextResponse.json({ error: 'MASTER GROUP NAME ALREADY EXISTS' }, { status: 409 })
    }
    throw err
  }
}
