// Server side of the SwiftDOSnet connection check (PR 2 of #221 — observability).
//
// One function, `checkSwiftPosVenue`, is shared by the admin TEST CONNECTION
// route and the daily 04:00 internal-cron job, so both refresh the same cached
// snapshot on `Venue.swiftPosLastCheckAt` / `swiftPosLastCheckOk` /
// `swiftPosLastCheck`.
//
// The check is: `/api/version` identity + `/api/lookups` reachability, then the
// best-effort `/api/health` probe with the `/api/status` fallback. `/api/diagnostics`
// is NOT part of the contract and is never called. Health detail degrades to
// `HEALTH: NOT AVAILABLE` and never makes a reachable link fail.
//
// Prisma/network — never import from a client component.

import { prisma } from '@hospo-ops/db'
import type { Prisma } from '@hospo-ops/db'
import { fetchLookups, fetchSwiftPosProbe, swiftPosFailureResponse } from './swiftpos.server'
import { resolveSwiftPosIdentity } from './swiftpos-identity.server'
import {
  SWIFTPOS_CONSUMER_SELECT,
  resolveSwiftPosVenue,
  type SwiftPosConsumerVenueRow,
} from './swiftpos-source.server'
import {
  SWIFTPOS_AUTH_PROBE_PATH,
  SWIFTPOS_HEALTH_PATH,
  SWIFTPOS_STATUS_PATH,
  buildSwiftPosHealthSnapshot,
  parseLookupOptions,
  parseSwiftPosAuthProbe,
  probeAvailable,
  summariseHealthProbe,
  summariseLookupCounts,
  swiftPosHealthState,
  unreachableSwiftPosIdentity,
  type SwiftPosAuthProbe,
  type SwiftPosConnection,
  type SwiftPosHealthDetail,
  type SwiftPosHealthSnapshot,
  type SwiftPosHealthState,
  type SwiftPosLookupCounts,
  type SwiftPosLookupOptions,
} from './swiftpos-connection'

const EMPTY_COUNTS: SwiftPosLookupCounts = { locations: 0, terminals: 0, clerks: 0 }

/** The venue fields the check needs (a subset of the `Venue` row, incl. sharing). */
export interface SwiftPosHealthVenue extends SwiftPosConsumerVenueRow {
  id: string
  swiftPosBaseUrl?: string | null
  timezone?: string | null
  swiftPosLastCheckAt?: Date | null
}

export interface SwiftPosCheckResult {
  venueId: string
  /** HTTP status the admin route reports: 200 ok / 409 contract / 502 unreachable or auth. */
  httpStatus: number
  ok: boolean
  error: string | null
  /** The vendor rejected HHH's token (401/403) — retrying needs a new token. */
  authFailed: boolean
  snapshot: SwiftPosHealthSnapshot
}

/** One row from the daily runner — a real check, a same-day skip, or a crash. */
export type SwiftPosHealthRunRow =
  | { venueId: string; skipped: string; result?: undefined; error?: undefined }
  | { venueId: string; result: SwiftPosCheckResult; skipped?: undefined; error?: undefined }
  | { venueId: string; error: string; skipped?: undefined; result?: undefined }

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function dateKeyIn(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00'
  return `${get('year')}-${get('month')}-${get('day')}`
}

async function cacheSnapshot(venueId: string, snapshot: SwiftPosHealthSnapshot): Promise<void> {
  await prisma.venue.update({
    where: { id: venueId },
    data: {
      swiftPosLastCheckAt: new Date(snapshot.checkedAt),
      swiftPosLastCheckOk: snapshot.ok,
      swiftPosLastCheck: snapshot as unknown as Prisma.InputJsonValue,
    },
  })
}

/**
 * Probe `/api/health`, then `/api/status` only when health is absent. Both are
 * optional on older vendor builds, so this can be empty — never a failure.
 */
async function probeHealthDetail(
  connection: SwiftPosConnection,
  now: Date,
): Promise<SwiftPosHealthDetail> {
  const health = await fetchSwiftPosProbe(connection, SWIFTPOS_HEALTH_PATH)
  const status = probeAvailable(health)
    ? null
    : await fetchSwiftPosProbe(connection, SWIFTPOS_STATUS_PATH)
  return summariseHealthProbe({ health, status, now })
}

