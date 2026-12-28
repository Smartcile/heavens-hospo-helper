import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { cleanNoticeAudiences } from '@/lib/notice-audience'
import { validateNoticeTargets } from '@/lib/notice-audiences.server'
import { workerNoticeAccess } from '@/lib/worker-notice-access.server'
import { canViewNoticeResponses } from '@/lib/notice-visibility'
import {
  allowedResponses,
  attendanceFor,
  buildStaffEventFields,
  isResponseOpen,
  responseDeadlineAt,
  wallClockNow,
} from '@/lib/staff-events'
import {
  cleanStaffEventStaffIds,
  materialiseStaffEventInvites,
  STAFF_EVENT_SELECT,
  syncStaffEventNotice,
  type StaffEventWithAudiences,
} from '@/lib/staff-events.server'
import { staffAccessTier } from '@/lib/access-tier.server'

interface Params {
  params: { id: string }
}

function wantsManage(req: Request): boolean {
  try {
    return new URL(req.url).searchParams.get('manage') === '1'
  } catch {
    return false
  }
}

/**
 * GET /api/worker/staff-events/[id]
 *
 * Without `?manage=1` this is the invitee view: a PUBLISHED event in the
 * session venue that the person holds a live invite for, plus their own RSVP.
 * The RSVP summary is only exposed when the venue's per-role setting allows it.
 *
 * With `?manage=1` it is the management detail (`notices.notices.view`): any
 * live event in the venue, its audiences and invitee identities so the editor
 * can keep the specific-people list correct. Response fields are stripped when
 * the role may not see RSVPs.
 */
export async function GET(req: Request, { params }: Params) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.notices.view')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  if (wantsManage(req)) {
    const access = await workerNoticeAccess(session)
    if (!access.canView) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    const event = await prisma.staffEvent.findFirst({
      where: { id: params.id, deletedAt: null, venueId: session.venueId },
      include: {
        audiences: { select: { kind: true, targetId: true } },
        createdBy: { select: { firstName: true, lastName: true } },
        venue: { select: { name: true, timezone: true, noticeResponseVisibility: true } },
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
    if (!event) return NextResponse.json({ error: 'NOT FOUND' }, { status: 404 })

    const canViewResponses = canViewNoticeResponses(
      await staffAccessTier(session.staffId, session.venueId),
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
      notes: event.notes,
      status: event.status,
      reminderSentAt: event.reminderSentAt,
      venueId: event.venueId,
      venueName: event.venue.name,
      venueTimezone: event.venue.timezone,
      organiserName: event.createdBy ? `${event.createdBy.firstName} ${event.createdBy.lastName}` : null,
      audiences: event.audiences,
      canViewResponses,
      // Identities are needed to edit audiences/specific people; the answer is
      // personal data and only travels when the role may see RSVPs.
      invites: event.invites.map((i) => ({
        id: i.id,
        staffId: i.staffId,
        staffName: `${i.staff.firstName} ${i.staff.lastName}`,
        departmentName: i.staff.department?.name ?? null,
        positionNames: i.staff.positions.map((p) => p.position.name),
        reminderSentAt: i.reminderSentAt,
        ...(canViewResponses
          ? { response: i.response, respondedAt: i.respondedAt, reason: i.reason }
          : {}),
      })),
      attendance: canViewResponses ? attendanceFor(event.invites) : undefined,
    })
  }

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
    await staffAccessTier(session.staffId, session.venueId),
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

/**
 * PUT /api/worker/staff-events/[id] — edit an event from the phone. Every save
 * re-materialises invites (including on a DRAFT, so editing specific people is
 * not deferred to publish); a published event also syncs its linked notice.
 * The venue is forced to the session venue and audience/staff ids are checked
 * against it.
 */
export async function PUT(req: NextRequest, { params }: Params) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.notices.manage')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const access = await workerNoticeAccess(session)
  if (!access.canPost) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const existing = await prisma.staffEvent.findFirst({
    where: { id: params.id, deletedAt: null, venueId: session.venueId },
    include: { audiences: { select: { kind: true, targetId: true } } },
  })
  if (!existing) return NextResponse.json({ error: 'NOT FOUND' }, { status: 404 })

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body) return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })
  const built = buildStaffEventFields(body)
  if (!built.ok) return NextResponse.json({ error: built.error }, { status: 400 })

  const audiences = body.audiences !== undefined
    ? cleanNoticeAudiences(body.audiences)
    : existing.audiences.map((a) => ({ kind: a.kind as 'DEPARTMENT' | 'SECTION' | 'POSITION', targetId: a.targetId }))

  if (body.audiences !== undefined) {
    const invalidTarget = await validateNoticeTargets(session.venueId, null, audiences)
    if (invalidTarget) return NextResponse.json({ error: invalidTarget }, { status: 422 })
  }

  let staffIds: string[] | undefined
  if (Array.isArray(body.staffIds)) {
    const cleaned = await cleanStaffEventStaffIds(session.venueId, body.staffIds)
    if (cleaned === null) {
      return NextResponse.json({ error: 'ONE OR MORE INVITEES ARE NOT ACTIVE STAFF AT THIS VENUE' }, { status: 400 })
    }
    staffIds = cleaned
  }

  try {
    await prisma.$transaction(async (tx) => {
      const updated = await tx.staffEvent.update({
        where: { id: existing.id },
        data: {
          ...built.value,
          audiences: body.audiences !== undefined ? { deleteMany: {}, create: audiences } : undefined,
        },
        select: STAFF_EVENT_SELECT,
      })
      const event: StaffEventWithAudiences = { ...updated, audiences }
      await materialiseStaffEventInvites(tx, event, staffIds)
      if (updated.status === 'PUBLISHED') await syncStaffEventNotice(tx, event)
    })
    return NextResponse.json({ success: true })
  } catch (e) {
    console.error('worker staff event update failed', e)
    return NextResponse.json({ error: 'SAVE FAILED' }, { status: 500 })
  }
}

/**
 * DELETE /api/worker/staff-events/[id] — soft-delete the event, its linked
 * notice and every invite in one transaction, mirroring the admin route.
 * `notices.notices.delete` is the gate.
 */
export async function DELETE(_req: NextRequest, { params }: Params) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.notices.manage')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const access = await workerNoticeAccess(session)
  if (!access.canDelete) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const existing = await prisma.staffEvent.findFirst({
    where: { id: params.id, deletedAt: null, venueId: session.venueId },
    select: { id: true },
  })
  if (!existing) return NextResponse.json({ error: 'NOT FOUND' }, { status: 404 })

  const now = new Date()
  await prisma.$transaction(async (tx) => {
    await tx.staffEvent.update({ where: { id: existing.id }, data: { deletedAt: now, status: 'CANCELLED' } })
    await tx.notice.updateMany({ where: { staffEventId: existing.id, deletedAt: null }, data: { deletedAt: now, isActive: false } })
    await tx.staffEventInvite.updateMany({ where: { staffEventId: existing.id, deletedAt: null }, data: { deletedAt: now } })
  })

  return NextResponse.json({ success: true })
}
