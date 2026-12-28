// Server half of SwiftPOS staff clocks (#397).
//
// One vendor read (`GET /api/timeclock?from=&to=`) is shared for ~15 s in the
// #374 route cache, keyed by venue + range + non-secret connection
// fingerprint. AFTER the cache (always fresh against local state):
//   - match clerks to staff by `Staff.swiftPosId` (trim/uppercase; duplicate
//     codes are reported ambiguous and never silently picked),
//   - keep live Touch clocks read-only for the ON SHIFT NOW strip,
//   - keep closed Touch clocks awaiting commit read-only for the FINISHED strip
//     (#445) — deduped against committed rows and local `TimeClock` keys, never
//     imported,
//   - idempotently import CLOSED committed main-DB clocks into HOSPO
//     `TimeClock` keyed on `swiftPosClockId` (ClockingGUID, fallback vendor
//     ID). New rows are `source: SWIFTPOS`, `approvalStatus: PENDING`.
//     Existing PENDING rows update clockOut/breaks/note in place unless a
//     manager edit exists; APPROVED/REJECTED/soft-deleted/edited rows are
//     skipped and reported — never overwritten silently. Still-open committed
//     rows wait until ClockOff (the live strip covers them meanwhile).
//     Creates tolerate a concurrent P2002 (another request won the race).
//
// Nothing is written to SwiftPOS and the payroll engine is untouched.
// Prisma/network — never import from a client component.

import { prisma } from '@hospo-ops/db'
import { resolveClockPosition } from '@/lib/clock-position.server'
import { staffShareSourceVenueIds, staffVenueAccessWhere } from '@/lib/staff-venues.server'
import { operationalStaffWhere } from '@/lib/staff-profile'
import { buildCacheKey } from '@/lib/server-ttl-cache'
import type {
  LiveStaffSwiftPosClockInput,
  LiveStaffTimeClockState,
} from '@/lib/live-staff'
import type { SwiftPosConnection } from '@/lib/swiftpos-connection'
import { resolveSwiftPosIdentity } from '@/lib/swiftpos-identity.server'
import {
  SWIFTPOS_TIMECLOCK_CACHE_TTL_MS,
  swiftPosTimeClockCache,
} from '@/lib/swiftpos-route-cache.server'
import {
  SwiftPosHttpError,
  fetchTimeClock,
  isSwiftPosAuthFailure,
} from '@/lib/swiftpos.server'
import { loadVenueLocationScope } from '@/lib/swiftpos-venue-locations.server'
import { addTradingDays } from '@/lib/swiftpos-trading-day'
import {
  emptySwiftPosLocationSkipSummary,
  type SwiftPosLocationScopeView,
  type SwiftPosLocationSkipSummary,
} from '@/lib/swiftpos-venue-locations'
import {
  classifyTimeClockReport,
  clockingKey,
  filterFinishedAgainstLocal,
  finishedClockingKeys,
  nonEmptyClockingGuid,
  planTimeClockImport,
  swiftPosTimeClockFailureMessage,
  type ExistingTimeClockImportRow,
  type SwiftPosClockStaffRef,
  type SwiftPosFinishedClock,
  type SwiftPosImportSkippedRow,
  type SwiftPosImportedElsewhereRow,
  type SwiftPosLiveClock,
  type SwiftPosTimeClockImportSummary,
  type SwiftPosTimeClockReport,
  type SwiftPosUnmatchedClerk,
} from '@/lib/swiftpos-timeclock'

export { SWIFTPOS_TIMECLOCK_NOT_AVAILABLE_MESSAGE } from '@/lib/swiftpos-timeclock'

/** A local DB/import failure (never a SwiftDOSnet reachability problem). */
export class SwiftPosTimeClockImportError extends Error {
  constructor() {
    super('SWIFTPOS TIME CLOCK IMPORT FAILED')
    this.name = 'SwiftPosTimeClockImportError'
  }
}

function isUniqueConstraintError(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      (error as { code?: unknown }).code === 'P2002',
  )
}

export interface LoadSwiftPosTimeClockInput {
  venueId: string
  connection: SwiftPosConnection
  /** Non-secret connection fingerprint (base URL + auth mode + token hash). */
  fingerprint: string
  from: string
  to: string
  timezone: string
  /** Manual refresh — bypass the vendor cache (still single-flight). */
  force?: boolean
  /** Injectable clock for elapsed minutes / wall-clock tests. */
  now?: Date
}

