import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { canAccess, guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { parseRecordFilters } from '@/lib/food-safety-records'
import {
  createFoodSafetyRecord,
  foodSafetyTodayForVenue,
  listFoodSafetyRecords,
  loadFoodSafetyRecordOptions,
  raiseRecordFailEscalation,
} from '@/lib/food-safety-records.server'

function actorNameOf(session: { user?: { name?: string | null } } | null): string | null {
  const name = session?.user?.name
  return typeof name === 'string' ? name : null
}

/** Attribution is always the session actor — never trusted from the request body. */
function stripActorFields(body: Record<string, unknown>): Record<string, unknown> {
  const next = { ...body }
  delete next.recordedById
  delete next.recordedByName
  return next
}

/** GET /api/admin/food-safety/records?category=&type=&from=&to=&methodId=&result=&venueId= */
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

  const filters = parseRecordFilters(req.nextUrl.searchParams)
  const [records, options, today, canCreate, canEdit, canDelete] = await Promise.all([
    listFoodSafetyRecords({ venueId: scoped.venueId, filters }),
    loadFoodSafetyRecordOptions(scoped.venueId),
    foodSafetyTodayForVenue(scoped.venueId),
    canAccess(session, req, 'compliance.records.create'),
    canAccess(session, req, 'compliance.records.edit'),
    canAccess(session, req, 'compliance.records.delete'),
  ])

  return NextResponse.json({
    records,
    options,
    today,
    canCreate,
    canEdit,
    canDelete,
  })
}

/** POST /api/admin/food-safety/records — create one record (verdict computed server-side). */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'compliance.records.create')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })
  }

  const scoped = resolveScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'compliance.records.create'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const today = await foodSafetyTodayForVenue(scoped.venueId)
  const result = await createFoodSafetyRecord({
    venueId: scoped.venueId,
    input: stripActorFields(body),
    actorId: session.user.id,
    actorName: actorNameOf(session),
    defaultDate: today,
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })

  if (result.record.result === 'FAIL') {
    try {
      await raiseRecordFailEscalation({
        record: result.record,
        actorId: session.user.id,
        actorName: actorNameOf(session),
      })
    } catch {
      // Best-effort: an alert/notice failure must never fail the record save.
    }
  }
  return NextResponse.json({ record: result.record }, { status: 201 })
}
