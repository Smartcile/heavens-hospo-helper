import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { canAccess, guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { loadFoodSafetyRecordOptions } from '@/lib/food-safety-records.server'
import {
  createFoodSafetyMethod,
  listFoodSafetyMethods,
  venueTodayKey,
} from '@/lib/food-safety-methods.server'

/** GET /api/admin/food-safety/methods?venueId= — live methods with proof status. */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'compliance.records.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'compliance.records.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const [today, options, canEdit] = await Promise.all([
    venueTodayKey(scoped.venueId),
    loadFoodSafetyRecordOptions(scoped.venueId),
    canAccess(session, req, 'compliance.records.edit'),
  ])
  const methods = await listFoodSafetyMethods({ venueId: scoped.venueId, today })
  return NextResponse.json({ methods, options, today, canEdit })
}

/** POST /api/admin/food-safety/methods — create a proven method. */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'compliance.records.edit')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })
  }

  const scoped = resolveScopedVenueId(session, req, typeof body.venueId === 'string' ? body.venueId : null)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'compliance.records.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const today = await venueTodayKey(scoped.venueId)
  const result = await createFoodSafetyMethod({ venueId: scoped.venueId, input: body, today })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ method: result.method }, { status: 201 })
}