export interface LoadedSwiftPosTimeClock {
  fetchedAt: number
  cached: boolean
  touch: { state: SwiftPosTimeClockReport['touchState']; note: string | null }
  live: SwiftPosLiveClock[]
  liveTruncated: boolean
  /** Closed Touch rows awaiting commit — read-only, never imported (#445). */
  finished: SwiftPosFinishedClock[]
  finishedTruncated: boolean
  finishedSupported: boolean
  unmatchedClerks: SwiftPosUnmatchedClerk[]
  /** Shared-family location ownership + warnings (#483). */
  locationScope: SwiftPosLocationScopeView
  /** Rows skipped for other/ambiguous locations (#483). */
  outOfLocation: SwiftPosLocationSkipSummary
  /** Rows skipped for unclaimed/missing locations (#483). */
  unmappedLocation: SwiftPosLocationSkipSummary
  importSummary: SwiftPosTimeClockImportSummary
}

interface CachedTimeClockRead {
  report: SwiftPosTimeClockReport
  fetchedAt: number
}

export interface FetchSwiftPosTimeClockReportInput {
  venueId: string
  connection: SwiftPosConnection
  fingerprint: string
  from: string
  to: string
  /** Manual refresh — bypass the vendor cache (still single-flight). */
  force?: boolean
}

export interface SwiftPosTimeClockReportRead {
  report: SwiftPosTimeClockReport
  fetchedAt: number
  cached: boolean
}

/**
 * Shared cached read of SwiftDOSnet `GET /api/timeclock` (#397/#419) — one
 * 15 s fingerprint-keyed cache entry (`swiftpos:timeclock`) shared by the
 * Clocks tab import and the LIVE_STAFF widget's read-only lookup. Failures are
 * never cached; `force` bypasses a hit but still stores the fresh result.
 */
export async function fetchSwiftPosTimeClockReport(
  input: FetchSwiftPosTimeClockReportInput,
): Promise<SwiftPosTimeClockReportRead> {
  const cacheKey = buildCacheKey({
    scope: 'swiftpos:timeclock',
    venueId: input.venueId,
    query: { from: input.from, to: input.to },
    fingerprint: input.fingerprint,
  })
  const loaded = await swiftPosTimeClockCache.getOrLoad<CachedTimeClockRead>(
    cacheKey,
    SWIFTPOS_TIMECLOCK_CACHE_TTL_MS,
    async () => {
      const report = await fetchTimeClock(input.connection, input.from, input.to)
      return { report, fetchedAt: Date.now() }
    },
    { force: input.force === true },
  )
  return {
    report: loaded.value.report,
    fetchedAt: loaded.value.fetchedAt,
    cached: loaded.cached,
  }
}

/**
 * Best-effort ignored clerk codes for the venue (#444). Loaded AFTER the
 * vendor cache so an ignore takes effect immediately; a local read failure
 * returns [] instead of breaking the clock read.
 */
async function loadVenueIgnoredClerkCodes(venueId: string): Promise<string[]> {
  try {
    const rows = await prisma.swiftPosIgnoredClerk.findMany({
      where: { venueId, deletedAt: null },
      select: { clerkId: true },
    })
    return (rows ?? []).map((row) => String(row.clerkId ?? '').trim()).filter(Boolean)
  } catch {
    return []
  }
}

export interface LoadSwiftPosLiveStaffClocksInput {
  venueId: string
  /** Null when the venue has no SwiftDOSnet URL configured. */
  connection: SwiftPosConnection | null
  fingerprint: string
  timezone: string
  /** Venue-local trading-day YYYY-MM-DD — vendor range covers this day plus the next calendar day. */
  dayKey: string
  /** Already-loaded venue staff rows (matched by `Staff.swiftPosId`). */
  staff: readonly SwiftPosClockStaffRef[]
  force?: boolean
  now?: Date
}

export interface SwiftPosLiveStaffClocks {
  clocks: LiveStaffSwiftPosClockInput[]
  timeClock: LiveStaffTimeClockState
}

