import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { cleanNoticeAudiences } from '@/lib/notice-audience'
import { validateNoticeTargets } from '@/lib/notice-audiences.server'
import {
  buildCalendarNotificationFields,
  buildNotificationRecipients,
} from '@/lib/calendar-notifications'
import { cleanStaffIdList, loadNotificationStaff } from '@/lib/calendar-notifications.server'

interface Params {
  params: { id: string }
}

async function findNotification(id: string) {
  return prisma.calendarNotification.findFirst({
    where: { id, deletedAt: null },
    select: {
      id: true,
      venueId: true,
      noticeId: true,
      visibility: true,
      notice: { select: { deletedAt: true } },
    },
  })
}

function scopedToNotification(session: unknown, req: NextRequest, venueId: string): boolean {
  const scoped = resolveScopedVenueId(
    session as Parameters<typeof resolveScopedVenueId>[0],
    req,
    venueId,
  )
  return !('error' in scoped) && scoped.venueId === venueId
}

// Update the linked Notice (title/body/targeting/ack) and the calendar wrapper
// (date/recurrence/visibility) together. A manager cannot edit an ADMIN-only
// row or promote one to ADMIN.
export async function PUT(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'calendar.calendar.notify')
  if (denied) return denied

  const existing = await findNotification(params.id)
  if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (existing.notice.deletedAt) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!scopedToNotification(session, req, existing.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, existing.venueId, 'calendar.calendar.notify'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (existing.visibility === 'ADMIN' && session.user.systemAccess !== true) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body) return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })

  const built = buildCalendarNotificationFields(body)
  if (!built.ok) return NextResponse.json({ error: built.error }, { status: 400 })
  const fields = built.value

  if (fields.visibility === 'ADMIN' && session.user.systemAccess !== true) {
    return NextResponse.json(
      { error: 'ONLY AN ADMIN CAN POST AN ADMIN-ONLY NOTIFICATION' },
      { status: 403 },
    )
  }

  const audiences = cleanNoticeAudiences(body.audiences)
  const invalidTarget = await validateNoticeTargets(existing.venueId, null, audiences)
  if (invalidTarget) return NextResponse.json({ error: invalidTarget }, { status: 422 })

  const staff = await loadNotificationStaff(existing.venueId)
  const targets = buildNotificationRecipients(
    fields.visibility,
    audiences,
    cleanStaffIdList(body.staffIds),
    staff,
  )
  if (!targets.ok) return NextResponse.json({ error: targets.error }, { status: 422 })

  try {
    await prisma.$transaction(async (tx) => {
      await tx.notice.update({
        where: { id: existing.noticeId },
        data: {
          title: fields.title,
          body: fields.body,
          priority: fields.priority,
          pinned: fields.pinned,
          requiresAck: fields.requiresAck,
          endsAt: fields.noticeEndsAt,
          audiences: {
            deleteMany: {},
            create: targets.value.audiences,
          },
          recipients: {
            deleteMany: {},
            create: targets.value.recipientIds.map((staffId) => ({ staffId })),
          },
        },
      })
      await tx.calendarNotification.update({
        where: { id: existing.id },
        data: {
          kind: fields.kind,
          startsAt: fields.startsAt,
          endsAt: fields.endsAt,
          allDay: fields.allDay,
          location: fields.location,
          visibility: fields.visibility,
          recurrenceRule: fields.recurrenceRule,
        },
      })
    })

    return NextResponse.json({ id: existing.id, noticeId: existing.noticeId })
  } catch (e) {
    console.error('calendar notification update failed', e)
    return NextResponse.json({ error: 'SAVE FAILED' }, { status: 500 })
  }
}

export async function DELETE(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'calendar.calendar.notify')
  if (denied) return denied

  const existing = await findNotification(params.id)
  if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (existing.notice.deletedAt) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!scopedToNotification(session, req, existing.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, existing.venueId, 'calendar.calendar.notify'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (existing.visibility === 'ADMIN' && session.user.systemAccess !== true) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const now = new Date()
  await prisma.$transaction([
    prisma.calendarNotification.update({
      where: { id: existing.id },
      data: { deletedAt: now },
    }),
    prisma.notice.update({
      where: { id: existing.noticeId },
      data: { deletedAt: now, isActive: false },
    }),
  ])

  return NextResponse.json({ success: true })
}
