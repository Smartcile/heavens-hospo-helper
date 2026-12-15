// Effective SwiftPOS source resolver (#423).
//
// Every SwiftPOS consumer (sales, covers, dockets, health, staff sync,
// timeclock, live staff, data health, cron) reads the connection through this
// one resolver. With no `Venue.sharedSwiftPosVenueId` the venue uses its own
// SwiftDOSnet connection. With a link the SOURCE venue supplies the connection
// + shared config (base URL, auth mode + decrypted token server-side only,
// trading-day start, sales pull time, sales refresh, docket refresh) while the
// consumer keeps its own timezone, health snapshot, caches, menu links, staff
// clerk links, sync runs, sales runs, docket states, dietary map and timeclock
// imports.
//
// Fail closed, single hop: consumer master gate off, source missing/deleted/
// inactive/sharing-disabled, source SWIFTPOS scope off, a self-link or a
// chained source all return a clear error. The raw token never leaves this
// module; callers serialise only `authConfigured`/`shared` state.
//
// Prisma/network — never import from a client component.

import { prisma } from '@hospo-ops/db'
import { venueSharesScope } from '@/lib/venue-sharing'
import { clampSwiftPosRefreshMinutes } from '@/lib/dashboard-refresh'
import { clampDocketRefreshSeconds } from '@/lib/swiftpos-dockets'
import {
  normaliseSwiftPosAuthMode,
  maskSwiftPosToken,
  asSwiftPosConnection,
  swiftPosAuthHeaders,
  type SwiftPosConnection,
} from '@/lib/swiftpos-connection'
import {
  swiftPosAuthStatus,
  swiftPosConnectionFingerprint,
  swiftPosAuthTokenFromVenue,
} from '@/lib/swiftpos-auth.server'
import {
  resolveSwiftPosSalesPullTime,
  resolveSwiftPosTradingDayStart,
} from '@/lib/swiftpos-trading-day'

/** The connection + shared config columns read from a consumer or source row. */
export const SWIFTPOS_CONNECTION_FIELDS = {
  swiftPosBaseUrl: true,
  swiftPosAuthMode: true,
  swiftPosAuthToken: true,
  swiftPosTokenUpdatedAt: true,
  swiftPosTradingDayStart: true,
  swiftPosSalesPullTime: true,
  swiftPosSalesRefreshMinutes: true,
  swiftPosDocketRefreshSeconds: true,
} as const

/** Sharing + connection fields for a source venue (nested relation select). */
export const SWIFTPOS_SOURCE_FIELDS = {
  id: true,
  name: true,
  isActive: true,
  deletedAt: true,
  sharingEnabled: true,
  sharingScopes: true,
  sharedSwiftPosVenueId: true,
  ...SWIFTPOS_CONNECTION_FIELDS,
} as const

/**
 * The consumer row select every SwiftPOS route/lib should use. Includes the
 * consumer's own connection fields, sharing flags, timezone and the nested
 * source relation so the resolver can resolve in one query.
 */
export const SWIFTPOS_CONSUMER_SELECT = {
  id: true,
  name: true,
  timezone: true,
  deletedAt: true,
  sharingEnabled: true,
  sharingScopes: true,
  sharedSwiftPosVenueId: true,
  ...SWIFTPOS_CONNECTION_FIELDS,
  sharedSwiftPosVenue: { select: SWIFTPOS_SOURCE_FIELDS },
} as const

export interface SwiftPosSourceFields {
  id?: string
  name?: string | null
  isActive?: boolean | null
  deletedAt?: Date | null
  sharingEnabled?: boolean | null
  sharingScopes?: unknown
  sharedSwiftPosVenueId?: string | null
  swiftPosBaseUrl?: string | null
  swiftPosAuthMode?: string | null
  swiftPosAuthToken?: string | null
  swiftPosTokenUpdatedAt?: Date | string | null
  swiftPosTradingDayStart?: string | null
  swiftPosSalesPullTime?: string | null
  swiftPosSalesRefreshMinutes?: number | null
  swiftPosDocketRefreshSeconds?: number | null
}

