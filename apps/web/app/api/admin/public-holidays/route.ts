import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, sessionHasPermissionAnywhere, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'

const NATIONAL_ONLY = { error: 'ONLY A HOLIDAY MANAGER CAN CHANGE NATIONAL PUBLIC HOLIDAYS' }

// National defaults (venueId null) + per-venue additions. GET returns both,
// POST adds a holiday, DELETE removes it (soft).
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.payroll.view')
  if (denied) return denied

  // ?venueId= is a request, not a grant: a manager reads only their active
  // venue, an admin only an accessible venue (#326).
  const scoped = requireScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.payroll.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const holidays = await prisma.publicHoliday.findMany({
    where: { deletedAt: null, OR: [{ venueId: null }, { venueId }] },
    orderBy: { date: 'asc' },
  })

  return NextResponse.json(
    holidays.map((h) => ({
      id: h.id,
      date: h.date.toISOString().slice(0, 10),
      name: h.name,
      isRegional: h.isRegional,
      national: h.venueId === null,
    }))
  )
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.payroll.view')
  if (denied) return denied

  const body = await req.json()
  const { date, name, isRegional } = body
  if (!date || !name) return NextResponse.json({ error: 'DATE AND NAME ARE REQUIRED' }, { status: 400 })

  // `venueId: null` is an explicit national row (ADMIN only). An omitted/blank
  // venue falls back to the caller's scoped venue, preserving the old default.
  const explicitNational = Object.prototype.hasOwnProperty.call(body, 'venueId') && body.venueId === null
  let venueId: string | null = null
  if (explicitNational) {
    if (!(await sessionHasPermissionAnywhere(session, 'settings.holidays.manage'))) {
      return NextResponse.json(NATIONAL_ONLY, { status: 403 })
    }
  } else {
    const requested = typeof body.venueId === 'string' && body.venueId.trim() ? body.venueId.trim() : null
    const scoped = requireScopedVenueId(session, req, requested)
    if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
    if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.payroll.view'))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    venueId = scoped.venueId
  }

  const holiday = await prisma.publicHoliday.create({
    data: { venueId, date: new Date(date), name: name.trim(), isRegional: !!isRegional },
  })

  return NextResponse.json(holiday, { status: 201 })
}

export async function DELETE(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.payroll.view')
  if (denied) return denied

  const id = req.nextUrl.searchParams.get('id')
  if (!id) return NextResponse.json({ error: 'ID IS REQUIRED' }, { status: 400 })

  const holiday = await prisma.publicHoliday.findFirst({
    where: { id, deletedAt: null },
    select: { id: true, venueId: true },
  })
  if (!holiday) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  // National rows affect every venue's payroll: ADMIN only. A venue row is
  // tied to the manager's active venue / an admin's accessible venue (#326).
  if (holiday.venueId === null) {
    if (!(await sessionHasPermissionAnywhere(session, 'settings.holidays.manage'))) {
      return NextResponse.json(NATIONAL_ONLY, { status: 403 })
    }
  } else {
    const scoped = requireScopedVenueId(session, req, holiday.venueId)
    if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
    if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.payroll.view'))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
  }

  await prisma.publicHoliday.update({ where: { id }, data: { deletedAt: new Date() } })
  return NextResponse.json({ success: true })
}
