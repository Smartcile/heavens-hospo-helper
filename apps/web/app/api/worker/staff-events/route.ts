import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { cleanNoticeAudiences } from '@/lib/notice-audience'
import { validateNoticeTargets } from '@/lib/notice-audiences.server'
import { workerNoticeAccess } from '@/lib/worker-notice-access.server'
import { canViewNoticeResponses, parseNoticeResponseVisibility } from '@/lib/notice-visibility'
import { attendanceFor, buildStaffEventFields } from '@/lib/staff-events'
import {
  cleanStaffEventStaffIds,
  materialiseStaffEventInvites,
  STAFF_EVENT_SELECT,
  staffEventNoticeBody,
  syncStaffEventNotice,
  type StaffEventWithAudiences,
} from '@/lib/staff-events.server'
import { staffAccessTier } from '@/lib/access-tier.server'

function eventWithAudiences(
  event: Omit<StaffEventWithAudiences, 'audiences'>,
  audiences: { kind: string; targetId: string }[],
): StaffEventWithAudiences {
  return { ...event, audiences }
}

/**
 * GET /api/worker/staff-events — the venue's staff events for the worker
 * management tab. `notices.notices.view` is the gate; RSVP counts are only
 * included when the venue's per-role `STAFF_EVENT_RSVPS` setting allows this
 * role to see responses. The venue is always the session venue.
 */
export async function GET() {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.notices.view')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const access = await workerNoticeAccess(session)
  if (!access.canView) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const venue = await prisma.venue.findUnique({
    where: { id: session.venueId },
    select: { noticeResponseVisibility: true },
  })
  const responseVisibility = parseNoticeResponseVisibility(venue?.noticeResponseVisibility)
  const canViewResponses = canViewNoticeResponses(await staffAccessTier(session.staffId, session.venueId), 'STAFF_EVENT_RSVPS', responseVisibility)

  const events = await prisma.staffEvent.findMany({
    where: { venueId: session.venueId, deletedAt: null },
    include: {
      audiences: { select: { kind: true, targetId: true } },
      invites: { where: { deletedAt: null }, select: { response: true } },
    },
    orderBy: [{ startsAt: 'asc' }],
  })

  return NextResponse.json({
    access,
    responseVisibility,
    canViewResponses,
    events: events.map((e) => ({
      id: e.id,
      title: e.title,
      description: e.description,
      location: e.location,
      startsAt: e.startsAt,
      endsAt: e.endsAt,
      allDay: e.allDay,
      attendanceRequired: e.attendanceRequired,
      allowMaybe: e.allowMaybe,
      requireDeclineReason: e.requireDeclineReason,
      responseDeadline: e.responseDeadline,
      notes: e.notes,
      status: e.status,
      reminderSentAt: e.reminderSentAt,
      audiences: e.audiences,
      inviteCount: e.invites.length,
      // A response count is response data: strip it when the role may not see
      // RSVPs. The event itself stays manageable.
      attendance: canViewResponses ? attendanceFor(e.invites) : undefined,
    })),
  })
}

/**
 * POST /api/worker/staff-events — create a staff event from the phone. Mirrors
 * the admin route: `notices.notices.post` gates the write, the venue is forced
 * to the session venue, and every audience / specific person must belong to it.
 * Invites are materialised even on a DRAFT; only a publish sends the notice.
 */
export async function POST(req: NextRequest) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.notices.manage')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const access = await workerNoticeAccess(session)
  if (!access.canPost) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body) return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })

  const built = buildStaffEventFields(body)
  if (!built.ok) return NextResponse.json({ error: built.error }, { status: 400 })

  const audiences = cleanNoticeAudiences(body.audiences)
  const invalidTarget = await validateNoticeTargets(session.venueId, null, audiences)
  if (invalidTarget) return NextResponse.json({ error: invalidTarget }, { status: 422 })

  const staffIds = await cleanStaffEventStaffIds(session.venueId, body.staffIds)
  if (staffIds === null) {
    return NextResponse.json({ error: 'ONE OR MORE INVITEES ARE NOT ACTIVE STAFF AT THIS VENUE' }, { status: 400 })
  }

  const publish = body.publish !== false

  try {
    const id = await prisma.$transaction(async (tx) => {
      const created = await tx.staffEvent.create({
        data: {
          ...built.value,
          venueId: session.venueId,
          status: publish ? 'PUBLISHED' : 'DRAFT',
          createdById: session.staffId,
          audiences: audiences.length ? { create: audiences.map((a) => ({ kind: a.kind, targetId: a.targetId })) } : undefined,
        },
        select: STAFF_EVENT_SELECT,
      })
      const event = eventWithAudiences(created, audiences)
      await materialiseStaffEventInvites(tx, event, staffIds)
      if (publish) await syncStaffEventNotice(tx, event)
      return created.id
    })

    return NextResponse.json({
      event: { id, title: built.value.title, body: staffEventNoticeBody({ ...built.value }) },
    }, { status: 201 })
  } catch (e) {
    console.error('worker staff event create failed', e)
    return NextResponse.json({ error: 'SAVE FAILED' }, { status: 500 })
  }
}
