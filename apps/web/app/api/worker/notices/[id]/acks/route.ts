import { NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { canViewNoticeResponses } from '@/lib/notice-visibility'
import {
  buildNoticeResponseRows,
  noticeAudienceRows,
  summariseNoticeResponses,
} from '@/lib/notice-responses'
import { operationalStaffWhere } from '@/lib/staff-profile'
import { staffAccessTier } from '@/lib/access-tier.server'

interface Params {
  params: { id: string }
}

// Who has acknowledged a notice, from the worker app. The per-role venue
// setting (`noticeResponseVisibility.noticeAcks`) is the read gate; management
// writes keep their own grants. The venue is always the session venue.
export async function GET(_req: Request, { params }: Params) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.notices.view')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const notice = await prisma.notice.findFirst({
    where: { id: params.id, venueId: session.venueId, deletedAt: null },
    include: {
      acks: { select: { staffId: true, ackedAt: true } },
      audiences: { select: { kind: true, targetId: true } },
      recipients: { select: { staffId: true } },
      venue: { select: { noticeResponseVisibility: true } },
    },
  })
  if (!notice) return NextResponse.json({ error: 'NOT FOUND' }, { status: 404 })

  const canView = canViewNoticeResponses(
    await staffAccessTier(session.staffId, session.venueId),
    'NOTICE_ACKS',
    notice.venue.noticeResponseVisibility,
  )
  if (!canView) {
    return NextResponse.json(
      { error: 'RESPONSE VIEWING IS OFF FOR YOUR ROLE' },
      { status: 403 },
    )
  }

  const staff = await prisma.staff.findMany({
    where: { venueId: session.venueId, deletedAt: null, isActive: true, ...operationalStaffWhere() },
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
