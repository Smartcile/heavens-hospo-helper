import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { importIvvyBookingToEvent } from '@/lib/ivvy.server'

// Explicit IMPORT TO BEO PLANNER. Idempotent per (venueId, ivvyBookingId):
// re-importing updates the same event and replaces its attached PDF. Never
// creates BeoBlocks and never runs as a side effect of a sync.
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'events.events.edit')
  if (denied) return denied

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const scoped = resolveScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : undefined,
  )
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'events.events.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const bookingId = Number(body.bookingId)
  if (!Number.isInteger(bookingId) || bookingId <= 0) {
    return NextResponse.json({ error: 'A BOOKING ID IS REQUIRED' }, { status: 400 })
  }

  const imported = await importIvvyBookingToEvent({ venueId: scoped.venueId, bookingId })
  if (!imported.ok) {
    return NextResponse.json({ error: imported.error }, { status: imported.status })
  }
  return NextResponse.json({ ok: true, ...imported.result, venueId: scoped.venueId })
}
