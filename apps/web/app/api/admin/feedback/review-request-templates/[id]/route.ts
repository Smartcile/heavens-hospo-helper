import { NextRequest, NextResponse } from 'next/server'
import type { Session } from 'next-auth'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma, Prisma } from '@hospo-ops/db'
import { canAccess, guardAccess, staffHasPermission } from '@/lib/permissions'
import { feedbackVenueAllowed } from '@/lib/feedback.server'
import { parseReviewRequestHistory } from '@/lib/review-requests'
import {
  parseReviewRequestTemplateInput,
  reviewRequestActor,
  reviewRequestHistoryEntry,
  serialiseReviewRequestTemplate,
  validateReviewRequestTemplateCopy,
} from '@/lib/review-requests.server'

type LoadedTemplate = NonNullable<Awaited<ReturnType<typeof findTemplate>>>

async function findTemplate(id: string, includeDeleted = false) {
  return prisma.reviewRequestTemplate.findFirst({
    where: { id, ...(includeDeleted ? {} : { deletedAt: null }) },
  })
}

async function loadTemplate(
  session: Session,
  req: NextRequest,
  id: string,
): Promise<{ ok: true; template: LoadedTemplate } | { ok: false; error: NextResponse }> {
  const template = await findTemplate(id)
  if (!template) return { ok: false, error: NextResponse.json({ error: 'NOT FOUND' }, { status: 404 }) }
  if (!feedbackVenueAllowed(session, req, template.venueId)) {
    return { ok: false, error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }
  return { ok: true, template }
}

/** GET /api/admin/feedback/review-request-templates/[id] */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'feedback.requests.view')
  if (denied) return denied

  const loaded = await loadTemplate(session, req, params.id)
  if (!loaded.ok) return loaded.error
  if (
    !(await staffHasPermission(session.user.id, loaded.template.venueId, 'feedback.requests.view'))
  ) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const canManage =
    (await canAccess(session, req, 'feedback.requests.manage')) &&
    (await staffHasPermission(
      session.user.id,
      loaded.template.venueId,
      'feedback.requests.manage',
    ))
  return NextResponse.json({
    template: serialiseReviewRequestTemplate(loaded.template),
    permissions: { canManage },
  })
}

/**
 * PUT /api/admin/feedback/review-request-templates/[id]
 *
 * Partial update. Copy is re-validated against the merged result so a partial
 * body edit cannot bypass merge-field/compliance checks. Hard 422 on violation.
 */
export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'feedback.requests.manage')
  if (denied) return denied

  const loaded = await loadTemplate(session, req, params.id)
  if (!loaded.ok) return loaded.error
  const template = loaded.template
  if (
    !(await staffHasPermission(session.user.id, template.venueId, 'feedback.requests.manage'))
  ) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })
  }
  if (Object.keys(body).length === 0) {
    return NextResponse.json({ error: 'NO CHANGES PROVIDED' }, { status: 400 })
  }

  const parsed = parseReviewRequestTemplateInput(body, { partial: true })
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status })
  const value = parsed.value

  const nextSubject = value.subject !== undefined ? value.subject : template.subject
  const nextBody = value.body !== undefined ? value.body : template.body
  const checked = validateReviewRequestTemplateCopy({ subject: nextSubject, body: nextBody })
  if (!checked.ok) return NextResponse.json({ error: checked.error }, { status: checked.status })

  const data: Prisma.ReviewRequestTemplateUncheckedUpdateInput = {}
  const changed: string[] = []
  if (value.name !== undefined && value.name !== template.name) {
    data.name = value.name
    changed.push('NAME')
  }
  if (value.channel !== undefined && value.channel !== template.channel) {
    data.channel = value.channel as Prisma.ReviewRequestTemplateUncheckedUpdateInput['channel']
    changed.push('CHANNEL')
  }
  if (value.subject !== undefined && (value.subject ?? null) !== (template.subject ?? null)) {
    data.subject = value.subject ?? null
    changed.push('SUBJECT')
  }
  if (value.body !== undefined && value.body !== template.body) {
    data.body = value.body
    changed.push('BODY')
  }
  if (value.isActive !== undefined && value.isActive !== template.isActive) {
    data.isActive = value.isActive
    changed.push(value.isActive ? 'ACTIVATED' : 'DEACTIVATED')
  }

  if (changed.length === 0) {
    return NextResponse.json({ template: serialiseReviewRequestTemplate(template) })
  }

  const actor = reviewRequestActor(session)
  const history = [
    ...parseReviewRequestHistory(template.history),
    reviewRequestHistoryEntry('UPDATED', actor, { note: `UPDATED ${changed.join(', ')}` }),
  ]
  data.history = history as unknown as Prisma.InputJsonValue

  try {
    const updated = await prisma.reviewRequestTemplate.update({
      where: { id: template.id },
      data,
    })
    return NextResponse.json({ template: serialiseReviewRequestTemplate(updated) })
  } catch {
    return NextResponse.json({ error: 'COULD NOT UPDATE TEMPLATE' }, { status: 500 })
  }
}

/** DELETE /api/admin/feedback/review-request-templates/[id] — soft delete. */
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'feedback.requests.manage')
  if (denied) return denied

  const loaded = await loadTemplate(session, req, params.id)
  if (!loaded.ok) return loaded.error
  const template = loaded.template
  if (
    !(await staffHasPermission(session.user.id, template.venueId, 'feedback.requests.manage'))
  ) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const actor = reviewRequestActor(session)
  const history = [
    ...parseReviewRequestHistory(template.history),
    reviewRequestHistoryEntry('DELETED', actor, { note: 'SOFT DELETED' }),
  ]
  await prisma.reviewRequestTemplate.update({
    where: { id: template.id },
    data: { deletedAt: new Date(), history: history as unknown as Prisma.InputJsonValue },
  })
  return NextResponse.json({ ok: true, id: template.id })
}
