import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { prisma } from '@hospo-ops/db'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolvePurchasingVenue } from '@/lib/purchasing-api'

type RouteContext = { params: { id: string } }

export async function GET(req: NextRequest, { params }: RouteContext) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.automation.view')
  if (denied) return denied

  const venueId = resolvePurchasingVenue(session.user, req.nextUrl.searchParams.get('venueId'))
  if (!venueId) return NextResponse.json({ error: 'venueId is required' }, { status: 400 })
  if (!(await staffHasPermission(session.user.id, venueId, 'ops.automation.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const changeSet = await prisma.automationChangeSet.findFirst({
    where: { id: params.id, venueId, deletedAt: null },
    include: {
      job: { select: { id: true, name: true } },
      changes: {
        where: { deletedAt: null },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      },
      runs: {
        where: { deletedAt: null },
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: { id: true, status: true, createdAt: true, errorCode: true },
      },
    },
  })
  if (!changeSet) return NextResponse.json({ error: 'CHANGE SET NOT FOUND' }, { status: 404 })

  return NextResponse.json(changeSet)
}
