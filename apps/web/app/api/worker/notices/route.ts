import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { cleanNoticeAudiences, noticeWhereOr } from '@/lib/notice-audience'
import { canViewNoticeResponses, parseNoticeResponseVisibility } from '@/lib/notice-visibility'
import {
  buildNoticeResponseRows,
  noticeAudienceRows,
  summariseNoticeResponses,
} from '@/lib/notice-responses'
import { validateNoticeTargets } from '@/lib/notice-audiences.server'
import { workerNoticeAccess } from '@/lib/worker-notice-access.server'
import { allowedResponses, isResponseOpen, isStaffEventOver, responseDeadlineAt, wallClockNow } from '@/lib/staff-events'
import { operationalStaffWhere } from '@/lib/staff-profile'
import { staffAccessTier } from '@/lib/access-tier.server'

const PRIORITIES = ['INFO', 'IMPORTANT', 'URGENT'] as const
type Priority = (typeof PRIORITIES)[number]

function cleanPriority(value: unknown): Priority {
  return typeof value === 'string' && (PRIORITIES as readonly string[]).includes(value)
    ? (value as Priority)
    : 'INFO'
}

// Active notices for this worker's venue/department, with their ack status.
// `?manage=1` returns every non-event notice in the venue (authoring view) and
// is gated by the notice write grants; delivery is unchanged for the plain GET.
export async function GET(req: NextRequest) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.notices.view')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const access = await workerNoticeAccess(session)

  // The worker JWT carries departmentId but not sections/roles, so load them.
  const [staff, venue] = await Promise.all([
    prisma.staff.findUnique({
      where: { id: session.staffId },
      select: {
        departmentId: true,
        sections: { select: { sectionId: true } },
        positions: { select: { positionId: true } },
      },
    }),
    prisma.venue.findUnique({
      where: { id: session.venueId },
      select: { timezone: true, noticeResponseVisibility: true },
    }),
  ])
  const ctx = {
    staffId: session.staffId,
    departmentId: staff?.departmentId ?? session.departmentId ?? null,
    sectionIds: new Set((staff?.sections ?? []).map((s) => s.sectionId)),
    positionIds: new Set((staff?.positions ?? []).map((p) => p.positionId)),
  }
  const responseVisibility = parseNoticeResponseVisibility(venue?.noticeResponseVisibility)
  const accessTier = await staffAccessTier(session.staffId, session.venueId)
  const canViewResponses = {
    noticeAcks: canViewNoticeResponses(accessTier, 'NOTICE_ACKS', responseVisibility),
    staffEventRsvps: canViewNoticeResponses(accessTier, 'STAFF_EVENT_RSVPS', responseVisibility),
  }

  if (new URL(req.url).searchParams.get('manage') === '1') {
    if (!access.canPost && !access.canDelete) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const notices = await prisma.notice.findMany({
      where: { deletedAt: null, staffEventId: null, venueId: session.venueId },
      include: {
        department: { select: { name: true } },
        audiences: { select: { kind: true, targetId: true } },
        recipients: { select: { staffId: true } },
        _count: { select: { acks: true } },
      },
      orderBy: [{ isActive: 'desc' }, { pinned: 'desc' }, { createdAt: 'desc' }],
    })

    const [venueStaff, departments, sections, positions] = await Promise.all([
      prisma.staff.findMany({
        where: { venueId: session.venueId, deletedAt: null, isActive: true, ...operationalStaffWhere() },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          departmentId: true,
          sections: { select: { sectionId: true } },
          positions: { select: { positionId: true } },
        },
      }),
      prisma.department.findMany({
        where: { venueId: session.venueId, deletedAt: null },
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
      }),
      prisma.section.findMany({
        where: { venueId: session.venueId, deletedAt: null },
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
      }),
      prisma.position.findMany({
        where: { venueId: session.venueId, deletedAt: null },
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
      }),
    ])

    const people = venueStaff.map((s) => ({
      id: s.id,
      firstName: s.firstName,
      lastName: s.lastName,
      departmentId: s.departmentId,
      sectionIds: new Set(s.sections.map((x) => x.sectionId)),
      positionIds: new Set(s.positions.map((x) => x.positionId)),
    }))

    const items = notices.map((n) => {
      // `_count.acks` counts every ack row; the applicable summary is the
      // shared resolver so the manage list agrees with the response modal.
      const rows = buildNoticeResponseRows(
        {
          departmentId: n.departmentId,
          audiences: noticeAudienceRows(n.audiences),
          recipientIds: n.recipients.map((r) => r.staffId),
        },
        people,
        [],
      )
      return {
        id: n.id,
        title: n.title,
        body: n.body,
        priority: n.priority,
        pinned: n.pinned,
        requiresAck: n.requiresAck,
        isActive: n.isActive,
        // Legacy department targeting and per-person recipients still narrow
        // who sees the notice; the manage list must not label them whole-venue.
        departmentId: n.departmentId,
        departmentName: n.department?.name ?? null,
        recipientCount: n.recipients.length,
        audiences: n.audiences,
        ackCount: n._count.acks,
        applicableCount: summariseNoticeResponses(rows).applicable,
        createdAt: n.createdAt,
      }
    })

    return NextResponse.json({
      access,
      responseVisibility,
      canViewResponses,
      notices: items,
      options: { departments, sections, positions },
    })
  }

  const now = new Date()
  const wallNow = wallClockNow(now, venue?.timezone)
  const notices = await prisma.notice.findMany({
    where: {
      deletedAt: null,
      isActive: true,
      venueId: session.venueId,
      OR: [
        ...noticeWhereOr(ctx),
        // A staff event reaches its invitees even when a narrow audience would
        // not match them (explicit individual invitees).
        { staffEvent: { is: { invites: { some: { staffId: session.staffId, deletedAt: null } } } } },
      ],
      AND: [
        {
          OR: [
            // Staff-event windows are wall-clock dates: evaluate them in JS
            // below against the venue wall clock, not the server's real now.
            { staffEventId: { not: null } },
            {
              AND: [
                { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
                { OR: [{ endsAt: null }, { endsAt: { gte: now } }] },
              ],
            },
          ],
        },
      ],
    },
    include: {
      acks: { where: { staffId: session.staffId }, select: { id: true } },
      staffEvent: {
        include: {
          createdBy: { select: { firstName: true, lastName: true } },
          invites: {
            where: { staffId: session.staffId },
            select: { id: true, response: true, respondedAt: true, reason: true, reminderSentAt: true, deletedAt: true },
          },
        },
      },
    },
    orderBy: [{ pinned: 'desc' }, { priority: 'desc' }, { createdAt: 'desc' }],
  })

  const items = notices.flatMap((n) => {
    const staffEvent = n.staffEvent
    const eventInvite = staffEvent?.invites[0] ?? null
    // Staff-event notices are delivered only to people with a live invite and
    // retire once the event has passed (venue wall clock).
    if (n.staffEventId) {
      if (!staffEvent || !eventInvite || eventInvite.deletedAt) return []
      if (staffEvent.status !== 'PUBLISHED' || isStaffEventOver(staffEvent, wallNow)) return []
    }
    const response = eventInvite?.response ?? 'PENDING'
    return [{
      id: n.id,
      title: n.title,
      body: n.body,
      priority: n.priority,
      // A staff-event notice is only pinned while the person hasn't replied;
      // after responding it stays visible (until the event passes) but moves
      // out of the PINNED block.
      pinned: n.staffEventId ? response === 'PENDING' : n.pinned,
      requiresAck: n.requiresAck,
      acked: n.acks.length > 0,
      createdAt: n.createdAt,
      staffEvent: staffEvent && eventInvite
        ? {
            id: staffEvent.id,
            title: staffEvent.title,
            description: staffEvent.description,
            location: staffEvent.location,
            startsAt: staffEvent.startsAt,
            endsAt: staffEvent.endsAt,
            allDay: staffEvent.allDay,
            attendanceRequired: staffEvent.attendanceRequired,
            allowMaybe: staffEvent.allowMaybe,
            requireDeclineReason: staffEvent.requireDeclineReason,
            responseDeadline: staffEvent.responseDeadline,
            responseClosesAt: responseDeadlineAt(staffEvent),
            notes: staffEvent.notes,
            status: staffEvent.status,
            organiserName: staffEvent.createdBy
              ? `${staffEvent.createdBy.firstName} ${staffEvent.createdBy.lastName}`
              : null,
            reminderSentAt: eventInvite.reminderSentAt ?? staffEvent.reminderSentAt,
            response,
            respondedAt: eventInvite.respondedAt,
            reason: eventInvite.reason,
            canRespond: isResponseOpen(staffEvent, wallNow),
            allowedResponses: allowedResponses(staffEvent.allowMaybe),
            icsUrl: `/api/worker/staff-events/${staffEvent.id}/ics`,
          }
        : undefined,
    }]
  })

  const unackedRequired = items.filter((n) => n.requiresAck && !n.acked).length

  return NextResponse.json({
    firstName: session.firstName,
    items,
    unackedRequired,
    access,
    responseVisibility,
    canViewResponses,
  })
}

