import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { customerAccessibleVenueIds, linkBookingsToCustomer } from '@/lib/customers.server'
import { LINK_BOOKINGS_LIMIT } from '@/lib/customers'

/**
 * POST /api/admin/customers/link-bookings — { bookingIds, customerId?, createNew? }
 *
 * - With customerId: link the unlinked bookings to that existing customer.
 * - Without customerId: resolve (match or create) each booking's customer.
 * - With createNew: force one fresh customer per contact group (household
 *   split / deliberate new record).
 * Cap 200 bookings; already-linked, holds and out-of-scope rows are skipped.
 */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'customers.customers.edit')
  if (denied) return denied

  const accessibleVenueIds = customerAccessibleVenueIds(session, req)
  const venueIds: string[] = []
  for (const id of accessibleVenueIds) {
    if (await staffHasPermission(session.user.id, id, 'customers.customers.edit')) {
      venueIds.push(id)
    }
  }
  if (venueIds.length === 0) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  if (!Array.isArray(body.bookingIds)) {
    return NextResponse.json({ error: 'BOOKING IDS ARE REQUIRED' }, { status: 422 })
  }
  const bookingIds = body.bookingIds
    .filter((id): id is string => typeof id === 'string' && id.trim() !== '')
    .map((id) => id.trim())
  const uniqueIds = Array.from(new Set(bookingIds))
  if (uniqueIds.length === 0) {
    return NextResponse.json({ error: 'BOOKING IDS ARE REQUIRED' }, { status: 422 })
  }
  if (uniqueIds.length > LINK_BOOKINGS_LIMIT) {
    return NextResponse.json({ error: `TOO MANY BOOKINGS (MAX ${LINK_BOOKINGS_LIMIT})` }, { status: 422 })
  }

  const customerId = typeof body.customerId === 'string' && body.customerId.trim() ? body.customerId.trim() : null
  const result = await linkBookingsToCustomer({
    bookingIds: uniqueIds,
    customerId,
    createNew: body.createNew === true,
    accessibleVenueIds: venueIds,
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ ok: true, ...result.value })
}
