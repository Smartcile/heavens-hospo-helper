import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId, resolveScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { meetingAccessFor } from '@/lib/meetings-access.server'
import {
  createMeeting,
  listMeetings,
  meetingStaffOptions,
} from '@/lib/meetings.server'
import { listMeetingTemplates } from '@/lib/meeting-templates.server'

// The Team → MEETINGS list + create. A MANAGER is venue-locked to the active
// venue; an ADMIN picks an accessible venue. Both halves share team.meetings.*.
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.meetings.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(
    session,
    req,
    req.nextUrl.searchParams.get('venueId'),
  )
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.meetings.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const access = await meetingAccessFor(session, scoped.venueId)
  const [meetings, templates, staff] = await Promise.all([
    listMeetings(scoped.venueId),
    listMeetingTemplates(scoped.venueId),
    meetingStaffOptions(scoped.venueId),
  ])
  return NextResponse.json({
    venueId: scoped.venueId,
    meetings,
    templates,
    staff,
    canManage: access.canManage,
    canCreateTask: access.canCreateTask,
  })
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.meetings.manage')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body) return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })

  const scoped = requireScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.meetings.manage'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const access = await meetingAccessFor(session, scoped.venueId)
  const result = await createMeeting({
    venueId: scoped.venueId,
    createdById: session.user.id,
    input: body,
    can: access.can,
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json(result.value, { status: 201 })
}
