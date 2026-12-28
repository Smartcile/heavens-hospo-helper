import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { makeTaskFromMeetingAction, meetingActionVenueId } from '@/lib/meeting-actions.server'

/**
 * MAKE TASK. Needs BOTH the meetings-manage grant and the task-create grant —
 * this route writes a real one-off Task.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const deniedManage = await guardAccess(session, req, 'team.meetings.manage')
  if (deniedManage) return deniedManage
  const deniedTasks = await guardAccess(session, req, 'execution.tasks.create')
  if (deniedTasks) return deniedTasks

  const venueId = await meetingActionVenueId(params.id)
  if (!venueId) return NextResponse.json({ error: 'ACTION NOT FOUND' }, { status: 404 })
  const scoped = resolveScopedVenueId(session, req, venueId)
  if ('error' in scoped || scoped.venueId !== venueId) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (
    !(await staffHasPermission(session.user.id, venueId, 'team.meetings.manage')) ||
    !(await staffHasPermission(session.user.id, venueId, 'execution.tasks.create'))
  ) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const result = await makeTaskFromMeetingAction(params.id)
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json(result.value, { status: 201 })
}
