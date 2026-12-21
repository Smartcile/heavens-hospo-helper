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
import { normaliseSwiftPosExcludedTableNumbers } from '@/lib/swiftpos-pending-sales'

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
 * The venue's SwiftPOS master-group → location attribution map (#482/#552),
 * normalised. Consumer-scoped like the configured location ids; empty when
 * unset. Sales widgets/report serialise its numeric keys to SwiftDOSnet's
 * `attribute` scalar; covers/clocks/dockets stay POS-location.
 */
export function venueMasterGroupLocationMap(venue: {
  swiftPosMasterGroupLocationMap?: unknown
}): SwiftPosMasterGroupLocationMap {
  return normaliseMasterGroupLocationMap(venue.swiftPosMasterGroupLocationMap)
}

/**
 * The venue's venue-wide excluded table numbers for the dashboard PENDING
 * SALES block (#558), normalised. Consumer-scoped like the configured location
 * ids; empty = no exclusions.
 */
export function venueSwiftPosExcludedTableNumbers(venue: {
  swiftPosExcludedTableNumbers?: unknown
}): string[] {
  return normaliseSwiftPosExcludedTableNumbers(venue.swiftPosExcludedTableNumbers)
}
