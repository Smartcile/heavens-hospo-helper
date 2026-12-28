import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import type { Prisma } from '@hospo-ops/db'
import { canAccess, guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import {
  FEEDBACK_SOURCES,
  FEEDBACK_STATUSES,
  buildFeedbackIdempotencyKey,
  dayKeyToDate,
  parseFeedbackDay,
  summariseFeedbackCounts,
  type FeedbackSource,
  type FeedbackStatus,
} from '@/lib/feedback'
import { FEEDBACK_THEMES, matchesFeedbackTheme } from '@/lib/feedback-themes'
import {
  FEEDBACK_ITEM_INCLUDE,
  feedbackActor,
  feedbackHistoryEntry,
  parseFeedbackCreateInput,
  resolveFeedbackReadVenueIds,
  serialiseFeedbackItem,
} from '@/lib/feedback.server'

const MAX_FETCH = 5000
const MAX_RETURN = 1000

function parseBooleanFilter(raw: string | null): boolean | null | 'INVALID' {
  if (raw == null || raw.trim() === '') return null
  const value = raw.trim().toLowerCase()
  if (['1', 'true', 'yes', 'risk', 'flagged'].includes(value)) return true
  if (['0', 'false', 'no', 'clear', 'unflagged'].includes(value)) return false
  return 'INVALID'
}

function parseLinkedFilter(raw: string | null): 'LINKED' | 'UNLINKED' | null | 'INVALID' {
  if (raw == null || raw.trim() === '') return null
  const value = raw.trim().toLowerCase()
  if (value === 'any' || value === 'all') return null
  if (['1', 'true', 'linked'].includes(value)) return 'LINKED'
  if (['0', 'false', 'unlinked', 'none'].includes(value)) return 'UNLINKED'
  return 'INVALID'
}

/**
 * GET /api/admin/feedback?venueId=&source=&status=&from=&to=&rating=&
 *     ratingScale=&theme=&risk=&linked=&includeDeleted=&search=
 *
 * MANAGER is locked to the active venue; ADMIN may pick an accessible venue or
 * aggregate every accessible venue (`venueId=all`, or under the ALL cookie).
 * Theme and free-text filters are applied after the venue-scoped query so the
 * same deterministic keyword dictionary as reports decides them.
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'feedback.inbox.view')
  if (denied) return denied

  const scope = resolveFeedbackReadVenueIds(session, req)
  if ('error' in scope) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const allowedScopeVenueIds: string[] = []
  for (const scopeVenueId of scope.venueIds) {
    if (await staffHasPermission(session.user.id, scopeVenueId, 'feedback.inbox.view')) {
      allowedScopeVenueIds.push(scopeVenueId)
    }
  }
  if (allowedScopeVenueIds.length === 0) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  scope.venueIds = allowedScopeVenueIds

  const { searchParams } = new URL(req.url)
  const sourceRaw = (searchParams.get('source') ?? '').trim().toUpperCase()
  if (sourceRaw && !(FEEDBACK_SOURCES as readonly string[]).includes(sourceRaw)) {
    return NextResponse.json({ error: 'UNKNOWN FEEDBACK SOURCE FILTER' }, { status: 400 })
  }
  const statusRaw = (searchParams.get('status') ?? '').trim().toUpperCase()
  if (statusRaw && !(FEEDBACK_STATUSES as readonly string[]).includes(statusRaw)) {
    return NextResponse.json({ error: 'UNKNOWN FEEDBACK STATUS FILTER' }, { status: 400 })
  }
  const themeRaw = (searchParams.get('theme') ?? '').trim().toUpperCase()
  if (themeRaw && !FEEDBACK_THEMES.some((theme) => theme.key === themeRaw)) {
    return NextResponse.json({ error: 'UNKNOWN FEEDBACK THEME FILTER' }, { status: 400 })
  }

  let rating: number | null = null
  const ratingRaw = (searchParams.get('rating') ?? '').trim()
  if (ratingRaw) {
    const parsed = Number(ratingRaw)
    if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
      return NextResponse.json({ error: 'RATING FILTER MUST BE A WHOLE NUMBER FROM 1 TO 100' }, { status: 400 })
    }
    rating = parsed
  }
  let ratingScale: number | null = null
  const ratingScaleRaw = (searchParams.get('ratingScale') ?? '').trim()
  if (ratingScaleRaw) {
    const parsed = Number(ratingScaleRaw)
    if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
      return NextResponse.json({ error: 'RATING SCALE FILTER MUST BE A WHOLE NUMBER FROM 1 TO 100' }, { status: 400 })
    }
    ratingScale = parsed
  }

  let fromDay: string | null = null
  const fromRaw = (searchParams.get('from') ?? '').trim()
  if (fromRaw) {
    fromDay = parseFeedbackDay(fromRaw)
    if (!fromDay) return NextResponse.json({ error: 'FROM MUST BE A VALID YYYY-MM-DD DATE' }, { status: 400 })
  }
  let toDay: string | null = null
  const toRaw = (searchParams.get('to') ?? '').trim()
  if (toRaw) {
    toDay = parseFeedbackDay(toRaw)
    if (!toDay) return NextResponse.json({ error: 'TO MUST BE A VALID YYYY-MM-DD DATE' }, { status: 400 })
  }

  const riskFilter = parseBooleanFilter(searchParams.get('risk'))
  if (riskFilter === 'INVALID') {
    return NextResponse.json({ error: 'RISK FILTER MUST BE RISK/CLEAR OR 1/0' }, { status: 400 })
  }
  const linkedFilter = parseLinkedFilter(searchParams.get('linked'))
  if (linkedFilter === 'INVALID') {
    return NextResponse.json({ error: 'LINKED FILTER MUST BE 1/0 OR LINKED/UNLINKED' }, { status: 400 })
  }
  const includeDeletedRaw = (searchParams.get('includeDeleted') ?? '').trim().toLowerCase()
  const includeDeleted = includeDeletedRaw === '1' || includeDeletedRaw === 'true' || includeDeletedRaw === 'yes'
  const search = (searchParams.get('search') ?? '').trim().slice(0, 200).toLowerCase()

  const where: Prisma.FeedbackItemWhereInput = {
    venueId: { in: scope.venueIds },
    ...(includeDeleted ? {} : { deletedAt: null }),
  }
  if (sourceRaw) where.source = sourceRaw as FeedbackSource
  if (statusRaw) where.status = statusRaw as FeedbackStatus
  if (rating != null) where.rating = rating
  if (ratingScale != null) where.ratingScale = ratingScale
  if (riskFilter != null) where.riskFlag = riskFilter
  if (fromDay || toDay) {
    const receivedAt: Prisma.DateTimeFilter = {}
    if (fromDay) receivedAt.gte = dayKeyToDate(fromDay)
    if (toDay) receivedAt.lte = new Date(`${toDay}T23:59:59.999Z`)
    where.receivedAt = receivedAt
  }
  if (linkedFilter === 'LINKED') {
    where.OR = [
      { customerId: { not: null } },
      { bookingId: { not: null } },
      { eventId: { not: null } },
      { wooOrderId: { not: null } },
    ]
  } else if (linkedFilter === 'UNLINKED') {
    where.customerId = null
    where.bookingId = null
    where.eventId = null
    where.wooOrderId = null
  }

  const fetched = await prisma.feedbackItem.findMany({
    where,
    include: FEEDBACK_ITEM_INCLUDE,
    orderBy: [{ receivedAt: 'desc' }, { createdAt: 'desc' }],
    take: MAX_FETCH,
  })

  let rows = fetched
  if (themeRaw) rows = rows.filter((row) => matchesFeedbackTheme(row.body, themeRaw))
  if (search) {
    rows = rows.filter((row) => {
      const haystack = [
        row.body,
        row.authorLabel,
        row.authorEmail,
        row.authorPhone,
        row.externalId,
        row.sourceUrl,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      return haystack.includes(search)
    })
  }

  const counts = summariseFeedbackCounts(rows)
  const truncated = fetched.length >= MAX_FETCH || rows.length > MAX_RETURN
  const items = rows.slice(0, MAX_RETURN).map((row) => serialiseFeedbackItem(row, { includePayload: false }))

  const [canTriage, canImport, canRespond, canViewRequests, canManageRequests] = await Promise.all([
    canAccess(session, req, 'feedback.inbox.triage'),
    canAccess(session, req, 'feedback.inbox.import'),
    canAccess(session, req, 'feedback.inbox.respond'),
    canAccess(session, req, 'feedback.requests.view'),
    canAccess(session, req, 'feedback.requests.manage'),
  ])

  return NextResponse.json({
    venueId: scope.venueId,
    venueIds: scope.venueIds,
    items,
    counts,
    total: rows.length,
    returned: items.length,
    truncated,
    permissions: { canTriage, canImport, canRespond, canViewRequests, canManageRequests },
    filters: {
      source: (sourceRaw || null) as FeedbackSource | null,
      status: (statusRaw || null) as FeedbackStatus | null,
      rating,
      ratingScale,
      theme: themeRaw || null,
      from: fromDay,
      to: toDay,
      risk: riskFilter,
      linked: linkedFilter,
      includeDeleted,
      search,
    },
  })
}

/**
 * POST /api/admin/feedback — manual or email capture.
 *
 * The idempotency key is derived server-side from the source, external id (if
 * any) and stable fields, so double-submits cannot create duplicate rows.
 * Nothing is linked automatically: suggestions are loaded on the detail view
 * and require a separate confirmation.
 */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'feedback.inbox.triage')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })
  }

  const parsed = parseFeedbackCreateInput(body)
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
  const value = parsed.value

  const scoped = requireScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'feedback.inbox.triage'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const idempotencyKey = buildFeedbackIdempotencyKey({
    source: value.source,
    externalId: value.externalId,
    authorLabel: value.authorLabel,
    authorEmail: value.authorEmail,
    rating: value.rating,
    ratingScale: value.ratingScale,
    receivedAt: value.receivedDay,
    body: value.body,
    sourceUrl: value.sourceUrl,
  })

  const existing = await prisma.feedbackItem.findFirst({
    where: { venueId, idempotencyKey },
    select: { id: true, deletedAt: true },
  })
  if (existing) {
    return NextResponse.json(
      {
        error: existing.deletedAt
          ? 'A DELETED FEEDBACK ITEM WITH THESE DETAILS ALREADY EXISTS'
          : 'THIS FEEDBACK ALREADY EXISTS',
        id: existing.id,
      },
      { status: 409 },
    )
  }

  const actor = feedbackActor(session)
  try {
    const created = await prisma.feedbackItem.create({
      data: {
        venueId,
        source: value.source,
        externalId: value.externalId,
        idempotencyKey,
        authorLabel: value.authorLabel,
        authorEmail: value.authorEmail,
        authorPhone: value.authorPhone,
        rating: value.rating,
        ratingScale: value.ratingScale,
        ...(value.subscores ? { subscores: value.subscores as Prisma.InputJsonValue } : {}),
        body: value.body,
        receivedAt: dayKeyToDate(value.receivedDay),
        serviceDate: value.serviceDate ? dayKeyToDate(value.serviceDate) : null,
        sourceUrl: value.sourceUrl,
        ...(value.payload ? { payload: value.payload as Prisma.InputJsonValue } : {}),
        status: 'NEW',
        riskFlag: value.riskFlag,
        riskReason: value.riskReason,
        history: [
          feedbackHistoryEntry('CREATED', actor, {
            note: value.source === 'EMAIL' ? 'CAPTURED FROM EMAIL' : 'CAPTURED MANUALLY',
          }),
        ],
      },
      include: FEEDBACK_ITEM_INCLUDE,
    })
    return NextResponse.json({ item: serialiseFeedbackItem(created) }, { status: 201 })
  } catch (error) {
    if ((error as { code?: string })?.code === 'P2002') {
      return NextResponse.json({ error: 'THIS FEEDBACK ALREADY EXISTS' }, { status: 409 })
    }
    return NextResponse.json({ error: 'COULD NOT SAVE FEEDBACK' }, { status: 500 })
  }
}
