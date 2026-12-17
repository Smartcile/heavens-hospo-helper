// Room ownership transfer planner (#458) — pure, Prisma-free, client-safe.
//
// A room (`Area`) is owned by `Area.venueId`. `AreaVenue` rows add the venues it
// is shared with (owner row + receivers). This module turns a snapshot of the
// room's linked rows and the target venue into a deterministic `TransferPlan`:
// what moves with the room, what is cleared/detached, which links stay, which
// blockers stop the transfer, and the confirm summary text.
//
// The server half (`room-transfer.server.ts`) loads the snapshot and executes
// the plan in one transaction; the route and the confirm modal render the plan.
//
// Approved rules:
// - (A) Source-venue `Booking`, BEO `Event` and MANUAL `CalendarEvent` rows on
//   the room are DETACHED (`areaId: null`), never moved.
// - (B) Calendar feeds owned by the source venue + their imported events move
//   with the room.
// - (C) Old owner access is removed by default; `keepSourceAsShare` keeps the
//   old owner as a non-owner receiver row.
// - (D) An iVvy mapping conflict is a blocker (409); `clearIvvyMapping` moves
//   the room without the space map.
// - (E) Weather rules scoped to the room move with it.
// - `Area` always moves to the target; owner `AreaVenue` link moves; other
//   receivers stay as-is.
// - A room's table plan is cleared when its plan is not owned by the target;
//   room setups on plans not owned by the target are unlinked.
// - Combination links touching the room stay only when the other room is
//   visible to the target venue; otherwise they are soft-deleted and reported.
// - A soft-deleted target room holding the stale unique iVvy key is cleared
//   inside the executing transaction before the room moves.

export interface RoomTransferBlocker {
  code: 'IVVY_SPACE_CONFLICT'
  message: string
  spaceId?: number
  roomId?: string
  roomName?: string
}

export interface RoomTransferCombinationLink {
  id: string
  combinationAreaId: string
  componentAreaId: string
  combinationName: string
  componentName: string
  /** True when the OTHER room on the link is visible to the target venue. */
  otherVisibleToTarget: boolean
}

export interface RoomTransferSnapshot {
  room: {
    id: string
    name: string
    venueId: string
    floorPlanId: string | null
    ivvySpaceId: number | null
  }
  sourceVenue: { id: string; name: string; isDemo: boolean }
  targetVenue: { id: string; name: string; isDemo: boolean; roomsShareEnabled: boolean }
  keepSourceAsShare: boolean
  clearIvvyMapping: boolean
  floorPlan: {
    /** Venue that owns the room's linked plan; null when unset/missing/deleted. */
    linkedPlanVenueId: string | null
    /** Live setups linked to the room whose floor plan is not owned by the target. */
    foreignSetups: number
  }
  feeds: {
    /** Source-owned feeds attached to the room that move with it. */
    ids: string[]
    /** Moving feeds whose floor plan is not owned by the target (cleared). */
    crossVenueFloorPlanIds: string[]
    /** Live imported events belonging to the moving feeds. */
    importedEvents: number
  }
  counts: {
    weatherRules: number
    bookings: number
    beoEvents: number
    manualEvents: number
  }
  /** Live non-owner receiver links (source and target excluded). */
  receivers: Array<{ venueId: string; name: string; isActive: boolean }>
  ivvy: {
    /** Live target-owned room already mapped to the same space. */
    conflictingRoom: { id: string; name: string } | null
    /** Soft-deleted target-owned room holding the stale (venue, space) key. */
    staleDeletedTargetRoomId: string | null
  }
  combinations: {
    links: RoomTransferCombinationLink[]
    /** Live component count per combination id before any detach. */
    liveComponentCounts: Record<string, number>
  }
}

