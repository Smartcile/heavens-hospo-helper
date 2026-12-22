// SwiftPOS scheduled sales pull + run log (#123).
//
// One `SwiftPosSalesRun` row per venue + trading day is both the report cache
// (the shaped sales payload) and the idempotency claim. A cron tick pulls the
// just-closed trading day once the venue-local `swiftPosSalesPullTime` has
// passed; restarts and second instances cannot double-pull because the unique
// row is claimed with an insert or a conditional `updateMany`. A FAILED run is
// never auto-retried — it alerts and waits for a manager's manual RETRY; only a
// stale RUNNING row (crashed process, older than 30 min, < 2 attempts) is
// reclaimed. Nothing is written to SwiftDOSnet and no stock is posted.
//
// Prisma/network — never import from a client component.

import { prisma, Prisma } from '@hospo-ops/db'
import { buildSalesReportPayload, runSwiftPosSalesReport } from './swiftpos-sales.server'
import type { SwiftPosSalesReportSuccess, SwiftPosSalesVenue } from './swiftpos-sales.server'
import {
  SWIFTPOS_CONSUMER_SELECT,
  resolveSwiftPosVenue,
  type SwiftPosConsumerVenueRow,
} from './swiftpos-source.server'
import {
  SWIFTPOS_SALES_CATCHUP_DAYS,
  SWIFTPOS_SALES_RUNS_DEFAULT_LIMIT,
  SWIFTPOS_SALES_RUNS_MAX_LIMIT,
  SWIFTPOS_SALES_RUN_MAX_ATTEMPTS,
  SWIFTPOS_SALES_RUN_STALE_MINUTES,
  addTradingDays,
  dateToTradingDayKey,
  isSalesPullDue,
  lastCompletedTradingDayKey,
  nextMissingTradingDay,
  resolveSwiftPosSalesPullTime,
  resolveSwiftPosTradingDayStart,
  salesBackfillRangeError,
  salesPullHealthWindow,
  swiftPosTradingDayCaption,
  tradingDayKeyToDate,
  tradingDayRangeKeys,
} from './swiftpos-trading-day'

export type SwiftPosSalesRunStatusValue = 'RUNNING' | 'COMPLETE' | 'PARTIAL' | 'FAILED'
export type SwiftPosSalesRunTrigger = 'CRON' | 'MANUAL'

export interface SwiftPosSalesPullVenue extends SwiftPosSalesVenue {
  name?: string | null
  swiftPosTradingDayStart?: string | null
  swiftPosSalesPullTime?: string | null
}

export interface SwiftPosSalesRunView {
  id: string
  venueId: string
  tradingDay: string
  status: SwiftPosSalesRunStatusValue
  attempts: number
  startedAt: string
  finishedAt: string | null
  durationMs: number | null
  calls: number | null
  complete: boolean
  partial: boolean
  truncated: boolean
  warnings: string[]
  error: string | null
  triggeredBy: string
  triggeredById: string | null
  report: unknown
}

export interface SwiftPosSalesRunHistory {
  venueId: string
  tradingDayStart: string
  salesPullTime: string
  lastCompletedTradingDay: string
  /** The venue-local clock has reached the pull time (a missing day is not yet overdue during grace). */
  pullDue: boolean
  /** Most recent run attempt (summary only — no inline report). */
  lastRun: SwiftPosSalesRunView | null
  /** The last completed trading day's row, including the stored report where present. */
  lastCompletedRun: SwiftPosSalesRunView | null
  runs: SwiftPosSalesRunView[]
}

export type VenueSalesPullResult =
  | {
      venueId: string
      status: 'COMPLETE' | 'PARTIAL'
      tradingDay: string
      httpStatus: 200
      run: SwiftPosSalesRunView
    }
  | {
      venueId: string
      status: 'FAILED'
      tradingDay: string
      httpStatus: number
      error: string
      run: SwiftPosSalesRunView | null
    }
  | {
      venueId: string
      status: 'SKIPPED'
      tradingDay: string
      httpStatus: 200
      reason: string
      run: SwiftPosSalesRunView | null
    }

export interface ScheduledSalesPullRow {
  venueId: string
  status: 'COMPLETE' | 'PARTIAL' | 'FAILED' | 'SKIPPED' | 'ERROR'
  tradingDay: string | null
  reason?: string
  error?: string
  run?: SwiftPosSalesRunView
}

const VENUE_PULL_SELECT = {
  ...SWIFTPOS_CONSUMER_SELECT,
  swiftPosLastCheck: true,
} as const

