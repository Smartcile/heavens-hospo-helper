import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { sessionCanAccessVenue } from '@/lib/venue-scope'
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

interface Params {
  params: { id: string }
}

export async function PUT(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.edit')
  if (denied) return denied

  const group = await prisma.supplierGroup.findFirst({
    where: { id: params.id, deletedAt: null },
    select: { id: true, venueId: true, name: true, departmentId: true, sortOrder: true, isActive: true },
  })
  if (!group) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!sessionCanAccessVenue(session, group.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, group.venueId, 'ops.inventory.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const raw = await req.json().catch(() => null)
  const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}

  const data: Record<string, unknown> = {}

  if (body.name !== undefined) {
    const name = normaliseSupplierGroupName(body.name)
    if (!name) return NextResponse.json({ error: 'NAME IS REQUIRED' }, { status: 400 })
    data.name = name
  }

  if (body.departmentId !== undefined) {
    const departmentId = typeof body.departmentId === 'string' ? body.departmentId.trim() : ''
    if (!departmentId) {
      return NextResponse.json({ error: 'DEPARTMENT IS REQUIRED' }, { status: 400 })
    }
    const department = await prisma.department.findFirst({
      where: { id: departmentId, venueId: group.venueId, deletedAt: null },
      select: { id: true },
    })
    if (!department) {
      return NextResponse.json(
        { error: 'OWNING DEPARTMENT MUST BE A LIVE DEPARTMENT IN THIS VENUE' },
        { status: 400 },
      )
    }
    data.departmentId = department.id
  }

  if (body.sortOrder !== undefined) {
    const parsed = parseGroupSortOrder(body.sortOrder)
    if (!parsed.ok || parsed.value === null) {
      return NextResponse.json(
        { error: parsed.ok ? 'SORT ORDER MUST BE A WHOLE NUMBER' : parsed.error },
        { status: 400 },
      )
    }
    data.sortOrder = parsed.value
  }

  if (body.isActive !== undefined) {
    if (typeof body.isActive !== 'boolean') {
      return NextResponse.json({ error: 'ACTIVE MUST BE TRUE OR FALSE' }, { status: 400 })
    }
    data.isActive = body.isActive
  }

  if (typeof data.name === 'string' && data.name !== group.name) {
    const clash = await prisma.supplierGroup.findUnique({
      where: { venueId_name: { venueId: group.venueId, name: data.name } },
      select: { id: true },
    })
    if (clash && clash.id !== group.id) {
      return NextResponse.json({ error: 'MASTER GROUP NAME ALREADY EXISTS' }, { status: 409 })
    }
  }

  try {
    const updated = await prisma.supplierGroup.update({
      where: { id: group.id },
      data,
      select: GROUP_SELECT,
    })
    return NextResponse.json(shapeSupplierGroup(updated))
  } catch (err) {
    if ((err as { code?: string })?.code === 'P2002') {
      return NextResponse.json({ error: 'MASTER GROUP NAME ALREADY EXISTS' }, { status: 409 })
    }
    throw err
  }
}

export async function DELETE(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.delete')
  if (denied) return denied

  const group = await prisma.supplierGroup.findFirst({
    where: { id: params.id, deletedAt: null },
    select: { id: true, venueId: true },
  })
  if (!group) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!sessionCanAccessVenue(session, group.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, group.venueId, 'ops.inventory.delete'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const result = await prisma.$transaction(async (tx) => {
    const detached = await tx.supplierGroupMember.deleteMany({
      where: { supplierGroupId: group.id },
    })
    await tx.supplierGroup.update({
      where: { id: group.id },
      data: { deletedAt: new Date() },
    })
    return { suppliersDetached: detached.count }
  })

  return NextResponse.json({ success: true, suppliersDetached: result.suppliersDetached })
}