export interface RoomTransferPlan {
  roomId: string
  roomName: string
  sourceVenue: { id: string; name: string }
  targetVenue: { id: string; name: string }
  keepSourceAsShare: boolean
  clearIvvyMapping: boolean
  blockers: RoomTransferBlocker[]
  warnings: string[]
  summary: string
  auditReason: string
  moves: {
    feedIds: string[]
    feeds: number
    importedEvents: number
    weatherRules: number
  }
  clears: {
    floorPlan: boolean
    feedFloorPlanIds: string[]
    feedFloorPlans: number
    foreignSetups: number
  }
  detaches: {
    bookings: number
    beoEvents: number
    manualEvents: number
  }
  combinations: {
    keepIds: string[]
    detachIds: string[]
    combinationsAffected: number
    incomplete: string[]
  }
  ivvy: {
    spaceId: number | null
    decision: 'NONE' | 'MOVE' | 'CLEAR' | 'CONFLICT'
    conflictRoomId: string | null
    conflictRoomName: string | null
    staleTargetRoomId: string | null
  }
  receivers: Array<{ venueId: string; name: string }>
}

function plural(count: number, one: string): string {
  return `${count} ${count === 1 ? one : `${one}S`}`
}

export function planRoomTransfer(snapshot: RoomTransferSnapshot): RoomTransferPlan {
  const { room, sourceVenue, targetVenue, keepSourceAsShare, clearIvvyMapping } = snapshot

  // ── iVvy room map (decision D) ─────────────────────────────────────────────
  const blockers: RoomTransferBlocker[] = []
  let ivvyDecision: RoomTransferPlan['ivvy']['decision'] = 'NONE'
  let conflictRoomId: string | null = null
  let conflictRoomName: string | null = null
  let staleTargetRoomId: string | null = null
  if (room.ivvySpaceId !== null) {
    if (clearIvvyMapping) {
      ivvyDecision = 'CLEAR'
    } else if (snapshot.ivvy.conflictingRoom) {
      ivvyDecision = 'CONFLICT'
      conflictRoomId = snapshot.ivvy.conflictingRoom.id
      conflictRoomName = snapshot.ivvy.conflictingRoom.name
      blockers.push({
        code: 'IVVY_SPACE_CONFLICT',
        message: `SPACE #${room.ivvySpaceId} IS ALREADY MAPPED TO ${conflictRoomName} IN ${targetVenue.name}`,
        spaceId: room.ivvySpaceId,
        roomId: conflictRoomId,
        roomName: conflictRoomName,
      })
    } else {
      ivvyDecision = 'MOVE'
      staleTargetRoomId = snapshot.ivvy.staleDeletedTargetRoomId
    }
  } else if (clearIvvyMapping) {
    // Nothing mapped — the clear flag is a no-op.
    ivvyDecision = 'NONE'
  }

  // ── Floor plan ─────────────────────────────────────────────────────────────
  const floorPlanCleared =
    room.floorPlanId !== null && snapshot.floorPlan.linkedPlanVenueId !== targetVenue.id
  const floorPlanKept =
    room.floorPlanId !== null && snapshot.floorPlan.linkedPlanVenueId === targetVenue.id

  // ── Combination links ──────────────────────────────────────────────────────
  const keepLinks: RoomTransferCombinationLink[] = []
  const detachLinks: RoomTransferCombinationLink[] = []
  for (const link of snapshot.combinations.links) {
    if (link.otherVisibleToTarget) keepLinks.push(link)
    else detachLinks.push(link)
  }
  const keepIds = keepLinks.map((link) => link.id)
  const detachIds = detachLinks.map((link) => link.id)

  const affectedCombos = new Map<string, string>()
  for (const link of detachLinks) {
    if (affectedCombos.has(link.combinationAreaId)) continue
    const comboName =
      link.combinationAreaId === room.id
        ? room.name
        : (snapshot.combinations.links.find((row) => row.combinationAreaId === link.combinationAreaId)
            ?.combinationName ??
          link.combinationName ??
          'COMBINATION')
    affectedCombos.set(link.combinationAreaId, comboName)
  }
  const detachedPerCombo = new Map<string, number>()
  for (const link of detachLinks) {
    detachedPerCombo.set(
      link.combinationAreaId,
      (detachedPerCombo.get(link.combinationAreaId) ?? 0) + 1,
    )
  }
  const incomplete: string[] = []
  for (const [comboId, name] of affectedCombos) {
    const total = snapshot.combinations.liveComponentCounts[comboId] ?? 0
    const remaining = Math.max(0, total - (detachedPerCombo.get(comboId) ?? 0))
    if (remaining === 1) incomplete.push(name)
  }
  const combinationsAffected = affectedCombos.size

  // ── Warnings (things the operator must know before confirming) ────────────
  const warnings: string[] = []
  if (targetVenue.isDemo) {
    warnings.push(`${targetVenue.name} IS THE DEMO VENUE — THE TRANSFER STILL APPLIES`)
  }
  if (sourceVenue.isDemo) {
    warnings.push(`${sourceVenue.name} IS THE DEMO VENUE — THE TRANSFER STILL APPLIES`)
  }
  const receivers = snapshot.receivers.map((row) => ({ venueId: row.venueId, name: row.name }))
  if (!targetVenue.roomsShareEnabled) {
    if (keepSourceAsShare) {
      warnings.push(
        `SHARING + THE ROOMS SCOPE IS OFF FOR ${targetVenue.name} — ${sourceVenue.name} WILL LOSE ACCESS TO THIS ROOM UNTIL IT IS ENABLED IN SETTINGS → SHARING`,
      )
    }
    if (receivers.length > 0) {
      warnings.push(
        `SHARING + THE ROOMS SCOPE IS OFF FOR ${targetVenue.name} — ${receivers.length} SHARED VENUE${receivers.length === 1 ? '' : 'S'} WILL LOSE ACCESS UNTIL IT IS ENABLED IN SETTINGS → SHARING`,
      )
    }
  }

  // ── Summary text (confirm modal) ───────────────────────────────────────────
  const feedCount = snapshot.feeds.ids.length
  const importedEvents = snapshot.feeds.importedEvents
  const weatherRules = snapshot.counts.weatherRules
  const feedFloorPlans = snapshot.feeds.crossVenueFloorPlanIds.length
  const foreignSetups = snapshot.floorPlan.foreignSetups
  const lines: string[] = []
  lines.push(`TRANSFER ${room.name} FROM ${sourceVenue.name} TO ${targetVenue.name}.`)
  lines.push(
    keepSourceAsShare
      ? `${targetVenue.name} BECOMES OWNER. ${sourceVenue.name} IS KEPT AS A SHARED VENUE.`
      : `${targetVenue.name} BECOMES OWNER. ${sourceVenue.name} LOSES ACCESS.`,
  )
  if (receivers.length > 0) {
    lines.push(`EXISTING SHARED VENUES KEPT: ${receivers.map((row) => row.name).join(', ')}.`)
  }
  lines.push(
    `MOVES WITH THE ROOM: ${plural(feedCount, 'CALENDAR')}, ${plural(importedEvents, 'IMPORTED EVENT')}, ${plural(weatherRules, 'WEATHER RULE')}.`,
  )
  lines.push(
    `DETACHED AND KEPT IN ${sourceVenue.name}: ${plural(snapshot.counts.bookings, 'BOOKING')}, ${plural(snapshot.counts.beoEvents, 'BEO EVENT')}, ${plural(snapshot.counts.manualEvents, 'MANUAL CALENDAR EVENT')}.`,
  )
  if (floorPlanCleared) {
    lines.push(
      `TABLE PLAN CLEARED — IT BELONGS TO ${snapshot.floorPlan.linkedPlanVenueId === sourceVenue.id ? sourceVenue.name : 'ANOTHER VENUE'}.`,
    )
  } else if (floorPlanKept) {
    lines.push(`TABLE PLAN KEPT — IT BELONGS TO ${targetVenue.name}.`)
  }
  if (foreignSetups > 0) {
    lines.push(
      `${plural(foreignSetups, 'ROOM SETUP')} ON A TABLE PLAN NOT OWNED BY ${targetVenue.name} UNLINKED — SETUPS STAY WITH THEIR PLAN.`,
    )
  }
  if (feedFloorPlans > 0) {
    lines.push(
      `${plural(feedFloorPlans, 'CALENDAR TABLE PLAN')} CLEARED (NOT OWNED BY ${targetVenue.name}).`,
    )
  }
  if (ivvyDecision === 'MOVE' && room.ivvySpaceId !== null) {
    lines.push(
      `IVVY MAPPING: SPACE #${room.ivvySpaceId} STAYS ON THE ROOM — ${targetVenue.name} IMPORTS IT ONLY IF ITS OWN IVVY CONNECTION USES THIS SPACE.`,
    )
    if (staleTargetRoomId) {
      lines.push(
        `A STALE DELETED ${targetVenue.name} ROOM HOLDING SPACE #${room.ivvySpaceId} IS CLEARED FIRST.`,
      )
    }
  } else if (ivvyDecision === 'CLEAR' && room.ivvySpaceId !== null) {
    lines.push(`IVVY MAPPING CLEARED (SPACE #${room.ivvySpaceId}).`)
  } else if (ivvyDecision === 'CONFLICT' && room.ivvySpaceId !== null) {
    lines.push(
      `IVVY CONFLICT: SPACE #${room.ivvySpaceId} IS ALREADY MAPPED TO ${conflictRoomName} IN ${targetVenue.name} — TICK CLEAR IVVY MAPPING TO MOVE WITHOUT IT.`,
    )
  }
  if (snapshot.combinations.links.length === 0) {
    lines.push('COMBINATIONS: NONE.')
  } else if (detachLinks.length === 0) {
    lines.push(
      `COMBINATIONS: ${plural(keepLinks.length, 'LINK')} STAY (EVERY LINKED ROOM IS VISIBLE TO ${targetVenue.name}).`,
    )
  } else {
    lines.push(
      `COMBINATIONS: ${combinationsAffected} AFFECTED, ${plural(detachLinks.length, 'LINK')} DETACHED${incomplete.length > 0 ? ` — LEFT INCOMPLETE: ${incomplete.join(', ')}` : ''}.`,
    )
  }

  const summary = lines.join('\n')
  const auditReason = `ROOM TRANSFERRED: ${room.name} — FROM ${sourceVenue.name} TO ${targetVenue.name}${keepSourceAsShare ? ` (${sourceVenue.name} KEPT AS SHARED VENUE)` : ''}`

  return {
    roomId: room.id,
    roomName: room.name,
    sourceVenue: { id: sourceVenue.id, name: sourceVenue.name },
    targetVenue: { id: targetVenue.id, name: targetVenue.name },
    keepSourceAsShare,
    clearIvvyMapping,
    blockers,
    warnings,
    summary,
    auditReason,
    moves: {
      feedIds: [...snapshot.feeds.ids],
      feeds: feedCount,
      importedEvents,
      weatherRules,
    },
    clears: {
      floorPlan: floorPlanCleared,
      feedFloorPlanIds: [...snapshot.feeds.crossVenueFloorPlanIds],
      feedFloorPlans,
      foreignSetups,
    },
    detaches: {
      bookings: snapshot.counts.bookings,
      beoEvents: snapshot.counts.beoEvents,
      manualEvents: snapshot.counts.manualEvents,
    },
    combinations: {
      keepIds,
      detachIds,
      combinationsAffected,
      incomplete,
    },
    ivvy: {
      spaceId: room.ivvySpaceId,
      decision: ivvyDecision,
      conflictRoomId,
      conflictRoomName,
      staleTargetRoomId,
    },
    receivers,
  }
}