const RUN_SELECT = {
  id: true,
  venueId: true,
  tradingDay: true,
  status: true,
  attempts: true,
  startedAt: true,
  finishedAt: true,
  durationMs: true,
  calls: true,
  complete: true,
  partial: true,
  truncated: true,
  warnings: true,
  error: true,
  triggeredBy: true,
  triggeredById: true,
  report: true,
  deletedAt: true,
} as const

interface RunRowLike {
  id: string
  venueId: string
  tradingDay: Date | string
  status: string
  attempts: number
  startedAt: Date
  finishedAt: Date | null
  durationMs: number | null
  calls: number | null
  complete: boolean
  partial: boolean
  truncated: boolean
  warnings: string[]
  error: string | null
  triggeredBy: string
  triggeredById: string | null
  report: unknown
  deletedAt?: Date | null
}

/**
 * Serialise a run row. `report` is omitted by default (summary shape) — only
 * the stored-report surfaces (`lastCompletedRun`, the UI's morning cache) opt
 * in, so cron/POST/GET responses never stream the full payload repeatedly.
 */
export function salesRunView(
  row: RunRowLike,
  options: { includeReport?: boolean } = {},
): SwiftPosSalesRunView {
  return {
    id: row.id,
    venueId: row.venueId,
    tradingDay: dateToTradingDayKey(row.tradingDay),
    status: row.status as SwiftPosSalesRunStatusValue,
    attempts: row.attempts,
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
    durationMs: row.durationMs ?? null,
    calls: row.calls ?? null,
    complete: row.complete === true,
    partial: row.partial === true,
    truncated: row.truncated === true,
    warnings: Array.isArray(row.warnings) ? row.warnings : [],
    error: row.error ?? null,
    triggeredBy: row.triggeredBy,
    triggeredById: row.triggeredById ?? null,
    report: options.includeReport === true ? row.report ?? null : null,
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function truncateError(error: unknown): string {
  const text = errorText(error).trim()
  return text ? text.slice(0, 500) : 'SALES PULL FAILED'
}

function isUniqueViolation(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      'code' in error &&
      (error as { code?: unknown }).code === 'P2002',
  )
}

function staleCutoffFor(now: Date): Date {
  return new Date(now.getTime() - SWIFTPOS_SALES_RUN_STALE_MINUTES * 60_000)
}

interface ClaimResult {
  ok: boolean
  id?: string
  reason?: string
  run?: SwiftPosSalesRunView | null
}

/**
 * Claim the one row for a venue + trading day. Runs (or reclaims a stale
 * RUNNING row / manually retries FAILED/PARTIAL) update it in place; COMPLETE
 * and fresh RUNNING rows are refused. The conditional `updateMany` is the
 * cross-instance lock: a lost race returns `PULL IN PROGRESS` with no vendor call.
 */
async function claimSalesRun(args: {
  venueId: string
  tradingDay: string
  now: Date
  trigger: SwiftPosSalesRunTrigger
  actorId?: string | null
}): Promise<ClaimResult> {
  const dayDate = tradingDayKeyToDate(args.tradingDay)
  const existing = await prisma.swiftPosSalesRun.findUnique({
    where: { venueId_tradingDay: { venueId: args.venueId, tradingDay: dayDate } },
    select: { id: true, status: true, attempts: true, startedAt: true, deletedAt: true },
  })

  if (!existing) {
    try {
      const created = await prisma.swiftPosSalesRun.create({
        data: {
          venueId: args.venueId,
          tradingDay: dayDate,
          status: 'RUNNING',
          attempts: 1,
          startedAt: args.now,
          triggeredBy: args.trigger,
          triggeredById: args.actorId ?? null,
        },
        select: { id: true },
      })
      return { ok: true, id: created.id }
    } catch (error) {
      // A concurrent instance inserted the same venue + day first.
      if (isUniqueViolation(error)) return { ok: false, reason: 'PULL IN PROGRESS' }
      throw error
    }
  }

  if (existing.deletedAt) {
    // Cron must never silently revive a soft-deleted run and call the vendor;
    // only an explicit MANUAL retry reuses the unique row in place (clearing
    // any previously cached report so it cannot resurface).
    if (args.trigger !== 'MANUAL') {
      return { ok: false, reason: 'DELETED RUN — RETRY MANUALLY' }
    }
    const revived = await prisma.swiftPosSalesRun.updateMany({
      where: { id: existing.id, deletedAt: { not: null } },
      data: {
        deletedAt: null,
        status: 'RUNNING',
        attempts: 1,
        startedAt: args.now,
        finishedAt: null,
        durationMs: null,
        calls: null,
        complete: false,
        partial: false,
        truncated: false,
        warnings: [],
        error: null,
        report: Prisma.DbNull,
        triggeredBy: args.trigger,
        triggeredById: args.actorId ?? null,
      },
    })
    if (revived.count === 0) return { ok: false, reason: 'PULL IN PROGRESS' }
    return { ok: true, id: existing.id }
  }

  if (existing.status === 'RUNNING') {
    const stale = existing.startedAt.getTime() < staleCutoffFor(args.now).getTime()
    if (!stale) return { ok: false, reason: 'PULL IN PROGRESS' }
    if (args.trigger !== 'MANUAL' && existing.attempts >= SWIFTPOS_SALES_RUN_MAX_ATTEMPTS) {
      // Crash recovery is capped for the scheduler: stop automatic retries and
      // surface a FAILED row for the manual RETRY action.
      await prisma.swiftPosSalesRun.updateMany({
        where: {
          id: existing.id,
          status: 'RUNNING',
          startedAt: { lt: staleCutoffFor(args.now) },
          attempts: { gte: SWIFTPOS_SALES_RUN_MAX_ATTEMPTS },
          deletedAt: null,
        },
        data: {
          status: 'FAILED',
          finishedAt: args.now,
          error: 'SALES PULL DID NOT FINISH — RETRY MANUALLY',
        },
      })
      return { ok: false, reason: 'STALE RUN — MARKED FAILED' }
    }
    // A manual RETRY on a stale RUNNING row continues immediately even at the
    // attempt cap (the manager explicitly asked for it) — no double click.
    const reclaimed = await prisma.swiftPosSalesRun.updateMany({
      where: {
        id: existing.id,
        status: 'RUNNING',
        startedAt: { lt: staleCutoffFor(args.now) },
        ...(args.trigger === 'MANUAL'
          ? {}
          : { attempts: { lt: SWIFTPOS_SALES_RUN_MAX_ATTEMPTS } }),
        deletedAt: null,
      },
      data: {
        status: 'RUNNING',
        attempts: { increment: 1 },
        startedAt: args.now,
        finishedAt: null,
        durationMs: null,
        calls: null,
        error: null,
        triggeredBy: args.trigger,
        triggeredById: args.actorId ?? null,
      },
    })
    if (reclaimed.count === 0) return { ok: false, reason: 'PULL IN PROGRESS' }
    return { ok: true, id: existing.id }
  }

  if (existing.status === 'COMPLETE') {
    return { ok: false, reason: 'ALREADY PULLED' }
  }
  if (existing.status !== 'FAILED' && existing.status !== 'PARTIAL') {
    return { ok: false, reason: `UNEXPECTED RUN STATUS ${existing.status}` }
  }
  // A manual RETRY re-runs FAILED/PARTIAL in place (FAILED is never auto-retried).
  if (args.trigger !== 'MANUAL') {
    return {
      ok: false,
      reason: existing.status === 'FAILED' ? 'FAILED — RETRY MANUALLY' : 'ALREADY PULLED',
    }
  }
  const retried = await prisma.swiftPosSalesRun.updateMany({
    where: { id: existing.id, status: { in: ['FAILED', 'PARTIAL'] }, deletedAt: null },
    data: {
      status: 'RUNNING',
      attempts: { increment: 1 },
      startedAt: args.now,
      finishedAt: null,
      error: null,
      triggeredBy: args.trigger,
      triggeredById: args.actorId ?? null,
    },
  })
  if (retried.count === 0) return { ok: false, reason: 'PULL IN PROGRESS' }
  return { ok: true, id: existing.id }
}

export interface RunVenueSalesPullOptions {
  venueId: string
  /** Trading-day date key (`YYYY-MM-DD`) to pull (`from = to`). */
  tradingDay: string
  trigger: SwiftPosSalesRunTrigger
  actorId?: string | null
  now?: Date
  /** A venue row the caller already loaded (saves a second query). */
  venue?: SwiftPosSalesPullVenue | null
}

/**
 * Pull one venue's sales for one trading day and persist the run + report.
 * `from = to = tradingDay`; the vendor takes date-only params.
 */
export async function runVenueSalesPull(
  options: RunVenueSalesPullOptions,
): Promise<VenueSalesPullResult> {
  const now = options.now ?? new Date()
  const tradingDay = options.tradingDay

  const venue =
    options.venue === undefined
      ? await prisma.venue.findUnique({
          where: { id: options.venueId },
          select: VENUE_PULL_SELECT,
        })
      : options.venue
  if (!venue) {
    return {
      venueId: options.venueId,
      status: 'FAILED',
      tradingDay,
      httpStatus: 404,
      error: 'Venue not found',
      run: null,
    }
  }
  if (!venue.swiftPosBaseUrl?.trim() && !venue.sharedSwiftPosVenueId) {
    return {
      venueId: options.venueId,
      status: 'FAILED',
      tradingDay,
      httpStatus: 400,
      error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE',
      run: null,
    }
  }

  const resolved = await resolveSwiftPosVenue(options.venueId, {
    venue: venue as unknown as SwiftPosConsumerVenueRow,
  })
  const tradingDayStart = resolved.ok
    ? resolved.context.config.tradingDayStart
    : resolveSwiftPosTradingDayStart(venue.swiftPosTradingDayStart)

  const claim = await claimSalesRun({
    venueId: options.venueId,
    tradingDay,
    now,
    trigger: options.trigger,
    actorId: options.actorId ?? null,
  })
  if (!claim.ok || !claim.id) {
    return {
      venueId: options.venueId,
      status: 'SKIPPED',
      tradingDay,
      httpStatus: 200,
      reason: claim.reason ?? 'NOT CLAIMED',
      run: claim.run ?? null,
    }
  }
  const runId = claim.id
  const wallStart = Date.now()

  try {
    const report = await runSwiftPosSalesReport({
      venueId: options.venueId,
      from: tradingDay,
      to: tradingDay,
      venue,
    })

    if (!report.ok) {
      const detail =
        typeof report.body.error === 'string' && report.body.error.trim()
          ? report.body.error
          : `SALES PULL FAILED (${report.status})`
      const error = truncateError(detail)
      const calls = typeof report.body.calls === 'number' ? report.body.calls : null
      // Keep the last good report/summary intact — only the failure state moves.
      const updated = await prisma.swiftPosSalesRun.update({
        where: { id: runId },
        data: {
          status: 'FAILED',
          finishedAt: new Date(),
          durationMs: Math.max(0, Date.now() - wallStart),
          ...(calls !== null ? { calls } : {}),
          error,
        },
        select: RUN_SELECT,
      })
      return {
        venueId: options.venueId,
        status: 'FAILED',
        tradingDay,
        httpStatus: report.status,
        error,
        run: salesRunView(updated),
      }
    }

    const payload = await buildSalesReportPayload({
      venueId: options.venueId,
      from: tradingDay,
      to: tradingDay,
      report,
      drawdown: true,
    })
    const successReport: SwiftPosSalesReportSuccess = report
    const storedReport = {
      ...payload,
      tradingDay: {
        date: tradingDay,
        start: tradingDayStart,
        label: swiftPosTradingDayCaption(tradingDay, tradingDayStart),
        defaulted: true,
      },
    }
    const statusValue: 'COMPLETE' | 'PARTIAL' =
      payload.complete === true &&
      payload.partial !== true &&
      payload.truncated !== true &&
      successReport.combined.complete === true
        ? 'COMPLETE'
        : 'PARTIAL'
    const updated = await prisma.swiftPosSalesRun.update({
      where: { id: runId },
      data: {
        status: statusValue,
        finishedAt: new Date(),
        durationMs: payload.durationMs ?? successReport.durationMs,
        calls: payload.calls,
        complete: payload.complete === true,
        partial: payload.partial === true,
        truncated: payload.truncated === true,
        warnings: payload.warnings,
        error: null,
        report: storedReport as unknown as Prisma.InputJsonValue,
      },
      select: RUN_SELECT,
    })
    return {
      venueId: options.venueId,
      status: statusValue,
      tradingDay,
      httpStatus: 200,
      run: salesRunView(updated),
    }
  } catch (error) {
    const message = truncateError(errorText(error))
    try {
      const updated = await prisma.swiftPosSalesRun.update({
        where: { id: runId },
        data: {
          status: 'FAILED',
          finishedAt: new Date(),
          durationMs: Math.max(0, Date.now() - wallStart),
          error: message,
        },
        select: RUN_SELECT,
      })
      return {
        venueId: options.venueId,
        status: 'FAILED',
        tradingDay,
        httpStatus: 502,
        error: message,
        run: salesRunView(updated),
      }
    } catch {
      return {
        venueId: options.venueId,
        status: 'FAILED',
        tradingDay,
        httpStatus: 502,
        error: message,
        run: null,
      }
    }
  }
}

interface VenueSalesConfigRow {
  id: string
  timezone: string
  swiftPosTradingDayStart?: string | null
  swiftPosSalesPullTime?: string | null
  sharingEnabled?: boolean | null
  sharingScopes?: unknown
  sharedSwiftPosVenueId?: string | null
  sharedSwiftPosVenue?: unknown
  swiftPosBaseUrl?: string | null
  swiftPosAuthMode?: string | null
  swiftPosAuthToken?: string | null
  swiftPosTokenUpdatedAt?: Date | string | null
  swiftPosSalesRefreshMinutes?: number | null
  swiftPosDocketRefreshSeconds?: number | null
}

export interface LoadSwiftPosSalesRunsOptions {
  now?: Date
  venue?: VenueSalesConfigRow | null
  /** Optional run-list filter: trading days in [from, to] (inclusive). */
  from?: string | null
  to?: string | null
  /** Max run rows returned (default 10, hard cap 100). */
  limit?: number | null
}

function clampRunLimit(value: number | null | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return SWIFTPOS_SALES_RUNS_DEFAULT_LIMIT
  }
  return Math.min(SWIFTPOS_SALES_RUNS_MAX_LIMIT, Math.max(1, Math.floor(value)))
}

