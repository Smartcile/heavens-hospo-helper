import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { parseIcs } from '@/lib/ical'
import {
  SUPPLIER_DELIVERY_ICS_MAX_BYTES,
  SUPPLIER_DELIVERY_ICS_HORIZON_DAYS,
  addDaysToKey,
  icsEventsToDeliveryCandidates,
} from '@/lib/supplier-deliveries'
import {
  deliverySupplierContext,
  deliveryTodayForVenue,
} from '@/lib/supplier-deliveries.server'

/**
 * POST /api/admin/supplier-delivery-exceptions/ics
 * Preview only: `{ venueId?, supplierId, icsText }` → parsed + mapped candidates
 * (nothing is written; commit through the base POST). 100 KB cap, requires
 * `BEGIN:VCALENDAR`, horizon ~90 days, max 200 candidates.
 */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.edit')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })
  }

  const scoped = requireScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const supplierId = typeof body.supplierId === 'string' ? body.supplierId.trim() : ''
  if (!supplierId) return NextResponse.json({ error: 'SUPPLIER IS REQUIRED' }, { status: 400 })
  if (typeof body.icsText !== 'string') {
    return NextResponse.json({ error: 'ICS TEXT IS REQUIRED' }, { status: 400 })
  }
  if (Buffer.byteLength(body.icsText, 'utf8') > SUPPLIER_DELIVERY_ICS_MAX_BYTES) {
    return NextResponse.json({ error: 'ICS FILE IS TOO LARGE (100 KB MAX)' }, { status: 413 })
  }
  if (!/BEGIN:VCALENDAR/i.test(body.icsText)) {
    return NextResponse.json({ error: 'NOT AN ICAL FEED (MISSING BEGIN:VCALENDAR)' }, { status: 400 })
  }

  const context = await deliverySupplierContext({
    venueId: scoped.venueId,
    supplierId,
  })
  if (!context) {
    return NextResponse.json({ error: 'SUPPLIER NOT FOUND IN THIS VENUE' }, { status: 400 })
  }

  const today = await deliveryTodayForVenue(scoped.venueId)
  const from = today
  const to = addDaysToKey(today, SUPPLIER_DELIVERY_ICS_HORIZON_DAYS - 1)
  const events = parseIcs(body.icsText)
  const candidates = icsEventsToDeliveryCandidates(
    events,
    context.supplier,
    context.existingDates,
    from,
    to,
  )
  return NextResponse.json({ from, to, candidates })
}
