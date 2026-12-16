import { NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { workerNoticeAccess } from '@/lib/worker-notice-access.server'
import { operationalStaffWhere } from '@/lib/staff-profile'

/**
 * GET /api/worker/staff-events/refs — the picker data the worker staff-event
 * editor needs. Mirrors `/api/worker/events/refs`: a venue-scoped copy gated by
 * the same access the staff-events surfaces use, so a floor manager does not
 * need the admin team/venue grants to invite people.
 */
export async function GET() {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.notices.view')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const access = await workerNoticeAccess(session)
  if (!access.canView) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const venueId = session.venueId
  const [departments, sections, positions, staff] = await Promise.all([
    prisma.department.findMany({
      where: { venueId, deletedAt: null },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
    prisma.section.findMany({
      where: { venueId, deletedAt: null },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
    prisma.position.findMany({
      where: { venueId, deletedAt: null },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
    prisma.staff.findMany({
      where: { venueId, deletedAt: null, isActive: true, ...operationalStaffWhere() },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        departmentId: true,
        sections: { select: { sectionId: true } },
        positions: { select: { positionId: true } },
      },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
    }),
  ])

  return NextResponse.json({ departments, sections, positions, staff })
}
