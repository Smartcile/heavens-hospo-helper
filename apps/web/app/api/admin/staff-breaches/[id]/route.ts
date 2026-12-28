import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { prisma } from '@hospo-ops/db'
import { getTodayDate } from '@/lib/utils'
import { formatDateKey } from '@/lib/scheduling'
import type { StaffBreachAction } from '@/lib/staff-breach'
import {
  softDeleteStaffBreach,
  transitionStaffBreach,
  updateStaffBreach,
} from '@/lib/staff-breach.server'

function actionOf(value: unknown): StaffBreachAction | null {
  const raw = typeof value === 'string' ? value.trim().toUpperCase() : ''
  if (raw === 'RESOLVE' || raw === 'REOPEN') return raw
  return null
}

/**
 * PATCH /api/admin/staff-breaches/[id]
 *   { action: 'RESOLVE', note } | { action: 'REOPEN' }  → lifecycle (.resolve)
 *   { kind, severity, occurredOn, summary, detail, linkedGuideId } → edit (.create)
 *
 * ACKNOWLEDGE is deliberately not an admin action: the acknowledgement belongs
 * to the subject on their own phone (`/api/worker/breaches/[id]`).
 */
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body) return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })

  const action = actionOf(body.action)
  const denied = await guardAccess(
    session,
    req,
    action ? 'team.staffbreaches.resolve' : 'team.staffbreaches.create',
  )
  if (denied) return denied

  const scoped = resolveScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  if (action) {
    const result = await transitionStaffBreach({
      id: params.id,
      venueId: scoped.venueId,
      action,
      byId: session.user.id,
      note: typeof body.note === 'string' ? body.note : null,
    })
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
    return NextResponse.json({ breach: result.breach })
  }

  const venue = await prisma.venue.findUnique({
    where: { id: scoped.venueId },
    select: { timezone: true },
  })
  const result = await updateStaffBreach({
    id: params.id,
    venueId: scoped.venueId,
    input: body,
    today: formatDateKey(getTodayDate(venue?.timezone)),
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ breach: result.breach })
}

/** DELETE /api/admin/staff-breaches/[id] — soft delete (audit row kept). */
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.staffbreaches.resolve')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.staffbreaches.resolve'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const result = await softDeleteStaffBreach({ id: params.id, venueId: scoped.venueId })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ ok: true })
}
