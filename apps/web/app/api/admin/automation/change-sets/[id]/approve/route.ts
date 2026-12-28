import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolvePurchasingVenue } from '@/lib/purchasing-api'
import { approveChangeSet } from '@/lib/automation/approval.server'

type RouteContext = { params: { id: string } }

interface ApproveBody {
  venueId?: string
  approve?: unknown
  reject?: unknown
  note?: unknown
}

function idList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [
    ...new Set(
      value
        .filter((entry): entry is string => typeof entry === 'string')
        .map((entry) => entry.trim())
        .filter(Boolean),
    ),
  ]
}

/**
 * Approve/reject a change set (#231 Phase D1).
 *
 * Body: `{ venueId?, approve?: string[], reject?: string[], note? }`.
 * Requires `ops.automation.approve`; MANAGER is locked to their own venue.
 * 409 when the set is not PENDING_APPROVAL, 422 when the pure plan is invalid
 * (exception row, child without its parent, zero decisions).
 */
export async function POST(req: NextRequest, { params }: RouteContext) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.automation.approve')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as ApproveBody | null
  const venueId = resolvePurchasingVenue(session.user, body?.venueId)
  if (!venueId) return NextResponse.json({ error: 'venueId is required' }, { status: 400 })
  if (!(await staffHasPermission(session.user.id, venueId, 'ops.automation.approve'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const decision = await approveChangeSet({
    venueId,
    changeSetId: params.id,
    actorId: session.user.id,
    approve: idList(body?.approve),
    reject: idList(body?.reject),
    note: typeof body?.note === 'string' ? body.note : null,
  })

  if (!decision.ok) {
    switch (decision.code) {
      case 'NOT_FOUND':
        return NextResponse.json({ error: decision.error }, { status: 404 })
      case 'NOT_PENDING':
        return NextResponse.json({ error: decision.error }, { status: 409 })
      default:
        return NextResponse.json(
          { error: decision.error, errors: decision.errors ?? [] },
          { status: 422 },
        )
    }
  }

  return NextResponse.json({
    status: decision.status,
    approved: decision.approved,
    rejected: decision.rejected,
  })
}
