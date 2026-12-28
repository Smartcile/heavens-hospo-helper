import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { customerAccessibleVenueIds } from '@/lib/customers.server'
import { mergeCustomers } from '@/lib/customer-merge.server'

/**
 * POST /api/admin/customers/merge — { winnerId, loserId }
 *
 * Manager-triggered, same-venue only. Re-points bookings/orders/events/
 * memberships in one transaction, fills blank winner fields, hides the loser
 * (clearing its unique email key) and writes a CustomerMergeEvent audit row.
 */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'customers.customers.edit')
  if (denied) return denied

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const winnerId = typeof body.winnerId === 'string' ? body.winnerId.trim() : ''
  const loserId = typeof body.loserId === 'string' ? body.loserId.trim() : ''
  if (!winnerId || !loserId) {
    return NextResponse.json({ error: 'WINNER AND LOSER ARE REQUIRED' }, { status: 422 })
  }
  if (winnerId === loserId) {
    return NextResponse.json({ error: 'CANNOT MERGE A CUSTOMER INTO ITSELF' }, { status: 422 })
  }

  const accessibleVenueIds = customerAccessibleVenueIds(session, req)
  const venueIds: string[] = []
  for (const id of accessibleVenueIds) {
    if (await staffHasPermission(session.user.id, id, 'customers.customers.edit')) {
      venueIds.push(id)
    }
  }
  if (venueIds.length === 0) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const customers = await prisma.customer.findMany({
    where: { id: { in: [winnerId, loserId] } },
    select: {
      id: true,
      venueId: true,
      name: true,
      email: true,
      phone: true,
      emailKey: true,
      phoneKey: true,
      notes: true,
      deletedAt: true,
    },
  })
  const winner = customers.find((c) => c.id === winnerId)
  const loser = customers.find((c) => c.id === loserId)
  if (!winner || !loser) {
    return NextResponse.json({ error: 'CUSTOMER NOT FOUND' }, { status: 404 })
  }
  if (winner.venueId !== loser.venueId) {
    return NextResponse.json({ error: 'CUSTOMERS ARE AT DIFFERENT VENUES' }, { status: 403 })
  }
  if (
    !venueIds.includes(winner.venueId) ||
    !(await staffHasPermission(session.user.id, winner.venueId, 'customers.customers.edit'))
  ) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (winner.deletedAt || loser.deletedAt) {
    return NextResponse.json({ error: 'CUSTOMER IS HIDDEN' }, { status: 409 })
  }

  const result = await mergeCustomers({
    venueId: winner.venueId,
    winner,
    loser,
    actor: { id: session.user.id, name: session.user.name ?? null },
  })

  return NextResponse.json({
    ok: true,
    winnerId: winner.id,
    loserId: loser.id,
    moved: result.moved,
    eventId: result.eventId,
  })
}
