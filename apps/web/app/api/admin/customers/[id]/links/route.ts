import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import {
  customerAccessibleVenueIds,
  normaliseLinkKind,
  unlinkCustomerRecord,
} from '@/lib/customers.server'

type Params = { params: { id: string } }

/**
 * PATCH /api/admin/customers/[id]/links — { kind, recordId } UNLINK
 *
 * Nulls one record's customerId so it leaves this customer (a booking returns
 * to UNLINKED BOOKINGS). This is the household split path alongside editing
 * the phone; it never deletes the record.
 */
export async function PATCH(req: NextRequest, { params }: Params) {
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
  const kind = normaliseLinkKind(body.kind)
  if (!kind) return NextResponse.json({ error: 'INVALID LINK KIND' }, { status: 422 })
  const recordId = typeof body.recordId === 'string' ? body.recordId.trim() : ''
  if (!recordId) return NextResponse.json({ error: 'RECORD ID IS REQUIRED' }, { status: 422 })

  const result = await unlinkCustomerRecord({
    customerId: params.id,
    recordId,
    kind,
    accessibleVenueIds: venueIds,
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ ok: true })
}
