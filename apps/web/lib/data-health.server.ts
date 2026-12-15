// Server aggregator for the dashboard SwiftPOS data-health widget (#373).
//
// Reads ONLY the cached Venue snapshot (`swiftPosLastCheckAt/Ok/LastCheck`) and
// auth metadata. Zero network calls, no vendor probe. Never returns the token,
// token hint, base URL or vendor error text.

import { prisma } from '@hospo-ops/db'
import { swiftPosAuthStatus } from './swiftpos-auth.server'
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
      swiftPosBaseUrl: true,
      swiftPosAuthMode: true,
      swiftPosAuthToken: true,
      timezone: true,
      swiftPosLastCheckAt: true,
      swiftPosLastCheckOk: true,
      swiftPosLastCheck: true,
    },
  })
  if (!venue || !venue.swiftPosBaseUrl || !venue.swiftPosBaseUrl.trim()) return null

  // Decryption stays server-side; only the boolean `authConfigured` leaves here.
  const auth = swiftPosAuthStatus({ swiftPosAuthToken: venue.swiftPosAuthToken })
  const snapshot = parseCachedHealth(venue.swiftPosLastCheck, {
    lastCheckAt: venue.swiftPosLastCheckAt,
    lastCheckOk: venue.swiftPosLastCheckOk,
  })
  return dataHealthView({
    snapshot,
    authMode: venue.swiftPosAuthMode,
    authConfigured: auth.authConfigured,
    now,
    timezone: venue.timezone,
  })
}
