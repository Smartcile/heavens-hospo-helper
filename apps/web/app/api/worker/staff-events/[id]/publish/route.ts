import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { workerNoticeAccess } from '@/lib/worker-notice-access.server'
import {
  materialiseStaffEventInvites,
  STAFF_EVENT_SELECT,
  syncStaffEventNotice,
  type StaffEventWithAudiences,
} from '@/lib/staff-events.server'

interface Params {
  params: { id: string }
}

/**
 * POST /api/worker/staff-events/[id]/publish — publish a DRAFT from the phone
 * and send its linked notice. `notices.notices.post` is the gate; the venue is
 * forced to the session venue. An event with no audiences and no invites is
 * refused so a typo can never become a whole-venue invitation.
 */
export async function POST(_req: NextRequest, { params }: Params) {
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
  if (existing.status === 'CANCELLED') return NextResponse.json({ error: 'THIS EVENT IS CANCELLED' }, { status: 409 })

  if (existing.audiences.length === 0) {
    const inviteCount = await prisma.staffEventInvite.count({
      where: { staffEventId: existing.id, deletedAt: null },
    })
    if (inviteCount === 0) {
      return NextResponse.json({ error: 'SET WHO IS INVITED BEFORE PUBLISHING' }, { status: 409 })
    }
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      const updated = await tx.staffEvent.update({
        where: { id: existing.id },
        data: { status: 'PUBLISHED' },
        select: STAFF_EVENT_SELECT,
      })
      const event: StaffEventWithAudiences = {
        ...updated,
        audiences: existing.audiences.map((a) => ({ kind: a.kind, targetId: a.targetId })),
      }
      const invites = await materialiseStaffEventInvites(tx, event)
      await syncStaffEventNotice(tx, event)
      return invites
    })
    return NextResponse.json({ success: true, ...result })
  } catch (e) {
    console.error('worker staff event publish failed', e)
    return NextResponse.json({ error: 'PUBLISH FAILED' }, { status: 500 })
  }
}
