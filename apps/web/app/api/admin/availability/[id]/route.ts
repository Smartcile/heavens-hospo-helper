import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { sessionCanAccessVenue } from '@/lib/venue-scope'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { leaveProcessedCommentBody, normaliseLeaveNote } from '@/lib/availability-leave'
import { recordAvailabilityLockEvents } from '@/lib/availability.server'
import { formatDateKey } from '@/lib/scheduling'
import { isOperationalWorkProfile } from '@/lib/staff-profile'

// Notes, review note + day-level lock for one availability row, plus the
// approved-leave "paid / entered externally" marker (#270).
//
// `notes` and `reviewNote` are always writable — including on a locked or past
// day — so a manager and worker can keep communicating without changing
// availability. `locked` sets/clears the three lock fields; a locked day never
// accepts an availability write until it is unlocked. `leaveProcessed` stamps
// (or clears) the processed marker on an APPROVED time-off day and appends a
// SYSTEM comment as its audit trail.
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.availability.edit')
  if (denied) return denied

  const body = await req.json().catch(() => null) as {
    notes?: string | null
    reviewNote?: string | null
    locked?: boolean
    lockedReason?: string | null
    leaveProcessed?: boolean
    leaveProcessedNote?: string | null
  } | null

  const row = await prisma.staffAvailability.findUnique({ where: { id: params.id } })
  if (!row || row.deletedAt) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  if (!sessionCanAccessVenue(session, row.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, row.venueId, 'team.availability.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  // #421: ADMIN_ONLY profiles are not rostered — their availability rows are
  // historical and cannot be edited from the roster side.
  if (row.staffId) {
    const staff = await prisma.staff.findFirst({
      where: { id: row.staffId, deletedAt: null },
      select: { workProfile: true },
    })
    if (staff && !isOperationalWorkProfile(staff.workProfile)) {
      return NextResponse.json({ error: 'ADMIN ACCESS ONLY PROFILES ARE NOT ROSTERED' }, { status: 400 })
    }
  }

  const data: {
    notes?: string | null
    reviewNote?: string | null
    lockedAt?: Date | null
    lockedById?: string | null
    lockedReason?: string | null
    leaveProcessedAt?: Date | null
    leaveProcessedById?: string | null
    leaveProcessedNote?: string | null
  } = {}

  if ('notes' in (body ?? {})) {
    data.notes = typeof body?.notes === 'string' ? body.notes.trim() || null : null
  }

  // A review note is a manager annotation, not an approval decision — writing
  // it never restamps reviewedAt/reviewedById and never touches status/lock.
  if ('reviewNote' in (body ?? {})) {
    data.reviewNote = typeof body?.reviewNote === 'string' ? body.reviewNote.trim() || null : null
  }

  if (typeof body?.locked === 'boolean') {
    if (body.locked) {
      data.lockedAt = new Date()
      data.lockedById = session.user.id
      data.lockedReason = typeof body.lockedReason === 'string' ? body.lockedReason.trim() || null : null
    } else {
      data.lockedAt = null
      data.lockedById = null
      data.lockedReason = null
    }
  }

  // Only an APPROVED time-off day is the leave record; anything else has
  // nothing to pay or log externally. UNDO may clear a stale marker anywhere.
  const leaveAction: 'PROCESS' | 'UNDO' | null =
    typeof body?.leaveProcessed === 'boolean' ? (body.leaveProcessed ? 'PROCESS' : 'UNDO') : null
  if (leaveAction === 'PROCESS') {
    if (!row.timeOff || row.status !== 'APPROVED') {
      return NextResponse.json({ error: 'NOT AN APPROVED TIME OFF DAY' }, { status: 400 })
    }
    data.leaveProcessedAt = new Date()
    data.leaveProcessedById = session.user.id
    data.leaveProcessedNote = normaliseLeaveNote(body?.leaveProcessedNote)
  } else if (leaveAction === 'UNDO') {
    data.leaveProcessedAt = null
    data.leaveProcessedById = null
    data.leaveProcessedNote = null
  }

  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: 'NOTHING TO UPDATE' }, { status: 400 })
  }

  // The marker write and its audit comment commit together: a failed comment
  // must never leave an unaudited paid/external marker behind (and an UNDO's
  // comment is only meaningful once the marker is really cleared).
  const updated = await prisma.$transaction(async (tx) => {
    const rowUpdate = await tx.staffAvailability.update({ where: { id: params.id }, data })
    // Lock/unlock are day-level actions: record the audit event in the same
    // transaction as the columns so history cannot lag behind the row. A
    // re-lock of an already-locked day updates the reason but is not a new
    // LOCK action, so it does not inflate the history count.
    if (typeof body?.locked === 'boolean') {
      const action = body.locked
        ? (row.lockedAt ? null : 'LOCK' as const)
        : (row.lockedAt ? 'UNLOCK' as const : null)
      if (action) {
        await recordAvailabilityLockEvents(
          [{
            venueId: row.venueId,
            staffId: row.staffId,
            date: formatDateKey(row.date),
            action,
            actorId: session.user.id,
            reason: action === 'LOCK' ? data.lockedReason ?? null : null,
          }],
          tx,
        )
      }
    }
    if (leaveAction) {
      // Audit only: deliberately NOT mirrored onto `StaffAvailability.notes`, so
      // a pay-processing event can never overwrite a worker/manager note in the
      // grid and month cells. The thread keeps the full history.
      await tx.availabilityComment.create({
        data: {
          venueId: row.venueId,
          staffId: row.staffId,
          date: row.date,
          seriesId: row.seriesId,
          body: leaveProcessedCommentBody(leaveAction, body?.leaveProcessedNote),
          source: 'SYSTEM',
          authorId: session.user.id,
        },
      })
    }
    return rowUpdate
  })

  return NextResponse.json({
    success: true,
    locked: !!updated.lockedAt,
    notes: updated.notes,
    reviewNote: updated.reviewNote,
    leaveProcessedAt: updated.leaveProcessedAt ? updated.leaveProcessedAt.toISOString() : null,
    leaveProcessedById: updated.leaveProcessedById ?? null,
    leaveProcessedNote: updated.leaveProcessedNote ?? null,
  })
}
