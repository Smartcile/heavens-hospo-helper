import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import {
  buildNoticeResponseRows,
  noticeAudienceRows,
  summariseNoticeResponses,
} from '@/lib/notice-responses'
import { operationalStaffWhere } from '@/lib/staff-profile'
import { sessionCanAccessVenue } from '@/lib/venue-scope'

interface Params {
  params: { id: string }
}

// Who has / hasn't acknowledged a notice. Uses the SAME applicability resolver
// as the notices list (`noticeAppliesTo`, audiences included), so a
// SECTION/POSITION-targeted notice's `READ n/m` matches this modal.
export async function GET(_req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, _req, 'notices.notices.view')
  if (denied) return denied

  const notice = await prisma.notice.findUnique({
    where: { id: params.id },
    include: {
      acks: { select: { staffId: true, ackedAt: true } },
      audiences: { select: { kind: true, targetId: true } },
      recipients: { select: { staffId: true } },
    },
  })
  if (!notice || notice.deletedAt) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!sessionCanAccessVenue(session, notice.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, notice.venueId, 'notices.notices.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const staff = await prisma.staff.findMany({
    where: { deletedAt: null, isActive: true, venueId: notice.venueId, ...operationalStaffWhere() },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      departmentId: true,
      sections: { select: { sectionId: true } },
      positions: { select: { positionId: true } },
    },
    orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
  })

  const rows = buildNoticeResponseRows(
    {
      departmentId: notice.departmentId,
      audiences: noticeAudienceRows(notice.audiences),
      recipientIds: notice.recipients.map((r) => r.staffId),
    },
    staff.map((s) => ({
      id: s.id,
      firstName: s.firstName,
      lastName: s.lastName,
      departmentId: s.departmentId,
      sectionIds: new Set(s.sections.map((x) => x.sectionId)),
      positionIds: new Set(s.positions.map((x) => x.positionId)),
    })),
    notice.acks,
  )

  return NextResponse.json({
    title: notice.title,
    requiresAck: notice.requiresAck,
    ...summariseNoticeResponses(rows),
    staff: rows,
  })
}
