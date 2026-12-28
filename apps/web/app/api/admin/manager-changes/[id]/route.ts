import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { canAccess, guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import {
  getManagerChange,
  managerChangeTodayForVenue,
  softDeleteManagerChange,
  updateManagerChange,
  venueHolidayKeys,
} from '@/lib/manager-changes.server'

function requestedVenue(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null
  const value = (body as Record<string, unknown>).venueId
  return typeof value === 'string' ? value : null
}

/**
 * GET /api/admin/manager-changes/[id]?venueId= — one change at the scoped
 * venue. `dateOfBirth` / `residentialAddress` are returned ONLY when the caller
 * holds `team.licences.edit` (the edit modal); a view-only manager gets the
 * list-safe shape with those keys omitted.
 */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.licences.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.licences.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const [today, includeSensitive] = await Promise.all([
    managerChangeTodayForVenue(scoped.venueId),
    canAccess(session, req, 'team.licences.edit'),
  ])
  const holidays = await venueHolidayKeys(scoped.venueId)
  const result = await getManagerChange({
    id: params.id,
    venueId: scoped.venueId,
    today,
    holidays,
    includeSensitive,
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ change: result.change })
}

/** PUT /api/admin/manager-changes/[id] — edit a change recorded at this venue. */
export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.licences.edit')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body) return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })

  const scoped = resolveScopedVenueId(session, req, requestedVenue(body))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.licences.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const today = await managerChangeTodayForVenue(scoped.venueId)
  const holidays = await venueHolidayKeys(scoped.venueId)
  const result = await updateManagerChange({
    id: params.id,
    venueId: scoped.venueId,
    actorId: session.user.id,
    input: body,
    today,
    holidays,
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ change: result.change })
}

/** DELETE /api/admin/manager-changes/[id] — soft delete the change + notifications. */
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.licences.edit')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.licences.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const result = await softDeleteManagerChange({ id: params.id, venueId: scoped.venueId })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ ok: true })
}