export interface SwiftPosSalesBackfillDay {
  tradingDay: string
  status: 'COMPLETE' | 'PARTIAL' | 'FAILED' | 'SKIPPED'
  reason?: string
  error?: string
  run?: SwiftPosSalesRunView | null
}

export interface SwiftPosSalesBackfillSummary {
  total: number
  complete: number
  partial: number
  failed: number
  skipped: number
}

export interface SwiftPosSalesBackfillResult {
  venueId: string
  from: string
  to: string
  days: SwiftPosSalesBackfillDay[]
  summary: SwiftPosSalesBackfillSummary
}

/**
 * Manual trading-day range backfill (#578). Loops trading days oldest→newest
 * and reuses `runVenueSalesPull` (`trigger: 'MANUAL'`) for missing / FAILED /
 * PARTIAL days. COMPLETE rows and soft-deleted rows are skipped without a
 * vendor call; a fresh RUNNING row is refused by the run claim (`PULL IN
 * PROGRESS`). The route validates the range (ordered, max 31 days); the
 * scheduler's 7-day catch-up and no-auto-retry rules are unchanged.
 */
export async function backfillVenueSalesPull(options: {
  venueId: string
  from: string
  to: string
  actorId?: string | null
  now?: Date
  venue: SwiftPosSalesPullVenue
}): Promise<SwiftPosSalesBackfillResult> {
  const now = options.now ?? new Date()
  const rangeError = salesBackfillRangeError(options.from, options.to)
  if (rangeError) throw new Error(rangeError)
  const keys = tradingDayRangeKeys(options.from, options.to)

  const existingRows =
    keys.length > 0
      ? await prisma.swiftPosSalesRun.findMany({
          where: {
            venueId: options.venueId,
            tradingDay: {
              gte: tradingDayKeyToDate(keys[0]),
              lte: tradingDayKeyToDate(keys[keys.length - 1]),
            },
          },
          select: { tradingDay: true, status: true, deletedAt: true },
        })
      : []
  const existing = new Map<string, { status: string; deletedAt: Date | null }>()
  for (const row of existingRows) {
    existing.set(dateToTradingDayKey(row.tradingDay), {
      status: row.status,
      deletedAt: row.deletedAt ?? null,
    })
  }

  const days: SwiftPosSalesBackfillDay[] = []
  const summary: SwiftPosSalesBackfillSummary = {
    total: keys.length,
    complete: 0,
    partial: 0,
    failed: 0,
    skipped: 0,
  }
  for (const tradingDay of keys) {
    const row = existing.get(tradingDay)
    if (row?.deletedAt) {
      days.push({
        tradingDay,
        status: 'SKIPPED',
        reason: 'DELETED RUN — NOT BACKFILLED',
        run: null,
      })
      summary.skipped += 1
      continue
    }
    if (row?.status === 'COMPLETE') {
      days.push({ tradingDay, status: 'SKIPPED', reason: 'ALREADY PULLED', run: null })
      summary.skipped += 1
      continue
    }
    const pull = await runVenueSalesPull({
      venueId: options.venueId,
      tradingDay,
      trigger: 'MANUAL',
      actorId: options.actorId ?? null,
      now,
      venue: options.venue,
    })
    if (pull.status === 'SKIPPED') {
      days.push({ tradingDay, status: 'SKIPPED', reason: pull.reason, run: pull.run })
      summary.skipped += 1
    } else if (pull.status === 'FAILED') {
      days.push({ tradingDay, status: 'FAILED', error: pull.error, run: pull.run })
      summary.failed += 1
    } else {
      days.push({ tradingDay, status: pull.status, run: pull.run })
      if (pull.status === 'COMPLETE') summary.complete += 1
      else summary.partial += 1
    }
  }
  return { venueId: options.venueId, from: options.from, to: options.to, days, summary }
}

