import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { canAccessAtVenue, guardAccess, staffHasPermission } from '@/lib/permissions'
import { getAccessibleVenueIds, requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { liveSharedVenueIdsForStaff } from '@/lib/staff-venues.server'
import { resolveClockPosition } from '@/lib/clock-position.server'
import { liveSharedSwiftPosFamilyVenueIds } from '@/lib/clock-transfer.server'
import {
  buildClockTransferWrites,
  clockSessionDateKey,
  evaluateClockTransfer,
  isClockPositionAvailableAtVenue,
  isLiveStaffSharePair,
} from '@/lib/clock-transfer'

const STAFF_SELECT = {
  id: true,
  venueId: true,
  deletedAt: true,
  workProfile: true,
  isActive: true,
} as const

function isUniqueConstraintError(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      (error as { code?: unknown }).code === 'P2002',
  )
}

// POST { toVenueId, positionId?, reason? } — move a completed clock session to
// a linked venue in place (#542). Zero schema change: the move and its audit
// rows are written in one transaction as existing `TimeClockEdit` rows. An
// optional `positionId` (string | null) overrides the destination roster role
// (#580); omitted means keep auto-resolving it. SwiftPOS vendor identity and
// the SwiftPOS location snapshot are never touched.
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.clocks.transfer')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as {
    toVenueId?: unknown
    reason?: unknown
    positionId?: unknown
  } | null
  const toVenueId = typeof body?.toVenueId === 'string' ? body.toVenueId.trim() : ''
  if (!toVenueId) {
    return NextResponse.json({ error: 'TRANSFER VENUE IS REQUIRED' }, { status: 400 })
  }
  const reason = typeof body?.reason === 'string' ? body.reason.trim() || null : null
  const hasPositionSelection = Boolean(
    body &&
      typeof body === 'object' &&
      Object.prototype.hasOwnProperty.call(body, 'positionId') &&
      body.positionId !== undefined,
  )
  let explicitPositionId: string | null | undefined
  if (hasPositionSelection) {
    if (body?.positionId === null) {
      explicitPositionId = null
    } else if (typeof body?.positionId === 'string') {
      explicitPositionId = body.positionId.trim() || null
    } else {
      return NextResponse.json(
        { error: 'INVALID ROLE SELECTION', code: 'INVALID_POSITION' },
        { status: 400 },
      )
    }
  }

  const existing = await prisma.timeClock.findUnique({
    where: { id: params.id },
    include: { staff: { select: STAFF_SELECT } },
  })
  if (!existing || existing.deletedAt) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  // Source venue scope: a manager may only move clocks at their active venue;
  // an admin only at an accessible venue (#326). The source grant is checked
  // explicitly as well as through the route guard at the manager's active
  // venue, so both source and destination grants are required.
  const scoped = requireScopedVenueId(session, req, existing.venueId)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.clocks.transfer'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await canAccessAtVenue(session, existing.venueId, 'team.clocks.transfer'))) {
    return NextResponse.json(
      { error: 'TRANSFER ACCESS IS REQUIRED AT THE SOURCE VENUE' },
      { status: 403 },
    )
  }
  if (!getAccessibleVenueIds(session).includes(toVenueId)) {
    return NextResponse.json({ error: 'VENUE NOT AVAILABLE TO THIS SESSION' }, { status: 403 })
  }
  if (!(await canAccessAtVenue(session, toVenueId, 'team.clocks.transfer'))) {
    return NextResponse.json(
      { error: 'TRANSFER ACCESS IS REQUIRED AT THE DESTINATION VENUE' },
      { status: 403 },
    )
  }

  const [sourceVenue, destinationVenue] = await Promise.all([
    prisma.venue.findUnique({
      where: { id: existing.venueId },
      select: { id: true, name: true, timezone: true },
    }),
    prisma.venue.findUnique({
      where: { id: toVenueId },
      select: { id: true, name: true, isActive: true, deletedAt: true, timezone: true },
    }),
  ])

  const staff = existing.staff
  const [sharedVenueIds, familyIds] = await Promise.all([
    liveSharedVenueIdsForStaff(staff.id),
    liveSharedSwiftPosFamilyVenueIds(existing.venueId),
  ])
  const staffSharePair = isLiveStaffSharePair({
    homeVenueId: staff.venueId,
    sharedVenueIds,
    sourceVenueId: existing.venueId,
    destinationVenueId: toVenueId,
  })
  const staffHasDestinationAccess =
    staff.venueId === toVenueId || sharedVenueIds.includes(toVenueId)
  const sameSwiftPosFamily =
    toVenueId !== existing.venueId &&
    (Array.isArray(familyIds) ? familyIds : []).includes(toVenueId)

  let duplicateAtDestination = false
  if (existing.swiftPosClockId) {
    const duplicate = await prisma.timeClock.findFirst({
      where: {
        venueId: toVenueId,
        swiftPosClockId: existing.swiftPosClockId,
        id: { not: existing.id },
      },
      select: { id: true },
    })
    duplicateAtDestination = Boolean(duplicate)
  }

  const sessionDateKey = clockSessionDateKey(existing.clockIn, sourceVenue?.timezone)
  const sessionDate = sessionDateKey ? new Date(`${sessionDateKey}T00:00:00.000Z`) : null
  const closedWhere = (venueId: string) => ({
    venueId,
    status: 'CLOSED',
    deletedAt: null,
    ...(sessionDate
      ? { startDate: { lte: sessionDate }, endDate: { gte: sessionDate } }
      : {}),
  })
  const [closedSource, closedDestination] = sessionDate
    ? await Promise.all([
        prisma.payPeriod.findFirst({
          where: closedWhere(existing.venueId),
          select: { id: true },
        }),
        prisma.payPeriod.findFirst({
          where: closedWhere(toVenueId),
          select: { id: true },
        }),
      ])
    : [null, null]

  const evaluation = evaluateClockTransfer({
    clock: existing,
    staff: {
      deletedAt: staff.deletedAt,
      workProfile: staff.workProfile,
      isActive: staff.isActive,
      hasDestinationAccess: staffHasDestinationAccess,
    },
    toVenueId,
    destination: destinationVenue,
    sourceVenueName: sourceVenue?.name ?? null,
    sameSwiftPosFamily,
    staffSharePair,
    duplicateAtDestination,
    closedPeriod: {
      source: Boolean(closedSource),
      destination: Boolean(closedDestination),
    },
  })
  if (evaluation.blockers.length > 0) {
    const blocker = evaluation.blockers[0]
    return NextResponse.json({ error: blocker.message, code: blocker.code }, { status: 409 })
  }

  // An explicit role choice must be an active, non-deleted position owned by
  // the destination venue (never trust the client). Without one, keep
  // re-resolving the destination role from the destination venue's roster — no
  // shift for that day falls back to no position (base rate).
  let nextPositionId: string | null
  if (hasPositionSelection) {
    if (explicitPositionId) {
      const position = await prisma.position.findUnique({
        where: { id: explicitPositionId },
        select: { id: true, venueId: true, isActive: true, deletedAt: true },
      })
      if (!isClockPositionAvailableAtVenue(position, toVenueId)) {
        return NextResponse.json(
          {
            error: 'SELECTED ROLE IS NOT AVAILABLE AT THE DESTINATION VENUE',
            code: 'POSITION_NOT_AVAILABLE_AT_VENUE',
          },
          { status: 400 },
        )
      }
      nextPositionId = explicitPositionId
    } else {
      nextPositionId = null
    }
  } else {
    nextPositionId = await resolveClockPosition(
      existing.staffId,
      toVenueId,
      existing.clockIn,
    )
  }
  const writes = buildClockTransferWrites({
    clock: {
      venueId: existing.venueId,
      positionId: existing.positionId ?? null,
      approvalStatus: existing.approvalStatus,
    },
    toVenueId,
    nextPositionId,
    reason,
  })

  try {
    const updated = await prisma.$transaction(async (tx) => {
      // Conditional on the source venue still being the one we pre-checked, so
      // two concurrent transfers cannot both pass pre-checks and write duplicate
      // audit rows. Only the winner creates audit rows.
      const result = await tx.timeClock.updateMany({
        where: { id: existing.id, venueId: existing.venueId, deletedAt: null },
        data: writes.update,
      })
      if (result.count !== 1) return null
      for (const row of writes.audit) {
        await tx.timeClockEdit.create({
          data: {
            timeClockId: existing.id,
            editedById: session.user.id,
            field: row.field,
            oldValue: row.oldValue,
            newValue: row.newValue,
          },
        })
      }
      return tx.timeClock.findUnique({ where: { id: existing.id } })
    })
    if (!updated) {
      return NextResponse.json(
        {
          error: 'THIS CLOCK WAS ALREADY TRANSFERRED OR CHANGED — RELOAD AND TRY AGAIN',
          code: 'TRANSFER_CONFLICT',
        },
        { status: 409 },
      )
    }
    return NextResponse.json(updated)
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      const destinationName = (destinationVenue?.name?.trim() || toVenueId).toUpperCase()
      return NextResponse.json(
        { error: `CLOCK ALREADY EXISTS AT ${destinationName}`, code: 'DUPLICATE_CLOCK' },
        { status: 409 },
      )
    }
    console.error('Clock transfer failed:', error)
    return NextResponse.json({ error: 'TRANSFER FAILED' }, { status: 500 })
  }
}