export interface SwiftPosConsumerVenueRow extends SwiftPosSourceFields {
  id: string
  name?: string | null
  timezone?: string | null
  sharedSwiftPosVenue?: SwiftPosSourceFields | null
}

export interface SwiftPosSourceConfig {
  tradingDayStart: string
  salesPullTime: string
  salesRefreshMinutes: number
  docketRefreshSeconds: number
}

export interface SwiftPosSourceContext {
  consumerVenueId: string
  consumerVenueName: string
  consumerTimezone: string
  sourceVenueId: string
  sourceVenueName: string
  shared: boolean
  /** Null when the effective source has no SwiftDOSnet URL. */
  baseUrl: string | null
  /** Null when unconfigured; carries the decrypted token server-side only. */
  connection: SwiftPosConnection | null
  authMode: 'NONE' | 'TOKEN'
  authConfigured: boolean
  /** Masked hint — only for the owner's own manager UI; never sent to a receiver. */
  authHint: string | null
  tokenUpdatedAt: string | null
  fingerprint: string
  config: SwiftPosSourceConfig
}

export type ResolveSwiftPosVenueResult =
  | { ok: true; context: SwiftPosSourceContext }
  | { ok: false; status: number; error: string }

function isoOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function configOf(row: SwiftPosSourceFields): SwiftPosSourceConfig {
  return {
    tradingDayStart: resolveSwiftPosTradingDayStart(row.swiftPosTradingDayStart),
    salesPullTime: resolveSwiftPosSalesPullTime(row.swiftPosSalesPullTime),
    salesRefreshMinutes: clampSwiftPosRefreshMinutes(row.swiftPosSalesRefreshMinutes),
    docketRefreshSeconds: clampDocketRefreshSeconds(row.swiftPosDocketRefreshSeconds),
  }
}

function buildContext(args: {
  consumer: SwiftPosConsumerVenueRow
  source: SwiftPosSourceFields
  shared: boolean
  sourceVenueName: string
}): SwiftPosSourceContext {
  const { consumer, source, shared } = args
  const baseUrl = source.swiftPosBaseUrl?.trim() || null
  const authMode = normaliseSwiftPosAuthMode(source.swiftPosAuthMode) ?? 'NONE'
  const authToken = baseUrl ? swiftPosAuthTokenFromVenue(source) : null
  const connection = baseUrl
    ? asSwiftPosConnection({ baseUrl, authMode, authToken })
    : null
  const status = swiftPosAuthStatus({
    swiftPosAuthToken: source.swiftPosAuthToken,
    swiftPosTokenUpdatedAt: source.swiftPosTokenUpdatedAt,
  })
  const config = configOf(source)
  const connectionFingerprint = swiftPosConnectionFingerprint({
    swiftPosBaseUrl: source.swiftPosBaseUrl,
    swiftPosAuthMode: source.swiftPosAuthMode,
    swiftPosAuthToken: source.swiftPosAuthToken,
  })
  const configFingerprint = [
    config.tradingDayStart,
    config.salesPullTime,
    config.salesRefreshMinutes,
    config.docketRefreshSeconds,
  ].join('|')
  return {
    consumerVenueId: consumer.id,
    consumerVenueName: consumer.name ?? consumer.id,
    consumerTimezone: consumer.timezone?.trim() || 'Pacific/Auckland',
    sourceVenueId: shared ? (source.id ?? consumer.id) : consumer.id,
    sourceVenueName: args.sourceVenueName,
    shared,
    baseUrl,
    connection,
    authMode,
    authConfigured: status.authConfigured,
    authHint: status.authHint,
    tokenUpdatedAt: status.tokenUpdatedAt,
    fingerprint: `${connectionFingerprint}|${configFingerprint}`,
    config,
  }
}

/**
 * Resolve the effective SwiftPOS source for one venue. Pass an already-loaded
 * consumer row (with `sharedSwiftPosVenue` selected) to avoid a second query;
 * otherwise the consumer row is loaded here. Never follows a chain: the
 * source itself pointing at another venue fails closed.
 */