/**
 * Best-effort diagnostic from `GET /api/auth?path=/api/timeclock` (#435).
 * Outside the HHH contract — an older build (404), a malformed/HTML body or a
 * failed request is `null`. It never affects `ok`, tone or gating.
 */
async function probeTimeclockAuthPath(
  connection: SwiftPosConnection,
): Promise<SwiftPosAuthProbe | null> {
  try {
    const probe = await fetchSwiftPosProbe(connection, SWIFTPOS_AUTH_PROBE_PATH)
    if (!probeAvailable(probe)) return null
    return parseSwiftPosAuthProbe(probe.body)
  } catch {
    return null
  }
}

/**
 * Run the full check for ONE venue and cache the snapshot — success or failure.
 *
 * - identity `MISMATCH` / `AUTH_REQUIRED` → 409, lookups never called;
 * - `/api/lookups` failure → 502 (auth: `AUTH FAILED — CHECK THE SWIFTPOS TOKEN`,
 *   otherwise `COULD NOT REACH SWIFTDOSNET: …`);
 * - otherwise 200 with the lookups counts + the health detail.
 *
 * `force` defaults to `true`: TEST CONNECTION and the daily check must never
 * answer from the 5-minute identity cache.
 */
export async function checkSwiftPosVenue(
  venue: SwiftPosHealthVenue,
  options: { now?: Date; force?: boolean } = {},
): Promise<SwiftPosCheckResult> {
  const now = options.now ?? new Date()
  const ownBaseUrl = venue.swiftPosBaseUrl ?? ''
  const startedAt = Date.now()
  const checkedAt = now.toISOString()

  const resolved = await resolveSwiftPosVenue(venue.id, { venue })
  if (!resolved.ok) {
    // Fail closed: a broken shared source never falls back to the consumer's
    // own/blank connection, and the cached snapshot records the real reason.
    const identity = unreachableSwiftPosIdentity(resolved.error)
    const snapshot = buildSwiftPosHealthSnapshot({
      checkedAt,
      baseUrl: ownBaseUrl,
      identity,
      counts: EMPTY_COUNTS,
      latencyMs: 0,
      error: resolved.error,
    })
    await cacheSnapshot(venue.id, snapshot)
    return {
      venueId: venue.id,
      httpStatus: resolved.status,
      ok: false,
      error: resolved.error,
      authFailed: false,
      snapshot,
    }
  }
  const baseUrl = resolved.context.baseUrl ?? ownBaseUrl

  // A blank/whitespace-only URL must fail cleanly instead of building a
  // connection with an empty base URL (which would surface as a generic fetch
  // failure). This is a configuration problem, not an auth failure.
  const linked = resolved.context.connection
  if (!linked) {
    const identity = unreachableSwiftPosIdentity('URL NOT CONFIGURED')
    const snapshot = buildSwiftPosHealthSnapshot({
      checkedAt,
      baseUrl,
      identity,
      counts: EMPTY_COUNTS,
      latencyMs: 0,
      error: identity.message,
    })
    await cacheSnapshot(venue.id, snapshot)
    return {
      venueId: venue.id,
      httpStatus: 502,
      ok: false,
      error: identity.message,
      authFailed: false,
      snapshot,
    }
  }
  const connection = linked

  const identity = await resolveSwiftPosIdentity(connection, { force: options.force ?? true })

  // A wrong service / apiVersion drift / vendor AUTH REQUIRED is a contract
  // failure — fail closed and cache the failure so the UI can show it.
  if (!identity.canProceed) {
    const snapshot = buildSwiftPosHealthSnapshot({
      checkedAt,
      baseUrl,
      identity,
      counts: EMPTY_COUNTS,
      latencyMs: Date.now() - startedAt,
      error: identity.message,
    })
    await cacheSnapshot(venue.id, snapshot)
    return {
      venueId: venue.id,
      httpStatus: 409,
      ok: false,
      error: identity.message,
      authFailed: identity.status === 'AUTH_REQUIRED',
      snapshot,
    }
  }

  let counts: SwiftPosLookupCounts
  let lookupOptions: SwiftPosLookupOptions
  try {
    const lookups = await fetchLookups(connection)
    counts = summariseLookupCounts(lookups)
    lookupOptions = parseLookupOptions(lookups)
  } catch (e) {
    const failure = swiftPosFailureResponse(e)
    const detail = String(failure.body.error ?? 'UNKNOWN ERROR')
    const snapshot = buildSwiftPosHealthSnapshot({
      checkedAt,
      baseUrl,
      identity,
      counts: EMPTY_COUNTS,
      latencyMs: Date.now() - startedAt,
      error: detail,
    })
    await cacheSnapshot(venue.id, snapshot)
    return {
      venueId: venue.id,
      httpStatus: failure.status,
      ok: false,
      error: detail,
      authFailed: failure.body.authFailed === true,
      snapshot,
    }
  }

  const health = await probeHealthDetail(connection, now)
  const timeclockPath = await probeTimeclockAuthPath(connection)
  const snapshot = buildSwiftPosHealthSnapshot({
    checkedAt,
    baseUrl,
    identity,
    counts,
    latencyMs: Date.now() - startedAt,
    health,
    options: lookupOptions,
    timeclockPath,
  })
  await cacheSnapshot(venue.id, snapshot)

  return { venueId: venue.id, httpStatus: 200, ok: true, error: null, authFailed: false, snapshot }
}

