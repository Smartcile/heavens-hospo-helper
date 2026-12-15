// Server aggregator for the dashboard SwiftPOS data-health widget (#373).
//
// Reads ONLY the cached Venue snapshot (`swiftPosLastCheckAt/Ok/LastCheck`) and
// auth metadata. Zero network calls, no vendor probe. Never returns the token,
// token hint, base URL or vendor error text.

import { prisma } from '@hospo-ops/db'
import {
  SWIFTPOS_CONSUMER_SELECT,
  resolveSwiftPosVenue,
  type SwiftPosConsumerVenueRow,
} from './swiftpos-source.server'
import { dataHealthView, parseCachedHealth, type DataHealthView } from './data-health'

/**
 * Cached SwiftPOS data-health view for one venue. `null` when the venue has no
 * SwiftDOSNet URL — not configured is never a warning and hides the widget.
 */
export async function swiftPosDataHealthForVenue(
  venueId: string,
  now: Date = new Date(),
): Promise<DataHealthView | null> {
  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: {
      ...SWIFTPOS_CONSUMER_SELECT,
      swiftPosLastCheckAt: true,
      swiftPosLastCheckOk: true,
      swiftPosLastCheck: true,
    },
  })
  if (!venue) return null
  // Resolve the effective SwiftPOS source (#423). A broken shared source fails
  // closed (widget hidden) rather than showing a stale local connection state.
  const resolved = await resolveSwiftPosVenue(venueId, {
    venue: venue as unknown as SwiftPosConsumerVenueRow,
  })
  if (!resolved.ok || !resolved.context.connection) return null

  // Decryption stays server-side; only the boolean `authConfigured` leaves here.
  const snapshot = parseCachedHealth(venue.swiftPosLastCheck, {
    lastCheckAt: venue.swiftPosLastCheckAt,
    lastCheckOk: venue.swiftPosLastCheckOk,
  })
  return dataHealthView({
    snapshot,
    authMode: resolved.context.authMode,
    authConfigured: resolved.context.authConfigured,
    now,
    timezone: venue.timezone,
  })
}
