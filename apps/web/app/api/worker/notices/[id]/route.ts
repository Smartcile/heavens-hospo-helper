import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { cleanNoticeAudiences } from '@/lib/notice-audience'
import { validateNoticeTargets } from '@/lib/notice-audiences.server'
import { workerNoticeAccess } from '@/lib/worker-notice-access.server'

interface Params {
  params: { id: string }
}

const PRIORITIES = ['INFO', 'IMPORTANT', 'URGENT'] as const
type Priority = (typeof PRIORITIES)[number]

function cleanPriority(value: unknown, fallback: Priority): Priority {
  return typeof value === 'string' && (PRIORITIES as readonly string[]).includes(value)
    ? (value as Priority)
    : fallback
}

// Worker-view notice editing. A notice generated for a staff event cannot be
// edited here: the event save owns its notice and would overwrite the edit, so
// it returns 409 and points at the event.
export async function PUT(req: NextRequest, { params }: Params) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.notices.manage')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const access = await workerNoticeAccess(session)
  if (!access.canPost) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const existing = await prisma.notice.findFirst({
    where: { id: params.id, venueId: session.venueId, deletedAt: null },
    select: { id: true, departmentId: true, priority: true, staffEventId: true },
  })
  if (!existing) return NextResponse.json({ error: 'NOT FOUND' }, { status: 404 })
  if (existing.staffEventId) {
    return NextResponse.json({ error: 'MANAGE IN THE EVENT' }, { status: 409 })
  }

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body) return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })

  const updates: Record<string, unknown> = {}
  if (body.title !== undefined) {
    const title = typeof body.title === 'string' ? body.title.trim() : ''
    if (!title) return NextResponse.json({ error: 'TITLE IS REQUIRED' }, { status: 400 })
    updates.title = title
  }
  if (body.body !== undefined) {
    const text = typeof body.body === 'string' ? body.body.trim() : ''
    if (!text) return NextResponse.json({ error: 'BODY IS REQUIRED' }, { status: 400 })
    updates.body = text
  }
  if (body.priority !== undefined) updates.priority = cleanPriority(body.priority, existing.priority)
  if (body.pinned !== undefined) updates.pinned = !!body.pinned
  if (body.requiresAck !== undefined) updates.requiresAck = !!body.requiresAck
  if (body.isActive !== undefined) updates.isActive = !!body.isActive

  let departmentId: string | null = existing.departmentId
  if (body.departmentId !== undefined) {
    departmentId =
      typeof body.departmentId === 'string' && body.departmentId.trim()
        ? body.departmentId.trim()
        : null
    updates.departmentId = departmentId
  }

  if (body.audiences !== undefined) {
    const audiences = cleanNoticeAudiences(body.audiences)
    const invalidTarget = await validateNoticeTargets(session.venueId, departmentId, audiences)
    if (invalidTarget) return NextResponse.json({ error: invalidTarget }, { status: 422 })
    updates.audiences = { deleteMany: {}, create: audiences }
  } else if (body.departmentId !== undefined) {
    // A department change on its own still needs a venue check.
    const invalidTarget = await validateNoticeTargets(session.venueId, departmentId, [])
    if (invalidTarget) return NextResponse.json({ error: invalidTarget }, { status: 422 })
  }

  const notice = await prisma.notice.update({ where: { id: existing.id }, data: updates })
  return NextResponse.json(notice)
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.notices.manage')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const access = await workerNoticeAccess(session)
  if (!access.canDelete) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const existing = await prisma.notice.findFirst({
    where: { id: params.id, venueId: session.venueId, deletedAt: null },
    select: { id: true, staffEventId: true },
  })
  if (!existing) return NextResponse.json({ error: 'NOT FOUND' }, { status: 404 })
  if (existing.staffEventId) {
    return NextResponse.json({ error: 'DELETE THE EVENT INSTEAD' }, { status: 409 })
  }

  await prisma.notice.update({
    where: { id: existing.id },
    data: { deletedAt: new Date(), isActive: false },
  })
  return NextResponse.json({ success: true })
}
