// Room clash detection (#306) — pure, Prisma-free and timezone-free.
//
// One imported iVvy row (session or room blockout) overlapping one live local
// booking/BEO in the same room family is a clash. Detection never changes
// either record. Time passing alone never closes a row: a past clash stays
// OPEN until acknowledged (the server stamps ACKNOWLEDGED_PAST) or until the
// conflict genuinely disappears.
//
// Windows reuse #305's helpers: half-open `[start, end)`, missing times bounded
// by the day, all-day events normalised from date parts, and iVvy `00:00→23:59`
// blockouts / ICS exclusive DTEND both handled. Everything is venue wall clock
// stored in UTC parts, so no timezone is ever applied here.

import { formatDateDayDMY } from '@/lib/date-nav'
import { occupancyFamily, type AreaLinkRow } from '@/lib/area-combinations'
import {
  calendarEventRange,
  dateKeyToMs,
  isBookingOccupying,
  isEventOccupying,
  rangesOverlap,
  wallClockDateKey,
  wallClockRange,
  type WallClockRange,
} from '@/lib/room-occupancy'

export type RoomClashKind = 'SESSION' | 'BLOCKOUT'
export type RoomClashLocalKind = 'BOOKING' | 'EVENT'
export type RoomClashStatus = 'OPEN' | 'RESOLVED'

// Mirrors `lib/ivvy.ts` (server-only because it imports node:crypto). These are
// the stable uid contract, kept local so this module stays client-safe.
const SESSION_UID_PREFIX = 'ivvy-session-'
const BLOCKOUT_UID_PREFIX = 'ivvy-blockout-'

export interface ClashIvvyRow {
  id: string
  uid: string
  title: string
  startsAt: Date
  endsAt: Date | null
  allDay: boolean
  areaId: string | null
}

export interface ClashBookingRow {
  id: string
  contactName: string
  date: Date
  startTime: string
  endTime: string
  status: string
  areaId: string | null
  venueId?: string | null
  seatingSetupId?: string | null
  seatingSetup?: { areaId: string | null; deletedAt: Date | string | null } | null
  service?: { tablePlanSetup?: { areaId: string | null; deletedAt?: Date | string | null } | null } | null
}

export interface ClashEventRow {
  id: string
  name: string
  eventDate: Date
  startTime: string | null
  endTime: string | null
  status: string
  areaId: string | null
  venueId?: string | null
  bookingId: string | null
  ivvyBookingId?: number | null
  setup?: { areaId: string | null; deletedAt: Date | string | null } | null
}

export interface ClashPair {
  ivvyEventId: string
  ivvyKind: RoomClashKind
  ivvyBookingId: number | null
  localKind: RoomClashLocalKind
  localId: string
  localVenueId: string | null
  ivvyAreaId: string
  localAreaId: string
  /** iVvy window snapshot (venue wall clock in UTC parts). */
  startsAt: Date
  endsAt: Date | null
  signature: string
}

export interface BuildClashPairsInput {
  ivvyEvents: ClashIvvyRow[]
  bookings: ClashBookingRow[]
  events: ClashEventRow[]
  families: Map<string, AreaLinkRow[]>
}

const DAY_MS = 86_400_000

function dateKeyOf(value: Date | string): string {
  return typeof value === 'string' ? value.slice(0, 10) : value.toISOString().slice(0, 10)
}

/** iVvy kind encoded in the uid, or null for a non-iVvy/unknown row. */
export function clashKindFromUid(uid: string): RoomClashKind | null {
  if (uid.startsWith(SESSION_UID_PREFIX)) return 'SESSION'
  if (uid.startsWith(BLOCKOUT_UID_PREFIX)) return 'BLOCKOUT'
  return null
}

/** Booking id encoded in an IVVY session uid (mirrors `bookingIdFromUid`). */
export function clashBookingIdFromUid(uid: string): number | null {
  const match = new RegExp(`^${SESSION_UID_PREFIX}(\\d+)-(\\d+)$`).exec(uid)
  return match ? Number(match[1]) : null
}

/**
 * Build each room's occupancy family from live rooms + live combination links.
 * Same rule as #305: self + components + combinations; siblings never meet.
 */
export function buildAreaFamilies(
  areas: Array<{ id: string; name: string; deletedAt?: Date | string | null }>,
  links: Array<{
    combinationAreaId: string
    componentAreaId: string
    deletedAt?: Date | string | null
  }>,
): Map<string, AreaLinkRow[]> {
  const names = new Map<string, AreaLinkRow>()
  for (const area of areas) {
    if (area.deletedAt) continue
    names.set(area.id, { id: area.id, name: area.name })
  }
  const componentsByArea = new Map<string, AreaLinkRow[]>()
  const parentsByArea = new Map<string, AreaLinkRow[]>()
  for (const link of links) {
    if (link.deletedAt) continue
    const combination = names.get(link.combinationAreaId)
    const component = names.get(link.componentAreaId)
    if (!combination || !component) continue
    const components = componentsByArea.get(combination.id) ?? []
    components.push(component)
    componentsByArea.set(combination.id, components)
    const parents = parentsByArea.get(component.id) ?? []
    parents.push(combination)
    parentsByArea.set(component.id, parents)
  }
  const families = new Map<string, AreaLinkRow[]>()
  for (const area of names.values()) {
    families.set(
      area.id,
      occupancyFamily(
        area,
        componentsByArea.get(area.id) ?? [],
        parentsByArea.get(area.id) ?? [],
      ),
    )
  }
  return families
}

