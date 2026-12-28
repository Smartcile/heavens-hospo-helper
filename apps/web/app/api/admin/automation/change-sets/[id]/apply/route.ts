import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolvePurchasingVenue } from '@/lib/purchasing-api'
import { applyApprovedChangeSet } from '@/lib/automation/apply.server'

type RouteContext = { params: { id: string } }

interface ApplyBody {
  venueId?: string
}

/**
 * Apply an approved change set (#231 Phase E1).
 *
 * Requires BOTH `ops.automation.run` (queue/apply) AND the target-domain write
 * grant `ops.purchasing.edit` — the same least-privilege rule the approval
 * screen states. Only APPROVED invoice-CREATE changes are written; every write
 * is re-read and verified. MANAGER is locked to their own venue.
 */
export async function POST(req: NextRequest, { params }: RouteContext) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const runDenied = await guardAccess(session, req, 'ops.automation.run')
  if (runDenied) return runDenied
  const writeDenied = await guardAccess(session, req, 'ops.purchasing.edit')
  if (writeDenied) return writeDenied

  const body = (await req.json().catch(() => null)) as ApplyBody | null
  const venueId = resolvePurchasingVenue(session.user, body?.venueId)
  if (!venueId) return NextResponse.json({ error: 'venueId is required' }, { status: 400 })
  if (
    !(await staffHasPermission(session.user.id, venueId, 'ops.automation.run')) ||
    !(await staffHasPermission(session.user.id, venueId, 'ops.purchasing.edit'))
  ) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const outcome = await applyApprovedChangeSet({
    venueId,
    changeSetId: params.id,
    actorId: session.user.id,
  })

  if (!outcome.ok) {
    if (outcome.code === 'NOT_FOUND') {
      return NextResponse.json({ error: outcome.error }, { status: 404 })
    }
    return NextResponse.json(
      {
        error: outcome.error,
        ...(outcome.conflicts ? { conflicts: outcome.conflicts } : {}),
        ...(outcome.results.length > 0 ? { results: outcome.results } : {}),
      },
      { status: 409 },
    )
  }

  return NextResponse.json({
    status: outcome.status,
    results: outcome.results,
    ...(outcome.code === 'ALREADY_APPLIED' ? { message: 'ALREADY APPLIED' } : {}),
  })
}
