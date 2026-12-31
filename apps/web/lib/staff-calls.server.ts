// Server half of staff call logging (#665) — Prisma-backed, never imported by a
// client component. Calls are always venue-scoped to where they were logged and
// the target must be in that venue's worker directory scope.

import { prisma } from '@hospo-ops/db'
import { operationalStaffWhere } from '@/lib/staff-profile'
import { staffShareSourceVenueIds, staffVenueAccessWhere } from '@/lib/staff-venues.server'
import {
  STAFF_CALL_HISTORY_LIMIT,
  validateStaffCallInput,
  type StaffCallView,
} from '@/lib/staff-calls'

function personName(firstName: string, lastName: string): string {
  return `${firstName} ${lastName}`.trim()
}

export interface CreateStaffCallInput {
  venueId: string
  /** The person called. */
  staffId: string
  /** The caller — always from the session, never from a request body. */
  calledById: string
  calledAt?: unknown
  note?: unknown
  /** Injectable clock for tests. */
  now?: Date
}

export type CreateStaffCallResult =
  | { ok: true; call: StaffCallView }
  | { ok: false; status: 404 | 422; error: string }

/**
 * Create one call log at `venueId` by `calledById` for `staffId`. The target
 * must be an operational staff member in the venue directory scope (home or
 * live shared-in; ADMIN_ONLY excluded; never self).
 */
export async function createStaffCall(
  input: CreateStaffCallInput,
): Promise<CreateStaffCallResult> {
  const validation = validateStaffCallInput(
    { calledAt: input.calledAt, note: input.note },
    input.now,
  )
  if (!validation.ok) return { ok: false, status: 422, error: validation.error }

  if (input.staffId === input.calledById) {
    return { ok: false, status: 404, error: 'STAFF NOT FOUND' }
  }

  const sourceVenueIds = await staffShareSourceVenueIds()
  const target = await prisma.staff.findFirst({
    where: {
      id: input.staffId,
      deletedAt: null,
      NOT: { id: input.calledById },
      ...operationalStaffWhere(),
      ...staffVenueAccessWhere([input.venueId], sourceVenueIds),
    },
    select: { id: true, venueId: true },
  })
  if (!target) return { ok: false, status: 404, error: 'STAFF NOT FOUND' }

  const caller = await prisma.staff.findUnique({
    where: { id: input.calledById },
    select: { firstName: true, lastName: true },
  })
  if (!caller) return { ok: false, status: 422, error: 'CALLER NOT FOUND' }

  const created = await prisma.staffCall.create({
    data: {
      venueId: input.venueId,
      staffId: target.id,
      calledById: input.calledById,
      calledAt: validation.calledAt,
      note: validation.note,
    },
    select: {
      id: true,
      staffId: true,
      calledById: true,
      calledAt: true,
      note: true,
    },
  })

  return {
    ok: true,
    call: {
      id: created.id,
      staffId: created.staffId,
      calledById: created.calledById,
      calledByName: personName(caller.firstName, caller.lastName),
      calledAt: created.calledAt.toISOString(),
      note: created.note ?? null,
    },
  }
}

/** Recent venue-scoped, non-deleted calls about one person, newest first. */
export async function listStaffCallsForVenue(
  venueId: string,
  staffId: string,
  limit: number = STAFF_CALL_HISTORY_LIMIT,
): Promise<StaffCallView[]> {
  const rows = await prisma.staffCall.findMany({
    where: { venueId, staffId, deletedAt: null },
    select: {
      id: true,
      staffId: true,
      calledById: true,
      calledAt: true,
      note: true,
      calledBy: { select: { firstName: true, lastName: true } },
    },
    orderBy: { calledAt: 'desc' },
    take: limit,
  })
  return rows.map((row) => ({
    id: row.id,
    staffId: row.staffId,
    calledById: row.calledById,
    calledByName: personName(row.calledBy.firstName, row.calledBy.lastName),
    calledAt: row.calledAt.toISOString(),
    note: row.note ?? null,
  }))
}
