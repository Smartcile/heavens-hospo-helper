// Server helpers for the shared SwiftPOS dashboard location filter (#443).
// Reads the consumer venue's cached `/api/lookups` snapshot + configured
// location ids (consumer-scoped, never copied from a shared source venue).

import {
  parseLookupOptions,
  type SwiftPosLookupOption,
} from '@/lib/swiftpos-connection'
import {
  normaliseLocationIdList,
  selectVenueSwiftPosLocations,
} from '@/lib/swiftpos-location-filter'
import {
  normaliseMasterGroupLocationMap,
  type SwiftPosMasterGroupLocationMap,
} from '@/lib/swiftpos-master-groups'

/** Location labels cached by the last SwiftPOS connection check. */
export function venueSwiftPosLookupLocations(venue: {
  swiftPosLastCheck?: unknown
}): SwiftPosLookupOption[] {
  const cached = venue.swiftPosLastCheck
  if (!cached || typeof cached !== 'object' || Array.isArray(cached)) return []
  return [...parseLookupOptions((cached as Record<string, unknown>).options).locations]
}

/** The venue's configured SwiftPOS location ids, normalised. */
export function venueConfiguredLocationIds(venue: { swiftPosLocationIds?: unknown }): string[] {
  return normaliseLocationIdList(venue.swiftPosLocationIds)
}

/**
 * The venue's configured SwiftPOS location options in lookup order: empty
 * configuration = every lookup location (legacy); otherwise only the configured
 * ids (still kept when the cached lookups are missing a label).
 */
export function venueSwiftPosLocations(venue: {
  swiftPosLocationIds?: unknown
  swiftPosLastCheck?: unknown
}): SwiftPosLookupOption[] {
  return selectVenueSwiftPosLocations(
    venue.swiftPosLocationIds,
    venueSwiftPosLookupLocations(venue),
  )
}

/**
 * The venue's SwiftPOS master-group → location attribution map (#482),
 * normalised. Consumer-scoped like the configured location ids; empty when
 * unset. Stored for the upcoming attributed-location reads — sales counts do
 * not use it yet.
 */
export function venueMasterGroupLocationMap(venue: {
  swiftPosMasterGroupLocationMap?: unknown
}): SwiftPosMasterGroupLocationMap {
  return normaliseMasterGroupLocationMap(venue.swiftPosMasterGroupLocationMap)
}
