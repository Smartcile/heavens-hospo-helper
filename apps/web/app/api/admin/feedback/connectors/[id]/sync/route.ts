import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { isConnectorSource } from '@/lib/feedback-connectors'
import { syncFeedbackConnector } from '@/lib/feedback-sync.server'

// Manual SYNC NOW for one feedback connector (#539). Venue-scoped via the
// existing `feedback.inbox.import` grant; respects isEnabled and the engine's
// single-flight conditional claim. `force` bypasses schedule/cooldown only.
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'feedback.inbox.import')
  if (denied) return denied

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const scoped = requireScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'feedback.inbox.import'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const connector = await prisma.feedbackConnector.findUnique({
    where: { id: params.id },
    select: { id: true, venueId: true, source: true, isEnabled: true, deletedAt: true },
  })
  if (!connector || connector.deletedAt) {
    return NextResponse.json({ error: 'FEEDBACK CONNECTOR NOT FOUND' }, { status: 404 })
  }
  if (connector.venueId !== venueId) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!isConnectorSource(connector.source)) {
    return NextResponse.json({ error: 'CONNECTOR SOURCE IS NOT AUTO-IMPORTABLE' }, { status: 400 })
  }
  if (!connector.isEnabled) {
    return NextResponse.json({ error: 'CONNECTOR IS DISABLED - ENABLE IT FIRST' }, { status: 400 })
  }

  const result = await syncFeedbackConnector({ connectorId: connector.id, force: true })
  if (result.status === 'SKIPPED' && result.reason === 'ALREADY IN PROGRESS') {
    return NextResponse.json({ error: 'SYNC IS ALREADY IN PROGRESS', result }, { status: 409 })
  }
  return NextResponse.json(result)
}
