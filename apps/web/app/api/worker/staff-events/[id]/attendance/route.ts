import { NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { attendanceFor } from '@/lib/staff-events'
import { canViewNoticeResponses } from '@/lib/notice-visibility'
import { staffAccessTier } from '@/lib/access-tier.server'

interface Params {
  params: { id: string }
}

// RSVP responses for a published staff event. The per-role venue setting
// (`noticeResponseVisibility.staffEventRsvps`) is the read gate; a manager's
// role is read from the worker session and the venue is always forced.
export async function GET(_req: Request, { params }: Params) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.notices.view')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const event = await prisma.staffEvent.findFirst({
    where: { id: params.id, deletedAt: null, venueId: session.venueId, status: 'PUBLISHED' },
    include: {
      // `respondedAt` is a real instant; the client renders it in the venue's
      // wall clock, so the timezone travels with the response.
      venue: { select: { noticeResponseVisibility: true, timezone: true } },
      invites: {
        where: { deletedAt: null },
        include: {
          staff: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              department: { select: { name: true } },
              // StaffPosition has no deletedAt; a purged Position does.
              positions: {
                where: { position: { deletedAt: null } },
                select: { position: { select: { name: true } } },
              },
            },
          },
        },
        orderBy: [{ response: 'asc' }, { staff: { lastName: 'asc' } }],
      },
    },
  })
  if (!event) return NextResponse.json({ error: 'EVENT NOT FOUND' }, { status: 404 })

  const canView = canViewNoticeResponses(
    await staffAccessTier(session.staffId, session.venueId),
    'STAFF_EVENT_RSVPS',
    event.venue.noticeResponseVisibility,
  )
  if (!canView) {
    return NextResponse.json(
      { error: 'RESPONSE VIEWING IS OFF FOR YOUR ROLE' },
      { status: 403 },
    )
  }

  return NextResponse.json({
    id: event.id,
    title: event.title,
    venueTimezone: event.venue.timezone,
    attendance: attendanceFor(event.invites),
    invites: event.invites.map((i) => ({
      id: i.id,
      staffId: i.staffId,
      staffName: `${i.staff.firstName} ${i.staff.lastName}`,
      departmentName: i.staff.department?.name ?? null,
      positionNames: i.staff.positions.map((p) => p.position.name),
      response: i.response,
      reason: i.reason,
      respondedAt: i.respondedAt,
      reminderSentAt: i.reminderSentAt,
    })),
  })
}
