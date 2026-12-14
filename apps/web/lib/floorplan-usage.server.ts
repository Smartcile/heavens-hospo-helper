// DB half of floor-plan/layout delete protection (#122). Every live reference
// that resolves through a FloorPlan or FloorPlanSetup is counted here, so the
// DELETE routes can refuse with the same 409 contract as inventory (#117).
//
// Soft-deleted parents are never "in use" — every parent query filters
// `deletedAt: null`. The plan's DEFAULT layout is deliberately excluded from
// SAVED_LAYOUT (ensureDefaultSetup means every opened plan owns one, so counting
// it would make every plan undeletable); its event/service/booking/template
// references still count, and deleting the plan soft-deletes the default layout
// with it.

import { prisma } from '@hospo-ops/db'
import {
  describeFloorPlanBlocker,
  FLOORPLAN_BLOCKER_HREF,
  sortFloorPlanBlockers,
  type FloorPlanBlocker,
  type FloorPlanBlockerKind,
} from './floorplan-usage'

interface SetupRefCounts {
  EVENT: number
  SERVICE: number
  BOOKING: number
  EVENT_TEMPLATE: number
}

/** The four live references that point at a layout id (event/service/booking/template). */
async function countSetupRefs(setupIds: string[]): Promise<SetupRefCounts> {
  if (setupIds.length === 0) return { EVENT: 0, SERVICE: 0, BOOKING: 0, EVENT_TEMPLATE: 0 }

  const [events, services, bookings, templates] = await Promise.all([
    prisma.event.count({
      where: { deletedAt: null, setupId: { in: setupIds } },
    }),
    prisma.service.count({
      where: { deletedAt: null, tablePlanSetupId: { in: setupIds } },
    }),
    // Bookings block through either the layout they were seated against or the
    // individual tables they hold. Cancelled / no-show reservations are history.
    prisma.booking.count({
      where: {
        deletedAt: null,
        status: { notIn: ['CANCELLED', 'NO_SHOW'] },
        OR: [
          { seatingSetupId: { in: setupIds } },
          { tables: { some: { setupItem: { setupId: { in: setupIds }, deletedAt: null } } } },
        ],
      },
    }),
    prisma.beoTemplate.count({
      where: { deletedAt: null, defaultSetupId: { in: setupIds } },
    }),
  ])

  return { EVENT: events, SERVICE: services, BOOKING: bookings, EVENT_TEMPLATE: templates }
}

function toBlockers(counts: Record<FloorPlanBlockerKind, number>): FloorPlanBlocker[] {
  return sortFloorPlanBlockers(
    (Object.keys(counts) as FloorPlanBlockerKind[])
      .filter((kind) => counts[kind] > 0)
      .map((kind) => ({
        kind,
        count: counts[kind],
        label: describeFloorPlanBlocker(kind, counts[kind]),
        href: FLOORPLAN_BLOCKER_HREF[kind],
      })),
  )
}

/** Everything that still resolves through this floor plan, or `[]` if it is missing/deleted. */
export async function findFloorPlanBlockers(planId: string): Promise<FloorPlanBlocker[]> {
  const plan = await prisma.floorPlan.findFirst({
    where: { id: planId, deletedAt: null },
    select: { id: true, venueId: true, slug: true },
  })
  if (!plan) return []

  const [rooms, feeds, setups] = await Promise.all([
    prisma.area.count({ where: { floorPlanId: plan.id, deletedAt: null } }),
    prisma.calendarFeed.count({ where: { floorPlanId: plan.id, deletedAt: null } }),
    prisma.floorPlanSetup.findMany({
      where: { floorPlanId: plan.id, deletedAt: null },
      select: { id: true, isDefault: true, calendarEventId: true },
    }),
  ])

  const setupIds = setups.map((s) => s.id)
  // The default layout is the plan's own everyday arrangement, not a "saved
  // layout" the manager would have to remove first.
  const savedLayouts = setups.filter((s) => !s.isDefault).length

  // A layout pinned to a calendar event (FloorPlanSetup.calendarEventId) is a
  // live reference too: the kitchen event view resolves its table numbers
  // through it (#290). One query covers both kinds of reference, so the same
  // event reachable both ways is counted once:
  //   - MANUAL events carrying this plan's slug (imported events come from a
  //     room calendar, blocked via CALENDAR_FEED, and are not editable here);
  //   - ANY live event pinned by a layout id, whatever its source (the pin is
  //     API-only today, so its event source cannot be assumed to be MANUAL).
  const pinned = setups
    .map((s) => s.calendarEventId)
    .filter((id): id is string => typeof id === 'string' && id.length > 0)

  const [refs, calendarEvents] = await Promise.all([
    countSetupRefs(setupIds),
    prisma.calendarEvent.findMany({
      where: {
        venueId: plan.venueId,
        deletedAt: null,
        OR: [
          { source: 'MANUAL', floorPlanSlug: plan.slug },
          ...(pinned.length > 0 ? [{ id: { in: pinned } }] : []),
        ],
      },
      select: { id: true },
    }),
  ])

  return toBlockers({
    ROOM: rooms,
    CALENDAR_FEED: feeds,
    SAVED_LAYOUT: savedLayouts,
    EVENT: refs.EVENT,
    SERVICE: refs.SERVICE,
    BOOKING: refs.BOOKING,
    EVENT_TEMPLATE: refs.EVENT_TEMPLATE,
    CALENDAR_EVENT: calendarEvents.length,
  })
}

/** Everything that still resolves through this one layout, or `[]` if it is missing/deleted. */
export async function findFloorPlanSetupBlockers(setupId: string): Promise<FloorPlanBlocker[]> {
  const setup = await prisma.floorPlanSetup.findFirst({
    where: { id: setupId, deletedAt: null },
    select: { id: true, calendarEventId: true },
  })
  if (!setup) return []

  // A live pin blocks: deleting the layout would silently detach the event
  // view's table numbers. A soft-deleted event never blocks — nothing clears
  // the pin when an event is deleted, so a dead pin must not make the layout
  // permanently undeletable (#290).
  const [refs, calendarEvents] = await Promise.all([
    countSetupRefs([setup.id]),
    setup.calendarEventId
      ? prisma.calendarEvent.count({
          where: { id: setup.calendarEventId, deletedAt: null },
        })
      : Promise.resolve(0),
  ])
  return toBlockers({
    ROOM: 0,
    CALENDAR_FEED: 0,
    SAVED_LAYOUT: 0,
    EVENT: refs.EVENT,
    SERVICE: refs.SERVICE,
    BOOKING: refs.BOOKING,
    EVENT_TEMPLATE: refs.EVENT_TEMPLATE,
    CALENDAR_EVENT: calendarEvents,
  })
}
