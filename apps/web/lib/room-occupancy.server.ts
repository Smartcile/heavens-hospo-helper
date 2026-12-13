// Server half of the room-occupancy guard (#305).
//
// One batched lookup answers "who occupies this room family?" for every write
// path: imported iVvy CalendarEvents (sessions + blockouts), live local
// Bookings and live local BEO Events. The family rule lives in the pure
// `area-combinations.ts` `occupancyFamily()`, and the interval/status rules live
// in `room-occupancy.ts`; this file only does the four queries, filters the
// candidates to the exact half-open overlap, and builds the 409 contract.

import { prisma, type Prisma } from '@hospo-ops/db'
import { occupancyFamily, type AreaLinkRow } from '@/lib/area-combinations'
import {
  OCCUPYING_BOOKING_STATUSES,
  OCCUPYING_EVENT_STATUSES,
  calendarEventRange,
  formatWallClock,
  isBookingOccupying,
  rangesOverlap,
  validateOccupancyOverride,
  wallClockRange,
  type WallClockRange,
} from '@/lib/room-occupancy'

export type RoomBlockerSource = 'IVVY' | 'BOOKING' | 'EVENT'

export interface RoomBlocker {
  source: RoomBlockerSource
  id: string
  roomId: string
  roomName: string
  title: string
  /** "YYYY-MM-DD HH:mm" venue wall clock. */
  startsAt: string
  endsAt: string
  allDay: boolean
  href: string
}

export interface RoomBlockersResult {
  area: AreaLinkRow | null
  blockers: RoomBlocker[]
}

export interface OccupancyExclude {
  bookingIds?: string[]
  eventIds?: string[]
}

export interface RoomBlockerQuery {
  areaId: string
  /** Target start day, "YYYY-MM-DD". */
  dateKey: string
  startTime: string | null
  endTime: string | null
  /**
   * The venue making the request. When it is not the room's owner, blocker
   * titles are redacted (a shared room must not leak the source's customer or
   * event names — #321/#322). Omitted means unknown → fail closed.
   */
  actingVenueId?: string
  exclude?: OccupancyExclude
}

const HREFS: Record<RoomBlockerSource, string> = {
  IVVY: '/admin/calendar',
  BOOKING: '/admin/ops?tab=bookings',
  EVENT: '/admin/events?tab=events',
}

function dateAtUtcMidnight(ms: number): Date {
  const d = new Date(ms)
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))
}

/**
 * Find every blocker in the room family that overlaps the target window.
 * Fixed four queries: area + family links, iVvy events, bookings, BEO events.
 * Exact overlap is decided in memory by `rangesOverlap`, so the SQL day-window
 * prefilters can never create a false block on their own.
 */
