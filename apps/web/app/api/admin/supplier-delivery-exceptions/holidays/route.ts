import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { parseDeliveryDateRange } from '@/lib/supplier-deliveries'
import {
  defaultDeliveryRange,
  deliveryTodayForVenue,
  listSupplierDeliveryHolidays,
} from '@/lib/supplier-deliveries.server'

/**
 * GET /api/admin/supplier-delivery-exceptions/holidays?venueId=&from=&to=
 * National + venue `PublicHoliday` rows in the range (default next 12 months),
 * gated on inventory view — never the payroll-gated `/api/admin/public-holidays`.
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const today = await deliveryTodayForVenue(scoped.venueId)
  const defaults = defaultDeliveryRange(today, 364)
  const range = parseDeliveryDateRange(
    req.nextUrl.searchParams.get('from'),
    req.nextUrl.searchParams.get('to'),
    defaults.from,
    defaults.to,
  )
  if (!range.ok) return NextResponse.json({ error: range.error }, { status: 400 })

  const holidays = await listSupplierDeliveryHolidays({
    venueId: scoped.venueId,
    from: range.value.from,
    to: range.value.to,
  })
  return NextResponse.json({ from: range.value.from, to: range.value.to, holidays })
}
