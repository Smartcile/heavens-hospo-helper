import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { getTodayDate } from '@/lib/utils'
import { meetingAccessFor } from '@/lib/meetings-access.server'
import { filterMeetingMetrics, meetingMetricsPeriodError } from '@/lib/meeting-metrics'
import {
  captureMeetingMetrics,
  defaultMeetingMetricsPeriod,
} from '@/lib/meeting-metrics.server'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/**
 * Read (never write) a permission-filtered metrics snapshot for the editor's
 * PREVIEW. The same readers run on save/refresh; this route exists so a manager
 * can see the figures before booking the meeting.
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.meetings.view')
  if (denied) return denied

  const { searchParams } = new URL(req.url)
  const scoped = resolveScopedVenueId(session, req, searchParams.get('venueId'))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.meetings.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const venue = await prisma.venue.findUnique({
    where: { id: scoped.venueId },
    select: { timezone: true },
  })
  const fallback = defaultMeetingMetricsPeriod(getTodayDate(venue?.timezone))
  const fromKey = DATE_RE.test(searchParams.get('from') ?? '')
    ? (searchParams.get('from') as string)
    : fallback.from.toISOString().slice(0, 10)
  const toKey = DATE_RE.test(searchParams.get('to') ?? '')
    ? (searchParams.get('to') as string)
    : fallback.to.toISOString().slice(0, 10)
  if (fromKey > toKey) {
    return NextResponse.json({ error: 'THE START DATE IS AFTER THE END DATE' }, { status: 400 })
  }
  const tooLong = meetingMetricsPeriodError({ from: fromKey, to: toKey })
  if (tooLong) return NextResponse.json({ error: tooLong }, { status: 422 })

  const access = await meetingAccessFor(session, scoped.venueId)
  const snapshot = await captureMeetingMetrics({
    venueId: scoped.venueId,
    from: new Date(`${fromKey}T00:00:00Z`),
    to: new Date(`${toKey}T00:00:00Z`),
    can: access.can,
  })
  return NextResponse.json({
    venueId: scoped.venueId,
    preview: filterMeetingMetrics(snapshot, access.can),
    canManage: access.canManage,
  })
}
