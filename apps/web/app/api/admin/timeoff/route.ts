import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveVenueScopeIds, sessionCanAccessVenue, venueIdFilter } from '@/lib/venue-scope'

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'calendar.calendar.view')
  if (denied) return denied

  const { searchParams } = new URL(req.url)
  const status = searchParams.get('status')
  const scope = resolveVenueScopeIds(session, searchParams.get('venueId'))
  if ('error' in scope) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const allowedScopeVenueIds: string[] = []
  for (const scopeVenueId of scope.venueIds) {
    if (await staffHasPermission(session.user.id, scopeVenueId, 'calendar.calendar.view')) {
      allowedScopeVenueIds.push(scopeVenueId)
    }
  }
  if (allowedScopeVenueIds.length === 0) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  scope.venueIds = allowedScopeVenueIds

  const requests = await prisma.timeOffRequest.findMany({
    where: {
      deletedAt: null,
      ...(status ? { status: status as never } : {}),
      venueId: venueIdFilter(scope.venueIds),
    },
    include: { staff: { select: { firstName: true, lastName: true, department: { select: { name: true } } } } },
    orderBy: { startDate: 'asc' },
  })

  return NextResponse.json(
    requests.map((r) => ({
      id: r.id,
      staffName: `${r.staff.firstName} ${r.staff.lastName}`,
      departmentName: r.staff.department?.name ?? null,
      startDate: r.startDate,
      endDate: r.endDate,
      reason: r.reason,
      status: r.status,
      reviewNote: r.reviewNote,
    }))
  )
}

// Manager records time off directly (auto-approved).
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'calendar.calendar.edit')
  if (denied) return denied

  const body = await req.json()
  const { staffId, startDate, endDate, reason } = body as {
    staffId: string
    startDate: string
    endDate: string
    reason?: string
  }
  if (!staffId || !startDate || !endDate) {
    return NextResponse.json({ error: 'staffId, startDate and endDate are required' }, { status: 400 })
  }

  const staff = await prisma.staff.findUnique({ where: { id: staffId }, select: { venueId: true } })
  if (!staff) return NextResponse.json({ error: 'Staff not found' }, { status: 404 })
  if (!sessionCanAccessVenue(session, staff.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, staff.venueId, 'calendar.calendar.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const request = await prisma.timeOffRequest.create({
    data: {
      staffId,
      venueId: staff.venueId,
      startDate: new Date(startDate),
      endDate: new Date(endDate),
      reason: reason?.trim() || null,
      status: 'APPROVED',
      reviewedById: session.user.id,
      reviewedAt: new Date(),
    },
  })

  return NextResponse.json(request, { status: 201 })
}
