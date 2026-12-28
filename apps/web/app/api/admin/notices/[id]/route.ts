import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { cleanNoticeAudiences } from '@/lib/notice-audience'

interface Params {
  params: { id: string }
}

export async function PUT(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'notices.notices.post')
  if (denied) return denied

  const existing = await prisma.notice.findUnique({
    where: { id: params.id },
    include: { calendarNotification: { select: { id: true } } },
  })
  if (!existing || existing.deletedAt) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const scoped = requireScopedVenueId(session, req)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'notices.notices.post'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (existing.venueId !== scoped.venueId) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  // A calendar notification is edited as a whole (Notice + date/visibility) in
  // the calendar. A generic notice PUT would silently leave the wrapper stale.
  if (existing.calendarNotification) {
    return NextResponse.json({ error: 'MANAGE IN CALENDAR' }, { status: 409 })
  }

  const body = await req.json()
  const updates: Record<string, unknown> = {}
  if (body.title !== undefined) updates.title = String(body.title).trim()
  if (body.body !== undefined) updates.body = String(body.body).trim()
  if (body.priority !== undefined) updates.priority = body.priority
  if (body.pinned !== undefined) updates.pinned = !!body.pinned
  if (body.requiresAck !== undefined) updates.requiresAck = !!body.requiresAck
  if (body.departmentId !== undefined) updates.departmentId = body.departmentId || null
  if (body.audiences !== undefined) {
    updates.audiences = { deleteMany: {}, create: cleanNoticeAudiences(body.audiences) }
  }
  if (body.isActive !== undefined) updates.isActive = !!body.isActive
  if (body.startsAt !== undefined) updates.startsAt = body.startsAt ? new Date(body.startsAt) : null
  if (body.endsAt !== undefined) updates.endsAt = body.endsAt ? new Date(body.endsAt) : null

  const notice = await prisma.notice.update({ where: { id: params.id }, data: updates })
  return NextResponse.json(notice)
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, _req, 'notices.notices.delete')
  if (denied) return denied

  const existing = await prisma.notice.findUnique({
    where: { id: params.id },
    include: { calendarNotification: { select: { id: true, deletedAt: true } } },
  })
  if (!existing || existing.deletedAt) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const scoped = requireScopedVenueId(session, _req)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'notices.notices.delete'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (existing.venueId !== scoped.venueId) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const now = new Date()
  await prisma.$transaction([
    prisma.notice.update({
      where: { id: params.id },
      data: { deletedAt: now, isActive: false },
    }),
    ...(existing.calendarNotification && !existing.calendarNotification.deletedAt
      ? [
          prisma.calendarNotification.update({
            where: { id: existing.calendarNotification.id },
            data: { deletedAt: now },
          }),
        ]
      : []),
  ])
  return NextResponse.json({ success: true })
}
