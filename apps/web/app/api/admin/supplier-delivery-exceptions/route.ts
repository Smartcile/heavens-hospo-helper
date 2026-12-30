import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId, resolveScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { parseDeliveryDateRange } from '@/lib/supplier-deliveries'
import {
  createSupplierDeliveryExceptions,
  defaultDeliveryRange,
  deliveryTodayForVenue,
  listSupplierDeliveryContext,
  listSupplierDeliveryHolidays,
} from '@/lib/supplier-deliveries.server'

/**
 * GET /api/admin/supplier-delivery-exceptions?venueId=&from=&to=&supplierId=
 * Supplier delivery overlay for a day range (default next 90 days):
 * suppliers, live exceptions, the resolved day map and NZ public holidays.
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
  const defaults = defaultDeliveryRange(today, 89)
  const range = parseDeliveryDateRange(
    req.nextUrl.searchParams.get('from'),
    req.nextUrl.searchParams.get('to'),
    defaults.from,
    defaults.to,
  )
  if (!range.ok) return NextResponse.json({ error: range.error }, { status: 400 })

  const supplierId = (req.nextUrl.searchParams.get('supplierId') ?? '').trim() || undefined
  const [context, holidays, canEdit] = await Promise.all([
    listSupplierDeliveryContext({
      venueId: scoped.venueId,
      from: range.value.from,
      to: range.value.to,
      supplierId,
    }),
    listSupplierDeliveryHolidays({
      venueId: scoped.venueId,
      from: range.value.from,
      to: range.value.to,
    }),
    staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.edit'),
  ])

  return NextResponse.json({
    canEdit,
    from: range.value.from,
    to: range.value.to,
    suppliers: context.suppliers,
    exceptions: context.exceptions,
    deliveriesByDay: context.deliveriesByDay,
    holidays,
  })
}

/**
 * POST /api/admin/supplier-delivery-exceptions
 * `{ venueId?, supplierId, dates: string[], kind, timeFrom?, timeTo?,
 *    replacementDate?, note?, source? }` — creates one row per date atomically
 * (reviving soft-deleted rows in place). Live conflicts return 409.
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

  const result = await createSupplierDeliveryExceptions({
    venueId: scoped.venueId,
    raw: body,
  })
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, ...(result.conflicts ? { conflicts: result.conflicts } : {}) },
      { status: result.status },
    )
  }
  return NextResponse.json({ exceptions: result.exceptions }, { status: 201 })
}
