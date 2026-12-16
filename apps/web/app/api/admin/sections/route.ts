import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess } from '@/lib/permissions'
import { getAccessibleVenueIds, getManagerVenueId } from '@/lib/venue-scope'

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'training.playbook.view')
  if (denied) return denied

  const { searchParams } = new URL(req.url)
  const requestedVenueId = searchParams.get('venueId')
  const departmentId = searchParams.get('departmentId')
  // A shared MANAGER's validated active-venue cookie is honoured (#422).
  const managerVenueId = getManagerVenueId(session, req)
  if (
    session.user.role !== 'MANAGER' &&
    requestedVenueId &&
    !getAccessibleVenueIds(session).includes(requestedVenueId)
  ) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = managerVenueId ?? requestedVenueId

  const where = {
    deletedAt: null,
    ...(venueId ? { venueId } : {}),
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
  if (session.user.role === 'MANAGER' && dept.venueId !== session.user.venueId) {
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