export async function resolveSwiftPosVenue(
  venueId: string,
  options: { venue?: SwiftPosConsumerVenueRow | null } = {},
): Promise<ResolveSwiftPosVenueResult> {
  const consumer =
    options.venue !== undefined
      ? options.venue
      : await prisma.venue.findFirst({
          where: { id: venueId, deletedAt: null },
          select: SWIFTPOS_CONSUMER_SELECT,
        })
  if (!consumer || consumer.deletedAt) {
    return { ok: false, status: 404, error: 'VENUE NOT FOUND' }
  }

  const linkedId = consumer.sharedSwiftPosVenueId ?? null
  if (!linkedId) {
    return {
      ok: true,
      context: buildContext({
        consumer,
        source: consumer,
        shared: false,
        sourceVenueName: consumer.name ?? consumer.id,
      }),
    }
  }

  if (linkedId === consumer.id) {
    return {
      ok: false,
      status: 409,
      error: 'SWIFTPOS CANNOT BE SHARED FROM THIS VENUE — CLEAR THE SWIFTPOS LINK',
    }
  }
  if (consumer.sharingEnabled !== true) {
    return {
      ok: false,
      status: 409,
      error: 'SHARING IS OFF — RE-ENABLE SHARING OR CLEAR THE SWIFTPOS LINK',
    }
  }

  const source =
    consumer.sharedSwiftPosVenue !== undefined
      ? consumer.sharedSwiftPosVenue
      : await prisma.venue.findFirst({
          where: { id: linkedId },
          select: SWIFTPOS_SOURCE_FIELDS,
        })
  if (!source || source.deletedAt) {
    return { ok: false, status: 409, error: 'THE SHARED SWIFTPOS VENUE NO LONGER EXISTS' }
  }
  const sourceName = source.name ?? linkedId
  if (source.isActive === false) {
    return {
      ok: false,
      status: 409,
      error: `${sourceName} IS INACTIVE — SWIFTPOS SHARING IS SUSPENDED`,
    }
  }
  if (source.sharingEnabled !== true) {
    return {
      ok: false,
      status: 409,
      error: `${sourceName} HAS SHARING DISABLED — SWIFTPOS SHARING IS OFF`,
    }
  }
  if (!venueSharesScope(source as Parameters<typeof venueSharesScope>[0], 'SWIFTPOS')) {
    return {
      ok: false,
      status: 409,
      error: `${sourceName} IS NOT SHARING SWIFTPOS — ASK THAT VENUE TO ENABLE THE SWIFTPOS SCOPE`,
    }
  }
  if (source.sharedSwiftPosVenueId) {
    return {
      ok: false,
      status: 409,
      error: `SWIFTPOS SHARING IS SINGLE-HOP — ${sourceName} ALSO USES ANOTHER VENUE'S SWIFTPOS`,
    }
  }

  return {
    ok: true,
    context: buildContext({
      consumer,
      source,
      shared: true,
      sourceVenueName: sourceName,
    }),
  }
}

/** The non-secret SwiftPOS state a receiver response may include. */
export function publicSwiftPosSourceState(context: SwiftPosSourceContext): {
  shared: boolean
  sharedSwiftPosVenueId: string | null
  sharedSwiftPosVenueName: string | null
  authConfigured: boolean
  authHint: string | null
  tokenUpdatedAt: string | null
} {
  return {
    shared: context.shared,
    sharedSwiftPosVenueId: context.shared ? context.sourceVenueId : null,
    sharedSwiftPosVenueName: context.shared ? context.sourceVenueName : null,
    authConfigured: context.authConfigured,
    // Decision (#423): never expose the source token/hint beyond the
    // SHARED FROM label on a receiving venue.
    authHint: context.shared ? null : context.authHint,
    tokenUpdatedAt: context.shared ? null : context.tokenUpdatedAt,
  }
}

/** True when the context has a usable connection (base URL configured). */
export function swiftPosSourceConnected(
  context: SwiftPosSourceContext,
): context is SwiftPosSourceContext & { connection: SwiftPosConnection; baseUrl: string } {
  return context.connection !== null && Boolean(context.baseUrl)
}

/** Headers helper re-exported so callers that only hold a context stay simple. */
export function swiftPosSourceAuthHeaders(context: SwiftPosSourceContext): Record<string, string> {
  return context.connection ? swiftPosAuthHeaders(context.connection) : {}
}

export { maskSwiftPosToken }
