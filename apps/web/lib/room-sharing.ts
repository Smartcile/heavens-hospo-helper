// Shared-room privacy contract (#321).
//
// A room shared from its owner into another venue exposes the ROOM and its
// occupancy — not the owner's operations. This module is the single, pure
// definition of what a receiving venue may see:
//
//   EXPOSED   room: id, name, colour, capacity, floor plan id/slug/name,
//             isActive, sortOrder, ownerVenueId, ownerVenueName, isOwner, the
//             combination links needed for display
//             calendar event: id, title, startsAt, endsAt, allDay, pax,
//             areaId, source, blockout
//             booking: id, date, start/end time, party size, status, source,
//             areaId (contact name masked)
//
//   NEVER     the owner's room notes, iVvy integration credentials/config and
//             other sharing targets, calendar feed id/URL and feed notes,
//             room-setup photos, event staffing lines, open shifts and their
//             claims, roster shift names, booking contact names, BEO PDF links
//             and the owner's live counts. (The owner's mapped iVvy space id is
//             shown read-only in Settings → IVVY → ROOMS since #456.)
//
// Redaction is fail-closed: callers pass `isOwner: false` for anything the
// venue does not own, and the helper strips rather than trusting the client.

export interface SharedRoomEventLike {
  id: string
  feedId?: string | null
  title: string
  description?: string | null
  location?: string | null
  source?: string
  startsAt: string
  endsAt: string | null
  allDay: boolean
  pax?: number | null
  areaId?: string | null
  pdfPath?: string | null
  pdfUrl?: string | null
  staffing?: unknown[]
  openShifts?: unknown[]
  shifts?: unknown[]
  [key: string]: unknown
}

export interface SharedRoomBookingLike {
  id: string
  contactName?: string | null
  date?: unknown
  startTime?: string
  endTime?: string
  partySize?: number | null
  status?: string
  source?: string
  areaId?: string | null
  [key: string]: unknown
}

/** Fields always removed from an event in a room the venue does not own. */
export const SHARED_ROOM_EVENT_REDACTED_FIELDS = [
  'feedId',
  'pdfPath',
  'pdfUrl',
  'staffing',
  'openShifts',
  'shifts',
  'description',
  'location',
  'uid',
] as const

/** The label a receiving venue sees instead of the owner's booking name. */
export const SHARED_BOOKING_CONTACT_LABEL = 'RESERVED'

/**
 * The room fields a receiving venue may see (#353). Anything else on the Area
 * row (notes, iVvy room map, sharing graph, feeds, use counts) stays with the
 * owner. `ownerVenueName` is exposed so "SHARED FROM <VENUE>" is labelable.
 */
export const SHARED_AREA_EXPOSED_FIELDS = [
  'id',
  'name',
  'colour',
  'capacity',
  'floorPlanId',
  'floorPlan',
  'isActive',
  'sortOrder',
  'ownerVenueId',
  'ownerVenueName',
  'isOwner',
  'components',
  'usedIn',
] as const

export interface SharedAreaFloorPlan {
  id: string
  slug: string
  name: string
}

export interface SharedAreaComponent {
  id: string
  name: string
  colour: string | null
  isActive: boolean
}

export interface SharedAreaUsedIn {
  id: string
  name: string
}

/** The live Area row shape both room list routes load before shaping. */
export interface SharedAreaSource {
  id: string
  name: string
  colour?: string | null
  capacity?: number | null
  floorPlanId?: string | null
  floorPlan?: SharedAreaFloorPlan | null
  isActive?: boolean
  sortOrder?: number
  notes?: string | null
  ivvySpaceId?: number | null
  venueId: string
  venue?: { id: string; name: string } | null
  venueLinks?: Array<{
    venueId: string
    isOwner: boolean
    venue?: { id: string; name: string } | null
  }>
  components?: Array<{ componentArea: SharedAreaComponent }>
  partOfCombinations?: Array<{ combinationArea: SharedAreaUsedIn }>
}

