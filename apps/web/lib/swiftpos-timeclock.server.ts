// Server half of SwiftPOS staff clocks (#397).
//
// One vendor read (`GET /api/timeclock?from=&to=`) is shared for ~15 s in the
// #374 route cache, keyed by venue + range + non-secret connection
// fingerprint. AFTER the cache (always fresh against local state):
//   - match clerks to staff by `Staff.swiftPosId` (trim/uppercase; duplicate
//     codes are reported ambiguous and never silently picked),
//   - keep live Touch clocks read-only for the ON SHIFT NOW strip,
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
import { buildCacheKey } from '@/lib/server-ttl-cache'
import type { SwiftPosConnection } from '@/lib/swiftpos-connection'
import {
  SWIFTPOS_TIMECLOCK_CACHE_TTL_MS,
  swiftPosTimeClockCache,
} from '@/lib/swiftpos-route-cache.server'
import { fetchTimeClock } from '@/lib/swiftpos.server'
import {
  classifyTimeClockReport,
  planTimeClockImport,
  type ExistingTimeClockImportRow,
  type SwiftPosClockStaffRef,
  type SwiftPosImportSkippedRow,
  type SwiftPosLiveClock,
  type SwiftPosTimeClockImportSummary,
  type SwiftPosTimeClockReport,
  type SwiftPosUnmatchedClerk,
} from '@/lib/swiftpos-timeclock'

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
  unmatchedClerks: SwiftPosUnmatchedClerk[]
  importSummary: SwiftPosTimeClockImportSummary
}

interface CachedTimeClockRead {
  report: SwiftPosTimeClockReport
  fetchedAt: number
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
  const { report, fetchedAt } = loaded.value

  try {
    const staff: SwiftPosClockStaffRef[] = await prisma.staff.findMany({
      where: { venueId: input.venueId, deletedAt: null },
      select: { id: true, firstName: true, lastName: true, swiftPosId: true },
    })

    const now = input.now ?? new Date()
    const classification = classifyTimeClockReport({
      report,
      staff,
      timezone: input.timezone,
      from: input.from,
      to: input.to,
      now,
    })

    const keys = classification.committed.map((row) => row.swiftPosClockId)
    const rawExisting =
      keys.length === 0
        ? []
        : await prisma.timeClock.findMany({
            where: { venueId: input.venueId, swiftPosClockId: { in: keys } },
            select: {
              id: true,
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
    const existingRows: ExistingTimeClockImportRow[] = rawExisting.map((row) => ({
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

    const plan = planTimeClockImport(classification.committed, existingRows)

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
      cached: loaded.cached,
      touch: { state: report.touchState, note: report.touchNote },
      live: classification.live,
      liveTruncated: report.truncated.live,
      unmatchedClerks: classification.unmatchedClerks,
      importSummary: {
        committed: classification.committed.length,
        created,
        updated: plan.updates.length,
        unchanged: plan.unchanged + raceSkipped,
        skipped,
        pending: classification.pendingCommitted,
        truncated: report.truncated.committed,
      },
    }
  } catch {
    throw new SwiftPosTimeClockImportError()
  }
}
