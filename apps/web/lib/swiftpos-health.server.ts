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
import { fetchLookups, fetchSwiftPosProbe } from './swiftpos.server'
import { resolveSwiftPosIdentity } from './swiftpos-identity.server'
import {
  SWIFTPOS_HEALTH_PATH,
  SWIFTPOS_STATUS_PATH,
  buildSwiftPosHealthSnapshot,
  parseLookupOptions,
  probeAvailable,
  summariseHealthProbe,
  summariseLookupCounts,
  swiftPosHealthState,
  type SwiftPosHealthDetail,
  type SwiftPosHealthSnapshot,
  type SwiftPosHealthState,
  type SwiftPosLookupCounts,
  type SwiftPosLookupOptions,
} from './swiftpos-connection'

const EMPTY_COUNTS: SwiftPosLookupCounts = { locations: 0, terminals: 0, clerks: 0 }

/** The venue fields the check needs (a subset of the `Venue` row). */
export interface SwiftPosHealthVenue {
  id: string
  swiftPosBaseUrl: string
  timezone?: string | null
  swiftPosLastCheckAt?: Date | null
}

export interface SwiftPosCheckResult {
  venueId: string
  /** HTTP status the admin route reports: 200 ok / 409 contract / 502 unreachable. */
  httpStatus: number
  ok: boolean
  error: string | null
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
async function probeHealthDetail(baseUrl: string, now: Date): Promise<SwiftPosHealthDetail> {
  const health = await fetchSwiftPosProbe(baseUrl, SWIFTPOS_HEALTH_PATH)
  const status = probeAvailable(health) ? null : await fetchSwiftPosProbe(baseUrl, SWIFTPOS_STATUS_PATH)
  return summariseHealthProbe({ health, status, now })
}

/**
 * Run the full check for ONE venue and cache the snapshot — success or failure.
 *
 * - identity `MISMATCH` / `AUTH_REQUIRED` → 409, lookups never called;
 * - `/api/lookups` failure → 502 (`COULD NOT REACH SWIFTDOSNET: …`);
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
  const baseUrl = venue.swiftPosBaseUrl
  const startedAt = Date.now()
  const checkedAt = now.toISOString()

  const identity = await resolveSwiftPosIdentity(baseUrl, { force: options.force ?? true })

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
      snapshot,
    }
  }

  let counts: SwiftPosLookupCounts
  let lookupOptions: SwiftPosLookupOptions
  try {
    const lookups = await fetchLookups(baseUrl)
    counts = summariseLookupCounts(lookups)
    lookupOptions = parseLookupOptions(lookups)
  } catch (e) {
    const detail = errorText(e)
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
      httpStatus: 502,
      ok: false,
      error: `COULD NOT REACH SWIFTDOSNET: ${detail}`,
      snapshot,
    }
  }

  const health = await probeHealthDetail(baseUrl, now)
  const snapshot = buildSwiftPosHealthSnapshot({
    checkedAt,
    baseUrl,
    identity,
    counts,
    latencyMs: Date.now() - startedAt,
    health,
    options: lookupOptions,
  })
  await cacheSnapshot(venue.id, snapshot)

  return { venueId: venue.id, httpStatus: 200, ok: true, error: null, snapshot }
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
      swiftPosBaseUrl: { not: null },
      isActive: true,
      isDemo: false,
      deletedAt: null,
    },
    select: { id: true, swiftPosBaseUrl: true, timezone: true, swiftPosLastCheckAt: true },
  })

  const configured = venues.filter(
    (v): v is typeof v & { swiftPosBaseUrl: string } => Boolean(v.swiftPosBaseUrl),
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
      swiftPosBaseUrl: true,
      swiftPosLastCheckAt: true,
      swiftPosLastCheckOk: true,
      swiftPosLastCheck: true,
    },
  })
  if (!venue || !venue.swiftPosBaseUrl) return null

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