/**
 * Read-only SwiftPOS clocks for the LIVE_STAFF widget (#419).
 *
 * Runs the identity guard, then one cached `GET /api/timeclock?from=D&to=D+1`
 * read (the trading day's date key plus the next calendar day, so shifts in
 * the 00:00–start tail are returned), and maps matched live Touch clocks +
 * matched open committed rows (active), plus closed committed rows and closed
 * Touch `finished` rows awaiting commit (completed, #627). It NEVER imports
 * rows, resolves positions or writes `TimeClock` (no local mutations at all;
 * the local `TimeClock` lookup is read-only key suppression). Failures become
 * a widget status — never a throw — and never include tokens or base URLs.
 *
 * Closed vendor rows whose key already exists in a local `TimeClock` row
 * (own venue or a shared-family venue, including soft-deleted rows) are
 * suppressed so nothing double-counts and a manager-deleted import is never
 * resurrected as a read-only vendor row; finished Touch rows only match on a
 * real ClockingGUID.
 */
export async function loadSwiftPosLiveStaffClocks(
  input: LoadSwiftPosLiveStaffClocksInput,
): Promise<SwiftPosLiveStaffClocks> {
  if (!input.connection) {
    return { clocks: [], timeClock: { status: 'NOT_CONNECTED', message: null } }
  }
  // Captured before the vendor read so the 404 / SCOPE_DENIED copy can name
  // the build that answered (#435).
  let identityBuild: string | null = null
  try {
    const identity = await resolveSwiftPosIdentity(input.connection)
    identityBuild = identity.build ?? null
    if (!identity.canProceed) {
      return {
        clocks: [],
        timeClock: {
          status: identity.status === 'AUTH_REQUIRED' ? 'AUTH_FAILED' : 'IDENTITY_BLOCKED',
          message: identity.message,
        },
      }
    }

    const fromKey = input.dayKey
    const toKey = addTradingDays(input.dayKey, 1)
    const { report, fetchedAt } = await fetchSwiftPosTimeClockReport({
      venueId: input.venueId,
      connection: input.connection,
      fingerprint: input.fingerprint,
      from: fromKey,
      to: toKey,
      force: input.force === true,
    })
    const now = input.now ?? new Date()
    const [ignoredClerkIds, locationScope] = await Promise.all([
      loadVenueIgnoredClerkCodes(input.venueId),
      loadVenueLocationScope(input.venueId),
    ])
    const classification = classifyTimeClockReport({
      report,
      staff: input.staff,
      timezone: input.timezone,
      from: fromKey,
      to: toKey,
      now,
      ignoredClerkIds,
      locationScope: locationScope.context,
    })

    // Closed vendor rows (closed committed + finished Touch) are suppressed
    // when their key already exists in a local TimeClock row (own venue or a
    // shared-family venue, including soft-deleted rows — the Clocks tab's
    // import planner also treats a soft-deleted key as DELETED and never
    // re-creates it) so the widget never double-counts an imported shift or
    // resurrect a manager-deleted one (#627). Read-only lookup — never a write.
    const localKeys = [
      ...new Set([
        ...classification.committed.map((row) => row.swiftPosClockId),
        ...finishedClockingKeys(classification.finished),
      ]),
    ]
    const familyVenueIds = [
      ...new Set([
        input.venueId,
        ...(locationScope.ownership.venueIds.length > 0
          ? locationScope.ownership.venueIds
          : []),
      ]),
    ]
    const localExisting =
      localKeys.length === 0
        ? []
        : await prisma.timeClock.findMany({
            where: {
              venueId: { in: familyVenueIds },
              swiftPosClockId: { in: localKeys },
            },
            select: { swiftPosClockId: true },
          })
    const localKeySet = new Set(
      (Array.isArray(localExisting) ? localExisting : [])
        .map((row) => (typeof row.swiftPosClockId === 'string' ? row.swiftPosClockId.trim().toLowerCase() : ''))
        .filter(Boolean),
    )
    const closedCommitted = classification.committed.filter(
      (row) => !localKeySet.has(row.swiftPosClockId.trim().toLowerCase()),
    )
    const finished = filterFinishedAgainstLocal(classification.finished, localKeySet)

    const clocks: LiveStaffSwiftPosClockInput[] = []
    for (const row of classification.live) {
      clocks.push({
        key: clockingKey(row) ?? `${row.clerk}:${row.clockOn}`,
        staffId: row.staffId,
        source: row.source === 'snapshot' ? 'SNAPSHOT' : 'LIVE',
        clockIn: row.clockOn,
        breaksMinutes: row.breaksMinutes,
        breakState: row.breakState === 'ON_BREAK' ? 'ON_BREAK' : 'WORKING',
        breakSinceLocal: row.breakSinceLocal,
        role: row.role,
        location: row.location,
        locationName: row.locationName,
        payRate: row.payRate,
      })
    }
    for (const row of classification.pendingCommitted) {
      clocks.push({
        key: row.swiftPosClockId,
        staffId: row.staffId,
        source: 'COMMITTED',
        clockIn: row.clockIn,
        breaksMinutes: row.breaksMinutes,
        breakState: row.breakState,
        breakSinceLocal: row.breakSinceLocal,
        role: row.role,
        location: row.location ?? null,
        locationName: row.locationName,
        payRate: row.payRate ?? null,
      })
    }
    let committedClosedCount = 0
    for (const row of closedCommitted) {
      if (!row.clockOut) continue
      committedClosedCount += 1
      clocks.push({
        key: row.swiftPosClockId,
        staffId: row.staffId,
        source: 'COMMITTED',
        clockIn: row.clockIn,
        clockOut: row.clockOut,
        breaksMinutes: row.breaksMinutes,
        role: row.role ?? null,
        location: row.location ?? null,
        locationName: row.locationName ?? null,
        payRate: row.payRate ?? null,
      })
    }
    let finishedCount = 0
    for (const row of finished) {
      finishedCount += 1
      // Finished Touch rows only compare a real ClockingGUID; without one the
      // fallback key is clerk + clockOn (never the Touch id).
      const key =
        nonEmptyClockingGuid(row) ?? `${row.clerk}:${row.clockOn}`
      clocks.push({
        key,
        staffId: row.staffId,
        source: row.source === 'snapshot' ? 'SNAPSHOT' : 'LIVE',
        clockIn: row.clockOn,
        clockOut: row.clockOff,
        awaitingCommit: true,
        breaksMinutes: row.breaksMinutes,
        role: row.role,
        location: row.location,
        locationName: row.locationName,
        payRate: row.payRate ?? null,
      })
    }

    return {
      clocks,
      timeClock: {
        status: 'OK',
        message: null,
        touchState: report.touchState,
        touchNote: report.touchNote,
        fetchedAt: new Date(fetchedAt).toISOString(),
        liveCount: classification.live.length,
        committedOpenCount: classification.pendingCommitted.length,
        committedClosedCount,
        finishedCount,
        matchedCount: clocks.length,
        truncatedLive: report.truncated.live,
        unmatchedClerks: classification.unmatchedClerks,
        outOfLocationCount: classification.outOfLocation.count,
        unmappedLocationCount: classification.unmappedLocation.count,
      },
    }
  } catch (error) {
    if (error instanceof SwiftPosHttpError && error.status === 404) {
      return {
        clocks: [],
        timeClock: {
          status: 'NOT_AVAILABLE',
          message: swiftPosTimeClockFailureMessage('NOT_AVAILABLE', identityBuild),
        },
      }
    }
    if (isSwiftPosAuthFailure(error)) {
      const authCode = error instanceof SwiftPosHttpError ? error.authCode : null
      return {
        clocks: [],
        timeClock: {
          status: 'AUTH_FAILED',
          vendorCode: authCode ?? null,
          message: swiftPosTimeClockFailureMessage(authCode, identityBuild),
        },
      }
    }
    return {
      clocks: [],
      timeClock: { status: 'UNAVAILABLE', message: 'COULD NOT REACH SWIFTDOSNET' },
    }
  }
}

