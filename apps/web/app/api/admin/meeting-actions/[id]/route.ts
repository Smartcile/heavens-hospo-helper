import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import {
  deleteMeetingAction,
  meetingActionVenueId,
  updateMeetingAction,
} from '@/lib/meeting-actions.server'

async function scopedActionVenue(
  req: NextRequest,
  actionId: string,
): Promise<{ venueId: string } | { status: number; error: string }> {
  const venueId = await meetingActionVenueId(actionId)
  if (!venueId) return { status: 404, error: 'ACTION NOT FOUND' }
  const session = await getServerSession(authOptions)
  if (!session) return { status: 401, error: 'Unauthorized' }
  const scoped = resolveScopedVenueId(session, req, venueId)
  if ('error' in scoped || scoped.venueId !== venueId) {
    return { status: 403, error: 'Forbidden' }
  }
  return { venueId }
}

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.meetings.manage')
  if (denied) return denied

  const scoped = await scopedActionVenue(req, params.id)
  if ('error' in scoped) return NextResponse.json({ error: scoped.error }, { status: scoped.status })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.meetings.manage'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body) return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })

  const result = await updateMeetingAction(params.id, body)
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json(result.value)
}

export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.meetings.manage')
  if (denied) return denied

  const scoped = await scopedActionVenue(req, params.id)
  if ('error' in scoped) return NextResponse.json({ error: scoped.error }, { status: scoped.status })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.meetings.manage'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const deleted = await deleteMeetingAction(params.id)
  if (!deleted) return NextResponse.json({ error: 'ACTION NOT FOUND' }, { status: 404 })
  return NextResponse.json({ ok: true })
}
