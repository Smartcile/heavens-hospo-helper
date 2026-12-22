// Admin venue GET/PUT response shaping (#423).
//
// Never serialises the write-only SwiftDOSnet token (own or shared source). A
// receiving venue with a live shared SwiftPOS connection gets the effective
// connection/config values (so Settings shows the synced settings) but never
// the source token hint. A receiving venue with a live shared LOCATION source
// gets the effective coordinates/label. Nested source relations are stripped
// before serialisation so a future column can never leak through them.

import { publicSwiftPosVenue } from './swiftpos-auth.server'
import {
  resolveSwiftPosVenue,
  type SwiftPosConsumerVenueRow,
} from './swiftpos-source.server'
import {
  resolveVenueLocationSource,
  type LocationSourceVenueRow,
} from './location-source.server'

export interface AdminVenueSerializable {
  id: string
  name?: string | null
  brandName?: string | null
  brandPhone?: string | null
  brandEmail?: string | null
  brandWebsite?: string | null
  brandLogoFile?: string | null
  latitude?: number | null
  longitude?: number | null
  locationLabel?: string | null
  sharingEnabled?: boolean | null
  sharingScopes?: unknown
  sharedSwiftPosVenueId?: string | null
  sharedSwiftPosVenue?: { id?: string; name?: string | null } | null
  sharedLocationVenueId?: string | null
  sharedLocationVenue?: { id?: string; name?: string | null } | null
  swiftPosBaseUrl?: string | null
  swiftPosAuthMode?: string | null
  swiftPosAuthToken?: string | null
  swiftPosTokenUpdatedAt?: Date | string | null
  swiftPosTradingDayStart?: string | null
  swiftPosSalesPullTime?: string | null
  swiftPosSalesRefreshMinutes?: number | null
  swiftPosDocketRefreshSeconds?: number | null
  swiftPosMasterGroupLocationMap?: unknown
  swiftPosExcludedTableNumbers?: unknown
  swiftPosGiftCardConfig?: unknown
}

export async function serializeVenueForAdmin<T extends AdminVenueSerializable>(
  venue: T,
): Promise<Record<string, unknown>> {
  const { sharedSwiftPosVenue, sharedLocationVenue, ...scalars } = venue
  let row: Record<string, unknown> = publicSwiftPosVenue(scalars) as unknown as Record<
    string,
    unknown
  >

  if (venue.sharedSwiftPosVenueId) {
    const resolved = await resolveSwiftPosVenue(venue.id, {
      venue: venue as unknown as SwiftPosConsumerVenueRow,
    })
    const sourceName = resolved.ok
      ? resolved.context.sourceVenueName
      : (sharedSwiftPosVenue?.name ?? null)
    row = {
      ...row,
      sharedSwiftPosVenueId: venue.sharedSwiftPosVenueId,
      sharedSwiftPosVenueName: sourceName,
      swiftPosShared: true,
    }
    if (resolved.ok) {
      const ctx = resolved.context
      row = {
        ...row,
        swiftPosBaseUrl: ctx.baseUrl,
        swiftPosAuthMode: ctx.authMode,
        swiftPosTradingDayStart: ctx.config.tradingDayStart,
        swiftPosSalesPullTime: ctx.config.salesPullTime,
        swiftPosSalesRefreshMinutes: ctx.config.salesRefreshMinutes,
        swiftPosDocketRefreshSeconds: ctx.config.docketRefreshSeconds,
        authConfigured: ctx.authConfigured,
        // Decision (#423): never expose the source token hint to a receiver.
        authHint: null,
        tokenUpdatedAt: null,
      }
    } else {
      // Fail closed: a broken share never presents the receiver's own/blank
      // connection as if it were the shared source's.
      row = {
        ...row,
        swiftPosBaseUrl: null,
        authConfigured: false,
        authHint: null,
        tokenUpdatedAt: null,
      }
    }
  } else {
    row.sharedSwiftPosVenueName = null
  }

  if (venue.sharedLocationVenueId) {
    const loc = await resolveVenueLocationSource(venue.id, {
      venue: venue as unknown as LocationSourceVenueRow,
    })
    const sourceName = loc.ok
      ? loc.context.sourceVenueName
      : (sharedLocationVenue?.name ?? null)
    row = {
      ...row,
      sharedLocationVenueId: venue.sharedLocationVenueId,
      sharedLocationVenueName: sourceName,
      locationShared: true,
    }
    if (loc.ok) {
      row = {
        ...row,
        latitude: loc.context.shared ? loc.context.latitude : (venue.latitude ?? null),
        longitude: loc.context.shared ? loc.context.longitude : (venue.longitude ?? null),
        locationLabel: loc.context.shared
          ? loc.context.locationLabel
          : (venue.locationLabel ?? null),
      }
    } else {
      // Fail closed: never display the receiver's own coordinates under a
      // broken shared-location link.
      row = {
        ...row,
        latitude: null,
        longitude: null,
        locationLabel: null,
      }
    }
  } else {
    row.sharedLocationVenueName = null
  }

  return row
}
