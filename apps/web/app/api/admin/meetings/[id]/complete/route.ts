import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { completeMeeting, meetingVenueId } from '@/lib/meetings.server'

/** Mark a scheduled meeting COMPLETED and stamp the completion. */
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

  const result = await completeMeeting(params.id)
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json(result.value)
}
