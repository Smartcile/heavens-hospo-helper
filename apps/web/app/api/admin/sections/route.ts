import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveVenueScopeIds, sessionCanAccessVenue, venueIdFilter } from '@/lib/venue-scope'

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'training.playbook.view')
  if (denied) return denied

  const { searchParams } = new URL(req.url)
  const requestedVenueId = searchParams.get('venueId')
  const departmentId = searchParams.get('departmentId')
  const scope = resolveVenueScopeIds(session, requestedVenueId)
  if ('error' in scope) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const allowedScopeVenueIds: string[] = []
  for (const scopeVenueId of scope.venueIds) {
    if (await staffHasPermission(session.user.id, scopeVenueId, 'training.playbook.view')) {
      allowedScopeVenueIds.push(scopeVenueId)
    }
  }
  if (allowedScopeVenueIds.length === 0) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  scope.venueIds = allowedScopeVenueIds

  const where = {
    deletedAt: null,
    venueId: venueIdFilter(scope.venueIds),
    ...(departmentId ? { departmentId } : {}),
  }

  const sections = await prisma.section.findMany({
    where,
    include: { department: { select: { id: true, name: true, colour: true } } },
    orderBy: [{ departmentId: 'asc' }, { sortOrder: 'asc' }, { name: 'asc' }],
  })

  return NextResponse.json(sections)
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'training.playbook.edit')
  if (denied) return denied

  const body = await req.json()
  const { name, departmentId, colour } = body
  if (!name?.trim() || !departmentId) {
    return NextResponse.json({ error: 'Name and department are required' }, { status: 400 })
  }

  const dept = await prisma.department.findFirst({
    where: { id: departmentId, deletedAt: null },
    select: { venueId: true },
  })
  if (!dept) return NextResponse.json({ error: 'Department not found' }, { status: 404 })
  if (!sessionCanAccessVenue(session, dept.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, dept.venueId, 'training.playbook.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const section = await prisma.section.create({
    data: {
      name: String(name).toUpperCase().trim(),
      departmentId,
      venueId: dept.venueId,
      colour: colour?.trim() || null,
    },
    include: { department: { select: { id: true, name: true, colour: true } } },
  })

  return NextResponse.json(section, { status: 201 })
}
