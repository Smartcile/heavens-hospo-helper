import { NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { getTodayDate } from '@/lib/utils'
import { allowedResponses, isResponseOpen, responseDeadlineAt, wallClockNow } from '@/lib/staff-events'
import { noticeWhereOr } from '@/lib/notice-audience'
import {
  calendarNotificationOccurrences,
  type CalendarVisibilityValue,
} from '@/lib/calendar-notifications'
import { staffAccessTier } from '@/lib/access-tier.server'
import { loadVenueClosedDays } from '@/lib/closed-days.server'

// A worker's own upcoming (published) shifts. Time off now lives on the unified
// availability calendar (`/w/availability`).
export async function GET() {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.calendar.view')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const venue = await prisma.venue.findUnique({
    where: { id: session.venueId },
    select: { timezone: true },
  })
  const today = getTodayDate(venue?.timezone)

  const shifts = await prisma.shift.findMany({
    where: { staffId: session.staffId, deletedAt: null, status: 'PUBLISHED', date: { gte: today } },
    include: { department: { select: { name: true } } },
    orderBy: [{ date: 'asc' }, { startTime: 'asc' }],
    take: 60,
  })

  // Count of listed shifts this worker can pick up (dashboard tile badge).
  const positions = await prisma.staffPosition.findMany({
    where: { staffId: session.staffId },
    select: { positionId: true },
  })
  const openShiftCount = await prisma.openShift.count({
    where: {
      venueId: session.venueId,
      deletedAt: null,
      status: 'OPEN',
      date: { gte: today },
      OR: [{ positionId: null }, { positionId: { in: positions.map((p) => p.positionId) } }],
    },
  })

  // Staff events are invitations, never shifts — they sit in their own list.
  const staffEvents = await prisma.staffEvent.findMany({
    where: {
      venueId: session.venueId,
      deletedAt: null,
      status: 'PUBLISHED',
      invites: { some: { staffId: session.staffId, deletedAt: null } },
      OR: [{ endsAt: null, startsAt: { gte: today } }, { endsAt: { gte: today } }],
    },
    include: {
      invites: { where: { staffId: session.staffId, deletedAt: null }, select: { response: true } },
    },
    orderBy: { startsAt: 'asc' },
    take: 60,
  })

  // Manager meetings the person is an attendee of — read-only, no minutes.
  const meetings = await prisma.managerMeeting.findMany({
    where: {
      venueId: session.venueId,
      deletedAt: null,
      status: { not: 'CANCELLED' },
      attendees: { some: { staffId: session.staffId, deletedAt: null } },
      OR: [{ endsAt: null, startsAt: { gte: today } }, { endsAt: { gte: today } }],
    },
    select: {
      id: true,
      title: true,
      location: true,
      startsAt: true,
      endsAt: true,
      allDay: true,
      status: true,
    },
    orderBy: { startsAt: 'asc' },
    take: 60,
  })

  // Calendar-affected venue closures for the same forward window as shifts.
  const closedDays = (
    await loadVenueClosedDays(session.venueId, today, new Date(today.getTime() + 60 * 86400000))
  ).filter((closure) => closure.areas.calendar)

  const now = new Date()
  const wallNow = wallClockNow(now, venue?.timezone)

  // Calendar notifications: applied through the SAME notice predicate as the
  // worker Notice board, so a manager-only closure cannot leak. ADMIN rows never
  // reach a non-admin viewer. The next 60 days are expanded on read.
  const staff = await prisma.staff.findUnique({
    where: { id: session.staffId },
    select: {
      departmentId: true,
      sections: { select: { sectionId: true } },
      positions: { select: { positionId: true } },
    },
  })
  const ctx = {
    staffId: session.staffId,
    departmentId: staff?.departmentId ?? session.departmentId ?? null,
    sectionIds: new Set((staff?.sections ?? []).map((s) => s.sectionId)),
    positionIds: new Set((staff?.positions ?? []).map((p) => p.positionId)),
  }
  const accessTier = await staffAccessTier(session.staffId, session.venueId)
  const visibleVisibilities: CalendarVisibilityValue[] = [
    'EVERYONE',
    ...(accessTier === 'MANAGER' || accessTier === 'ADMIN' ? (['MANAGERS'] as const) : []),
    ...(accessTier === 'ADMIN' ? (['ADMIN'] as const) : []),
  ]
  const notificationWindowEnd = new Date(today.getTime() + 60 * 86400000)
  const notificationRows = await prisma.calendarNotification.findMany({
    where: {
      venueId: session.venueId,
      deletedAt: null,
      visibility: { in: visibleVisibilities },
      startsAt: { lte: notificationWindowEnd },
      notice: { deletedAt: null, isActive: true, OR: noticeWhereOr(ctx) },
      OR: [
        { recurrenceRule: { not: null } },
        { endsAt: null },
        { endsAt: { gte: today } },
      ],
    },
    include: {
      notice: {
        select: {
          id: true,
          title: true,
          requiresAck: true,
          acks: { where: { staffId: session.staffId }, select: { id: true } },
        },
      },
    },
    orderBy: { startsAt: 'asc' },
  })

  const notifications = notificationRows
    .flatMap((n) =>
      calendarNotificationOccurrences(
        { startsAt: n.startsAt, endsAt: n.endsAt, recurrenceRule: n.recurrenceRule },
        today,
        notificationWindowEnd,
      ).map((occurrence) => ({
        id: n.id,
        noticeId: n.noticeId,
        kind: n.kind,
        title: n.notice.title,
        location: n.location,
        allDay: n.allDay,
        visibility: n.visibility as CalendarVisibilityValue,
        recurrenceRule: n.recurrenceRule,
        repeats: !!n.recurrenceRule,
        requiresAck: n.notice.requiresAck,
        needsAck: n.notice.requiresAck && n.notice.acks.length === 0,
        startsAt: occurrence.startsAt.toISOString(),
        endsAt: occurrence.endsAt ? occurrence.endsAt.toISOString() : null,
      })),
    )
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt))
    // A daily notification can produce ~60 rows by itself; cap the phone list
    // rather than let a single infinite rule dominate the schedule screen.
    .slice(0, 100)

  return NextResponse.json({
    firstName: session.firstName,
    openShiftCount,
    notifications,
    meetings,
    closedDays,
    shifts: shifts.map((s) => ({
      id: s.id,
      date: s.date,
      startTime: s.startTime,
      endTime: s.endTime,
      departmentName: s.department?.name ?? null,
      note: s.note,
    })),
    staffEvents: staffEvents.map((e) => ({
      id: e.id,
      title: e.title,
      location: e.location,
      startsAt: e.startsAt,
      endsAt: e.endsAt,
      allDay: e.allDay,
      attendanceRequired: e.attendanceRequired,
      response: e.invites[0]?.response ?? 'PENDING',
      responseDeadline: responseDeadlineAt(e),
      canRespond: isResponseOpen(e, wallNow),
      allowedResponses: allowedResponses(e.allowMaybe),
      icsUrl: `/api/worker/staff-events/${e.id}/ics`,
    })),
  })
}
