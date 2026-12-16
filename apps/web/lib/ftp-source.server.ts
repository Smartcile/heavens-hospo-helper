// Effective Free the Parking (FTP) source resolver (#424).
//
// Every FTP consumer — the public kiosk and guest-entry flows, the worker
// parking/staff-plate routes, all admin parking/ftp routes, metrics, the live
// board, health checks and cron — resolves the consumer venue through this one
// function. With no `Venue.sharedFtpVenueId` the venue uses its own FTP rows.
// With a link, the SOURCE venue supplies the single shared configuration and
// dataset (FtpSettings, ParkingConfig, FtpParkingType, Member/MemberPlate,
// FtpClaim/evidence, StaffParkingArea/Plate/Request and the operational rows
// stamped with the effective venueId).
//
// Fail closed, single hop: a pointer is NEVER allowed to fall back to the
// consumer's own rows. Consumer master gate off, source missing/deleted/
// inactive/sharing-disabled, source FTP scope off, a self-link or a chained
// source all return a clear 409. Public routes map the failure to their
// existing fail-closed responses; admin/worker routes return 409 or hide the
// tile.
//
// Resolution is deliberately NOT memoised: every read is DB-live and the
// routes are `no-store` / `force-dynamic`, so an owner edit or revoke applies
// at every receiver on the next request. If a cache is ever added it MUST key
// on consumerVenueId + effectiveVenueId + the source venue's updatedAt.
//
// Same-site / same-timezone assumption: the effective (source) venue's
// timezone governs claim windows and date keys. The consumer venue id is kept
// in public URLs, cookies and tokens so revocation fails closed per receiver.
//
// Prisma — never import from a client component.

import { prisma } from '@hospo-ops/db'
import { venueSharesScope, type SharingVenueLike } from '@/lib/venue-sharing'

export const DEFAULT_FTP_TIMEZONE = 'Pacific/Auckland'

/** The venue fields needed from a consumer or source row. */
export const FTP_SOURCE_SELECT = {
  id: true,
  name: true,
  timezone: true,
  isActive: true,
  deletedAt: true,
  sharingEnabled: true,
  sharingScopes: true,
  sharedFtpVenueId: true,
} as const

/** Consumer row select with the nested source relation (one query). */
export const FTP_CONSUMER_SELECT = {
  ...FTP_SOURCE_SELECT,
  sharedFtpVenue: { select: FTP_SOURCE_SELECT },
} as const

/** A live owning venue (used to filter cron probes and open-kiosk fallbacks). */
export const FTP_OWNING_VENUE_WHERE = {
  deletedAt: null,
  isActive: true,
  sharedFtpVenueId: null,
} as const

export interface FtpSourceVenueRow {
  id: string
  name?: string | null
  timezone?: string | null
  isActive?: boolean | null
  deletedAt?: Date | null
  sharingEnabled?: boolean | null
  sharingScopes?: unknown
  sharedFtpVenueId?: string | null
}

export interface FtpConsumerVenueRow extends FtpSourceVenueRow {
  id: string
  name?: string | null
  timezone?: string | null
  sharedFtpVenue?: FtpSourceVenueRow | null
}

export interface FtpContext {
  consumerVenueId: string
  consumerVenueName: string
  effectiveVenueId: string
  effectiveVenueName: string
  shared: boolean
  sourceVenueId: string | null
  sourceVenueName: string | null
  sourceVenue: FtpSourceVenueRow | null
  /** Effective (source when shared) venue timezone. */
  timezone: string
  /** `{ venueId, venueName }` of the source while shared, else null. */
  sharedFrom: { venueId: string; venueName: string } | null
}

export type ResolveFtpContextResult =
  | { ok: true; context: FtpContext }
  | { ok: false; status: number; error: string }

function timezoneOf(row: FtpSourceVenueRow | null | undefined): string {
  return row?.timezone?.trim() || DEFAULT_FTP_TIMEZONE
}

/**
 * Resolve the effective FTP venue for a consumer venue. Pass an already-loaded
 * consumer row (with `sharedFtpVenue` selected) to avoid a second query;
 * otherwise the row is loaded here. Never follows a chain: a source that
 * itself points at another venue fails closed.
 */
