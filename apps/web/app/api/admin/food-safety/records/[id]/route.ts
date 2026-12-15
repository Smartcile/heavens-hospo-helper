import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import {
  getFoodSafetyRecord,
  softDeleteFoodSafetyRecord,
  updateFoodSafetyRecord,
} from '@/lib/food-safety-records.server'

async function bestEffortFailAlert(args: {
  venueId: string
  recordId: string
  title: string | null
  summary: string | null
  temperatureC: number | null
}): Promise<void> {
  try {
    const message = `${args.title ?? 'FOOD SAFETY RECORD'} - ${args.summary ?? ''}`.trim().slice(0, 500)
    await prisma.hsAlert.create({
      data: {
        venueId: args.venueId,
        recordId: args.recordId,
        severity: 'WARNING',
        kind: 'RECORD_FAIL',
        message: message || 'FOOD SAFETY RECORD FAILED',
        value: args.temperatureC ?? null,
      },
    })
  } catch {
    // Best-effort — never fails the record save.
  }
}

function requestedVenue(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null
  const value = (body as Record<string, unknown>).venueId
  return typeof value === 'string' ? value : null
}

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

/** GET /api/admin/food-safety/records/[id]?venueId= */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'compliance.records.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const result = await getFoodSafetyRecord({ id: params.id, venueId: scoped.venueId })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ record: result.record })
}

/** PUT /api/admin/food-safety/records/[id] — edit; a FAIL transition raises an alert. */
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

  const result = await updateFoodSafetyRecord({
    id: params.id,
    venueId: scoped.venueId,
    input: stripActorFields(body),
    actorId: session.user.id,
    actorName: actorNameOf(session),
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })

  if (result.record.result === 'FAIL' && result.previousResult !== 'FAIL') {
    await bestEffortFailAlert({
      venueId: scoped.venueId,
      recordId: result.record.id,
      title: result.record.title,
      summary: result.record.summary,
      temperatureC: result.record.temperatureC,
    })
  }
  return NextResponse.json({ record: result.record })
}

/** DELETE /api/admin/food-safety/records/[id] — soft delete. */
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'compliance.records.delete')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const result = await softDeleteFoodSafetyRecord({ id: params.id, venueId: scoped.venueId })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ ok: true })
}