/** Recent runs + the last-completed trading day's state/cached report (GET + POST payload). */
export async function loadSwiftPosSalesRuns(
  venueId: string,
  options: LoadSwiftPosSalesRunsOptions = {},
): Promise<SwiftPosSalesRunHistory | null> {
  const now = options.now ?? new Date()
  const venue =
    options.venue === undefined
      ? await prisma.venue.findUnique({
          where: { id: venueId },
          select: SWIFTPOS_CONSUMER_SELECT,
        })
      : options.venue
  if (!venue) return null

  const timezone = venue.timezone || 'Pacific/Auckland'
  const resolved = await resolveSwiftPosVenue(venueId, {
    venue: venue as unknown as SwiftPosConsumerVenueRow,
  })
  const tradingDayStart = resolved.ok
    ? resolved.context.config.tradingDayStart
    : resolveSwiftPosTradingDayStart(venue.swiftPosTradingDayStart)
  const salesPullTime = resolved.ok
    ? resolved.context.config.salesPullTime
    : resolveSwiftPosSalesPullTime(venue.swiftPosSalesPullTime)
  const lastCompletedTradingDay = lastCompletedTradingDayKey(now, timezone, tradingDayStart)

  const rangeFrom = options.from ? tradingDayKeyToDate(options.from) : null
  const rangeTo = options.to ? tradingDayKeyToDate(options.to) : null
  const hasRange = Boolean(options.from && options.to && rangeFrom && rangeTo)
  const listWhere = hasRange
    ? { venueId, deletedAt: null, tradingDay: { gte: rangeFrom!, lte: rangeTo! } }
    : { venueId, deletedAt: null }

  const [rows, lastRunRow, lastCompletedRow] = await Promise.all([
    prisma.swiftPosSalesRun.findMany({
      where: listWhere,
      orderBy: [{ startedAt: 'desc' }, { createdAt: 'desc' }],
      take: clampRunLimit(options.limit),
      select: RUN_SELECT,
    }),
    prisma.swiftPosSalesRun.findFirst({
      where: { venueId, deletedAt: null },
      orderBy: [{ startedAt: 'desc' }, { createdAt: 'desc' }],
      select: RUN_SELECT,
    }),
    prisma.swiftPosSalesRun.findUnique({
      where: {
        venueId_tradingDay: {
          venueId,
          tradingDay: tradingDayKeyToDate(lastCompletedTradingDay),
        },
      },
      select: RUN_SELECT,
    }),
  ])

  const liveLastCompleted =
    lastCompletedRow && !lastCompletedRow.deletedAt ? lastCompletedRow : null

  return {
    venueId,
    tradingDayStart,
    salesPullTime,
    lastCompletedTradingDay,
    pullDue: isSalesPullDue(now, timezone, salesPullTime),
    lastRun: lastRunRow ? salesRunView(lastRunRow) : null,
    // Only the expected day's row carries the stored morning report.
    lastCompletedRun: liveLastCompleted
      ? salesRunView(liveLastCompleted, { includeReport: true })
      : null,
    runs: rows.map((row) => salesRunView(row)),
  }
}

