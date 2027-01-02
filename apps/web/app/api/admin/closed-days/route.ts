import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { isValidDateKey, parseClosurePayload } from '@/lib/closed-days'
import { loadVenueClosedDays, saveVenueClosure } from '@/lib/closed-days.server'
import { canReadClosedDays, canWriteClosedDays } from '@/lib/closed-days-access.server'
import { resolveScopedVenueId, requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'

/** GET /api/admin/closed-days?venueId=&from=&to= — venue closures in a range. */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const params = new URL(req.url).searchParams
  const scoped = resolveScopedVenueId(session, req, params.get('venueId'))
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await canReadClosedDays(session.user.id, scoped.venueId))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const from = params.get('from')?.trim() ?? ''
  const to = params.get('to')?.trim() ?? ''
  if (!isValidDateKey(from) || !isValidDateKey(to)) {
    return NextResponse.json({ error: 'from and to are required (YYYY-MM-DD)' }, { status: 400 })
  }
  if (from > to) {
    return NextResponse.json({ error: 'from must be on or before to' }, { status: 400 })
  }

  const closedDays = await loadVenueClosedDays(scoped.venueId, from, to)
  return NextResponse.json({ closedDays })
}

/** PUT /api/admin/closed-days — create/edit a closure (`{ venueId?, date, label?, areas }`). */
export async function PUT(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }
  const requestedVenueId =
    body && typeof body === 'object' && typeof (body as { venueId?: unknown }).venueId === 'string'
      ? (body as { venueId: string }).venueId
      : null
  const scoped = requireScopedVenueId(session, req, requestedVenueId)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await canWriteClosedDays(session.user.id, scoped.venueId))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const parsed = parseClosurePayload(body)
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })

  const closedDay = await saveVenueClosure({
    venueId: scoped.venueId,
    date: parsed.value.date,
    label: parsed.value.label,
    areas: parsed.value.areas,
    closed: true,
    actorId: session.user.id,
  })
  return NextResponse.json({ closedDay })
}
