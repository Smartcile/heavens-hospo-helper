import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma, Prisma } from '@hospo-ops/db'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import {
  approvalLockFields,
  describeWindows,
  entryWindows,
  normaliseWindows,
  restoreSnapshot,
  type AvailabilityType,
} from '@/lib/availability'
import { mirrorAvailabilityCommentNotes } from '@/lib/availability-comments.server'
import { formatDateKey } from '@/lib/scheduling'
import { formatDateDMY } from '@/lib/date-nav'
import { cancelPendingAvailability, recordAvailabilityLockEvents, supersedeRequestsCoveredBy } from '@/lib/availability.server'

/** A type-aware one-line summary of an availability row, using the shared
 *  window helpers so the comment and the grid cannot describe a day differently. */
function availabilityLabel(row: {
  type: string
  isAllDay: boolean
  startTime: string | null
  endTime: string | null
  segments: unknown
  timeOff: boolean
}): string {
  const type = row.type as AvailabilityType
  const label = row.isAllDay
    ? `ALL DAY ${row.type}`
    : `${row.type} ${describeWindows(
        entryWindows({
          type,
          isAllDay: false,
          startTime: row.startTime,
          endTime: row.endTime,
          windows: normaliseWindows(row.segments ?? []),
        }),
        false,
        type,
      )}`
  return row.timeOff ? `${label} · TIME OFF` : label
}