/**
 * Cron runner (called from the internal-cron tick every minute + the external
 * `/api/cron/swiftpos-sales` fallback). Self-gated from the DB per venue: due
 * once the venue-local pull time has passed and the last completed trading day
 * (or a nearer gap, capped at 7 days) has no row. One missing day per venue per
 * tick; FAILED rows are never auto-retried; a stale RUNNING row is reclaimed.
 * With no configured venue there are no network calls at all. One venue
 * throwing never aborts the rest.
 */
export async function runScheduledSalesPulls(
  args: { now?: Date; force?: boolean } = {},
): Promise<ScheduledSalesPullRow[]> {
  const now = args.now ?? new Date()
  const venues = await prisma.venue.findMany({
    where: {
      isActive: true,
      isDemo: false,
      deletedAt: null,
    },
    select: VENUE_PULL_SELECT,
  })
  const configured = venues.filter(
    (venue) =>
      Boolean(venue.swiftPosBaseUrl && venue.swiftPosBaseUrl.trim()) ||
      Boolean(venue.sharedSwiftPosVenueId),
  )
  if (configured.length === 0) return []

  const rows: ScheduledSalesPullRow[] = []
  for (const venue of configured) {
    try {
      const timezone = venue.timezone || 'Pacific/Auckland'
      const resolved = await resolveSwiftPosVenue(venue.id, {
        venue: venue as unknown as SwiftPosConsumerVenueRow,
      })
      const start = resolved.ok
        ? resolved.context.config.tradingDayStart
        : resolveSwiftPosTradingDayStart(venue.swiftPosTradingDayStart)
      const pullTime = resolved.ok
        ? resolved.context.config.salesPullTime
        : resolveSwiftPosSalesPullTime(venue.swiftPosSalesPullTime)

      if (!args.force && !isSalesPullDue(now, timezone, pullTime)) {
        rows.push({
          venueId: venue.id,
          status: 'SKIPPED',
          tradingDay: null,
          reason: 'NOT DUE YET',
        })
        continue
      }

      const lastCompleted = lastCompletedTradingDayKey(now, timezone, start)
      const oldest = addTradingDays(lastCompleted, -(SWIFTPOS_SALES_CATCHUP_DAYS - 1))
      const existingRows = await prisma.swiftPosSalesRun.findMany({
        // Soft-deleted rows are included so the scheduler treats their key as
        // taken (cron must never revive and re-call the vendor; only a manual
        // retry may revive a soft-deleted row).
        where: {
          venueId: venue.id,
          tradingDay: {
            gte: tradingDayKeyToDate(oldest),
            lte: tradingDayKeyToDate(lastCompleted),
          },
        },
        select: {
          id: true,
          tradingDay: true,
          status: true,
          startedAt: true,
          attempts: true,
          deletedAt: true,
        },
      })

      const cutoff = staleCutoffFor(now)
      // Any row (including soft-deleted) counts as present except a live stale
      // RUNNING row — that one is crash recovery and should be reclaimed
      // (claim applies the attempt cap).
      const presentKeys = new Set<string>()
      for (const row of existingRows) {
        const key = dateToTradingDayKey(row.tradingDay)
        const staleRunning =
          !row.deletedAt &&
          row.status === 'RUNNING' &&
          row.startedAt.getTime() < cutoff.getTime()
        if (!staleRunning) presentKeys.add(key)
      }

      const targetDay = nextMissingTradingDay(
        lastCompleted,
        presentKeys,
        SWIFTPOS_SALES_CATCHUP_DAYS,
      )
      if (!targetDay) {
        rows.push({
          venueId: venue.id,
          status: 'SKIPPED',
          tradingDay: null,
          reason: 'NOTHING DUE',
        })
        continue
      }

      const result = await runVenueSalesPull({
        venueId: venue.id,
        tradingDay: targetDay,
        trigger: 'CRON',
        now,
        venue,
      })
      if (result.status === 'SKIPPED') {
        rows.push({
          venueId: venue.id,
          status: 'SKIPPED',
          tradingDay: result.tradingDay,
          reason: result.reason,
        })
      } else if (result.status === 'FAILED') {
        rows.push({
          venueId: venue.id,
          status: 'FAILED',
          tradingDay: result.tradingDay,
          error: result.error,
          ...(result.run ? { run: result.run } : {}),
        })
      } else {
        rows.push({
          venueId: venue.id,
          status: result.status,
          tradingDay: result.tradingDay,
          run: result.run,
        })
      }
    } catch (error) {
      rows.push({
        venueId: venue.id,
        status: 'ERROR',
        tradingDay: null,
        error: errorText(error),
      })
    }
  }
  return rows
}

