import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { prisma } from '@hospo-ops/db'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolvePurchasingVenue } from '@/lib/purchasing-api'

const CHANGE_SET_STATUSES = [
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'PARTIALLY_APPROVED',
  'REJECTED',
  'APPLIED',
  'FAILED',
] as const
type ChangeSetStatus = (typeof CHANGE_SET_STATUSES)[number]

function isChangeSetStatus(value: string | null): value is ChangeSetStatus {
  return value !== null && (CHANGE_SET_STATUSES as readonly string[]).includes(value)
}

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
  const status = req.nextUrl.searchParams.get('status')
  const changeSets = await prisma.automationChangeSet.findMany({
    where: {
      venueId,
      deletedAt: null,
      ...(jobId ? { jobId } : {}),
      ...(isChangeSetStatus(status) ? { status } : {}),
    },
    include: {
      job: { select: { id: true, name: true } },
      _count: { select: { changes: true } },
    },
    orderBy: { createdAt: 'desc' },
    take: 100,
  })

  return NextResponse.json(changeSets)
}
