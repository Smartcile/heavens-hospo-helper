import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { meetingAccessFor } from '@/lib/meetings-access.server'
import { meetingVenueId, refreshMeetingMetrics } from '@/lib/meetings.server'

/**
 * Re-snapshot one METRICS block. Only the groups the caller can access are
 * replaced; every other stored group keeps its original capture.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.meetings.manage')
  if (denied) return denied

  const venueId = await meetingVenueId(params.id)
  if (!venueId) return NextResponse.json({ error: 'MEETING NOT FOUND' }, { status: 404 })
  const scoped = resolveScopedVenueId(session, req, venueId)
  if ('error' in scoped || scoped.venueId !== venueId) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.meetings.manage'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  const blockId = typeof body?.blockId === 'string' ? body.blockId.trim() : ''
  if (!blockId) return NextResponse.json({ error: 'A BLOCK ID IS REQUIRED' }, { status: 400 })

  const access = await meetingAccessFor(session, venueId)
  const result = await refreshMeetingMetrics({
    meetingId: params.id,
    blockId,
    can: access.can,
    from: typeof body?.from === 'string' ? body.from : null,
    to: typeof body?.to === 'string' ? body.to : null,
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json(result.value)
}