/** Effective room of a local booking, mirroring the #305 save-time fallbacks. */
export function bookingEffectiveAreaId(booking: ClashBookingRow): string | null {
  if (booking.areaId) return booking.areaId
  const setupArea = booking.seatingSetup?.deletedAt ? null : booking.seatingSetup?.areaId
  if (setupArea) return setupArea
  const plan = booking.service?.tablePlanSetup
  return plan?.deletedAt ? null : plan?.areaId ?? null
}

/** Effective room of a live BEO (event area, else its setup's room). */
export function eventEffectiveAreaId(event: ClashEventRow): string | null {
  if (event.areaId) return event.areaId
  if (event.setup?.deletedAt) return null
  return event.setup?.areaId ?? null
}

/** A local record can clash only when it is live, local and occupying. */
export function isClashLocalCandidate(
  kind: RoomClashLocalKind,
  row: { status: string; bookingId?: string | null },
): boolean {
  if (kind === 'BOOKING') return isBookingOccupying(row.status)
  return isEventOccupying(row.status) && !row.bookingId
}

export function localClashRange(
  kind: RoomClashLocalKind,
  row: ClashBookingRow | ClashEventRow,
): WallClockRange {
  if (kind === 'BOOKING') {
    const booking = row as ClashBookingRow
    return wallClockRange(dateKeyOf(booking.date), booking.startTime, booking.endTime)
  }
  const event = row as ClashEventRow
  return wallClockRange(dateKeyOf(event.eventDate), event.startTime, event.endTime)
}

/** Half-open overlap window between an iVvy row and a local record, or null. */
export function overlapWindow(
  ivvy: Pick<ClashIvvyRow, 'startsAt' | 'endsAt' | 'allDay'>,
  localKind: RoomClashLocalKind,
  local: ClashBookingRow | ClashEventRow,
): { startMs: number; endMs: number } | null {
  const a = calendarEventRange(ivvy)
  const b = localClashRange(localKind, local)
  if (!rangesOverlap(a, b)) return null
  return { startMs: Math.max(a.startMs, b.startMs), endMs: Math.min(a.endMs, b.endMs) }
}

/**
 * Signature of the compared facts. Status is deliberately excluded so a
 * CONFIRMED→SEATED move does not clear an acknowledgement; any time, room or
 * kind change produces a new signature and reopens the row.
 */
export function clashSignature(input: {
  ivvyUid: string
  ivvyAreaId: string
  ivvyStartMs: number
  ivvyEndMs: number
  localKind: RoomClashLocalKind
  localId: string
  localAreaId: string
  localStartMs: number
  localEndMs: number
}): string {
  return [
    'v1',
    `ivvy:${input.ivvyUid}`,
    String(input.ivvyStartMs),
    String(input.ivvyEndMs),
    input.ivvyAreaId,
    `local:${input.localKind}:${input.localId}`,
    String(input.localStartMs),
    String(input.localEndMs),
    input.localAreaId,
  ].join('|')
}

function dayKeysTouched(range: WallClockRange): string[] {
  const keys: string[] = []
  let cursor = dateKeyToMs(wallClockDateKey(range.startMs))
  if (cursor === null) return keys
  const last = range.endMs - 1
  // A bounded loop: rooms do not hold years-long events, and this guard keeps a
  // corrupted timestamp from hanging the scan.
  for (let i = 0; i < 400; i++) {
    keys.push(wallClockDateKey(cursor))
    if (cursor >= last) break
    cursor += DAY_MS
  }
  return keys
}

interface LocalCandidate {
  kind: RoomClashLocalKind
  id: string
  title: string
  venueId: string | null
  areaId: string
  range: WallClockRange
  ivvyBookingId: number | null
}

function buildLocalCandidates(input: BuildClashPairsInput): LocalCandidate[] {
  const candidates: LocalCandidate[] = []
  for (const booking of input.bookings) {
    if (!isClashLocalCandidate('BOOKING', booking)) continue
    const areaId = bookingEffectiveAreaId(booking)
    if (!areaId) continue
    candidates.push({
      kind: 'BOOKING',
      id: booking.id,
      title: booking.contactName,
      venueId: booking.venueId ?? null,
      areaId,
      range: localClashRange('BOOKING', booking),
      ivvyBookingId: null,
    })
  }
  for (const event of input.events) {
    if (!isClashLocalCandidate('EVENT', event)) continue
    const areaId = eventEffectiveAreaId(event)
    if (!areaId) continue
    candidates.push({
      kind: 'EVENT',
      id: event.id,
      title: event.name,
      venueId: event.venueId ?? null,
      areaId,
      range: localClashRange('EVENT', event),
      ivvyBookingId: event.ivvyBookingId ?? null,
    })
  }
  return candidates
}

