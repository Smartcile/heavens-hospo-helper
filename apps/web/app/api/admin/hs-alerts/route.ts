import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId, resolveVenueScopeIds, venueIdFilter } from '@/lib/venue-scope'

// List alerts (venue-scoped, filters) / manually raise an alert (e.g. a pest
// sighting or a delivery problem spotted after the fact).
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'compliance.alerts.view')
  if (denied) return denied

  const { searchParams } = new URL(req.url)
  const scope = resolveVenueScopeIds(session, searchParams.get('venueId'))
  if ('error' in scope) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const allowedScopeVenueIds: string[] = []
  for (const scopeVenueId of scope.venueIds) {
    if (await staffHasPermission(session.user.id, scopeVenueId, 'compliance.alerts.view')) {
      allowedScopeVenueIds.push(scopeVenueId)
    }
  }
  if (allowedScopeVenueIds.length === 0) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  scope.venueIds = allowedScopeVenueIds
  const venueId = venueIdFilter(scope.venueIds)
  const status = searchParams.get('status') ?? 'OPEN'
  const severity = searchParams.get('severity')
  const kind = searchParams.get('kind')

  const where: Record<string, unknown> = {
    venueId,
    deletedAt: null,
    status: status === 'ALL' ? { in: ['OPEN', 'RESOLVED'] } : status,
  }
  if (severity) where.severity = severity
  if (kind) where.kind = kind

  const alerts = await prisma.hsAlert.findMany({
    where,
    include: {
      task: { select: { id: true, title: true } },
      deliveryItem: { select: { id: true, itemName: true, temp: true } },
      resolvedBy: { select: { id: true, firstName: true, lastName: true } },
    },
    orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
    take: 200,
  })

  return NextResponse.json(alerts)
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'compliance.alerts.raise')
  if (denied) return denied

  const body = await req.json()
  const scopedVenue = resolveScopedVenueId(session, req, typeof body.venueId === 'string' ? body.venueId : null)
  if ('error' in scopedVenue) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scopedVenue.venueId, 'compliance.alerts.raise'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scopedVenue.venueId
  if (!venueId || !body.message) {
    return NextResponse.json({ error: 'venueId and message are required' }, { status: 400 })
  }

  const alert = await prisma.hsAlert.create({
    data: {
      venueId,
      taskId: body.taskId ?? null,
      severity: body.severity ?? 'WARNING',
      kind: body.kind ?? 'OUT_OF_RANGE',
      message: String(body.message),
      value: body.value != null && Number.isFinite(body.value) ? Number(body.value) : null,
    },
  })

  return NextResponse.json(alert, { status: 201 })
}
