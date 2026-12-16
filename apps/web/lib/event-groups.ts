// iVvy booking presentation groups (#376).
//
// The sync stores one CalendarEvent per iVvy session. A booking that occupies
// two rooms therefore produces two rows with the same booking name and code.
// This pure, Prisma-free helper groups those rows for display only:
//
//   • only iVvy sessions (not blockouts) with an explicit numeric `ivvyBookingId`
//     merge, keyed on the booking id (`ivvy-booking:<id>`);
//   • everything else (manual/Google/iCal events, blockouts, rows without a
//     booking id) stays a singleton keyed `event:<id>` in input order;
//   • members inside a booking group are ordered by start time, then room, then
//     id, and exact same-room + same-window duplicates are collapsed with their
//     `clash` flags ORed;
//   • callers pass one day slice at a time so cross-day sessions group per day
//     (no synthetic multi-day row).
//
// Components receive `ivvyBookingId` from the API — they never parse `uid`.

export interface GroupableEvent {
  id: string
  source: string
  startsAt: string | Date
  endsAt?: string | Date | null
  title: string
  areaId?: string | null
  areaName?: string | null
  location?: string | null
  ivvyBookingId?: number | null
  blockout?: boolean
  /** iVvy uid — a blockout uid is never merged even if a booking id leaked in. */
  uid?: string | null
  clash?: boolean
}

export interface EventGroup<T> {
  key: string
  bookingId: number | null
  members: T[]
}

function isBlockout(event: GroupableEvent): boolean {
  if (event.blockout === true) return true
  return (
    event.source === 'IVVY' &&
    typeof event.uid === 'string' &&
    event.uid.startsWith('ivvy-blockout-')
  )
}

function groupBookingId(event: GroupableEvent): number | null {
  if (event.source !== 'IVVY') return null
  if (isBlockout(event)) return null
  if (typeof event.ivvyBookingId !== 'number' || !Number.isFinite(event.ivvyBookingId)) {
    return null
  }
  return event.ivvyBookingId
}

function timeMs(value: string | Date | null | undefined): number {
  if (value == null) return Number.POSITIVE_INFINITY
  const ms = typeof value === 'string' ? Date.parse(value) : value.getTime()
  return Number.isFinite(ms) ? ms : Number.POSITIVE_INFINITY
}

function roomLabel(event: GroupableEvent): string {
  return (event.areaName?.trim() || event.location?.trim() || event.areaId?.trim() || '').toUpperCase()
}

function roomIdentity(event: GroupableEvent): string {
  const areaId = event.areaId?.trim()
  if (areaId) return `area:${areaId}`
  const name = (event.areaName?.trim() || event.location?.trim() || '').toUpperCase()
  return `name:${name}`
}

function duplicateKey(event: GroupableEvent): string {
  const end = event.endsAt == null ? 'null' : String(timeMs(event.endsAt))
  return `${roomIdentity(event)}|${timeMs(event.startsAt)}|${end}`
}

function compareMembers<T extends GroupableEvent>(a: T, b: T): number {
  return (
    timeMs(a.startsAt) - timeMs(b.startsAt) ||
    roomLabel(a).localeCompare(roomLabel(b)) ||
    a.id.localeCompare(b.id)
  )
}

function collapseGroupMembers<T extends GroupableEvent>(members: T[]): T[] {
  const sorted = [...members].sort(compareMembers)
  const out: T[] = []
  const indexByKey = new Map<string, number>()
  for (const member of sorted) {
    const key = duplicateKey(member)
    const existing = indexByKey.get(key)
    if (existing === undefined) {
      indexByKey.set(key, out.length)
      out.push(member)
    } else if (member.clash === true && out[existing].clash !== true) {
      out[existing] = { ...out[existing], clash: true }
    }
  }
  return out
}

/**
 * Group events by iVvy booking for presentation. Groups keep the input order
 * of their first member (so singletons preserve input order exactly); members
 * inside a booking group are sorted by start, room, then id.
 */
export function groupEventsByBooking<T extends GroupableEvent>(events: T[]): EventGroup<T>[] {
  const groups: EventGroup<T>[] = []
  const indexByKey = new Map<string, number>()

  for (const event of events) {
    const bookingId = groupBookingId(event)
    const key = bookingId == null ? `event:${event.id}` : `ivvy-booking:${bookingId}`
    const existing = indexByKey.get(key)
    if (existing === undefined) {
      indexByKey.set(key, groups.length)
      groups.push({ key, bookingId, members: [event] })
    } else {
      groups[existing].members.push(event)
    }
  }

  return groups.map((group) =>
    group.bookingId == null ? group : { ...group, members: collapseGroupMembers(group.members) },
  )
}
