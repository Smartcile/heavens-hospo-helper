// Shared-room privacy contract (#321).
//
// A room shared from its owner into another venue exposes the ROOM and its
// occupancy — not the owner's operations. This module is the single, pure
// definition of what a receiving venue may see:
//
//   EXPOSED   room: id, name, colour, capacity, floor plan slug/name, isOwner
//             calendar event: id, title, startsAt, endsAt, allDay, pax,
//             areaId, source, blockout
//             booking: id, date, start/end time, party size, status, source,
//             areaId (contact name masked)
//
//   NEVER     the owner's calendar feed id/URL and feed notes, event staffing
//             lines, open shifts and their claims, roster shift names, booking
//             contact names, and BEO PDF links.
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
  'ivvyBookingId',
] as const

/** The label a receiving venue sees instead of the owner's booking name. */
export const SHARED_BOOKING_CONTACT_LABEL = 'RESERVED'

/** True when the acting venue is not the room's owner. */
export function isSharedRoom(
  ownerVenueId: string,
  actingVenueId: string | null | undefined,
): boolean {
  return !!actingVenueId && ownerVenueId !== actingVenueId
}

/**
 * Redact one event for a shared room: drops feed identity/URLs, BEO PDF links,
 * staffing lines, open shifts/claims, roster shift names, description, location,
 * the source uid and the iVvy booking link, and marks the row `sharedRoom` so
 * the UI can label it. Owner events are returned untouched.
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