/**
 * Load live Touch clocks (read-only) and idempotently import committed rows.
 * Guards (session, permission, venue scope, identity) run in the route BEFORE
 * this loader, so a cache hit can never skip them.
 *
 * Vendor fetch/network errors propagate as-is (the route maps them through
 * `swiftPosFailureResponse`). Local DB/import failures throw
 * `SwiftPosTimeClockImportError` so the route returns a generic 500 instead of
 * mislabelling them as SwiftDOSnet reachability errors.
 */
export async function loadSwiftPosTimeClock(
  input: LoadSwiftPosTimeClockInput,
): Promise<LoadedSwiftPosTimeClock> {
  const { report, fetchedAt, cached } = await fetchSwiftPosTimeClockReport({
    venueId: input.venueId,
    connection: input.connection,
    fingerprint: input.fingerprint,
    from: input.from,
    to: input.to,
    force: input.force === true,
  })

  try {
    // Match clerks against home-venue staff AND live shared staff (#423): a
    // shared person keeps one clerk code across venues. Imported rows are still
    // stamped with the consumer venue.
    const sourceVenueIds = await staffShareSourceVenueIds()
    const staff: SwiftPosClockStaffRef[] = await prisma.staff.findMany({
      where: {
        deletedAt: null,
        ...operationalStaffWhere(),
        ...staffVenueAccessWhere([input.venueId], sourceVenueIds),
      },
      select: { id: true, firstName: true, lastName: true, swiftPosId: true },
    })

    const now = input.now ?? new Date()
    const [ignoredClerkIds, locationScope] = await Promise.all([
      loadVenueIgnoredClerkCodes(input.venueId),
      loadVenueLocationScope(input.venueId),
    ])
    const classification = classifyTimeClockReport({
      report,
      staff,
      timezone: input.timezone,
      from: input.from,
      to: input.to,
      now,
      ignoredClerkIds,
      locationScope: locationScope.context,
    })

    // Include finished Touch GUIDs in the same local lookup so an already
    // imported shift suppresses its awaiting-commit row with no extra query
    // (#445). Never lookup Touch `id` values — different database identity.
    const keys = [
      ...new Set([
        ...classification.committed.map((row) => row.swiftPosClockId),
        ...finishedClockingKeys(classification.finished),
      ]),
    ]
    // Family-wide key lookup (#483): the same physical vendor clock must never
    // be imported into two venues. Own-venue rows keep the idempotent
    // create/update/skip path; a key already present at ANOTHER family venue is
    // skipped here and reported as `importedElsewhere` (legacy misattribution).
    // The family-wide key set also feeds finished-row suppression.
    const familyVenueIds =
      locationScope.ownership.venueIds.length > 0
        ? locationScope.ownership.venueIds
        : [input.venueId]
    const rawExisting =
      keys.length === 0
        ? []
        : await prisma.timeClock.findMany({
            where: { venueId: { in: familyVenueIds }, swiftPosClockId: { in: keys } },
            select: {
              id: true,
              venueId: true,
              swiftPosClockId: true,
              approvalStatus: true,
              deletedAt: true,
              clockOut: true,
              breaksMinutes: true,
              note: true,
              isActive: true,
              _count: { select: { timeClockEdits: true } },
            },
          })
    const existingWithVenue = rawExisting.map((row) => ({
      ...row,
      venueId: row.venueId ?? input.venueId,
    }))
    const ownExisting = existingWithVenue.filter((row) => row.venueId === input.venueId)
    const existingRows: ExistingTimeClockImportRow[] = ownExisting.map((row) => ({
      id: row.id,
      swiftPosClockId: row.swiftPosClockId,
      approvalStatus: row.approvalStatus,
      deletedAt: row.deletedAt,
      clockOut: row.clockOut,
      breaksMinutes: row.breaksMinutes,
      note: row.note,
      isActive: row.isActive,
      edited: (row._count?.timeClockEdits ?? 0) > 0,
    }))
    const existingLocalKeys = existingWithVenue
      .map((row) => row.swiftPosClockId)
      .filter((key): key is string => typeof key === 'string' && key.trim() !== '')
    const finished = filterFinishedAgainstLocal(classification.finished, existingLocalKeys)

    const ownKeySet = new Set(
      ownExisting
        .map((row) => row.swiftPosClockId)
        .filter((key): key is string => typeof key === 'string' && key.trim() !== ''),
    )
    const otherVenueKeyRows = existingWithVenue.filter(
      (row) =>
        row.venueId !== input.venueId &&
        typeof row.swiftPosClockId === 'string' &&
        row.swiftPosClockId.trim() !== '' &&
        !ownKeySet.has(row.swiftPosClockId),
    )
    const otherVenueByKey = new Map<string, string>()
    for (const row of otherVenueKeyRows) {
      const key = String(row.swiftPosClockId)
      if (!otherVenueByKey.has(key)) otherVenueByKey.set(key, row.venueId)
    }
    const importedElsewhereRows: SwiftPosImportedElsewhereRow[] = []
    const seenElsewhere = new Set<string>()
    const localCommitted = []
    for (const candidate of classification.committed) {
      const otherVenueId = otherVenueByKey.get(candidate.swiftPosClockId)
      if (otherVenueId) {
        if (!seenElsewhere.has(candidate.swiftPosClockId)) {
          seenElsewhere.add(candidate.swiftPosClockId)
          importedElsewhereRows.push({
            swiftPosClockId: candidate.swiftPosClockId,
            venueId: otherVenueId,
            venueName: locationScope.venueNames[otherVenueId] ?? null,
            clerk: candidate.clerk,
            clerkName: candidate.clerkName,
            staffName: candidate.staffName,
          })
        }
        continue
      }
      localCommitted.push(candidate)
    }

    const plan = planTimeClockImport(localCommitted, existingRows)

    // Resolve the paid role for new rows from the day's roster, mirroring the
    // admin manual-clock route. Existing PENDING rows keep their staff/position.
    const createRows = []
    for (const candidate of plan.creates) {
      const positionId = await resolveClockPosition(
        candidate.staffId,
        input.venueId,
        candidate.clockIn,
      )
      createRows.push({
        staffId: candidate.staffId,
        venueId: input.venueId,
        positionId,
        clockIn: candidate.clockIn,
        clockOut: candidate.clockOut,
        isActive: candidate.clockOut === null,
        geoValid: true,
        note: candidate.note,
        source: 'SWIFTPOS' as const,
        approvalStatus: 'PENDING' as const,
        breaksMinutes: candidate.breaksMinutes,
        swiftPosClockId: candidate.swiftPosClockId,
        swiftPosLocationId: candidate.location?.trim() || null,
        swiftPosLocationName: candidate.locationName?.trim() || null,
      })
    }

    // Per-row create so a concurrent request winning the unique key (P2002)
    // never fails the whole import with a 502 — the other request created the
    // same vendor row. Other DB errors propagate to the generic 500 wrapper.
    let created = 0
    let raceSkipped = 0
    for (const data of createRows) {
      try {
        await prisma.timeClock.create({ data })
        created += 1
      } catch (error) {
        if (isUniqueConstraintError(error)) raceSkipped += 1
        else throw error
      }
    }

    if (plan.updates.length > 0) {
      await prisma.$transaction(
        plan.updates.map((update) =>
          prisma.timeClock.update({ where: { id: update.existingId }, data: update.data }),
        ),
      )
    }

    const skipped: SwiftPosImportSkippedRow[] = [
      ...plan.skipped,
      ...classification.invalidCommitted.map((row) => ({
        swiftPosClockId: row.swiftPosClockId,
        clerk: row.clerk,
        clerkName: row.clerkName,
        staffName: null,
        reason: 'INVALID' as const,
      })),
    ]

    return {
      fetchedAt,
      cached,
      touch: { state: report.touchState, note: report.touchNote },
      live: classification.live,
      liveTruncated: report.truncated.live,
      finished,
      finishedTruncated: report.truncated.finished,
      finishedSupported: classification.finishedSupported,
      unmatchedClerks: classification.unmatchedClerks,
      locationScope: locationScope.view,
      outOfLocation: classification.outOfLocation ?? emptySwiftPosLocationSkipSummary(),
      unmappedLocation: classification.unmappedLocation ?? emptySwiftPosLocationSkipSummary(),
      importSummary: {
        committed: classification.committed.length,
        created,
        updated: plan.updates.length,
        unchanged: plan.unchanged,
        raceSkipped,
        skipped,
        pending: classification.pendingCommitted,
        truncated: report.truncated.committed,
        importedElsewhere: {
          count: importedElsewhereRows.length,
          rows: importedElsewhereRows,
        },
      },
    }
  } catch {
    throw new SwiftPosTimeClockImportError()
  }
}
