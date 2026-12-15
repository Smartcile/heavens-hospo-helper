// The shared SwiftPOS guest-covers reader (#310).
//
// Mirrors `lib/swiftpos-sales.server.ts`: loads the venue, checks the link and
// identity, calls SwiftDOSnet's `/api/analytics/covers`, and maps the vendor
// error contract (auth 401/403 → 502 authFailed; vendor 400 → 400; vendor
// 404 → 502 "not available on this build"; anything else → 502 unavailable —
// never a fake empty report). Read-only: nothing is written to SwiftDOSnet or
// SwiftPOS.
//
// The route and a later dashboard covers reader (#371) share this helper.
// Prisma/network — never import from a client component.

import { prisma } from '@hospo-ops/db'
import {
  fetchCoversReport,
  isSwiftPosAuthFailure,
  swiftPosFailureResponse,
  SwiftPosHttpError,
} from '@/lib/swiftpos.server'
import { resolveSwiftPosIdentity } from '@/lib/swiftpos-identity.server'
import {
  SWIFTPOS_CONSUMER_SELECT,
  resolveSwiftPosVenue,
  type SwiftPosConsumerVenueRow,
} from '@/lib/swiftpos-source.server'
import {
  coversQueryError,
  type CoversQuery,
  type CoversReport,
} from '@/lib/swiftpos-covers'

export interface SwiftPosCoversVenue {
  id: string
  name?: string
  timezone: string
  swiftPosLastCheck?: unknown
  swiftPosBaseUrl: string | null
  swiftPosAuthMode?: string | null
  swiftPosAuthToken?: string | null
  sharingEnabled?: boolean | null
  sharingScopes?: unknown
  sharedSwiftPosVenueId?: string | null
  sharedSwiftPosVenue?: unknown
  swiftPosTokenUpdatedAt?: Date | string | null
  swiftPosTradingDayStart?: string | null
  swiftPosSalesPullTime?: string | null
  swiftPosSalesRefreshMinutes?: number | null
  swiftPosDocketRefreshSeconds?: number | null
}

export interface SwiftPosCoversReportSuccess {
  ok: true
  venue: SwiftPosCoversVenue & { swiftPosBaseUrl: string }
  query: CoversQuery
  report: CoversReport
  durationMs: number
}

export interface SwiftPosCoversReportFailure {
  ok: false
  status: number
  body: Record<string, unknown>
}

export type SwiftPosCoversReportResult =
  | SwiftPosCoversReportSuccess
  | SwiftPosCoversReportFailure

export const SWIFTPOS_COVERS_UNAVAILABLE_MESSAGE =
  'COVERS REPORT NOT AVAILABLE ON THIS SWIFTDOSNET BUILD'

/**
 * Read one covers report for a venue. The caller may pass an already-loaded
 * venue row (saves a second query). Invalid queries fail with 400 before any
 * vendor call, so every entry point enforces the same strict contract.
 */
export async function runSwiftPosCoversReport(options: {
  venueId: string
  query: CoversQuery
  /** A venue row the caller already loaded (saves a second query). */
  venue?: SwiftPosCoversVenue | null
}): Promise<SwiftPosCoversReportResult> {
  const venue = options.venue ?? await prisma.venue.findUnique({
    where: { id: options.venueId },
    select: {
      ...SWIFTPOS_CONSUMER_SELECT,
      swiftPosLastCheck: true,
    },
  })
  if (!venue) return { ok: false, status: 404, body: { error: 'Venue not found' } }

  const resolved = await resolveSwiftPosVenue(options.venueId, {
    venue: venue as unknown as SwiftPosConsumerVenueRow,
  })
  if (!resolved.ok) {
    return { ok: false, status: resolved.status, body: { error: resolved.error } }
  }
  if (!resolved.context.connection || !resolved.context.baseUrl) {
    return {
      ok: false,
      status: 400,
      body: { error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE' },
    }
  }

  const queryError = coversQueryError(options.query)
  if (queryError) return { ok: false, status: 400, body: { error: queryError } }

  // Prove the target is SwiftDOSNet before calling it. MISSING (older build)
  // and UNREACHABLE proceed; a wrong service, a version mismatch or a vendor
  // AUTH REQUIRED mode (with no HHH token) fails closed.
  const connection = resolved.context.connection
  const identity = await resolveSwiftPosIdentity(connection)
  if (!identity.canProceed) {
    return { ok: false, status: 409, body: { error: identity.message, identity } }
  }

  const startedAt = Date.now()
  let report: CoversReport
  try {
    report = await fetchCoversReport(connection, options.query)
  } catch (e) {
    if (isSwiftPosAuthFailure(e)) {
      const failure = swiftPosFailureResponse(e)
      return { ok: false, status: failure.status, body: failure.body }
    }
    if (e instanceof SwiftPosHttpError && e.status === 400) {
      // Vendor validation error (e.g. a rejected filter); its `{ error }` detail
      // is carried in the message. Never turned into an empty report.
      return { ok: false, status: 400, body: { error: e.message } }
    }
    if (e instanceof SwiftPosHttpError && e.status === 404) {
      // Endpoint missing on an older SwiftDOSnet build.
      return {
        ok: false,
        status: 502,
        body: { error: SWIFTPOS_COVERS_UNAVAILABLE_MESSAGE },
      }
    }
    // 500/502/503 or a network failure — unavailable, never an empty 0-covers report.
    const failure = swiftPosFailureResponse(e)
    return { ok: false, status: failure.status, body: failure.body }
  }
  const durationMs = Date.now() - startedAt

  return {
    ok: true,
    venue: { ...venue, swiftPosBaseUrl: resolved.context.baseUrl },
    query: options.query,
    report,
    durationMs,
  }
}
