import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { isValidTime } from '@/lib/calendar'
import { syncShiftSeatLinks } from '@/lib/open-shifts.server'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId, isVenueLocked } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { isOperationalWorkProfile } from '@/lib/staff-profile'

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'calendar.calendar.edit')
  if (denied) return denied

  const body = await req.json()
  const { staffId, date, startTime, endTime, departmentId, positionId, colour, tag, breakMinutes, status, note, calendarEventId } = body as {
    staffId: string
    date: string
    startTime: string
    endTime: string
    departmentId?: string | null
    positionId?: string | null
    colour?: string | null
    tag?: string | null
    breakMinutes?: number
    status?: string
    note?: string
    calendarEventId?: string | null
  }

  if (!staffId || !date || !startTime || !endTime) {
    return NextResponse.json({ error: 'staffId, date, startTime and endTime are required' }, { status: 400 })
  }
  if (!isValidTime(startTime) || !isValidTime(endTime)) {
    return NextResponse.json({ error: 'Times must be HH:mm' }, { status: 400 })
  }

  const staff = await prisma.staff.findUnique({ where: { id: staffId }, select: { venueId: true, departmentId: true, workProfile: true } })
  if (!staff) return NextResponse.json({ error: 'Staff not found' }, { status: 404 })
  if (!isOperationalWorkProfile(staff.workProfile)) {
    return NextResponse.json({ error: 'ADMIN ACCESS ONLY PROFILES CANNOT BE ROSTERED' }, { status: 400 })
  }
  // The shift lands in the staff member's venue: a manager must be acting on
  // that venue, an admin must be able to access it (#326/B3). This replaces
  // the old home-venue comparison, which 403'd a manager on a shared venue.
  const scoped = requireScopedVenueId(session, req, staff.venueId)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'calendar.calendar.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  if (calendarEventId) {
    const event = await prisma.calendarEvent.findFirst({
      where: { id: calendarEventId, venueId: staff.venueId, deletedAt: null },
      select: { id: true },
    })
    if (!event) return NextResponse.json({ error: 'Unknown event' }, { status: 400 })
  }

  const shift = await prisma.shift.create({
    data: {
      staffId,
      venueId: staff.venueId,
      departmentId: departmentId ?? staff.departmentId ?? null,
      positionId: positionId || null,
      calendarEventId: calendarEventId || null,
      colour: colour || null,
      tag: tag?.trim() || null,
      breakMinutes: Math.max(0, Math.round(Number(breakMinutes) || 0)),
      status: status === 'PUBLISHED' ? 'PUBLISHED' : 'DRAFT',
      date: new Date(date),
      startTime,
      endTime,
      note: note?.trim() || null,
      createdById: session.user.id,
    },
  })

  await syncShiftSeatLinks({ shift, previousEventId: null })

  return NextResponse.json(shift, { status: 201 })
}
