import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { canAccess, guardAccess, staffHasPermission } from '@/lib/permissions'
import {
  customerAccessibleVenueIds,
  getCustomerDetail,
  hideCustomer,
  updateCustomerContact,
} from '@/lib/customers.server'

type Params = { params: { id: string } }

/** GET /api/admin/customers/[id] — customer + unified timeline (cap 100 per kind). */
export async function GET(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'customers.customers.view')
  if (denied) return denied

  const accessibleVenueIds = customerAccessibleVenueIds(session, req)
  const venueIds: string[] = []
  for (const id of accessibleVenueIds) {
    if (await staffHasPermission(session.user.id, id, 'customers.customers.view')) {
      venueIds.push(id)
    }
  }
  if (venueIds.length === 0) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const detail = await getCustomerDetail(params.id, venueIds)
  if (!detail) return NextResponse.json({ error: 'CUSTOMER NOT FOUND' }, { status: 404 })
  if (
    !(await staffHasPermission(
      session.user.id,
      detail.customer.venueId,
      'customers.customers.view',
    ))
  ) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const [canEditAny, canViewCustomers, canViewGiftCards, canRequestReview] = await Promise.all([
    canAccess(session, req, 'customers.customers.edit'),
    canAccess(session, req, 'customers.customers.view'),
    canAccess(session, req, 'performance.giftcards.view'),
    canAccess(session, req, 'feedback.requests.manage'),
  ])
  const canEdit =
    canEditAny &&
    (await staffHasPermission(session.user.id, detail.customer.venueId, 'customers.customers.edit'))
  // Celebration cards need customer view + gift-card/profile view at this
  // venue; do NOT gate the entry on customers.customers.edit.
  const canCelebrate = canViewCustomers && canViewGiftCards
  return NextResponse.json({ ...detail, canEdit, canCelebrate, canRequestReview })
}

/** PUT /api/admin/customers/[id] — edit contact/notes and re-derive keys. */
export async function PUT(req: NextRequest, { params }: Params) {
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
  const result = await updateCustomerContact(params.id, venueIds, {
    name: body.name,
    email: body.email,
    phone: body.phone,
    notes: body.notes,
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ customer: result.customer })
}

/** DELETE /api/admin/customers/[id] — hide (soft delete) and clear emailKey. */
export async function DELETE(req: NextRequest, { params }: Params) {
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

  const result = await hideCustomer(params.id, venueIds)
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ ok: true })
}
