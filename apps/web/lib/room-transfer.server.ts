// Server half of the room ownership transfer (#458).
//
// The pure planner (`room-transfer.ts`) owns every decision and the confirm
// summary. This file loads the snapshot those decisions need, and executes the
// plan in ONE transaction followed by the append-only `VenueShareEvent` audit
// (`TRANSFER` · `ROOMS`). No schema change — every column written already
// exists.

import { prisma } from '@hospo-ops/db'
import { venueSharesScope } from '@/lib/venue-sharing'
import { areaScopeWhereForVenue, recordVenueShareEvent } from '@/lib/venue-sharing.server'
import type {
  RoomTransferCombinationLink,
  RoomTransferPlan,
  RoomTransferSnapshot,
} from '@/lib/room-transfer'

export interface RoomTransferRoomRow {
  id: string
  name: string
  venueId: string
  floorPlanId: string | null
  ivvySpaceId: number | null
}

export interface RoomTransferVenueRow {
  id: string
  name: string
  isDemo: boolean
  isActive: boolean
  deletedAt: Date | null
  sharingEnabled: boolean
  sharingScopes: unknown
}

export type RoomTransferSession = {
  user: {
    id?: string
    name?: string | null
    role: string
    venueId: string
    availableVenueIds: string[]
  }
}

export interface RoomTransferExecution {
  roomId: string
  fromVenueId: string
  toVenueId: string
  keepSourceAsShare: boolean
  movedFeeds: number
  movedImportedEvents: number
  movedWeatherRules: number
  clearedFloorPlan: boolean
  detachedSetups: number
  clearedFeedFloorPlans: number
  clearedIvvyMapping: boolean
  detachedBookings: number
  detachedBeoEvents: number
  detachedManualEvents: number
  combinationLinksKept: number
  combinationLinksDetached: number
  combinationsAffected: number
  incomplete: string[]
}

/** The live room an ADMIN is transferring (owner `venueId` = its current venue). */
export async function loadRoomForTransfer(roomId: string): Promise<RoomTransferRoomRow | null> {
  return prisma.area.findFirst({
    where: { id: roomId, deletedAt: null },
    select: { id: true, name: true, venueId: true, floorPlanId: true, ivvySpaceId: true },
  })
}

/** Load a venue row for the transfer (the route validates liveness/activity). */
export async function loadTransferVenue(venueId: string): Promise<RoomTransferVenueRow | null> {
  return prisma.venue.findFirst({
    where: { id: venueId },
    select: {
      id: true,
      name: true,
      isDemo: true,
      isActive: true,
      deletedAt: true,
      sharingEnabled: true,
      sharingScopes: true,
    },
  })
}

/**
 * Load everything the pure planner needs in a bounded, fixed set of queries:
 * feeds + imported events, foreign-plan setups, weather rules, source-owned
 * detach counts, receiver links, combination links (with target visibility),
 * the room's table plan, and the target's iVvy space conflict.
 */