export async function resolveFtpContext(
  venueId: string,
  options: { venue?: FtpConsumerVenueRow | null } = {},
): Promise<ResolveFtpContextResult> {
  const consumer =
    options.venue !== undefined
      ? options.venue
      : await prisma.venue.findFirst({
          where: { id: venueId, deletedAt: null },
          select: FTP_CONSUMER_SELECT,
        })
  if (!consumer || consumer.deletedAt) {
    return { ok: false, status: 404, error: 'VENUE NOT FOUND' }
  }

  const consumerId = consumer.id ?? venueId
  const consumerName = consumer.name?.trim() || consumerId
  const linkedId = consumer.sharedFtpVenueId ?? null

  if (!linkedId) {
    return {
      ok: true,
      context: {
        consumerVenueId: consumerId,
        consumerVenueName: consumerName,
        effectiveVenueId: consumerId,
        effectiveVenueName: consumerName,
        shared: false,
        sourceVenueId: null,
        sourceVenueName: null,
        sourceVenue: null,
        timezone: timezoneOf(consumer),
        sharedFrom: null,
      },
    }
  }

  if (linkedId === consumerId) {
    return {
      ok: false,
      status: 409,
      error: 'FREE THE PARKING CANNOT BE SHARED FROM THIS VENUE — CLEAR THE FREE THE PARKING LINK',
    }
  }
  if (consumer.sharingEnabled !== true) {
    return {
      ok: false,
      status: 409,
      error: 'SHARING IS OFF — RE-ENABLE SHARING OR CLEAR THE FREE THE PARKING LINK',
    }
  }

  const source =
    consumer.sharedFtpVenue !== undefined
      ? consumer.sharedFtpVenue
      : await prisma.venue.findFirst({
          where: { id: linkedId },
          select: FTP_SOURCE_SELECT,
        })
  if (!source || source.deletedAt) {
    return { ok: false, status: 409, error: 'THE SHARED FREE THE PARKING VENUE NO LONGER EXISTS' }
  }
  const sourceName = source.name?.trim() || linkedId
  if (source.isActive === false) {
    return {
      ok: false,
      status: 409,
      error: `${sourceName} IS INACTIVE — FREE THE PARKING SHARING IS SUSPENDED`,
    }
  }
  if (source.sharingEnabled !== true) {
    return {
      ok: false,
      status: 409,
      error: `${sourceName} HAS SHARING DISABLED — FREE THE PARKING SHARING IS OFF`,
    }
  }
  if (!venueSharesScope(source as SharingVenueLike, 'FTP')) {
    return {
      ok: false,
      status: 409,
      error: `${sourceName} IS NOT SHARING FREE THE PARKING — ASK THAT VENUE TO ENABLE THE FREE THE PARKING SCOPE`,
    }
  }
  if (source.sharedFtpVenueId) {
    return {
      ok: false,
      status: 409,
      error: `FREE THE PARKING SHARING IS SINGLE-HOP — ${sourceName} ALSO USES ANOTHER VENUE'S FREE THE PARKING`,
    }
  }

  return {
    ok: true,
    context: {
      consumerVenueId: consumerId,
      consumerVenueName: consumerName,
      effectiveVenueId: source.id,
      effectiveVenueName: sourceName,
      shared: true,
      sourceVenueId: source.id,
      sourceVenueName: sourceName,
      sourceVenue: source,
      timezone: timezoneOf(source),
      sharedFrom: { venueId: source.id, venueName: sourceName },
    },
  }
}

/** Owner-only admin write message for a shared receiver. */
export function ftpSharedWriteMessage(context: FtpContext): string {
  return `SHARED FROM ${context.effectiveVenueName} - MANAGE FREE THE PARKING IN ${context.effectiveVenueName}`
}

/** 409 result when a shared receiver attempts an owner-only admin write/reveal. */
export function ftpReadOnlyError(context: FtpContext): { status: number; error: string } | null {
  if (!context.shared) return null
  return { status: 409, error: ftpSharedWriteMessage(context) }
}

/** Additive flags every admin FTP GET includes so the UI can go read-only. */
export function ftpContextFlags(context: FtpContext): {
  shared: boolean
  canEdit: boolean
  sharedFrom: { venueId: string; venueName: string } | null
} {
  return {
    shared: context.shared,
    canEdit: !context.shared,
    sharedFrom: context.sharedFrom,
  }
}

/** The additive `sharedFrom` field worker responses include for a small note. */
export function ftpSharedFrom(context: FtpContext): { venueId: string; venueName: string } | null {
  return context.sharedFrom
}