// Confirm, decline or cancel declared availability. `ids` reviews individual
// days; `seriesId` (+ staffId) reviews every still-pending occurrence of a
// weekly series in one action. DELETE cancels the declaration outright. NOTE
// writes the manager's review note on the resolved days without changing their
// status (a declaration card can correct its note after the fact).
//
// A DECLINE restores a day to the APPROVED state captured before the latest
// declaration (`previousState`), so a manager rejecting a change does not leave
// the day blank. Days with no captured state keep the declined proposal (they
// read DEFAULT) and still get a `declinedAt` stamp. Every restored day gets a
// SYSTEM comment recording what was declined and what it was reverted to.
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.availability.approve')
  if (denied) return denied

  const body = await req.json().catch(() => null) as {
    ids?: string[]
    seriesId?: string
    staffId?: string
    venueId?: string
    action?: 'APPROVE' | 'DECLINE' | 'DELETE' | 'NOTE'
    reviewNote?: string | null
  } | null

  const scoped = requireScopedVenueId(session, req, typeof body?.venueId === 'string' ? body.venueId : null)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: scoped.error === 'VENUE_REQUIRED' ? 400 : 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.availability.approve'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId
  const action = body?.action
  if (action !== 'APPROVE' && action !== 'DECLINE' && action !== 'DELETE' && action !== 'NOTE') {
    return NextResponse.json({ error: 'action must be APPROVE, DECLINE, DELETE or NOTE' }, { status: 400 })
  }

  const ids = Array.isArray(body?.ids) ? body.ids.filter((x): x is string => typeof x === 'string') : []
  if (ids.length === 0 && !(body?.seriesId && body?.staffId)) {
    return NextResponse.json({ error: 'ids or seriesId+staffId are required' }, { status: 400 })
  }

  if (action === 'DELETE') {
    const deleted = await cancelPendingAvailability({
      venueId,
      ids,
      staffId: body?.staffId ?? null,
      seriesId: body?.seriesId ?? null,
      actorId: session.user.id,
    })
    return NextResponse.json({ deleted })
  }

  const where = ids.length > 0
    ? { id: { in: ids } }
    : { seriesId: body!.seriesId!, staffId: body!.staffId! }

  if (action === 'NOTE') {
    const reviewNote = typeof body?.reviewNote === 'string' && body.reviewNote.trim()
      ? body.reviewNote.trim()
      : null
    const result = await prisma.staffAvailability.updateMany({
      where: { ...where, venueId, deletedAt: null },
      data: { reviewNote },
    })
    return NextResponse.json({ updated: result.count })
  }

  const reviewNote = typeof body?.reviewNote === 'string' && body.reviewNote.trim()
    ? body.reviewNote.trim()
    : null
  const approve = action === 'APPROVE'
  const at = new Date()

  if (!approve) {
    // Per-row restore: the `status: 'PENDING'` condition on every write keeps a
    // second manager from double-restoring the same declaration.
    const pending = await prisma.staffAvailability.findMany({
      where: { ...where, venueId, deletedAt: null, status: 'PENDING' },
      select: {
        id: true,
        staffId: true,
        date: true,
        seriesId: true,
        previousState: true,
        type: true,
        isAllDay: true,
        startTime: true,
        endTime: true,
        segments: true,
        timeOff: true,
      },
      orderBy: { date: 'asc' },
    })
    const reverted: string[] = []
    let updated = 0
    for (const row of pending) {
      const dateKey = formatDateKey(row.date)
      const snapshot = restoreSnapshot(row.previousState)
      const audit = { reviewedById: session.user.id, reviewedAt: at, reviewNote }
      if (snapshot) {
        const restored = await prisma.staffAvailability.updateMany({
          where: { id: row.id, venueId, status: 'PENDING', deletedAt: null },
          data: {
            type: snapshot.type,
            isAllDay: snapshot.isAllDay,
            startTime: null,
            endTime: null,
            segments: snapshot.isAllDay
              ? Prisma.DbNull
              : (snapshot.windows as unknown as Prisma.InputJsonValue),
            timeOff: snapshot.timeOff,
            status: 'APPROVED',
            previousState: Prisma.DbNull,
            declinedAt: at,
            ...audit,
          },
        })
        if (restored.count === 0) continue
        updated += 1
        reverted.push(dateKey)
        // The human-readable record of what was declined and what came back.
        // The comment thread keeps it after `declinedAt` is cleared later.
        const requestedLabel = availabilityLabel(row)
        const restoredLabel = availabilityLabel({
          type: snapshot.type,
          isAllDay: snapshot.isAllDay,
          startTime: null,
          endTime: null,
          segments: snapshot.windows,
          timeOff: snapshot.timeOff,
        })
        const commentBody = `DECLINED ${formatDateDMY(dateKey)} — REQUESTED ${requestedLabel}, REVERTED TO ${restoredLabel}${reviewNote ? ` — ${reviewNote}` : ''}`.slice(0, 500)
        await prisma.availabilityComment.create({
          data: {
            venueId,
            staffId: row.staffId,
            date: row.date,
            seriesId: row.seriesId,
            body: commentBody,
            source: 'SYSTEM',
          },
        })
        await mirrorAvailabilityCommentNotes(row.staffId, dateKey)
      } else {
        // No previous state (a brand-new day, a cleared day, or an unreadable
        // snapshot): keep the declined proposal visible, reads DEFAULT.
        const declined = await prisma.staffAvailability.updateMany({
          where: { id: row.id, venueId, status: 'PENDING', deletedAt: null },
          data: {
            status: 'DECLINED',
            previousState: Prisma.DbNull,
            declinedAt: at,
            ...audit,
          },
        })
        if (declined.count === 0) continue
        updated += 1
      }
    }
    return NextResponse.json({ updated, superseded: 0, reverted })
  }

  // Only a single-day declaration locks its row. A series (or a multi-day
  // selection) is protected by the cut-off gate and the edit-request path, so
  // approving one must not lock every occurrence. Declining never locks.
  //
  // The lock write, the confirmed-row read and the LOCK audit event commit in
  // ONE transaction: a failed event insert rolls the approval back rather than
  // leaving an approved-but-unaudited lock behind, and the route never reports
  // success after a partial write.
  const lockSingleDay = ids.length === 1 && !body?.seriesId
  const { result, confirmed } = await prisma.$transaction(async (tx) => {
    const result = await tx.staffAvailability.updateMany({
      where: { ...where, venueId, deletedAt: null, status: 'PENDING' },
      data: {
        status: 'APPROVED',
        reviewedById: session.user.id,
        reviewedAt: at,
        reviewNote,
        // The declaration is now the truth: neither a captured previous state nor
        // a "was declined" marker survives an approval.
        previousState: Prisma.DbNull,
        declinedAt: null,
        ...approvalLockFields(lockSingleDay, session.user.id),
      },
    })

    // Confirming a declaration covers any pending request whose whole target set
    // now sits inside the confirmed dates. Only genuinely APPROVED rows count: a
    // DECLINED occurrence in the same series is not evidence that covers it.
    const confirmed = await tx.staffAvailability.findMany({
      where: { ...where, venueId, deletedAt: null, status: 'APPROVED' },
      select: { staffId: true, date: true },
    })

    // A single-day approval auto-locks the day (see `approvalLockFields`), so it
    // is a real lock writer — record one LOCK event per confirmed row inside the
    // same transaction.
    if (lockSingleDay && result.count > 0) {
      await recordAvailabilityLockEvents(
        confirmed.map((row) => ({
          venueId,
          staffId: row.staffId,
          date: formatDateKey(row.date),
          action: 'LOCK' as const,
          actorId: session.user.id,
        })),
        tx,
      )
    }

    return { result, confirmed }
  })

  let superseded = 0
  const byStaff = new Map<string, string[]>()
  for (const row of confirmed) {
    const dates = byStaff.get(row.staffId) ?? []
    dates.push(formatDateKey(row.date))
    byStaff.set(row.staffId, dates)
  }
  for (const [staffId, dates] of byStaff) {
    superseded += await supersedeRequestsCoveredBy({ staffId, venueId, dates, actorId: session.user.id })
  }

  return NextResponse.json({ updated: result.count, superseded })
}