export async function buildRoomTransferSnapshot(input: {
  room: RoomTransferRoomRow
  sourceVenue: { id: string; name: string; isDemo: boolean }
  targetVenue: RoomTransferVenueRow
  keepSourceAsShare: boolean
  clearIvvyMapping: boolean
}): Promise<RoomTransferSnapshot> {
  const { room, sourceVenue, targetVenue, keepSourceAsShare, clearIvvyMapping } = input
  const roomId = room.id
  const sourceVenueId = room.venueId
  const targetVenueId = targetVenue.id
  const spaceId = room.ivvySpaceId
  const checkIvvy = spaceId !== null && !clearIvvyMapping

  const [
    feeds,
    foreignSetups,
    weatherRules,
    bookings,
    beoEvents,
    manualEvents,
    receivers,
    links,
    existingIvvyRoom,
    roomFloorPlan,
  ] = await Promise.all([
    prisma.calendarFeed.findMany({
      where: { areaId: roomId, venueId: sourceVenueId, deletedAt: null },
      select: { id: true, floorPlanId: true },
    }),
    prisma.floorPlanSetup.count({
      where: {
        areaId: roomId,
        deletedAt: null,
        floorPlan: { venueId: { not: targetVenueId } },
      },
    }),
    prisma.weatherRule.count({
      where: { venueId: sourceVenueId, areaId: roomId, deletedAt: null },
    }),
    prisma.booking.count({
      where: { venueId: sourceVenueId, areaId: roomId, deletedAt: null },
    }),
    prisma.event.count({
      where: { venueId: sourceVenueId, areaId: roomId, deletedAt: null },
    }),
    prisma.calendarEvent.count({
      where: {
        venueId: sourceVenueId,
        areaId: roomId,
        deletedAt: null,
        source: 'MANUAL',
      },
    }),
    prisma.areaVenue.findMany({
      where: {
        areaId: roomId,
        isOwner: false,
        deletedAt: null,
        venueId: { notIn: [sourceVenueId, targetVenueId] },
      },
      select: { venueId: true, isActive: true, venue: { select: { name: true } } },
    }),
    prisma.areaCombinationItem.findMany({
      where: {
        deletedAt: null,
        OR: [{ combinationAreaId: roomId }, { componentAreaId: roomId }],
      },
      select: {
        id: true,
        combinationAreaId: true,
        componentAreaId: true,
        combinationArea: { select: { id: true, name: true, venueId: true, deletedAt: true } },
        componentArea: { select: { id: true, name: true, venueId: true, deletedAt: true } },
      },
    }),
    checkIvvy
      ? prisma.area.findFirst({
          where: { venueId: targetVenueId, ivvySpaceId: spaceId },
          select: { id: true, name: true, deletedAt: true },
        })
      : Promise.resolve(null),
    room.floorPlanId
      ? prisma.floorPlan.findFirst({
          where: { id: room.floorPlanId },
          select: { venueId: true, deletedAt: true },
        })
      : Promise.resolve(null),
  ])

  // Moving feeds: their imported events follow, and a cross-venue table plan
  // on the feed is cleared.
  const feedIds = feeds.map((feed) => feed.id)
  const feedPlanIds = [
    ...new Set(
      feeds
        .map((feed) => feed.floorPlanId)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  ]
  const [importedEvents, feedPlans] = await Promise.all([
    feedIds.length > 0
      ? prisma.calendarEvent.count({ where: { feedId: { in: feedIds }, deletedAt: null } })
      : Promise.resolve(0),
    feedPlanIds.length > 0
      ? prisma.floorPlan.findMany({
          where: { id: { in: feedPlanIds } },
          select: { id: true, venueId: true, deletedAt: true },
        })
      : Promise.resolve([]),
  ])
  const feedPlanVenue = new Map(
    feedPlans.map((plan) => [plan.id, plan.deletedAt ? null : plan.venueId]),
  )
  const crossVenueFloorPlanIds = feeds
    .filter(
      (feed) =>
        feed.floorPlanId !== null && feedPlanVenue.get(feed.floorPlanId) !== targetVenueId,
    )
    .map((feed) => feed.id)

  // Combination links: a link survives only when the OTHER room is visible to
  // the target venue after the transfer (owned by target, or shared into target
  // through a live ROOMS share). Everything else is detached.
  let combinationLinks: RoomTransferCombinationLink[] = []
  const liveComponentCounts: Record<string, number> = {}
  if (links.length > 0) {
    const foreignOtherIds = new Set<string>()
    for (const link of links) {
      const other = link.combinationAreaId === roomId ? link.componentArea : link.combinationArea
      if (!other || other.id === roomId || other.deletedAt) continue
      if (other.venueId !== targetVenueId) foreignOtherIds.add(other.id)
    }
    const sharedVisibleIds = new Set<string>()
    if (foreignOtherIds.size > 0) {
      const scope = await areaScopeWhereForVenue(targetVenueId)
      const visible = await prisma.area.findMany({
        where: { id: { in: [...foreignOtherIds] }, deletedAt: null, ...scope },
        select: { id: true },
      })
      for (const row of visible) sharedVisibleIds.add(row.id)
    }
    combinationLinks = links.map((link) => {
      const isRoomCombination = link.combinationAreaId === roomId
      const other = isRoomCombination ? link.componentArea : link.combinationArea
      const otherId = isRoomCombination ? link.componentAreaId : link.combinationAreaId
      const otherVisibleToTarget =
        otherId !== roomId &&
        other != null &&
        other.deletedAt === null &&
        (other.venueId === targetVenueId || sharedVisibleIds.has(other.id))
      return {
        id: link.id,
        combinationAreaId: link.combinationAreaId,
        componentAreaId: link.componentAreaId,
        combinationName:
          link.combinationArea?.name ?? (isRoomCombination ? room.name : ''),
        componentName: link.componentArea?.name ?? '',
        otherVisibleToTarget,
      }
    })
    const comboIds = [...new Set(links.map((link) => link.combinationAreaId))]
    const countRows = await prisma.areaCombinationItem.findMany({
      where: { combinationAreaId: { in: comboIds }, deletedAt: null },
      select: { combinationAreaId: true },
    })
    for (const row of countRows) {
      liveComponentCounts[row.combinationAreaId] =
        (liveComponentCounts[row.combinationAreaId] ?? 0) + 1
    }
  }

  return {
    room: {
      id: room.id,
      name: room.name,
      venueId: room.venueId,
      floorPlanId: room.floorPlanId,
      ivvySpaceId: room.ivvySpaceId,
    },
    sourceVenue: { id: sourceVenue.id, name: sourceVenue.name, isDemo: !!sourceVenue.isDemo },
    targetVenue: {
      id: targetVenue.id,
      name: targetVenue.name,
      isDemo: !!targetVenue.isDemo,
      roomsShareEnabled: venueSharesScope(targetVenue, 'ROOMS'),
    },
    keepSourceAsShare,
    clearIvvyMapping,
    floorPlan: {
      linkedPlanVenueId:
        roomFloorPlan && !roomFloorPlan.deletedAt ? roomFloorPlan.venueId : null,
      foreignSetups,
    },
    feeds: {
      ids: feedIds,
      crossVenueFloorPlanIds,
      importedEvents,
    },
    counts: { weatherRules, bookings, beoEvents, manualEvents },
    receivers: receivers.map((row) => ({
      venueId: row.venueId,
      name: row.venue?.name ?? row.venueId,
      isActive: row.isActive,
    })),
    ivvy: {
      conflictingRoom:
        existingIvvyRoom && !existingIvvyRoom.deletedAt
          ? { id: existingIvvyRoom.id, name: existingIvvyRoom.name }
          : null,
      staleDeletedTargetRoomId:
        existingIvvyRoom && existingIvvyRoom.deletedAt ? existingIvvyRoom.id : null,
    },
    combinations: { links: combinationLinks, liveComponentCounts },
  }
}

/** Execute a blocker-free plan in ONE transaction, then write the audit. */
export async function executeRoomTransfer(
  plan: RoomTransferPlan,
  session: RoomTransferSession,
): Promise<RoomTransferExecution> {
  const now = new Date()
  await prisma.$transaction(async (tx) => {
    // The unique (venueId, ivvySpaceId) key spans soft-deleted rows: release a
    // stale deleted target row BEFORE the room takes the target's venue id.
    if (plan.ivvy.decision === 'MOVE' && plan.ivvy.staleTargetRoomId) {
      await tx.area.update({
        where: { id: plan.ivvy.staleTargetRoomId },
        data: { ivvySpaceId: null },
      })
    }

    await tx.area.update({
      where: { id: plan.roomId },
      data: {
        venueId: plan.targetVenue.id,
        ...(plan.clears.floorPlan ? { floorPlanId: null } : {}),
        ...(plan.ivvy.decision === 'CLEAR' ? { ivvySpaceId: null } : {}),
      },
    })

    // Owner AreaVenue link moves to the target; the old owner is removed by
    // default or kept as a non-owner share when requested.
    if (plan.keepSourceAsShare) {
      await tx.areaVenue.upsert({
        where: { areaId_venueId: { areaId: plan.roomId, venueId: plan.sourceVenue.id } },
        update: { isOwner: false, deletedAt: null, isActive: true },
        create: { areaId: plan.roomId, venueId: plan.sourceVenue.id, isOwner: false },
      })
    } else {
      await tx.areaVenue.updateMany({
        where: { areaId: plan.roomId, venueId: plan.sourceVenue.id, deletedAt: null },
        data: { isOwner: false, deletedAt: now, isActive: false },
      })
    }
    await tx.areaVenue.upsert({
      where: { areaId_venueId: { areaId: plan.roomId, venueId: plan.targetVenue.id } },
      update: { isOwner: true, deletedAt: null, isActive: true },
      create: { areaId: plan.roomId, venueId: plan.targetVenue.id, isOwner: true },
    })

    // Setups on table plans not owned by the target stay with their plan and
    // are unlinked from the room.
    await tx.floorPlanSetup.updateMany({
      where: {
        areaId: plan.roomId,
        deletedAt: null,
        floorPlan: { venueId: { not: plan.targetVenue.id } },
      },
      data: { areaId: null },
    })

    if (plan.moves.feedIds.length > 0) {
      await tx.calendarFeed.updateMany({
        where: { id: { in: plan.moves.feedIds }, deletedAt: null },
        data: { venueId: plan.targetVenue.id },
      })
      if (plan.clears.feedFloorPlanIds.length > 0) {
        await tx.calendarFeed.updateMany({
          where: { id: { in: plan.clears.feedFloorPlanIds }, deletedAt: null },
          data: { floorPlanId: null },
        })
      }
      await tx.calendarEvent.updateMany({
        where: { feedId: { in: plan.moves.feedIds }, deletedAt: null },
        data: { venueId: plan.targetVenue.id },
      })
    }

    await tx.weatherRule.updateMany({
      where: { venueId: plan.sourceVenue.id, areaId: plan.roomId, deletedAt: null },
      data: { venueId: plan.targetVenue.id },
    })

    // (A) Source-owned bookings, BEO events and manual calendar events are
    // detached, never moved across venues.
    await tx.booking.updateMany({
      where: { venueId: plan.sourceVenue.id, areaId: plan.roomId, deletedAt: null },
      data: { areaId: null },
    })
    await tx.event.updateMany({
      where: { venueId: plan.sourceVenue.id, areaId: plan.roomId, deletedAt: null },
      data: { areaId: null },
    })
    await tx.calendarEvent.updateMany({
      where: {
        venueId: plan.sourceVenue.id,
        areaId: plan.roomId,
        deletedAt: null,
        source: 'MANUAL',
      },
      data: { areaId: null },
    })

    if (plan.combinations.detachIds.length > 0) {
      await tx.areaCombinationItem.updateMany({
        where: { id: { in: plan.combinations.detachIds }, deletedAt: null },
        data: { deletedAt: now },
      })
    }
  })

  await recordVenueShareEvent({
    sourceVenueId: plan.sourceVenue.id,
    targetVenueId: plan.targetVenue.id,
    scope: 'ROOMS',
    action: 'TRANSFER',
    itemCount: 1,
    reason: plan.auditReason,
    session,
  })

  return {
    roomId: plan.roomId,
    fromVenueId: plan.sourceVenue.id,
    toVenueId: plan.targetVenue.id,
    keepSourceAsShare: plan.keepSourceAsShare,
    movedFeeds: plan.moves.feeds,
    movedImportedEvents: plan.moves.importedEvents,
    movedWeatherRules: plan.moves.weatherRules,
    clearedFloorPlan: plan.clears.floorPlan,
    detachedSetups: plan.clears.foreignSetups,
    clearedFeedFloorPlans: plan.clears.feedFloorPlans,
    clearedIvvyMapping: plan.ivvy.decision === 'CLEAR',
    detachedBookings: plan.detaches.bookings,
    detachedBeoEvents: plan.detaches.beoEvents,
    detachedManualEvents: plan.detaches.manualEvents,
    combinationLinksKept: plan.combinations.keepIds.length,
    combinationLinksDetached: plan.combinations.detachIds.length,
    combinationsAffected: plan.combinations.combinationsAffected,
    incomplete: plan.combinations.incomplete,
  }
}
