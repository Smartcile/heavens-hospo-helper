// Delete protection for floor plans and room layouts that are still referenced
// elsewhere (issue #122). Pure helpers only (no Prisma). The DB half lives in
// floorplan-usage.server.ts so a client bundle can import these types/labels
// safely — the same pattern as inventory-usage.ts (#117).

export const FLOORPLAN_IN_USE_ERROR = 'IN USE'

export type FloorPlanBlockerKind =
  | 'ROOM'
  | 'CALENDAR_FEED'
  | 'SAVED_LAYOUT'
  | 'EVENT'
  | 'SERVICE'
  | 'BOOKING'
  | 'EVENT_TEMPLATE'
  | 'CALENDAR_EVENT'

export interface FloorPlanBlocker {
  kind: FloorPlanBlockerKind
  count: number
  /** Plain-English, e.g. "Used by 3 events". */
  label: string
  /** The page that owns the reference, so the user can go and remove it. */
  href: string
}

/** Where each kind of reference is managed in the admin app. */
export const FLOORPLAN_BLOCKER_HREF: Record<FloorPlanBlockerKind, string> = {
  ROOM: '/admin/settings?tab=rooms',
  CALENDAR_FEED: '/admin/settings?tab=rooms',
  SAVED_LAYOUT: '/admin/events?tab=rooms&sub=table-plans',
  EVENT: '/admin/events?tab=events',
  SERVICE: '/admin/ops?tab=menu&sub=services',
  BOOKING: '/admin/ops?tab=bookings',
  EVENT_TEMPLATE: '/admin/events?tab=templates',
  CALENDAR_EVENT: '/admin/calendar',
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many)

/** Plain-English description of one blocker row. */
export function describeFloorPlanBlocker(kind: FloorPlanBlockerKind, count: number): string {
  const n = Math.max(0, Math.floor(count))
  switch (kind) {
    case 'ROOM':
      return `Used by ${plural(n, 'a room', `${n} rooms`)}`
    case 'CALENDAR_FEED':
      return `Linked to ${plural(n, 'a room calendar', `${n} room calendars`)}`
    case 'SAVED_LAYOUT':
      return `Has ${plural(n, 'a saved layout', `${n} saved layouts`)}`
    case 'EVENT':
      return `Used by ${plural(n, 'an event', `${n} events`)}`
    case 'SERVICE':
      return `Seating plan for ${plural(n, 'a service', `${n} services`)}`
    case 'BOOKING':
      return `Used by ${plural(n, 'a booking', `${n} bookings`)}`
    case 'EVENT_TEMPLATE':
      return `Default layout on ${plural(n, 'an event template', `${n} event templates`)}`
    case 'CALENDAR_EVENT':
      return `Linked from ${plural(n, 'a calendar event', `${n} calendar events`)}`
    default:
      return 'Still in use'
  }
}

/** Fixed, human-friendly order for the blocker list. */
export const FLOORPLAN_BLOCKER_ORDER: FloorPlanBlockerKind[] = [
  'ROOM',
  'CALENDAR_FEED',
  'SAVED_LAYOUT',
  'EVENT',
  'SERVICE',
  'BOOKING',
  'EVENT_TEMPLATE',
  'CALENDAR_EVENT',
]

/** Stable, deterministic ordering for a list of blockers. */
export function sortFloorPlanBlockers(blockers: FloorPlanBlocker[]): FloorPlanBlocker[] {
  const rank = new Map(FLOORPLAN_BLOCKER_ORDER.map((kind, i) => [kind, i]))
  return [...blockers].sort((a, b) => (rank.get(a.kind) ?? 999) - (rank.get(b.kind) ?? 999))
}

/** Summary sentence shown above the blocker list. */
export function summariseFloorPlanBlockers(
  blockers: FloorPlanBlocker[],
  target: 'plan' | 'layout',
): string {
  const total = blockers.reduce((sum, b) => sum + b.count, 0)
  if (total === 0) return ''
  const subject = target === 'plan' ? 'This floor plan' : 'This layout'
  return `${subject} is still in use (${total} ${total === 1 ? 'link' : 'links'}). Remove it from the places below, or cancel.`
}
