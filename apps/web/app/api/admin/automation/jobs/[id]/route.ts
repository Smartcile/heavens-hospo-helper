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

  const job = await prisma.automationJob.findFirst({
    where: { id: params.id, venueId, deletedAt: null },
    include: {
      runs: {
        where: { deletedAt: null },
        orderBy: { createdAt: 'desc' },
        take: 50,
        include: { changeSet: { select: { id: true, title: true, status: true } } },
      },
      changeSets: {
        where: { deletedAt: null },
        orderBy: { createdAt: 'desc' },
        take: 25,
        include: { _count: { select: { changes: true } } },
      },
    },
  })
  if (!job) return NextResponse.json({ error: 'JOB NOT FOUND' }, { status: 404 })

  return NextResponse.json(job)
}

export async function PUT(req: NextRequest, { params }: RouteContext) {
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

  const existing = await prisma.automationJob.findFirst({
    where: { id: params.id, venueId, deletedAt: null },
  })
  if (!existing) return NextResponse.json({ error: 'JOB NOT FOUND' }, { status: 404 })

  const data: Prisma.AutomationJobUpdateInput = {}
  if (body?.name !== undefined) {
    const name = String(body.name).trim()
    if (!name) return NextResponse.json({ error: 'name is required' }, { status: 400 })
    data.name = name
  }
  if (body?.description !== undefined) {
    data.description = String(body.description ?? '').trim() || null
  }
  if (body?.status !== undefined) {
    if (!isJobStatus(body.status)) return NextResponse.json({ error: 'INVALID STATUS' }, { status: 400 })
    data.status = body.status
  }
  if (body?.scope !== undefined) {
    const parsedScope = parseJobScope(body.scope)
    if (!parsedScope.ok) return NextResponse.json({ error: parsedScope.error }, { status: 400 })
    data.scope =
      parsedScope.scope === null
        ? Prisma.DbNull
        : (parsedScope.scope as unknown as Prisma.InputJsonValue)
  }
  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: 'NOTHING TO UPDATE' }, { status: 400 })
  }

  const job = await prisma.$transaction(async (tx) => {
    const updated = await tx.automationJob.update({ where: { id: existing.id }, data })
    await tx.automationAuditEvent.create({
      data: auditEventData({
        venueId,
        action: 'JOB_UPDATED',
        actorId: session.user.id,
        jobId: existing.id,
        before: {
          name: existing.name,
          description: existing.description,
          status: existing.status,
          scope: existing.scope,
        },
        after: {
          name: updated.name,
          description: updated.description,
          status: updated.status,
          scope: updated.scope,
        },
        note: `JOB ${updated.name}`,
      }) as unknown as Prisma.AutomationAuditEventUncheckedCreateInput,
    })
    return updated
  })

  return NextResponse.json(job)
}