export async function findRoomBlockers(input: RoomBlockerQuery): Promise<RoomBlockersResult> {
  const area = await prisma.area.findFirst({
    where: { id: input.areaId, deletedAt: null },
    select: {
      id: true,
      name: true,
      venueId: true,
      components: {
        where: { deletedAt: null, componentArea: { deletedAt: null } },
        orderBy: { sortOrder: 'asc' },
        select: { componentArea: { select: { id: true, name: true } } },
      },
      partOfCombinations: {
        where: { deletedAt: null, combinationArea: { deletedAt: null } },
        select: { combinationArea: { select: { id: true, name: true } } },
      },
    },
  })
  if (!area) return { area: null, blockers: [] }
  // Fail closed: an unknown acting venue is treated as a non-owner.
  const redactTitles = !input.actingVenueId || area.venueId !== input.actingVenueId
  const bookingTitle = redactTitles ? 'RESERVED' : null
  const otherTitle = redactTitles ? 'BLOCKED' : null

  const family = occupancyFamily(
    { id: area.id, name: area.name },
    area.components.map((link) => link.componentArea),
    area.partOfCombinations.map((link) => link.combinationArea),
  )
  const familyIds = family.map((room) => room.id)
  const familyName = new Map(family.map((room) => [room.id, room.name] as const))
  const target = wallClockRange(input.dateKey, input.startTime, input.endTime)
  const startDay = dateAtUtcMidnight(target.startMs)
  const endDay = dateAtUtcMidnight(target.endMs - 1)
  // One day earlier than the target start, so an overnight row that began the
  // previous evening is still a candidate (its end rolls into the target day).
  // Exact overlap is decided below; this bound can only over-fetch.
  const candidateStartDay = new Date(startDay.getTime() - 86_400_000)

  const excludeBookingIds = input.exclude?.bookingIds ?? []
  const excludeEventIds = input.exclude?.eventIds ?? []

  const [ivvyEvents, bookings, beoEvents] = await Promise.all([
    prisma.calendarEvent.findMany({
      where: {
        deletedAt: null,
        source: 'IVVY',
        areaId: { in: familyIds },
        startsAt: { lt: new Date(target.endMs) },
        OR: [{ endsAt: null }, { endsAt: { gt: new Date(target.startMs) } }],
      },
      select: {
        id: true,
        title: true,
        startsAt: true,
        endsAt: true,
        allDay: true,
        areaId: true,
        area: { select: { name: true } },
      },
    }),
    prisma.booking.findMany({
      where: {
        deletedAt: null,
        areaId: { in: familyIds },
        status: { in: [...OCCUPYING_BOOKING_STATUSES] },
        date: { gte: candidateStartDay, lte: endDay },
        ...(excludeBookingIds.length > 0 ? { id: { notIn: excludeBookingIds } } : {}),
      },
      select: {
        id: true,
        contactName: true,
        date: true,
        startTime: true,
        endTime: true,
        status: true,
        areaId: true,
        area: { select: { name: true } },
      },
    }),
    prisma.event.findMany({
      where: {
        deletedAt: null,
        status: { in: [...OCCUPYING_EVENT_STATUSES] },
        eventDate: { gte: candidateStartDay, lte: endDay },
        ...(excludeEventIds.length > 0 ? { id: { notIn: excludeEventIds } } : {}),
        OR: [
          { areaId: { in: familyIds } },
          {
            areaId: null,
            setup: { deletedAt: null, areaId: { in: familyIds } },
          },
        ],
      },
      select: {
        id: true,
        name: true,
        eventDate: true,
        startTime: true,
        endTime: true,
        areaId: true,
        area: { select: { name: true } },
        setup: { select: { areaId: true, area: { select: { name: true } } } },
      },
    }),
  ])

  const rows: Array<{ startMs: number; source: RoomBlockerSource; title: string; blocker: RoomBlocker }> = []

  for (const event of ivvyEvents) {
    if (!event.areaId) continue
    const range = calendarEventRange(event)
    if (!rangesOverlap(target, range)) continue
    const title = otherTitle ?? event.title
    rows.push({
      startMs: range.startMs,
      source: 'IVVY',
      title,
      blocker: {
        source: 'IVVY',
        id: event.id,
        roomId: event.areaId,
        roomName: event.area?.name ?? familyName.get(event.areaId) ?? event.areaId,
        title,
        startsAt: range.startKey,
        endsAt: range.endKey,
        allDay: event.allDay,
        href: HREFS.IVVY,
      },
    })
  }

  for (const booking of bookings) {
    if (!booking.areaId) continue
    if (!isBookingOccupying(booking.status)) continue
    const range = wallClockRange(
      booking.date.toISOString().slice(0, 10),
      booking.startTime,
      booking.endTime,
    )
    if (!rangesOverlap(target, range)) continue
    const title = bookingTitle ?? booking.contactName
    rows.push({
      startMs: range.startMs,
      source: 'BOOKING',
      title,
      blocker: {
        source: 'BOOKING',
        id: booking.id,
        roomId: booking.areaId,
        roomName: booking.area?.name ?? familyName.get(booking.areaId) ?? booking.areaId,
        title,
        startsAt: range.startKey,
        endsAt: range.endKey,
        allDay: false,
        href: HREFS.BOOKING,
      },
    })
  }

  for (const event of beoEvents) {
    const roomId = event.areaId ?? event.setup?.areaId ?? null
    if (!roomId || !familyIds.includes(roomId)) continue
    const range = wallClockRange(
      event.eventDate.toISOString().slice(0, 10),
      event.startTime,
      event.endTime,
    )
    if (!rangesOverlap(target, range)) continue
    const roomName =
      event.area?.name ??
      event.setup?.area?.name ??
      familyName.get(roomId) ??
      roomId
    rows.push({
      startMs: range.startMs,
      source: 'EVENT',
      title: otherTitle ?? event.name,
      blocker: {
        source: 'EVENT',
        id: event.id,
        roomId,
        roomName,
        title: otherTitle ?? event.name,
        startsAt: range.startKey,
        endsAt: range.endKey,
        allDay: !event.startTime && !event.endTime,
        href: HREFS.EVENT,
      },
    })
  }

  rows.sort(
    (a, b) =>
      a.startMs - b.startMs ||
      a.source.localeCompare(b.source) ||
      a.title.localeCompare(b.title),
  )

  return { area: { id: area.id, name: area.name }, blockers: rows.map((row) => row.blocker) }
}

