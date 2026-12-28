import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { customerAccessibleVenueIds, restoreCustomer } from '@/lib/customers.server'

type Params = { params: { id: string } }

/** POST /api/admin/customers/[id]/restore — un-hide and re-derive match keys. */
export async function POST(req: NextRequest, { params }: Params) {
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

  const result = await restoreCustomer(params.id, venueIds)
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ customer: result.customer })
}
