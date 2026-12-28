import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import type { Session } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import type { Prisma } from '@hospo-ops/db'
import { canAccess, guardAccess, staffHasPermission } from '@/lib/permissions'
import {
  allowedTransitions,
  canTransition,
  cleanFeedbackLine,
  cleanFeedbackText,
  feedbackDayKey,
  isFeedbackStatus,
  openFollowUps,
  parseFeedbackDay,
  parseFeedbackHistory,
  type FeedbackHistoryEntry,
  type FeedbackStatus,
} from '@/lib/feedback'
import {
  FEEDBACK_ITEM_INCLUDE,
  feedbackActor,
  feedbackHistoryEntry,
  feedbackVenueAllowed,
  loadFeedbackAssignees,
  loadFeedbackLinkSuggestions,
  newFollowUpId,
  serialiseFeedbackItem,
} from '@/lib/feedback.server'

const DEFAULT_RISK_REASON = 'CUSTOMER ALLEGATION - MANUALLY FLAGGED (NOT CONFIRMED)'

type LoadedFeedback = Prisma.FeedbackItemGetPayload<{ include: typeof FEEDBACK_ITEM_INCLUDE }>

async function loadItem(
  session: Session,
  req: NextRequest,
  id: string,
  options: { includeDeleted?: boolean } = {},
): Promise<{ ok: true; item: LoadedFeedback } | { ok: false; error: NextResponse }> {
  const item = await prisma.feedbackItem.findFirst({
    where: { id, ...(options.includeDeleted ? {} : { deletedAt: null }) },
    include: FEEDBACK_ITEM_INCLUDE,
  })
  if (!item) return { ok: false, error: NextResponse.json({ error: 'NOT FOUND' }, { status: 404 }) }
  if (!feedbackVenueAllowed(session, req, item.venueId)) {
    return { ok: false, error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }
  return { ok: true, item }
}

function hasValue(body: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(body, key) && body[key] !== undefined
}

function actorLabel(assignee: { firstName?: string | null; lastName?: string | null } | null | undefined): string {
  if (!assignee) return 'UNASSIGNED'
  return `${assignee.firstName ?? ''} ${assignee.lastName ?? ''}`.trim() || 'STAFF'
}

function manualRiskReason(raw: unknown, fallback: string | null): string | null {
  const cleaned = cleanFeedbackLine(raw, 300).toUpperCase()
  if (!cleaned) return fallback ?? DEFAULT_RISK_REASON
  if (cleaned.includes('ALLEGATION') && cleaned.includes('NOT CONFIRMED')) return cleaned
  return `CUSTOMER ALLEGATION - ${cleaned} (NOT CONFIRMED)`
}

/**
 * GET /api/admin/feedback/[id] — detail, confirmable link suggestions,
 * assignees and the caller's action permissions.
 */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'feedback.inbox.view')
  if (denied) return denied

  const loaded = await loadItem(session, req, params.id, { includeDeleted: true })
  if (!loaded.ok) return loaded.error
  const { item } = loaded
  if (!(await staffHasPermission(session.user.id, item.venueId, 'feedback.inbox.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const [suggestions, assignees, canTriageAny, canRespondAny, canManageRequests] = await Promise.all([
    loadFeedbackLinkSuggestions(item, item.venueId),
    loadFeedbackAssignees(item.venueId),
    canAccess(session, req, 'feedback.inbox.triage'),
    canAccess(session, req, 'feedback.inbox.respond'),
    canAccess(session, req, 'feedback.requests.manage'),
  ])
  const [canTriage, canRespond] = await Promise.all([
    canTriageAny &&
      staffHasPermission(session.user.id, item.venueId, 'feedback.inbox.triage'),
    canRespondAny &&
      staffHasPermission(session.user.id, item.venueId, 'feedback.inbox.respond'),
  ])

  return NextResponse.json({
    item: serialiseFeedbackItem(item),
    suggestions,
    assignees,
    transitions: allowedTransitions(item.status as FeedbackStatus),
    permissions: { canTriage, canRespond, canManageRequests },
  })
}

