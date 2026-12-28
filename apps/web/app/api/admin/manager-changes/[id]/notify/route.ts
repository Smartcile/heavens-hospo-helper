import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import {
  managerChangeTodayForVenue,
  notifyManagerChange,
  venueHolidayKeys,
} from '@/lib/manager-changes.server'

/**
 * POST /api/admin/manager-changes/[id]/notify
 * Body: { venueId?, recipient: 'DLC' | 'POLICE' | 'BOTH', method?, reference?, note? }
 *
 * Marks the DLC and/or NZ Police notification as sent. The actor is stamped
 * from the session (never the body); re-notifying revives the same row.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.licences.edit')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body) return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })

  const scoped = resolveScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.licences.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const today = await managerChangeTodayForVenue(scoped.venueId)
  const holidays = await venueHolidayKeys(scoped.venueId)
  const result = await notifyManagerChange({
    id: params.id,
    venueId: scoped.venueId,
    recipient: body.recipient,
    // Stamped from the session — never trusted from the body.
    actorId: session.user.id,
    method: body.method,
    reference: body.reference,
    note: body.note,
    today,
    holidays,
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ change: result.change })
}
