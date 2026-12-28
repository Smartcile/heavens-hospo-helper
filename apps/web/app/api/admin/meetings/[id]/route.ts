import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { meetingAccessFor } from '@/lib/meetings-access.server'
import {
  deleteMeeting,
  getMeetingDetail,
  meetingVenueId,
  updateMeeting,
} from '@/lib/meetings.server'

/** A meeting's venue must be the manager's active venue / an accessible ADMIN venue. */
async function scopedMeetingVenue(
  req: NextRequest,
  meetingId: string,
): Promise<{ venueId: string } | { status: number; error: string }> {
  const venueId = await meetingVenueId(meetingId)
  if (!venueId) return { status: 404, error: 'MEETING NOT FOUND' }
  const session = await getServerSession(authOptions)
  if (!session) return { status: 401, error: 'Unauthorized' }
  const scoped = resolveScopedVenueId(session, req, venueId)
  if ('error' in scoped || scoped.venueId !== venueId) {
    return { status: 403, error: 'Forbidden' }
  }
  return { venueId }
}

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.meetings.view')
  if (denied) return denied

  const scoped = await scopedMeetingVenue(req, params.id)
  if ('error' in scoped) return NextResponse.json({ error: scoped.error }, { status: scoped.status })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.meetings.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const access = await meetingAccessFor(session, scoped.venueId)
  const meeting = await getMeetingDetail(params.id, access.can)
  if (!meeting) return NextResponse.json({ error: 'MEETING NOT FOUND' }, { status: 404 })
  return NextResponse.json({ meeting, canManage: access.canManage, canCreateTask: access.canCreateTask })
}

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.meetings.manage')
  if (denied) return denied

  const scoped = await scopedMeetingVenue(req, params.id)
  if ('error' in scoped) return NextResponse.json({ error: scoped.error }, { status: scoped.status })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.meetings.manage'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body) return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })

  const access = await meetingAccessFor(session, scoped.venueId)
  const result = await updateMeeting({ meetingId: params.id, input: body, can: access.can })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json(result.value)
}

export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.meetings.manage')
  if (denied) return denied

  const scoped = await scopedMeetingVenue(req, params.id)
  if ('error' in scoped) return NextResponse.json({ error: scoped.error }, { status: scoped.status })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.meetings.manage'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const deleted = await deleteMeeting(params.id)
  if (!deleted) return NextResponse.json({ error: 'MEETING NOT FOUND' }, { status: 404 })
  return NextResponse.json({ ok: true })
}
