// Effective venue location source resolver (#423).
//
// Weather uses a venue's own `latitude` / `longitude` / `locationLabel` unless
// `Venue.sharedLocationVenueId` points at another venue. Sharing is single-hop
// and fails closed: consumer master gate off, source missing/deleted/inactive/
// sharing-off, source LOCATION scope off, a self-link or a chained source all
// return a clear error — never a silent fallback to the consumer's own point.
//
// Shares coordinates + location label only. `weatherEnabled`, weather rules,
// venue timezone and alerts stay local on the consumer.
//
// Prisma — never import from a client component.

import { prisma } from '@hospo-ops/db'
import { venueSharesScope } from '@/lib/venue-sharing'

export const LOCATION_SOURCE_NESTED_SELECT = {
  id: true,
  name: true,
  isActive: true,
  deletedAt: true,
  sharingEnabled: true,
  sharingScopes: true,
  sharedLocationVenueId: true,
  latitude: true,
  longitude: true,
  locationLabel: true,
} as const

export interface LocationSourceVenueRow {
  id?: string
  name?: string | null
  timezone?: string | null
  isActive?: boolean | null
  deletedAt?: Date | null
  sharingEnabled?: boolean | null
  sharingScopes?: unknown
  sharedLocationVenueId?: string | null
  latitude?: number | null
  longitude?: number | null
  locationLabel?: string | null
  sharedLocationVenue?:
    | {
        id: string
        name: string
        isActive: boolean
        deletedAt: Date | null
        sharingEnabled: boolean
        sharingScopes: unknown
        sharedLocationVenueId: string | null
        latitude: number | null
        longitude: number | null
        locationLabel: string | null
      }
    | null
}

export interface VenueLocationSourceContext {
  consumerVenueId: string
  consumerVenueName: string
  sourceVenueId: string
  sourceVenueName: string
  shared: boolean
  latitude: number | null
  longitude: number | null
  locationLabel: string | null
}

export type VenueLocationSourceResult =
  | { ok: true; context: VenueLocationSourceContext }
  | { ok: false; status: number; error: string }

export async function resolveVenueLocationSource(
  venueId: string,
  options: { venue?: LocationSourceVenueRow | null } = {},
): Promise<VenueLocationSourceResult> {
  const venue =
    options.venue !== undefined
      ? options.venue
      : await prisma.venue.findFirst({
          where: { id: venueId, deletedAt: null },
          select: {
            id: true,
            name: true,
            timezone: true,
            isActive: true,
            deletedAt: true,
            sharingEnabled: true,
            sharingScopes: true,
            sharedLocationVenueId: true,
            latitude: true,
            longitude: true,
            locationLabel: true,
            sharedLocationVenue: { select: LOCATION_SOURCE_NESTED_SELECT },
          },
        })
  if (!venue || venue.deletedAt) {
    return { ok: false, status: 404, error: 'VENUE NOT FOUND' }
  }
  const consumerName = venue.name ?? venue.id ?? venueId
  const own: VenueLocationSourceContext = {
    consumerVenueId: venue.id ?? venueId,
    consumerVenueName: consumerName,
    sourceVenueId: venue.id ?? venueId,
    sourceVenueName: consumerName,
    shared: false,
    latitude: venue.latitude ?? null,
    longitude: venue.longitude ?? null,
    locationLabel: venue.locationLabel ?? null,
  }

  const linkedId = venue.sharedLocationVenueId ?? null
  if (!linkedId) return { ok: true, context: own }

  if (linkedId === (venue.id ?? venueId)) {
    return {
      ok: false,
      status: 409,
      error: 'LOCATION CANNOT BE SHARED FROM THIS VENUE — CLEAR THE LOCATION LINK',
    }
  }
  if (venue.sharingEnabled !== true) {
    return {
      ok: false,
      status: 409,
      error: 'SHARING IS OFF — RE-ENABLE SHARING OR CLEAR THE LOCATION LINK',
    }
  }
  const source =
    venue.sharedLocationVenue !== undefined
      ? venue.sharedLocationVenue
      : await prisma.venue.findFirst({
          where: { id: linkedId },
          select: LOCATION_SOURCE_NESTED_SELECT,
        })
  if (!source || source.deletedAt) {
    return { ok: false, status: 409, error: 'THE SHARED LOCATION VENUE NO LONGER EXISTS' }
  }
  if (source.isActive === false) {
    return {
      ok: false,
      status: 409,
      error: `${source.name} IS INACTIVE — LOCATION SHARING IS SUSPENDED`,
    }
  }
  if (source.sharingEnabled !== true) {
    return {
      ok: false,
      status: 409,
      error: `${source.name} HAS SHARING DISABLED — LOCATION SHARING IS OFF`,
    }
  }
  if (!venueSharesScope(source, 'LOCATION')) {
    return {
      ok: false,
      status: 409,
      error: `${source.name} IS NOT SHARING LOCATION — ASK THAT VENUE TO ENABLE THE LOCATION SCOPE`,
    }
  }
  if (source.sharedLocationVenueId) {
    return {
      ok: false,
      status: 409,
      error: `LOCATION SHARING IS SINGLE-HOP — ${source.name} ALSO USES ANOTHER VENUE'S LOCATION`,
    }
  }
  return {
    ok: true,
    context: {
      consumerVenueId: venue.id ?? venueId,
      consumerVenueName: consumerName,
      sourceVenueId: source.id,
      sourceVenueName: source.name,
      shared: true,
      latitude: source.latitude ?? null,
      longitude: source.longitude ?? null,
      locationLabel: source.locationLabel ?? null,
    },
  }
}
