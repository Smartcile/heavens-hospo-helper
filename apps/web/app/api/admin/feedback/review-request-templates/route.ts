import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma, Prisma } from '@hospo-ops/db'
import { canAccess, guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { resolveFeedbackReadVenueIds } from '@/lib/feedback.server'
import { isReviewRequestChannel } from '@/lib/review-requests'
import {
  parseReviewRequestTemplateInput,
  reviewRequestActor,
  reviewRequestHistoryEntry,
  serialiseReviewRequestTemplate,
  validateReviewRequestTemplateCopy,
} from '@/lib/review-requests.server'

/**
 * GET /api/admin/feedback/review-request-templates?venueId=&channel=
 *
 * MANAGER is locked to the active venue; ADMIN may pick one accessible venue
 * or aggregate every accessible venue (`venueId=all`). Guard:
 * `feedback.requests.view`.
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'feedback.requests.view')
  if (denied) return denied

  const scope = resolveFeedbackReadVenueIds(session, req)
  if ('error' in scope) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const allowedScopeVenueIds: string[] = []
  for (const scopeVenueId of scope.venueIds) {
    if (await staffHasPermission(session.user.id, scopeVenueId, 'feedback.requests.view')) {
      allowedScopeVenueIds.push(scopeVenueId)
    }
  }
  if (allowedScopeVenueIds.length === 0) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  scope.venueIds = allowedScopeVenueIds

  const { searchParams } = new URL(req.url)
  const channelRaw = (searchParams.get('channel') ?? '').trim().toUpperCase()
  if (channelRaw && !isReviewRequestChannel(channelRaw)) {
    return NextResponse.json({ error: 'UNKNOWN REVIEW REQUEST CHANNEL' }, { status: 400 })
  }

  const [rows, canManage] = await Promise.all([
    prisma.reviewRequestTemplate.findMany({
      where: {
        venueId: { in: scope.venueIds },
        deletedAt: null,
        ...(channelRaw
          ? { channel: channelRaw as Prisma.ReviewRequestTemplateWhereInput['channel'] }
          : {}),
      },
      orderBy: [{ name: 'asc' }, { createdAt: 'asc' }],
      take: 500,
    }),
    canAccess(session, req, 'feedback.requests.manage'),
  ])

  return NextResponse.json({
    venueId: scope.venueId,
    venueIds: scope.venueIds,
    templates: rows.map(serialiseReviewRequestTemplate),
    permissions: { canManage },
  })
}

/**
 * POST /api/admin/feedback/review-request-templates
 *
 * Create a venue-scoped template. Copy is hard-blocked (422) when it contains
 * rating-gating or incentive-conditional wording, or an unknown merge field.
 * Writes require `feedback.requests.manage` and a single venue.
 */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'feedback.requests.manage')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })
  }

  const parsed = parseReviewRequestTemplateInput(body)
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status })
  const value = parsed.value

  const checked = validateReviewRequestTemplateCopy({ subject: value.subject, body: value.body })
  if (!checked.ok) return NextResponse.json({ error: checked.error }, { status: checked.status })

  const scoped = requireScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'feedback.requests.manage'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const actor = reviewRequestActor(session)
  try {
    const created = await prisma.reviewRequestTemplate.create({
      data: {
        venueId,
        name: value.name as string,
        channel: value.channel as Prisma.ReviewRequestTemplateUncheckedCreateInput['channel'],
        subject: value.subject ?? null,
        body: value.body as string,
        isActive: value.isActive !== false,
        history: [
          reviewRequestHistoryEntry('CREATED', actor, { note: 'TEMPLATE CREATED' }),
        ] as unknown as Prisma.InputJsonValue,
      },
    })
    return NextResponse.json({ template: serialiseReviewRequestTemplate(created) }, { status: 201 })
  } catch {
    return NextResponse.json({ error: 'COULD NOT SAVE TEMPLATE' }, { status: 500 })
  }
}
