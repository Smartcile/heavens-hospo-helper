import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { prisma, Prisma } from '@hospo-ops/db'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolvePurchasingVenue } from '@/lib/purchasing-api'
import { auditEventData } from '@/lib/automation/audit'
import { parseJobScope } from '@/lib/automation/job'

const JOB_STATUSES = ['DRAFT', 'ACTIVE', 'PAUSED'] as const
type JobStatus = (typeof JOB_STATUSES)[number]

function isJobStatus(value: unknown): value is JobStatus {
  return typeof value === 'string' && (JOB_STATUSES as readonly string[]).includes(value)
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

  const jobs = await prisma.automationJob.findMany({
    where: { venueId, deletedAt: null },
    include: {
      runs: {
        where: { deletedAt: null },
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: { id: true, status: true, createdAt: true, finishedAt: true },
      },
      _count: { select: { runs: true, changeSets: true } },
    },
    orderBy: { createdAt: 'desc' },
  })

  return NextResponse.json(jobs)
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.automation.create')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as {
    venueId?: string
    name?: unknown
    description?: unknown
    status?: unknown
    scope?: unknown
  } | null

  const venueId = resolvePurchasingVenue(session.user, body?.venueId)
  if (!venueId) return NextResponse.json({ error: 'venueId is required' }, { status: 400 })
  if (!(await staffHasPermission(session.user.id, venueId, 'ops.automation.create'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const name = String(body?.name ?? '').trim()
  if (!name) return NextResponse.json({ error: 'name is required' }, { status: 400 })

  const description = String(body?.description ?? '').trim() || null
  if (body?.status !== undefined && !isJobStatus(body.status)) {
    return NextResponse.json({ error: 'INVALID STATUS' }, { status: 400 })
  }
  const status = isJobStatus(body?.status) ? body.status : 'DRAFT'
  const parsedScope = parseJobScope(body?.scope)
  if (!parsedScope.ok) return NextResponse.json({ error: parsedScope.error }, { status: 400 })
  const scope = parsedScope.scope

  // Only the allow-listed fields are persisted. A credential or secret value
  // posted by an old client is ignored — jobs never store a secret, and the
  // scope itself only accepts a validated from/to date window.
  const job = await prisma.$transaction(async (tx) => {
    const created = await tx.automationJob.create({
      data: {
        venueId,
        name,
        description,
        status,
        ...(scope ? { scope: scope as unknown as Prisma.InputJsonValue } : {}),
        createdById: session.user.id,
      },
    })
    await tx.automationAuditEvent.create({
      data: auditEventData({
        venueId,
        action: 'JOB_CREATED',
        actorId: session.user.id,
        jobId: created.id,
        after: { name, description, status, scope },
        note: `JOB ${name}`,
      }) as unknown as Prisma.AutomationAuditEventUncheckedCreateInput,
    })
    return created
  })

  return NextResponse.json(job, { status: 201 })
}