export async function POST(req: NextRequest) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.notices.manage')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const access = await workerNoticeAccess(session)
  if (!access.canPost) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body) return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })

  const title = typeof body.title === 'string' ? body.title.trim() : ''
  const text = typeof body.body === 'string' ? body.body.trim() : ''
  if (!title || !text) {
    return NextResponse.json({ error: 'TITLE AND BODY ARE REQUIRED' }, { status: 400 })
  }

  const departmentId =
    typeof body.departmentId === 'string' && body.departmentId.trim()
      ? body.departmentId.trim()
      : null
  const audiences = cleanNoticeAudiences(body.audiences)

  const invalidTarget = await validateNoticeTargets(session.venueId, departmentId, audiences)
  if (invalidTarget) return NextResponse.json({ error: invalidTarget }, { status: 422 })

  const notice = await prisma.notice.create({
    data: {
      venueId: session.venueId,
      departmentId,
      title,
      body: text,
      priority: cleanPriority(body.priority),
      pinned: !!body.pinned,
      requiresAck: !!body.requiresAck,
      isActive: body.isActive === undefined ? true : !!body.isActive,
      audiences: audiences.length ? { create: audiences } : undefined,
      createdById: session.staffId,
    },
  })

  return NextResponse.json(notice, { status: 201 })
}