/** A room as returned to its owner or to a receiving venue. */
export interface SharedAreaPayload {
  id: string
  name: string
  colour: string | null
  capacity: number | null
  floorPlanId: string | null
  floorPlan: SharedAreaFloorPlan | null
  isActive: boolean
  sortOrder: number
  ownerVenueId: string
  ownerVenueName: string | null
  isOwner: boolean
  components: SharedAreaComponent[]
  usedIn: SharedAreaUsedIn[]
  /** Owner only: a room's own notes never leave the owner's venue. */
  notes?: string | null
  /** Owner only: the iVvy room map is the owner's integration detail. */
  ivvySpaceId?: number | null
  /** Owner only: the other venues this room is shared with. */
  sharedWith?: Array<{ venueId: string; name: string }>
}

/**
 * Shape one room for the acting venue (#353). The owner gets its own fields
 * (minus the raw `venueLinks` relation, which `sharedWith` replaces); a
 * receiving venue gets only `SHARED_AREA_EXPOSED_FIELDS` plus the combination
 * links its room cards need. Neither role ever receives `venueLinks`.
 */
export function sharedAreaPayload(area: SharedAreaSource, isOwner: boolean): SharedAreaPayload {
  const base: SharedAreaPayload = {
    id: area.id,
    name: area.name,
    colour: area.colour ?? null,
    capacity: area.capacity ?? null,
    floorPlanId: area.floorPlanId ?? null,
    floorPlan: area.floorPlan ?? null,
    isActive: area.isActive ?? true,
    sortOrder: area.sortOrder ?? 0,
    ownerVenueId: area.venueId,
    ownerVenueName: area.venue?.name ?? null,
    isOwner,
    // Pick each field explicitly: a future Prisma include must not ride the
    // relation through into a receiving venue's payload.
    components: (area.components ?? []).map((link) => ({
      id: link.componentArea.id,
      name: link.componentArea.name,
      colour: link.componentArea.colour,
      isActive: link.componentArea.isActive,
    })),
    usedIn: (area.partOfCombinations ?? []).map((link) => ({
      id: link.combinationArea.id,
      name: link.combinationArea.name,
    })),
  }
  if (!isOwner) return base
  return {
    ...base,
    notes: area.notes ?? null,
    ivvySpaceId: area.ivvySpaceId ?? null,
    sharedWith: (area.venueLinks ?? [])
      .filter((link) => !link.isOwner && link.venueId !== area.venueId)
      .map((link) => ({ venueId: link.venueId, name: link.venue?.name ?? link.venueId })),
  }
}

/** True when the acting venue is not the room's owner. */
export function isSharedRoom(
  ownerVenueId: string,
  actingVenueId: string | null | undefined,
): boolean {
  return !!actingVenueId && ownerVenueId !== actingVenueId
}

/**
 * Redact one event for a shared room: drops feed identity/URLs, BEO PDF links,
 * staffing lines, open shifts/claims, roster shift names, description, location
 * and the source uid, and marks the row `sharedRoom` so the UI can label it.
 * `ivvyBookingId` is deliberately kept (#456) so the receiving venue's BEO
 * button opens the owner's cached documents read-only. Owner events are
 * returned untouched.
 */
export function redactSharedRoomEvent<T extends SharedRoomEventLike>(
  event: T,
  isOwner: boolean,
): T & { sharedRoom?: boolean } {
  if (isOwner) return event
  const out: SharedRoomEventLike = { ...event }
  for (const field of SHARED_ROOM_EVENT_REDACTED_FIELDS) delete out[field]
  out.sharedRoom = true
  out.feedId = null
  return out as T & { sharedRoom?: boolean }
}

/**
 * The contact name a booking in a shared room exposes. Callers pass their
 * existing permission result too: neither a non-booking viewer nor a receiving
 * venue ever sees the owner's customer name.
 */
export function sharedBookingContactLabel(args: {
  isOwner: boolean
  canViewBookings: boolean
}): string | null {
  if (!args.isOwner) return SHARED_BOOKING_CONTACT_LABEL
  return args.canViewBookings ? null : SHARED_BOOKING_CONTACT_LABEL
}

/** True when the receiving venue must not attach its own feed to the room. */
export function canAttachFeedToArea(areaOwnerVenueId: string, feedVenueId: string): boolean {
  return areaOwnerVenueId === feedVenueId
}
