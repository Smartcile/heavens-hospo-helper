import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { dismissDeliveryCapture } from '@/lib/delivery-captures.server'

interface Params {
  params: { id: string }
}

/**
 * PATCH /api/admin/delivery-captures/[id]
 *
 * `{ action: 'DISMISS', reason, venueId? }` archives a PENDING capture with a
 * mandatory reason. COMPLETE is not an action here — completing a capture means
 * saving the real Delivery (`POST /api/admin/deliveries` with `fromCaptureId`),
 * so the receipt and the evidence can never drift apart. A double review is a
 * 409.
 */
export async function PATCH(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'compliance.deliveries.edit')
  if (denied) return denied

  const body = await req.json().catch(() => null) as { action?: string; reason?: unknown; venueId?: string | null } | null
  if (!body || body.action !== 'DISMISS') {
    return NextResponse.json({ error: 'UNKNOWN ACTION' }, { status: 400 })
  }

  const scoped = resolveScopedVenueId(session, req, body.venueId ?? null)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'compliance.deliveries.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const result = await dismissDeliveryCapture({
    id: params.id,
    venueId: scoped.venueId,
    reviewerId: session.user.id,
    reason: body.reason,
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })

  return NextResponse.json({ success: true, status: 'DISMISSED' })
}