export interface OccupancyStamps {
  occupancyOverrideAt: Date
  occupancyOverrideById: string | null
  occupancyOverrideByName: string | null
  occupancyOverrideReason: string
  occupancyOverrideBlockers: Prisma.InputJsonValue
}

export interface RoomBlockedBody {
  error: string
  code: 'ROOM_BLOCKED'
  canOverride: boolean
  blockers: RoomBlocker[]
}

export type RoomOccupancyGuard =
  | { ok: true; stamps: OccupancyStamps | null; areaName: string | null }
  | { ok: false; status: 409 | 400; body: RoomBlockedBody | { error: string } }

export interface GuardRoomOccupancyInput extends RoomBlockerQuery {
  role: string
  actorId?: string | null
  actorName?: string | null
  reason?: unknown
  /**
   * Worker routes pass false: even a worker-session ADMIN cannot override from
   * the phone UI (the plan's worker surface has no override control).
   */
  allowOverride?: boolean
}

/**
 * Run the save-time check and, when an ADMIN supplied a valid reason, return
 * the audit stamps to merge into the write. A blocked result carries the exact
 * 409 contract so every route answers the same way. Callers must return before
 * writing anything when `ok` is false.
 */
export async function guardRoomOccupancy(input: GuardRoomOccupancyInput): Promise<RoomOccupancyGuard> {
  const { area, blockers } = await findRoomBlockers(input)
  if (!area) return { ok: true, stamps: null, areaName: null }
  if (blockers.length === 0) return { ok: true, stamps: null, areaName: area.name }

  const canOverride = input.allowOverride !== false && input.role === 'ADMIN'
  const blocked: RoomBlockedBody = {
    error: `ROOM BLOCKED — ${area.name}`,
    code: 'ROOM_BLOCKED',
    canOverride,
    blockers,
  }
  if (!canOverride) return { ok: false, status: 409, body: blocked }

  // A blank reason is the first save: answer with the normal blocker panel.
  const reason = typeof input.reason === 'string' ? input.reason.trim() : ''
  if (!reason) return { ok: false, status: 409, body: blocked }

  const validation = validateOccupancyOverride(input.role, input.reason)
  if (!validation.ok) {
    return {
      ok: false,
      status: 400,
      body: { error: 'OVERRIDE REASON MUST BE 10–500 CHARACTERS' },
    }
  }

  return {
    ok: true,
    areaName: area.name,
    stamps: {
      occupancyOverrideAt: new Date(),
      occupancyOverrideById: input.actorId ?? null,
      occupancyOverrideByName: input.actorName ?? null,
      occupancyOverrideReason: validation.reason,
      // Stored as the exact list shown at override time: the audit still names
      // what was overridden after the iVvy row is replaced or removed.
      occupancyOverrideBlockers: blockers as unknown as Prisma.InputJsonValue,
    },
  }
}

/** Copy an event's override stamps onto the booking it pushes. */
export function occupancyStampsFromEvent(event: {
  occupancyOverrideAt: Date | null
  occupancyOverrideById: string | null
  occupancyOverrideByName: string | null
  occupancyOverrideReason: string | null
  occupancyOverrideBlockers: unknown
}): OccupancyStamps | null {
  if (!event.occupancyOverrideAt) return null
  return {
    occupancyOverrideAt: event.occupancyOverrideAt,
    occupancyOverrideById: event.occupancyOverrideById,
    occupancyOverrideByName: event.occupancyOverrideByName,
    occupancyOverrideReason: event.occupancyOverrideReason ?? '',
    occupancyOverrideBlockers:
      (event.occupancyOverrideBlockers ?? []) as unknown as Prisma.InputJsonValue,
  }
}

/** A 409 payload for a path with no direct override (push / order→booking). */
export function roomBlockedBody(
  areaName: string,
  blockers: RoomBlocker[],
  canOverride = false,
): RoomBlockedBody {
  return {
    error: `ROOM BLOCKED — ${areaName}`,
    code: 'ROOM_BLOCKED',
    canOverride,
    blockers,
  }
}

// Re-exported for route callers that format blockers themselves.
export { formatWallClock, type WallClockRange }