export interface SwiftPosSalesHealthState {
  tone: 'DANGER' | 'WARN'
  message: string
  tradingDay: string | null
  lastRunStatus: string | null
  lastRunAt: string | null
  lastError: string | null
}

/**
 * Dashboard ATTENTION state for the morning sales pull. `null` when the venue
 * has no SwiftDOSNet URL or nothing is wrong (never-run venue = quiet). DB-only
 * — never calls SwiftDOSnet.
 *
 * Uses the same venue-local pull-time gate as the scheduler, plus a short grace
 * window: until the just-closed trading day's pull is genuinely overdue, judge
 * the previous day (already overdue) instead of flashing a false "missing"
 * alert in the window between the trading-day close and the pull time.
 */
export async function swiftPosSalesHealthForVenue(
  venueId: string,
  now: Date = new Date(),
): Promise<SwiftPosSalesHealthState | null> {
  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: SWIFTPOS_CONSUMER_SELECT,
  })
  if (!venue) return null
  const resolved = await resolveSwiftPosVenue(venueId, {
    venue: venue as unknown as SwiftPosConsumerVenueRow,
  })
  if (!resolved.ok) {
    return {
      tone: 'DANGER',
      message: resolved.error,
      tradingDay: null,
      lastRunStatus: null,
      lastRunAt: null,
      lastError: resolved.error,
    }
  }
  if (!resolved.context.connection) return null

  const timezone = venue.timezone || 'Pacific/Auckland'
  const start = resolved.context.config.tradingDayStart
  const pullTime = resolved.context.config.salesPullTime
  const window = salesPullHealthWindow(now, timezone, start, pullTime)
  const lastCompletedKey = window.lastCompletedDay
  const evaluatedKey = window.evaluatedDay

  const runHealthSelect = {
    tradingDay: true,
    status: true,
    startedAt: true,
    attempts: true,
    partial: true,
    truncated: true,
    error: true,
  } as const
  const selectWithDeleted = { ...runHealthSelect, deletedAt: true } as const
  const lookupDay = (key: string) =>
    prisma.swiftPosSalesRun.findUnique({
      where: {
        venueId_tradingDay: {
          venueId,
          tradingDay: tradingDayKeyToDate(key),
        },
      },
      select: selectWithDeleted,
    })

  const [lastRun, evaluatedRow, currentRow] = await Promise.all([
    prisma.swiftPosSalesRun.findFirst({
      where: { venueId, deletedAt: null },
      orderBy: [{ startedAt: 'desc' }, { createdAt: 'desc' }],
      select: runHealthSelect,
    }),
    lookupDay(evaluatedKey),
    evaluatedKey === lastCompletedKey ? Promise.resolve(null) : lookupDay(lastCompletedKey),
  ])

  const evaluated = evaluatedRow && !evaluatedRow.deletedAt ? evaluatedRow : null
  const current = currentRow && !currentRow.deletedAt ? currentRow : null
  const base = {
    tradingDay: evaluated ? dateToTradingDayKey(evaluated.tradingDay) : evaluatedKey,
    lastRunStatus: lastRun?.status ?? null,
    lastRunAt: lastRun?.startedAt ? lastRun.startedAt.toISOString() : null,
    lastError: lastRun?.error ?? null,
  }
  const cutoff = staleCutoffFor(now).getTime()

  const rowAlert = (
    row: NonNullable<typeof evaluated>,
    dayKey: string,
  ): SwiftPosSalesHealthState | null => {
    if (row.status === 'FAILED') {
      return {
        tone: 'DANGER',
        message: row.error || 'SALES PULL FAILED',
        ...base,
        tradingDay: dayKey,
      }
    }
    if (row.status === 'PARTIAL' || row.partial || row.truncated) {
      const label =
        row.partial && row.truncated
          ? 'PARTIAL + TRUNCATED'
          : row.truncated
            ? 'TRUNCATED'
            : 'PARTIAL'
      return {
        tone: 'WARN',
        message: `SALES PULL ${label} — TRADING DAY ${dayKey}`,
        ...base,
        tradingDay: dayKey,
      }
    }
    if (row.status === 'RUNNING' && row.startedAt.getTime() < cutoff) {
      return {
        tone: 'WARN',
        message: `SALES PULL DID NOT FINISH — TRADING DAY ${dayKey}`,
        ...base,
        tradingDay: dayKey,
      }
    }
    return null
  }

  // An actual failure/partial/crashed row for the just-closed day is real
  // state (e.g. a manual attempt) — surface it even before the pull time.
  if (current) {
    const alert = rowAlert(current, lastCompletedKey)
    if (alert) return alert
  }

  if (evaluated) {
    const alert = rowAlert(evaluated, evaluatedKey)
    if (alert) return alert
  } else if (lastRun) {
    // The evaluated day is genuinely overdue; the venue has run history, so a
    // missing row is worth alerting (never on a brand-new venue).
    if (lastRun.status === 'FAILED') {
      return {
        tone: 'DANGER',
        message: lastRun.error || 'SALES PULL FAILED',
        ...base,
      }
    }
    if (lastRun.status === 'RUNNING' && lastRun.startedAt.getTime() < cutoff) {
      return {
        tone: 'WARN',
        message: `SALES PULL DID NOT FINISH — TRADING DAY ${dateToTradingDayKey(lastRun.tradingDay)}`,
        ...base,
      }
    }
    return {
      tone: 'WARN',
      message: `NO SALES PULL FOR TRADING DAY ${evaluatedKey}`,
      ...base,
    }
  }

  if (lastRun?.status === 'FAILED') {
    return { tone: 'DANGER', message: lastRun.error || 'SALES PULL FAILED', ...base }
  }
  return null
}
