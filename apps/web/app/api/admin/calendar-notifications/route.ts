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

// Create a calendar notification = one Notice (delivery/targeting/ack) + one
// CalendarNotification wrapper (date/recurrence/visibility), in one transaction.
// A MANAGER is venue-locked; an ADMIN picks an accessible venue. `visibility:
// ADMIN` is authorable by an ADMIN only.
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'calendar.calendar.notify')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body) return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })

  const scoped = resolveScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'calendar.calendar.notify'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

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
  const invalidTarget = await validateNoticeTargets(venueId, null, audiences)
  if (invalidTarget) return NextResponse.json({ error: invalidTarget }, { status: 422 })

  const staff = await loadNotificationStaff(venueId)
  const targets = buildNotificationRecipients(
    fields.visibility,
    audiences,
    cleanStaffIdList(body.staffIds),
    staff,
  )
  if (!targets.ok) return NextResponse.json({ error: targets.error }, { status: 422 })

  try {
    const created = await prisma.$transaction(async (tx) => {
      const notice = await tx.notice.create({
        data: {
          venueId,
          title: fields.title,
          body: fields.body,
          priority: fields.priority,
          pinned: fields.pinned,
          requiresAck: fields.requiresAck,
          // The notice is available immediately as an advance warning and
          // retires when the series/base range ends.
          startsAt: null,
          endsAt: fields.noticeEndsAt,
          createdById: session.user.id,
          audiences: targets.value.audiences.length
            ? { create: targets.value.audiences }
            : undefined,
          recipients: targets.value.recipientIds.length
            ? { create: targets.value.recipientIds.map((staffId) => ({ staffId })) }
            : undefined,
        },
        select: { id: true },
      })
      const wrapper = await tx.calendarNotification.create({
        data: {
          venueId,
          noticeId: notice.id,
          kind: fields.kind,
          startsAt: fields.startsAt,
          endsAt: fields.endsAt,
          allDay: fields.allDay,
          location: fields.location,
          visibility: fields.visibility,
          recurrenceRule: fields.recurrenceRule,
        },
        select: { id: true, noticeId: true },
      })
      return wrapper
    })

    return NextResponse.json(created, { status: 201 })
  } catch (e) {
    console.error('calendar notification create failed', e)
    return NextResponse.json({ error: 'SAVE FAILED' }, { status: 500 })
  }
}