/**
 * Pair live iVvy rows with live local rows. Local candidates are day-bucketed
 * so each iVvy row only compares records it could touch (±1 day via the touched
 * day keys), never the whole venue — no O(events × bookings) scan.
 */
export function buildClashPairs(input: BuildClashPairsInput): ClashPair[] {
  const localByDay = new Map<string, LocalCandidate[]>()
  for (const candidate of buildLocalCandidates(input)) {
    for (const key of dayKeysTouched(candidate.range)) {
      const list = localByDay.get(key) ?? []
      list.push(candidate)
      localByDay.set(key, list)
    }
  }

  const pairs: ClashPair[] = []
  const seen = new Set<string>()

  for (const ivvy of input.ivvyEvents) {
    if (!ivvy.areaId) continue
    const kind = clashKindFromUid(ivvy.uid)
    if (!kind) continue
    const family = input.families.get(ivvy.areaId)
    if (!family) continue
    const familyIds = new Set(family.map((room) => room.id))
    const ivvyRange = calendarEventRange(ivvy)
    const ivvyBookingId = clashBookingIdFromUid(ivvy.uid)

    const candidates = new Set<LocalCandidate>()
    for (const key of dayKeysTouched(ivvyRange)) {
      for (const candidate of localByDay.get(key) ?? []) candidates.add(candidate)
    }

    for (const local of candidates) {
      if (!familyIds.has(local.areaId)) continue
      // A BEO imported from the same iVvy booking is the planner copy of that
      // booking, not a clash. Blockouts are space-level, so they still pair.
      if (
        kind === 'SESSION' &&
        ivvyBookingId !== null &&
        local.kind === 'EVENT' &&
        local.ivvyBookingId === ivvyBookingId
      ) {
        continue
      }
      if (!rangesOverlap(ivvyRange, local.range)) continue

      const dedupeKey = `${ivvy.id}|${local.kind}|${local.id}`
      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)

      pairs.push({
        ivvyEventId: ivvy.id,
        ivvyKind: kind,
        ivvyBookingId,
        localKind: local.kind,
        localId: local.id,
        localVenueId: local.venueId,
        ivvyAreaId: ivvy.areaId,
        localAreaId: local.areaId,
        startsAt: new Date(ivvyRange.startMs),
        endsAt: ivvy.endsAt ? new Date(ivvyRange.endMs) : null,
        signature: clashSignature({
          ivvyUid: ivvy.uid,
          ivvyAreaId: ivvy.areaId,
          ivvyStartMs: ivvyRange.startMs,
          ivvyEndMs: ivvyRange.endMs,
          localKind: local.kind,
          localId: local.id,
          localAreaId: local.areaId,
          localStartMs: local.range.startMs,
          localEndMs: local.range.endMs,
        }),
      })
    }
  }

  pairs.sort(
    (a, b) =>
      a.startsAt.getTime() - b.startsAt.getTime() ||
      a.ivvyEventId.localeCompare(b.ivvyEventId) ||
      a.localKind.localeCompare(b.localKind) ||
      a.localId.localeCompare(b.localId),
  )
  return pairs
}

/** `SAT 12-12-2026 18:00–23:00` (all-day → `SAT 12-12-2026 · ALL DAY`). */
export function describeRoomClashTime(
  startsAt: string,
  endsAt: string | null,
  allDay = false,
): string {
  const startDate = startsAt.slice(0, 10)
  const startTime = startsAt.slice(11, 16)
  if (allDay) return `${formatDateDayDMY(startDate)} · ALL DAY`
  if (!endsAt) return `${formatDateDayDMY(startDate)} ${startTime}`
  const endDate = endsAt.slice(0, 10)
  const endTime = endsAt.slice(11, 16)
  if (endDate === startDate) return `${formatDateDayDMY(startDate)} ${startTime}–${endTime}`
  return `${formatDateDayDMY(startDate)} ${startTime} – ${formatDateDayDMY(endDate)} ${endTime}`
}

// ── Widget payload (shared by the server half and the React widget) ─────────

export interface RoomClashWidgetItem {
  id: string
  roomName: string
  ivvy: {
    title: string
    startsAt: string
    endsAt: string | null
    allDay: boolean
    areaName: string | null
    href: string
  }
  local: {
    kind: RoomClashLocalKind
    title: string
    startsAt: string
    endsAt: string | null
    allDay: boolean
    areaName: string | null
    venueName: string | null
    canOpen: boolean
    href: string
  }
  detectedAt: string
  acknowledgedAt: string | null
}

export interface RoomClashWidget {
  count: number
  unacknowledged: number
  truncated: boolean
  items: RoomClashWidgetItem[]
}
