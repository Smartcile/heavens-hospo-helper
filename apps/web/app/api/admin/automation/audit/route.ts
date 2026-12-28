import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { prisma } from '@hospo-ops/db'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolvePurchasingVenue } from '@/lib/purchasing-api'

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.automation.view')
  if (denied) return denied

  const venueId = resolvePurchasingVenue(session.user, req.nextUrl.searchParams.get('venueId'))
  if (!venueId) return NextResponse.json({ error: 'venueId is required' }, { status: 400 })
  if (!(await staffHasPermission(session.user.id, venueId, 'ops.automation.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const jobId = req.nextUrl.searchParams.get('jobId')
  const runId = req.nextUrl.searchParams.get('runId')
  const changeSetId = req.nextUrl.searchParams.get('changeSetId')
  const changeId = req.nextUrl.searchParams.get('changeId')
  const requestedLimit = Number.parseInt(req.nextUrl.searchParams.get('limit') ?? '', 10)
  const limit = Number.isFinite(requestedLimit)
    ? Math.min(Math.max(requestedLimit, 1), 200)
    : 100

  const events = await prisma.automationAuditEvent.findMany({
    where: {
      venueId,
      ...(jobId ? { jobId } : {}),
      ...(runId ? { runId } : {}),
      ...(changeSetId ? { changeSetId } : {}),
      ...(changeId ? { changeId } : {}),
    },
    orderBy: { createdAt: 'desc' },
    take: limit,
  })

  return NextResponse.json(events)
}