/**
 * PATCH /api/admin/feedback/[id]
 *
 * Triage operations (status transition, assignee, due date, risk flag, note,
 * follow-up raise/close) require `feedback.inbox.triage`. Logging a response
 * posted elsewhere requires `feedback.inbox.respond`; the app never posts to a
 * review platform. Every change appends to the immutable history array.
 */
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })
  }

  const recognizedKeys = [
    'action',
    'status',
    'assigneeId',
    'dueAt',
    'riskFlag',
    'riskReason',
    'note',
    'followUp',
    'closeFollowUpId',
    'response',
  ]
  if (!recognizedKeys.some((key) => hasValue(body, key))) {
    return NextResponse.json({ error: 'NO CHANGES PROVIDED' }, { status: 400 })
  }

  if (hasValue(body, 'action')) {
    const action = String(body.action ?? '').trim().toUpperCase()
    if (action !== 'RESTORE') {
      return NextResponse.json({ error: 'UNKNOWN FEEDBACK ACTION' }, { status: 400 })
    }
    if (recognizedKeys.some((key) => key !== 'action' && hasValue(body, key))) {
      return NextResponse.json({ error: 'RESTORE CANNOT BE COMBINED WITH OTHER CHANGES' }, { status: 400 })
    }
    const restoreDenied = await guardAccess(session, req, 'feedback.inbox.triage')
    if (restoreDenied) return restoreDenied
    const loadedForRestore = await loadItem(session, req, params.id, { includeDeleted: true })
    if (!loadedForRestore.ok) return loadedForRestore.error
    const deletedItem = loadedForRestore.item
    if (
      !(await staffHasPermission(session.user.id, deletedItem.venueId, 'feedback.inbox.triage'))
    ) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    if (!deletedItem.deletedAt) {
      return NextResponse.json({ item: serialiseFeedbackItem(deletedItem) })
    }
    const actor = feedbackActor(session)
    const restoredHistory = [
      ...parseFeedbackHistory(deletedItem.history),
      feedbackHistoryEntry('RESTORED', actor, { note: 'RESTORED FROM DELETED' }),
    ]
    try {
      const restored = await prisma.feedbackItem.update({
        where: { id: deletedItem.id },
        data: {
          deletedAt: null,
          history: restoredHistory as unknown as Prisma.InputJsonValue,
        },
        include: FEEDBACK_ITEM_INCLUDE,
      })
      return NextResponse.json({ item: serialiseFeedbackItem(restored) })
    } catch {
      return NextResponse.json({ error: 'COULD NOT RESTORE FEEDBACK' }, { status: 500 })
    }
  }

  const hasStatus = hasValue(body, 'status')
  const requestedStatusRaw = hasStatus ? String(body.status ?? '').trim().toUpperCase() : ''
  if (hasStatus && !isFeedbackStatus(requestedStatusRaw)) {
    return NextResponse.json({ error: 'UNKNOWN FEEDBACK STATUS' }, { status: 400 })
  }
  const requestedStatus = hasStatus ? (requestedStatusRaw as FeedbackStatus) : null

  const needsTriage =
    hasValue(body, 'assigneeId') ||
    hasValue(body, 'dueAt') ||
    hasValue(body, 'riskFlag') ||
    hasValue(body, 'riskReason') ||
    hasValue(body, 'note') ||
    hasValue(body, 'followUp') ||
    hasValue(body, 'closeFollowUpId') ||
    hasStatus
  const needsRespond = hasValue(body, 'response') || requestedStatus === 'RESPONDED'

  if (needsTriage) {
    const triageDenied = await guardAccess(session, req, 'feedback.inbox.triage')
    if (triageDenied) return triageDenied
  }
  if (needsRespond) {
    const respondDenied = await guardAccess(session, req, 'feedback.inbox.respond')
    if (respondDenied) return respondDenied
  }

  const loaded = await loadItem(session, req, params.id)
  if (!loaded.ok) return loaded.error
  const { item } = loaded
  if (
    needsTriage &&
    !(await staffHasPermission(session.user.id, item.venueId, 'feedback.inbox.triage'))
  ) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (
    needsRespond &&
    !(await staffHasPermission(session.user.id, item.venueId, 'feedback.inbox.respond'))
  ) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const actor = feedbackActor(session)
  const data: Prisma.FeedbackItemUncheckedUpdateInput = {}
  const entries: FeedbackHistoryEntry[] = []

  // ── Response (requires respond grant) ──────────────────────────────────
  let responseText: string | null = null
  if (hasValue(body, 'response')) {
    if (typeof body.response !== 'string') {
      return NextResponse.json({ error: 'RESPONSE MUST BE TEXT' }, { status: 400 })
    }
    responseText = cleanFeedbackText(body.response, 4000)
    if (!responseText) return NextResponse.json({ error: 'RESPONSE TEXT IS REQUIRED' }, { status: 400 })
  }

  // ── Explicit status transition ─────────────────────────────────────────
  let nextStatus: FeedbackStatus | null = null
  if (requestedStatus && requestedStatus !== item.status) {
    if (!canTransition(item.status as FeedbackStatus, requestedStatus)) {
      return NextResponse.json(
        { error: `CANNOT MOVE FEEDBACK FROM ${item.status} TO ${requestedStatus}` },
        { status: 409 },
      )
    }
    nextStatus = requestedStatus
  }

  // Logging a response moves an earlier-stage item to RESPONDED. A resolved or
  // archived item keeps its status (the response is still recorded).
  if (responseText && !nextStatus) {
    if (item.status === 'RESPONDED') {
      nextStatus = null
    } else if (canTransition(item.status as FeedbackStatus, 'RESPONDED')) {
      nextStatus = 'RESPONDED'
    }
  }
  if (nextStatus) {
    data.status = nextStatus
    entries.push(
      feedbackHistoryEntry('STATUS', actor, {
        from: item.status,
        to: nextStatus,
      }),
    )
  }

  // ── Assignee ───────────────────────────────────────────────────────────
  if (hasValue(body, 'assigneeId')) {
    const rawAssignee = body.assigneeId
    if (rawAssignee !== null && typeof rawAssignee !== 'string') {
      return NextResponse.json({ error: 'ASSIGNEE MUST BE A STAFF ID OR NULL' }, { status: 400 })
    }
    const nextAssigneeId = typeof rawAssignee === 'string' ? rawAssignee.trim() || null : null
    if (nextAssigneeId !== (item.assigneeId ?? null)) {
      let nextLabel = 'UNASSIGNED'
      if (nextAssigneeId) {
        const staff = await prisma.staff.findFirst({
          where: { id: nextAssigneeId, venueId: item.venueId, deletedAt: null },
          select: { id: true, firstName: true, lastName: true },
        })
        if (!staff) {
          return NextResponse.json({ error: 'UNKNOWN ASSIGNEE FOR THIS VENUE' }, { status: 400 })
        }
        nextLabel = actorLabel(staff)
      }
      data.assigneeId = nextAssigneeId
      entries.push(
        feedbackHistoryEntry('ASSIGNED', actor, {
          from: actorLabel(item.assignee),
          to: nextLabel,
        }),
      )
    }
  }

  // ── Due date ───────────────────────────────────────────────────────────
  if (hasValue(body, 'dueAt')) {
    const rawDue = body.dueAt
    if (rawDue !== null && typeof rawDue !== 'string') {
      return NextResponse.json({ error: 'DUE DATE MUST BE YYYY-MM-DD OR NULL' }, { status: 400 })
    }
    let resolvedDue: string | null = null
    if (rawDue && rawDue.trim()) {
      resolvedDue = parseFeedbackDay(rawDue.trim())
      if (!resolvedDue) {
        return NextResponse.json({ error: 'DUE DATE MUST BE A VALID YYYY-MM-DD DAY' }, { status: 400 })
      }
    }
    const currentDue = feedbackDayKey(item.dueAt) || null
    if (resolvedDue !== currentDue) {
      data.dueAt = resolvedDue ? new Date(`${resolvedDue}T00:00:00.000Z`) : null
      entries.push(
        feedbackHistoryEntry('DUE', actor, {
          ...(resolvedDue ? { dueAt: resolvedDue } : {}),
          note: resolvedDue ? `DUE ${resolvedDue}` : 'DUE DATE CLEARED',
        }),
      )
    }
  }

  // ── Risk wording flag ──────────────────────────────────────────────────
  if (hasValue(body, 'riskFlag') || hasValue(body, 'riskReason')) {
    let nextFlag = Boolean(item.riskFlag)
    if (hasValue(body, 'riskFlag')) {
      if (typeof body.riskFlag !== 'boolean') {
        return NextResponse.json({ error: 'RISK FLAG MUST BE TRUE OR FALSE' }, { status: 400 })
      }
      nextFlag = body.riskFlag
    } else if (hasValue(body, 'riskReason')) {
      nextFlag = Boolean(cleanFeedbackLine(body.riskReason, 300))
    }
    const nextReason = nextFlag
      ? manualRiskReason(body.riskReason, item.riskFlag ? item.riskReason : null)
      : null
    if (nextFlag !== Boolean(item.riskFlag) || nextReason !== (item.riskReason ?? null)) {
      data.riskFlag = nextFlag
      data.riskReason = nextReason
      entries.push(
        feedbackHistoryEntry('RISK', actor, {
          to: nextFlag ? 'FLAGGED' : 'CLEARED',
          note: nextFlag
            ? nextReason ?? DEFAULT_RISK_REASON
            : 'RISK FLAG CLEARED (NOT A CONFIRMED INCIDENT)',
        }),
      )
    }
  }

  // ── Note ───────────────────────────────────────────────────────────────
  if (hasValue(body, 'note')) {
    if (typeof body.note !== 'string') {
      return NextResponse.json({ error: 'NOTE MUST BE TEXT' }, { status: 400 })
    }
    const cleanNote = cleanFeedbackText(body.note, 4000)
    if (!cleanNote) return NextResponse.json({ error: 'NOTE TEXT IS REQUIRED' }, { status: 400 })
    entries.push(feedbackHistoryEntry('NOTE', actor, { note: cleanNote }))
  }

  // ── Follow-up raise / close ────────────────────────────────────────────
  if (hasValue(body, 'followUp')) {
    const rawFollow = body.followUp
    if (!rawFollow || typeof rawFollow !== 'object' || Array.isArray(rawFollow)) {
      return NextResponse.json({ error: 'FOLLOW-UP MUST HAVE A NOTE' }, { status: 400 })
    }
    const follow = rawFollow as Record<string, unknown>
    if (typeof follow.note !== 'string') {
      return NextResponse.json({ error: 'FOLLOW-UP NOTE IS REQUIRED' }, { status: 400 })
    }
    const followNote = cleanFeedbackText(follow.note, 2000)
    if (!followNote) return NextResponse.json({ error: 'FOLLOW-UP NOTE IS REQUIRED' }, { status: 400 })
    let dueDay: string | null = null
    if (follow.dueAt != null && String(follow.dueAt).trim() !== '') {
      dueDay = parseFeedbackDay(follow.dueAt)
      if (!dueDay) {
        return NextResponse.json({ error: 'FOLLOW-UP DUE DATE MUST BE A VALID YYYY-MM-DD DAY' }, { status: 400 })
      }
    }
    const followUpId = newFollowUpId()
    entries.push(
      feedbackHistoryEntry('FOLLOW_UP', actor, {
        note: followNote,
        followUpId,
        ...(dueDay ? { dueAt: dueDay } : {}),
      }),
    )
  }

  if (hasValue(body, 'closeFollowUpId')) {
    if (typeof body.closeFollowUpId !== 'string' || !body.closeFollowUpId.trim()) {
      return NextResponse.json({ error: 'FOLLOW-UP ID IS REQUIRED' }, { status: 400 })
    }
    const followUpId = body.closeFollowUpId.trim()
    const isOpen = openFollowUps(item.history).some((followUp) => followUp.id === followUpId)
    if (!isOpen) {
      return NextResponse.json({ error: 'UNKNOWN OR ALREADY CLOSED FOLLOW-UP' }, { status: 400 })
    }
    const closeNote = typeof body.closeNote === 'string' ? cleanFeedbackText(body.closeNote, 2000) : ''
    entries.push(
      feedbackHistoryEntry('FOLLOW_UP_CLOSED', actor, {
        followUpId,
        ...(closeNote ? { note: closeNote } : {}),
      }),
    )
  }

  if (responseText) {
    entries.push(feedbackHistoryEntry('RESPONSE', actor, { note: responseText }))
  }

  if (entries.length === 0) {
    // A recognised payload that changes nothing is a harmless no-op.
    return NextResponse.json({ item: serialiseFeedbackItem(item) })
  }

  const nextHistory = [...parseFeedbackHistory(item.history), ...entries]
  data.history = nextHistory as unknown as Prisma.InputJsonValue

  try {
    const updated = await prisma.feedbackItem.update({
      where: { id: item.id },
      data,
      include: FEEDBACK_ITEM_INCLUDE,
    })
    return NextResponse.json({ item: serialiseFeedbackItem(updated) })
  } catch {
    return NextResponse.json({ error: 'COULD NOT UPDATE FEEDBACK' }, { status: 500 })
  }
}

/** DELETE /api/admin/feedback/[id] — soft delete, history retained. */
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'feedback.inbox.triage')
  if (denied) return denied

  const loaded = await loadItem(session, req, params.id)
  if (!loaded.ok) return loaded.error
  const { item } = loaded
  if (!(await staffHasPermission(session.user.id, item.venueId, 'feedback.inbox.triage'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const actor = feedbackActor(session)
  const history = [
    ...parseFeedbackHistory(item.history),
    feedbackHistoryEntry('DELETED', actor, { note: 'SOFT DELETED' }),
  ]
  await prisma.feedbackItem.update({
    where: { id: item.id },
    data: {
      deletedAt: new Date(),
      history: history as unknown as Prisma.InputJsonValue,
    },
  })
  return NextResponse.json({ ok: true, id: item.id })
}
