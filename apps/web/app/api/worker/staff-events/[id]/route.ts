import { NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { allowedResponses, attendanceFor, isResponseOpen, responseDeadlineAt, wallClockNow } from '@/lib/staff-events'
import { canViewNoticeResponses } from '@/lib/notice-visibility'

interface Params {
  params: { id: string }
}

export async function GET(_req: Request, { params }: Params) {
  const session = await getWorkerSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const event = await prisma.staffEvent.findFirst({
    where: { id: params.id, deletedAt: null, venueId: session.venueId, status: 'PUBLISHED' },
    include: {
      createdBy: { select: { firstName: true, lastName: true } },
      venue: { select: { timezone: true, noticeResponseVisibility: true } },
      invites: { where: { deletedAt: null }, select: { id: true, staffId: true, response: true, respondedAt: true, reason: true, reminderSentAt: true, deletedAt: true } },
    },
  })
  if (!event) return NextResponse.json({ error: 'EVENT NOT FOUND' }, { status: 404 })
  const invite = event.invites.find((i) => i.staffId === session.staffId && !i.deletedAt)
  if (!invite) return NextResponse.json({ error: 'YOU ARE NOT INVITED TO THIS EVENT' }, { status: 404 })

  const now = new Date()
  const wallNow = wallClockNow(now, event.venue?.timezone)
  const canViewResponses = canViewNoticeResponses(
    session.role,
    'STAFF_EVENT_RSVPS',
    event.venue.noticeResponseVisibility,
  )

  return NextResponse.json({
    id: event.id,
    title: event.title,
    description: event.description,
    location: event.location,
    startsAt: event.startsAt,
    endsAt: event.endsAt,
    allDay: event.allDay,
    attendanceRequired: event.attendanceRequired,
    allowMaybe: event.allowMaybe,
    requireDeclineReason: event.requireDeclineReason,
    responseDeadline: event.responseDeadline,
    responseClosesAt: responseDeadlineAt(event),
    notes: event.notes,
    status: event.status,
    organiserName: event.createdBy ? `${event.createdBy.firstName} ${event.createdBy.lastName}` : null,
    response: invite.response,
    respondedAt: invite.respondedAt,
    reason: invite.reason,
    reminderSentAt: invite.reminderSentAt ?? event.reminderSentAt,
    canRespond: isResponseOpen(event, wallNow),
    allowedResponses: allowedResponses(event.allowMaybe),
    icsUrl: `/api/worker/staff-events/${event.id}/ics`,
    canViewResponses,
    // The summary is only exposed when the event RSVP visibility setting allows
    // this role (ADMIN always; MANAGER by default; STAFF off by default).
    attendance: canViewResponses ? attendanceFor(event.invites) : undefined,
  })
}
