import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import {
  softDeleteFoodSafetyMethod,
  updateFoodSafetyMethod,
  venueTodayKey,
} from '@/lib/food-safety-methods.server'

function requestedVenue(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null
  const value = (body as Record<string, unknown>).venueId
  return typeof value === 'string' ? value : null
}

/** PUT /api/admin/food-safety/methods/[id] — edit a method (dish re-checked against the venue). */
export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'compliance.records.edit')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })
  }

  const scoped = resolveScopedVenueId(session, req, requestedVenue(body))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'compliance.records.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const today = await venueTodayKey(scoped.venueId)
  const result = await updateFoodSafetyMethod({
    id: params.id,
    venueId: scoped.venueId,
    input: body,
    today,
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ method: result.method })
}

/** DELETE /api/admin/food-safety/methods/[id] — soft delete. */
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'compliance.records.edit')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'compliance.records.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const result = await softDeleteFoodSafetyMethod({ id: params.id, venueId: scoped.venueId })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ ok: true })
}