/**
 * The daily check (internal cron, 04:00 in the app's `DEFAULT_TIMEZONE`): every
 * active non-demo venue with a SwiftDOSNet URL. A venue already checked earlier
 * the same **venue-local** day is skipped. With no configured venue this
 * returns immediately — **no network calls at all**. One venue throwing never
 * aborts the run: it is recorded as an `error` row and the rest continue.
 */
export async function runSwiftPosHealthChecks(args: {
  now?: Date
  force?: boolean
} = {}): Promise<SwiftPosHealthRunRow[]> {
  const now = args.now ?? new Date()
  const venues = await prisma.venue.findMany({
    where: {
      isActive: true,
      isDemo: false,
      deletedAt: null,
    },
    select: {
      ...SWIFTPOS_CONSUMER_SELECT,
      swiftPosLastCheckAt: true,
    },
  })

  // A venue is in scope when it owns a URL OR has a shared SwiftPOS link. A
  // broken shared source is still processed so the failure is recorded on its
  // snapshot rather than silently skipped.
  const configured = venues.filter(
    (v) => Boolean(v.swiftPosBaseUrl?.trim()) || Boolean(v.sharedSwiftPosVenueId),
  )
  if (configured.length === 0) return []

  const rows: SwiftPosHealthRunRow[] = []
  for (const venue of configured) {
    const timezone = venue.timezone || 'Pacific/Auckland'
    const checkedToday =
      venue.swiftPosLastCheckAt &&
      dateKeyIn(venue.swiftPosLastCheckAt, timezone) === dateKeyIn(now, timezone)
    if (!args.force && checkedToday) {
      rows.push({ venueId: venue.id, skipped: 'ALREADY CHECKED TODAY' })
      continue
    }

    try {
      rows.push({ venueId: venue.id, result: await checkSwiftPosVenue(venue, { now, force: true }) })
    } catch (e) {
      // A DB/cache write failure on one venue must not stop the others.
      rows.push({ venueId: venue.id, error: errorText(e) })
    }
  }
  return rows
}

/**
 * Cached health for the dashboard ATTENTION widget. `null` when the venue has
 * no SwiftDOSNet URL — not configured is not a warning.
 */
export async function swiftPosHealthForVenue(
  venueId: string,
  now: Date = new Date(),
): Promise<SwiftPosHealthState | null> {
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
  const resolved = await resolveSwiftPosVenue(venueId, { venue })
  if (!resolved.ok) {
    return { ok: false, stale: false, message: resolved.error }
  }
  if (!resolved.context.connection) return null

  const cached = venue.swiftPosLastCheck
  const message =
    cached && typeof cached === 'object' && !Array.isArray(cached)
      ? (() => {
          const value = (cached as Record<string, unknown>).message
          return typeof value === 'string' && value.trim() ? value.trim() : null
        })()
      : null

  return swiftPosHealthState(venue.swiftPosLastCheckAt, venue.swiftPosLastCheckOk, message, now)
}
