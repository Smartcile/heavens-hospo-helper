// Server half of staff availability — Prisma-backed, never imported by a
// client component. One place for the write operations (plan → execute), the
// approval rules and the edit-request flow, so the worker routes and the admin
// page can never drift.
//
// A "plan" is the complete description of an availability change: which dates
// get written, which get removed, which series they belong to and how the
// series ends. Worker saves build a plan; if any APPROVED row is touched the
// plan is stored as an AvailabilityEditRequest instead of executed. Admins
// execute plans directly (bypassing locks/approvals) and apply requests.

import { randomUUID } from 'crypto'
import { prisma, Prisma } from '@hospo-ops/db'
import { formatDateKey } from '@/lib/scheduling'
import {
  autoComplement,
  availabilitySnapshot,
  canWorkerEditDate,
  clampAvailabilityScope,
  freeTimeCoversDay,
  initialStatus,
  isPastCutoff,
  normaliseWindows,
  requestTargetDates,
  restoreSnapshot,
  sameAvailability,
  seriesEndDateKey,
  SERIES_HORIZON_WEEKS,
  shouldCapturePrevious,
  TIME_OFF_BLOCKS_ERROR,
  timeOffBlocksTime,
  trimRequestTargets,
  type AvailabilityCutoff,
  type AvailabilityEntry,
  type AvailabilityScope,
  type AvailabilitySnapshot,
  type AvailabilityStatus,
  type AvailabilityType,
  type AvailabilityWindow,
  type Repeat,
  type RequestPayloadWithDates,
} from '@/lib/availability'
import {
  findSeriesOverlaps,
  mergeSeriesRange,
  standaloneDatesInRange,
  weeklyDatesBetween,
  type SeriesConflict,
  type SeriesRowLike,
} from '@/lib/availability-series'
import { leaveContentChanged } from '@/lib/availability-leave'
import { getTodayDate } from '@/lib/utils'

export interface AvailabilityPayload {
  isAllDay: boolean
  type: AvailabilityType
  windows: AvailabilityWindow[]
  timeOff: boolean
  notes: string | null
}

export interface AvailabilityPlan {
  action: 'SET' | 'CLEAR'
  anchor: string
  scope: AvailabilityScope
  availability: AvailabilityPayload | null
  writeDates: string[]
  removeDates: string[]
  seriesId: string | null
  /** The series whose remaining rows are re-pinned when `syncSeriesEnd` is set.
   *  Only differs from `seriesId` when a THIS edit detaches a day — the written
   *  rows leave the series, but the old series' end may still need shrinking. */
  syncSeriesId: string | null
  /** The series' true declared start (survives a takeover). An ALL edit expands
   *  from here, never from whichever rows are still tagged (#264). */
  seriesStartDate: string | null
  seriesEndDate: string | null
  /** Update every row of the series to the plan's end date after writing. */
  syncSeriesEnd: boolean
  /** Other series whose shared dates this edit re-tags to `seriesId`. Every one
   *  is trimmed and re-pinned inside the same transaction. */
  takeoverSeriesIds: string[]
  /** Other series absorbed into `seriesId` by a confirmed MERGE (admin only). */
  mergeSeriesIds: string[]
  /** Day locks cleared inside the write transaction once the manager confirmed
   *  an unlock. Empty on the worker path — a locked target becomes a request. */
  unlockDates: string[]
}

export type SeriesOverlapAction = 'KEEP_BOTH' | 'MERGE'

export interface AvailabilityGate {
  todayKey: string
  lockDays: number
  /** Admin/manager backend: skip the past/lock and approval protections. */
  bypass: boolean
  /** Scopes this caller may choose. Undefined = every scope is allowed. */
  allowedScopes?: AvailabilityScope[]
  /** Admin only: a confirmed overlap may MERGE two series (a worker may only
   *  take over or cancel). Defaults to false. */
  canMerge?: boolean
  /** Weekly request cut-off — changes for a week past its deadline file a request. */
  cutoff?: AvailabilityCutoff | null
  /** Venue-local minutes since midnight, for the cut-off deadline. */
  nowMinutes?: number
}

export interface AvailabilitySetLock {
  byId: string
  at?: Date
  reason?: string | null
}

/** One audit row for the day-level lock history (#264 PR 2). */
export interface AvailabilityLockEventInput {
  venueId: string
  staffId: string
  /** YYYY-MM-DD */
  date: string
  action: 'LOCK' | 'UNLOCK'
  actorId?: string | null
  reason?: string | null
}

/** The subset of Prisma a lock-event write needs (works for `prisma` and `tx`). */
type LockEventClient = {
  availabilityLockEvent: {
    createMany: (args: {
      data: {
        venueId: string
        staffId: string
        date: Date
        action: 'LOCK' | 'UNLOCK'
        actorId: string | null
        reason: string | null
      }[]
    }) => Promise<unknown>
  }
}

/**
 * Write one lock/unlock audit row per event. Every lock writer calls this, so a
 * new writer cannot forget the history. Pass the transaction client when the
 * lock change commits with other writes.
 */
export async function recordAvailabilityLockEvents(
  events: AvailabilityLockEventInput[],
  client: LockEventClient = prisma as unknown as LockEventClient,
): Promise<void> {
  if (events.length === 0) return
  await client.availabilityLockEvent.createMany({
    data: events.map((event) => ({
      venueId: event.venueId,
      staffId: event.staffId,
      date: utcDay(event.date),
      action: event.action,
      actorId: event.actorId ?? null,
      reason: event.reason?.trim() || null,
    })),
  })
}


export type PlanOutcome =
  | {
      ok: true
      plan: AvailabilityPlan
      skipped: string[]
      /** Other series whose dates this edit will take over (unconfirmed). */
      conflicts: SeriesConflict[]
      /** Detached / one-off days inside the write range (taken over too). */
      takeoverDates: string[]
      /** Manager-locked target dates (write or remove). */
      locked: string[]
    }
  | { ok: false; error: string; locked?: string[] }

export type SaveOutcome =
  | { mode: 'SAVED'; plan: AvailabilityPlan; skipped: string[] }
  | { mode: 'REQUEST'; requestId: string; skipped: string[] }
  /** The submitted values are already stored — nothing written, no request. */
  | { mode: 'UNCHANGED'; skipped: string[] }
  /** Admin confirmed unlocking exactly these locked target days (no write made). */
  | { mode: 'UNLOCKED'; unlocked: string[] }
  /** The edit would overlap another series or change locked days and the
   *  caller has not confirmed yet. Nothing has been written. */
  | {
      mode: 'CONFLICT'
      needs: 'OVERLAP' | 'LOCKED' | 'BOTH'
      conflicts: SeriesConflict[]
      takeoverDates: string[]
      locked: string[]
    }
  | { error: string; locked?: string[] }

interface AvailabilityRow {
  id: string
  staffId: string
  venueId: string
  date: Date
  type: string
  isAllDay: boolean
  startTime: string | null
  endTime: string | null
  segments: unknown
  status: string
  timeOff: boolean
  notes: string | null
  reason: string | null
  reviewNote: string | null
  seriesId: string | null
  seriesEndDate: Date | null
  lockedAt: Date | null
  lockedById: string | null
  lockedReason: string | null
  declinedAt: Date | null
  leaveProcessedAt: Date | null
  leaveProcessedById: string | null
  leaveProcessedNote: string | null
}

const utcDay = (key: string) => new Date(`${key}T00:00:00Z`)
const LOCKED_ERROR = 'LOCKED — UNLOCK FIRST'

// ── Mapping ───────────────────────────────────────────────────────────────

export function mapAvailabilityEntry(row: AvailabilityRow): AvailabilityEntry {
  const windows = row.isAllDay ? [] : normaliseWindows(row.segments ?? [])
  const type: AvailabilityType = row.isAllDay
    ? (row.type as AvailabilityType)
    : windows.some((w) => w.type === 'UNAVAILABLE') ? 'UNAVAILABLE' : 'AVAILABLE'
  return {
    id: row.id,
    staffId: row.staffId,
    date: formatDateKey(row.date),
    type,
    isAllDay: row.isAllDay,
    startTime: row.startTime,
    endTime: row.endTime,
    windows,
    status: row.status as AvailabilityStatus,
    timeOff: row.timeOff,
    notes: row.notes,
    reason: row.reason,
    reviewNote: row.reviewNote,
    seriesId: row.seriesId,
    seriesEndDate: row.seriesEndDate ? formatDateKey(row.seriesEndDate) : null,
    lockedAt: row.lockedAt ? row.lockedAt.toISOString() : null,
    lockedById: row.lockedById ?? null,
    lockedReason: row.lockedReason ?? null,
    declinedAt: row.declinedAt ? row.declinedAt.toISOString() : null,
    leaveProcessedAt: row.leaveProcessedAt ? row.leaveProcessedAt.toISOString() : null,
    leaveProcessedById: row.leaveProcessedById ?? null,
    leaveProcessedNote: row.leaveProcessedNote ?? null,
  }
}

/** Dates among `dates` whose stored row is manager-locked. */
async function lockedDatesAmong(staffId: string, dates: string[]): Promise<string[]> {
  const unique = [...new Set(dates.filter(Boolean))]
  if (unique.length === 0) return []
  const rows = await prisma.staffAvailability.findMany({
    where: { staffId, deletedAt: null, date: { in: unique.map(utcDay) }, lockedAt: { not: null } },
    select: { date: true },
  })
  return rows.map((r) => formatDateKey(r.date)).sort()
}

// ── Payload validation ────────────────────────────────────────────────────

/** Validate + normalise a raw availability body. Windowed days get the
 *  auto-complement (any AVAILABLE time makes the rest UNAVAILABLE). */
export function buildAvailabilityPayload(raw: unknown):
  | { ok: true; payload: AvailabilityPayload }
  | { ok: false; error: string } {
  const body = (raw ?? {}) as {
    isAllDay?: unknown
    type?: unknown
    windows?: unknown
    timeOff?: unknown
    notes?: unknown
  }
  const isAllDay = body.isAllDay !== false
  const timeOff = body.timeOff === true
  const notes = typeof body.notes === 'string' ? body.notes.trim() || null : null

  if (isAllDay) {
    if (body.type !== 'AVAILABLE' && body.type !== 'UNAVAILABLE') {
      return { ok: false, error: 'CHOOSE AVAILABLE OR UNAVAILABLE' }
    }
    const payload: AvailabilityPayload = { isAllDay: true, type: body.type, windows: [], timeOff, notes }
    // #266 — time off must block at least some of the day. Admins get the same
    // rule (they can untick the flag); a fully available time-off day is not
    // representable.
    if (!timeOffBlocksTime(payload)) return { ok: false, error: TIME_OFF_BLOCKS_ERROR }
    return { ok: true, payload }
  }

  const windows = autoComplement(normaliseWindows(body.windows))
  if (windows.length === 0) return { ok: false, error: 'ADD AT LEAST ONE TIME WINDOW' }
  const type: AvailabilityType = windows.some((w) => w.type === 'UNAVAILABLE') ? 'UNAVAILABLE' : 'AVAILABLE'
  const payload: AvailabilityPayload = { isAllDay: false, type, windows, timeOff, notes }
  if (!timeOffBlocksTime(payload)) return { ok: false, error: TIME_OFF_BLOCKS_ERROR }
  return { ok: true, payload }
}

export function parseRepeat(raw: unknown): Repeat | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as { weeks?: unknown; noEnd?: unknown }
  if (r.noEnd === true) return { noEnd: true }
  const weeks = Math.floor(Number(r.weeks))
  if (!Number.isFinite(weeks) || weeks < 1) return null
  return { weeks: Math.min(weeks, SERIES_HORIZON_WEEKS) }
}

export function parseScope(raw: unknown): AvailabilityScope | null {
  return raw === 'THIS' || raw === 'FROM' || raw === 'ALL' ? raw : null
}

// ── Planning ──────────────────────────────────────────────────────────────

interface SeriesRow {
  date: Date
  seriesStartDate: Date | null
  seriesEndDate: Date | null
}

async function seriesRows(staffId: string, seriesId: string): Promise<SeriesRow[]> {
  return prisma.staffAvailability.findMany({
    where: { staffId, seriesId, deletedAt: null },
    select: { date: true, seriesStartDate: true, seriesEndDate: true },
    orderBy: { date: 'asc' },
  })
}

/** The stored fields a takeover / merge decision needs from a target row. */
interface TargetDateRow {
  date: string
  seriesId: string | null
  seriesStartDate: string | null
  seriesEndDate: string | null
  lockedAt: Date | null
}

async function loadTargetDateRows(staffId: string, dates: string[]): Promise<TargetDateRow[]> {
  const unique = [...new Set(dates.filter(Boolean))]
  if (unique.length === 0) return []
  const rows = await prisma.staffAvailability.findMany({
    where: { staffId, deletedAt: null, date: { in: unique.map(utcDay) } },
    select: { date: true, seriesId: true, seriesStartDate: true, seriesEndDate: true, lockedAt: true },
  })
  return rows.map((row) => ({
    date: formatDateKey(row.date),
    seriesId: row.seriesId,
    seriesStartDate: row.seriesStartDate ? formatDateKey(row.seriesStartDate) : null,
    seriesEndDate: row.seriesEndDate ? formatDateKey(row.seriesEndDate) : null,
    lockedAt: row.lockedAt,
  }))
}

async function loadSeriesRangeRows(staffId: string, seriesIds: string[]): Promise<TargetDateRow[]> {
  const ids = [...new Set(seriesIds.filter(Boolean))]
  if (ids.length === 0) return []
  const rows = await prisma.staffAvailability.findMany({
    where: { staffId, seriesId: { in: ids }, deletedAt: null },
    select: { date: true, seriesId: true, seriesStartDate: true, seriesEndDate: true, lockedAt: true },
  })
  return rows.map((row) => ({
    date: formatDateKey(row.date),
    seriesId: row.seriesId,
    seriesStartDate: row.seriesStartDate ? formatDateKey(row.seriesStartDate) : null,
    seriesEndDate: row.seriesEndDate ? formatDateKey(row.seriesEndDate) : null,
    lockedAt: row.lockedAt,
  }))
}

function toSeriesRows(rows: TargetDateRow[]): SeriesRowLike[] {
  return rows.map((row) => ({
    date: row.date,
    seriesId: row.seriesId,
    seriesStartDate: row.seriesStartDate,
    seriesEndDate: row.seriesEndDate,
  }))
}

interface DetectedSeriesState {
  conflicts: SeriesConflict[]
  takeoverDates: string[]
  locked: string[]
}

/**
 * Everything a series edit must warn about before writing: the other series
 * sharing its dates, the detached / one-off days it would absorb, and the
 * manager-locked days in the target set.
 *
 * Reads only. A 409 built from this leaves every row untouched.
 */
async function detectSeriesState(input: {
  staffId: string
  currentSeriesId: string | null
  writeDates: string[]
  removeDates: string[]
}): Promise<DetectedSeriesState> {
  const targetRows = await loadTargetDateRows(input.staffId, [...input.writeDates, ...input.removeDates])
  const writeSet = new Set(input.writeDates)
  const conflictIds = [...new Set(
    targetRows
      .filter((r) => r.seriesId && r.seriesId !== input.currentSeriesId && writeSet.has(r.date))
      .map((r) => r.seriesId as string),
  )]
  const conflictRows = await loadSeriesRangeRows(input.staffId, conflictIds)
  const conflicts = findSeriesOverlaps({
    targetDates: input.writeDates,
    currentSeriesId: input.currentSeriesId,
    rows: toSeriesRows([...targetRows, ...conflictRows]),
  })
  return {
    conflicts,
    takeoverDates: standaloneDatesInRange(input.writeDates, toSeriesRows(targetRows)),
    locked: [...new Set(targetRows.filter((r) => r.lockedAt).map((r) => r.date))].sort(),
  }
}

function conflictNeeds(conflicts: SeriesConflict[], takeoverDates: string[], locked: string[]): 'OVERLAP' | 'LOCKED' | 'BOTH' {
  const overlap = conflicts.length > 0 || takeoverDates.length > 0
  if (overlap && locked.length > 0) return 'BOTH'
  return overlap ? 'OVERLAP' : 'LOCKED'
}

/**
 * Build the write plan for a SET. The plan is bounded to dates a worker may
 * actually touch (past/locked days are reported in `skipped`), a weekly repeat
 * materialises its occurrences, and a FROM/ALL edit can trim or extend the
 * series end.
 *
 * A FROM/ALL series edit is cadence-expanded from its anchor / declared start
 * to its declared end (or the 104-week horizon), independent of which rows are
 * still tagged — that is the #264 fix. Other series and detached days inside
 * that range are reported as conflicts; nothing is written until the caller
 * confirms them.
 */
export async function planSet(
  input: {
    staffId: string
    dateKey: string
    payload: AvailabilityPayload
    repeat: Repeat | null
    scope: AvailabilityScope | null
    seriesId: string | null
    /** The caller confirmed taking over overlapping series / detached days. */
    confirmOverlap?: boolean
    /** KEEP_BOTH takes the shared days; MERGE also absorbs the other series.
     *  MERGE is honoured only for a caller with `gate.canMerge`. */
    overlapAction?: SeriesOverlapAction | null
    /** The caller confirmed clearing the listed day locks (series edits). */
    confirmUnlock?: boolean
  },
  gate: AvailabilityGate,
): Promise<PlanOutcome> {
  const { staffId, dateKey, payload } = input
  const skipped: string[] = []
  const noConflicts: DetectedSeriesState = { conflicts: [], takeoverDates: [], locked: [] }

  // Editing an existing series occurrence.
  if (input.seriesId) {
    if (!gate.bypass && input.dateKey < gate.todayKey) {
      return { ok: false, error: 'THAT DAY IS IN THE PAST' }
    }
    const rows = await seriesRows(staffId, input.seriesId)
    if (rows.length === 0) return { ok: false, error: 'SERIES NOT FOUND' }
    const dates = rows.map((r) => formatDateKey(r.date))
    // The latest stored end wins — a row written before the series was
    // extended/re-pinned can still carry the old date.
    const ends = rows
      .map((r) => r.seriesEndDate)
      .filter((d): d is Date => !!d)
      .sort((a, b) => a.getTime() - b.getTime())
    const currentEnd = ends.length > 0 ? formatDateKey(ends[ends.length - 1]) : null
    const storedStart = rows
      .map((r) => r.seriesStartDate)
      .filter((d): d is Date => !!d)
      .sort((a, b) => a.getTime() - b.getTime())[0]
    const seriesStart = storedStart ? formatDateKey(storedStart) : dates[0]
    // Clamp the requested scope to what this caller may use. A worker gets
    // THIS/FROM; an unrecognised or disallowed scope (e.g. ALL) falls back to
    // the narrowest change rather than widening the edit.
    const scope = clampAvailabilityScope(input.scope, gate.allowedScopes)
    // A THIS edit on a series occurrence detaches the day: it is written as a
    // standalone row so later FROM/ALL changes to the series no longer touch it.
    const detach = scope === 'THIS'

    if (detach) {
      const datesInScope = [dateKey]
      // Detaching the final occurrence of a fixed-end series shrinks the end.
      const syncSeriesEnd = dateKey === dates[dates.length - 1] && !!currentEnd
      if (!gate.bypass && !canWorkerEditDate(dateKey, gate.lockDays, gate.todayKey)) {
        return { ok: false, error: 'NO EDITABLE DAYS IN RANGE' }
      }
      if (gate.bypass) {
        const locked = await lockedDatesAmong(staffId, datesInScope)
        if (locked.length > 0) return { ok: false, error: LOCKED_ERROR, locked }
      }
      return {
        ok: true,
        skipped,
        ...noConflicts,
        plan: {
          action: 'SET',
          anchor: dateKey,
          scope,
          availability: payload,
          writeDates: datesInScope,
          removeDates: [],
          seriesId: null,
          syncSeriesId: input.seriesId,
          seriesStartDate: null,
          seriesEndDate: null,
          syncSeriesEnd,
          takeoverSeriesIds: [],
          mergeSeriesIds: [],
          unlockDates: [],
        },
      }
    }

    // Expand by cadence from the anchor (FROM) or the declared start (ALL).
    // `repeat` only changes the end date; it never narrows the range back to
    // the tagged rows.
    const scopeStart = scope === 'ALL' ? seriesStart : dateKey
    let seriesEndDate = currentEnd
    if (input.repeat) {
      seriesEndDate = 'noEnd' in input.repeat
        ? null
        : seriesEndDateKey(scope === 'FROM' ? dateKey : seriesStart, input.repeat.weeks)
    }
    let seriesStartDate = seriesStart
    let writeDates = weeklyDatesBetween(scopeStart, seriesEndDate)
    if (writeDates.length === 0) return { ok: false, error: 'NO DAYS IN RANGE' }
    const endForRemoval = seriesEndDate
    const removeSet = new Set<string>(
      endForRemoval ? dates.filter((d) => d >= scopeStart && d > endForRemoval) : [],
    )

    if (!gate.bypass) {
      const editable = writeDates.filter((d) => canWorkerEditDate(d, gate.lockDays, gate.todayKey))
      skipped.push(...writeDates.filter((d) => !editable.includes(d)))
      writeDates = editable
      const removable = [...removeSet].filter((d) => canWorkerEditDate(d, gate.lockDays, gate.todayKey))
      skipped.push(...[...removeSet].filter((d) => !removable.includes(d)))
      removeSet.clear()
      for (const d of removable) removeSet.add(d)
      if (writeDates.length === 0 && removeSet.size === 0) {
        return { ok: false, error: 'NO EDITABLE DAYS IN RANGE' }
      }
    }

    let detected = await detectSeriesState({
      staffId,
      currentSeriesId: input.seriesId,
      writeDates,
      removeDates: [...removeSet],
    })
    let takeoverSeriesIds: string[] = []
    let mergeSeriesIds: string[] = []
    const merge = gate.bypass && gate.canMerge === true
      && input.confirmOverlap === true
      && input.overlapAction === 'MERGE'
      && detected.conflicts.length > 0
    if (merge) {
      mergeSeriesIds = detected.conflicts.map((c) => c.seriesId)
      let unionStart = seriesStartDate
      let unionEnd = seriesEndDate
      for (const conflict of detected.conflicts) {
        const union = mergeSeriesRange(
          { startDate: unionStart, endDate: unionEnd },
          { startDate: conflict.startDate, endDate: conflict.endDate },
        )
        unionStart = union.startDate
        unionEnd = union.endDate
      }
      // The survivor keeps the union as its declared range, and MERGE applies
      // this availability to every day in the combined range — including days
      // before a FROM anchor, because they are absorbed into the survivor.
      // TAKE OVER (KEEP_BOTH) is the path that leaves earlier days unchanged.
      seriesStartDate = unionStart
      seriesEndDate = unionEnd
      const writeStart = unionStart
      writeDates = weeklyDatesBetween(writeStart, unionEnd)
      if (writeDates.length === 0) return { ok: false, error: 'NO DAYS IN RANGE' }
      if (!gate.bypass) {
        const editable = writeDates.filter((d) => canWorkerEditDate(d, gate.lockDays, gate.todayKey))
        skipped.push(...writeDates.filter((d) => !editable.includes(d)))
        writeDates = editable
      }
      removeSet.clear()
      if (unionEnd) for (const d of dates) if (d >= writeStart && d > unionEnd) removeSet.add(d)
      detected = await detectSeriesState({
        staffId,
        currentSeriesId: input.seriesId,
        writeDates,
        removeDates: [...removeSet],
      })
      takeoverSeriesIds = detected.conflicts
        .filter((c) => !mergeSeriesIds.includes(c.seriesId))
        .map((c) => c.seriesId)
    } else {
      takeoverSeriesIds = detected.conflicts.map((c) => c.seriesId)
    }

    const unlockDates = gate.bypass && input.confirmUnlock === true ? detected.locked : []
    return {
      ok: true,
      skipped,
      conflicts: detected.conflicts,
      takeoverDates: detected.takeoverDates,
      locked: detected.locked,
      plan: {
        action: 'SET',
        anchor: dateKey,
        scope,
        availability: payload,
        writeDates,
        removeDates: [...removeSet],
        seriesId: input.seriesId,
        syncSeriesId: null,
        seriesStartDate,
        seriesEndDate,
        // A shrink or an end change re-pins every remaining row of the series.
        syncSeriesEnd: removeSet.size > 0 || seriesEndDate !== currentEnd,
        takeoverSeriesIds,
        mergeSeriesIds,
        unlockDates,
      },
    }
  }

  // A new series from a weekly repeat.
  if (input.repeat) {
    if (!gate.bypass && !canWorkerEditDate(dateKey, gate.lockDays, gate.todayKey)) {
      return { ok: false, error: 'THIS DAY IS IN THE PAST OR LOCKED' }
    }
    const end = 'noEnd' in input.repeat ? null : seriesEndDateKey(dateKey, input.repeat.weeks)
    let writeDates = weeklyDatesBetween(dateKey, end)
    if (writeDates.length === 0) return { ok: false, error: 'NO DAYS IN RANGE' }
    let detected = await detectSeriesState({
      staffId,
      currentSeriesId: null,
      writeDates,
      removeDates: [],
    })
    let seriesStartDate = dateKey
    let seriesEndDate = end
    let mergeSeriesIds: string[] = []
    let takeoverSeriesIds: string[] = []
    const merge = gate.bypass && gate.canMerge === true
      && input.confirmOverlap === true
      && input.overlapAction === 'MERGE'
      && detected.conflicts.length > 0
    if (merge) {
      mergeSeriesIds = detected.conflicts.map((c) => c.seriesId)
      let unionStart = seriesStartDate
      let unionEnd = seriesEndDate
      for (const conflict of detected.conflicts) {
        const union = mergeSeriesRange(
          { startDate: unionStart, endDate: unionEnd },
          { startDate: conflict.startDate, endDate: conflict.endDate },
        )
        unionStart = union.startDate
        unionEnd = union.endDate
      }
      seriesStartDate = unionStart
      seriesEndDate = unionEnd
      writeDates = weeklyDatesBetween(unionStart, unionEnd)
      detected = await detectSeriesState({
        staffId,
        currentSeriesId: null,
        writeDates,
        removeDates: [],
      })
      takeoverSeriesIds = detected.conflicts
        .filter((c) => !mergeSeriesIds.includes(c.seriesId))
        .map((c) => c.seriesId)
    } else {
      takeoverSeriesIds = detected.conflicts.map((c) => c.seriesId)
    }

    const unlockDates = gate.bypass && input.confirmUnlock === true ? detected.locked : []
    return {
      ok: true,
      skipped,
      conflicts: detected.conflicts,
      takeoverDates: detected.takeoverDates,
      locked: detected.locked,
      plan: {
        action: 'SET',
        anchor: dateKey,
        scope: 'ALL',
        availability: payload,
        writeDates,
        removeDates: [],
        seriesId: randomUUID(),
        syncSeriesId: null,
        seriesStartDate,
        seriesEndDate,
        syncSeriesEnd: false,
        takeoverSeriesIds,
        mergeSeriesIds,
        unlockDates,
      },
    }
  }

  // A standalone day.
  if (!gate.bypass && !canWorkerEditDate(dateKey, gate.lockDays, gate.todayKey)) {
    return { ok: false, error: 'THIS DAY IS IN THE PAST OR LOCKED' }
  }
  if (gate.bypass) {
    const locked = await lockedDatesAmong(staffId, [dateKey])
    if (locked.length > 0) return { ok: false, error: LOCKED_ERROR, locked }
  }
  return {
    ok: true,
    skipped,
    ...noConflicts,
    plan: {
      action: 'SET',
      anchor: dateKey,
      scope: 'THIS',
      availability: payload,
      writeDates: [dateKey],
      removeDates: [],
      seriesId: null,
      syncSeriesId: null,
      seriesStartDate: null,
      seriesEndDate: null,
      syncSeriesEnd: false,
      takeoverSeriesIds: [],
      mergeSeriesIds: [],
      unlockDates: [],
    },
  }
}

/** Build the clear plan for a day / series scope. */
export async function planClear(
  input: {
    staffId: string
    dateKey: string
    scope: AvailabilityScope | null
    seriesId: string | null
  },
  gate: AvailabilityGate,
): Promise<PlanOutcome> {
  const skipped: string[] = []

  if (input.seriesId) {
    if (!gate.bypass && input.dateKey < gate.todayKey) {
      return { ok: false, error: 'THAT DAY IS IN THE PAST' }
    }
    const rows = await seriesRows(input.staffId, input.seriesId)
    if (rows.length === 0) return { ok: false, error: 'SERIES NOT FOUND' }
    const dates = rows.map((r) => formatDateKey(r.date))
    // Keep the declared start in the CLEAR plan too, so a FROM clear cannot
    // move the start forward by re-pinning from the remaining rows (#264).
    const storedStart = rows
      .map((r) => r.seriesStartDate)
      .filter((d): d is Date => !!d)
      .sort((a, b) => a.getTime() - b.getTime())[0]
    const seriesStartDate = storedStart ? formatDateKey(storedStart) : dates[0]
    const scope = clampAvailabilityScope(input.scope, gate.allowedScopes)
    let removeDates = scope === 'THIS' ? [input.dateKey] : scope === 'FROM' ? dates.filter((d) => d >= input.dateKey) : dates
    if (removeDates.length === 0) return { ok: false, error: 'NO DAYS IN RANGE' }

    if (!gate.bypass) {
      const allowed = removeDates.filter((d) => canWorkerEditDate(d, gate.lockDays, gate.todayKey))
      skipped.push(...removeDates.filter((d) => !allowed.includes(d)))
      removeDates = allowed
      if (removeDates.length === 0) return { ok: false, error: 'NO EDITABLE DAYS IN RANGE' }
    } else {
      const locked = await lockedDatesAmong(input.staffId, removeDates)
      if (locked.length > 0) {
        const lockedSet = new Set(locked)
        removeDates = removeDates.filter((d) => !lockedSet.has(d))
        skipped.push(...locked)
        if (removeDates.length === 0) return { ok: false, error: LOCKED_ERROR, locked }
      }
    }

    return {
      ok: true,
      skipped,
      conflicts: [],
      takeoverDates: [],
      locked: [],
      plan: {
        action: 'CLEAR',
        anchor: input.dateKey,
        scope,
        availability: null,
        writeDates: [],
        removeDates,
        seriesId: input.seriesId,
        syncSeriesId: null,
        seriesStartDate,
        seriesEndDate: null,
        // A FROM clear turns the remainder of an open series finite.
        syncSeriesEnd: scope !== 'THIS',
        takeoverSeriesIds: [],
        mergeSeriesIds: [],
        unlockDates: [],
      },
    }
  }

  if (!gate.bypass && !canWorkerEditDate(input.dateKey, gate.lockDays, gate.todayKey)) {
    return { ok: false, error: 'THIS DAY IS IN THE PAST OR LOCKED' }
  }
  if (gate.bypass) {
    const locked = await lockedDatesAmong(input.staffId, [input.dateKey])
    if (locked.length > 0) return { ok: false, error: LOCKED_ERROR, locked }
  }
  return {
    ok: true,
    skipped,
    conflicts: [],
    takeoverDates: [],
    locked: [],
    plan: {
      action: 'CLEAR',
      anchor: input.dateKey,
      scope: 'THIS',
      availability: null,
      writeDates: [],
      removeDates: [input.dateKey],
      seriesId: null,
      syncSeriesId: null,
      seriesStartDate: null,
      seriesEndDate: null,
      syncSeriesEnd: false,
      takeoverSeriesIds: [],
      mergeSeriesIds: [],
      unlockDates: [],
    },
  }
}

// ── Execution ─────────────────────────────────────────────────────────────

/** Rows a plan would touch, with the fields the no-op comparison and the
 *  approval rule both need. A manager-locked day is always protected;
 *  otherwise only CONFIRMED block-outs / time off are — an auto-approved
 *  AVAILABLE day is informational and can always be changed. */
interface PlanDateRow {
  date: Date
  type: string
  isAllDay: boolean
  startTime: string | null
  endTime: string | null
  segments: unknown
  timeOff: boolean
  status: string
  lockedAt: Date | null
  /** The earliest APPROVED state this pending declaration replaced, if any. */
  previousState: unknown
}

async function loadPlanRows(staffId: string, dates: string[]): Promise<PlanDateRow[]> {
  const unique = [...new Set(dates.filter(Boolean))]
  if (unique.length === 0) return []
  return prisma.staffAvailability.findMany({
    where: { staffId, deletedAt: null, date: { in: unique.map(utcDay) } },
    select: {
      date: true,
      type: true,
      isAllDay: true,
      startTime: true,
      endTime: true,
      segments: true,
      timeOff: true,
      status: true,
      lockedAt: true,
      previousState: true,
    },
  })
}

function isProtectedRow(row: PlanDateRow): boolean {
  return !!row.lockedAt || (row.status === 'APPROVED' && (row.timeOff || row.type === 'UNAVAILABLE'))
}

/** Leave that is actually in force: a PENDING or APPROVED time-off day. A
 *  DECLINED proposal is not leave — the worker may re-declare it freely. */
function isLiveTimeOffRow(row: PlanDateRow): boolean {
  return row.timeOff && row.status !== 'DECLINED'
}

/**
 * The per-date snapshot a PENDING declaration must carry so a DECLINE can
 * restore the day. Only an existing APPROVED row is captured; a PENDING row
 * keeps the earliest snapshot it already holds (a chain of pending edits must
 * never replace the original), and a DECLINED/new day captures nothing.
 */
export function capturePreviousStates(
  writeDates: string[],
  rows: PlanDateRow[],
): Map<string, AvailabilitySnapshot | null> {
  const byDate = new Map(rows.map((row) => [formatDateKey(row.date), row]))
  const out = new Map<string, AvailabilitySnapshot | null>()
  for (const date of writeDates) {
    const row = byDate.get(date)
    if (!row) {
      out.set(date, null)
      continue
    }
    if (shouldCapturePrevious(row)) {
      const snapshot = availabilitySnapshot({
        type: row.type as AvailabilityType,
        isAllDay: row.isAllDay,
        startTime: row.startTime,
        endTime: row.endTime,
        windows: row.isAllDay ? [] : normaliseWindows(row.segments ?? []),
        timeOff: row.timeOff,
      })
      // A row that cannot produce a readable snapshot captures nothing.
      out.set(date, restoreSnapshot(snapshot) ? snapshot : null)
      continue
    }
    out.set(date, row.status === 'PENDING' ? restoreSnapshot(row.previousState) : null)
  }
  return out
}

/**
 * True when a plan would write exactly the availability already stored (or, for
 * a CLEAR, remove days that are already empty). A DECLINED day is never "the
 * same" — re-declaring after a decline must be allowed to file a new request.
 * Series metadata is deliberately ignored: the comparison is about the day's
 * availability, so a detach that changes nothing is rejected like any no-op.
 */
function planIsNoChange(plan: AvailabilityPlan, rows: PlanDateRow[]): boolean {
  if (plan.action === 'CLEAR') {
    if (plan.removeDates.length === 0) return false
    const present = new Set(rows.map((r) => formatDateKey(r.date)))
    return plan.removeDates.every((d) => !present.has(d))
  }
  if (!plan.availability || plan.writeDates.length === 0 || plan.removeDates.length > 0) return false
  const byDate = new Map(rows.map((r) => [formatDateKey(r.date), r]))
  return plan.writeDates.every((d) => {
    const row = byDate.get(d)
    if (!row || row.status === 'DECLINED') return false
    return sameAvailability(
      {
        isAllDay: row.isAllDay,
        type: row.type as AvailabilityType,
        startTime: row.startTime,
        endTime: row.endTime,
        windows: row.isAllDay ? [] : normaliseWindows(row.segments ?? []),
        timeOff: row.timeOff,
      },
      plan.availability as AvailabilityPayload,
    )
  })
}

/** True when any date a plan touches is past its week's request cut-off. */
export function planPastCutoff(plan: AvailabilityPlan, gate: AvailabilityGate): boolean {
  if (!gate.cutoff) return false
  return [...plan.writeDates, ...plan.removeDates].some((d) =>
    isPastCutoff(d, gate.cutoff as AvailabilityCutoff, gate.todayKey, gate.nowMinutes ?? 0),
  )
}

function sharedRowData(
  payload: AvailabilityPayload,
  seriesId: string | null,
  seriesStartDate: string | null,
  seriesEndDate: string | null,
  status: AvailabilityStatus,
  lock?: AvailabilitySetLock,
) {
  return {
    type: payload.type,
    isAllDay: payload.isAllDay,
    startTime: null,
    endTime: null,
    segments: payload.isAllDay ? Prisma.DbNull : (payload.windows as unknown as Prisma.InputJsonValue),
    timeOff: payload.timeOff,
    notes: payload.notes,
    seriesId,
    seriesStartDate: seriesId && seriesStartDate ? utcDay(seriesStartDate) : null,
    seriesEndDate: seriesEndDate ? utcDay(seriesEndDate) : null,
    status,
    lockedAt: lock ? (lock.at ?? new Date()) : null,
    lockedById: lock ? lock.byId : null,
    lockedReason: lock ? (lock.reason ?? null) : null,
  }
}

/** Execute a SET plan. `status` decides approval: workers use the payload's
 *  initial status; admin edits/apply stamp APPROVED. Revives soft-deleted rows. */
export interface ExecuteSetOptions {
  /** Per-date snapshot captured by a PENDING write (see `capturePreviousStates`). */
  previousStates?: Map<string, AvailabilitySnapshot | null> | null
  /** Who is performing the write — stamped on a lock/unlock audit event. */
  actorId?: string | null
}

export async function executeSet(
  staffId: string,
  venueId: string,
  plan: AvailabilityPlan,
  status: AvailabilityStatus,
  lock?: AvailabilitySetLock,
  options?: ExecuteSetOptions,
): Promise<void> {
  const payload = plan.availability
  if (!payload) return
  const dates = plan.writeDates.map(utcDay)
  const data = {
    ...sharedRowData(payload, plan.seriesId, plan.seriesStartDate ?? null, plan.seriesEndDate, status, lock),
    // A fresh PENDING declaration must not inherit the previous review's note
    // or decision stamp — otherwise an old manager note looks current.
    ...(status === 'PENDING'
      ? { reviewNote: null, reviewedAt: null, reviewedById: null }
      : {}),
  }

  // A PENDING declaration captures the APPROVED day it overwrites so a DECLINE
  // can restore it. ANY approved write (declaration, admin override, applied
  // request) is the new truth and clears both markers; a later successful write
  // also clears the "was declined" stamp (the permanent record stays in the
  // comment thread / history).
  const previousStates = status === 'PENDING' ? options?.previousStates ?? null : null
  const rowDataFor = (previous: AvailabilitySnapshot | null) => ({
    ...data,
    declinedAt: null,
    previousState: status === 'PENDING' && previous
      ? (previous as unknown as Prisma.InputJsonValue)
      : Prisma.DbNull,
  })
  const groups: PreviousStateGroup[] = status === 'PENDING'
    ? previousStateGroups(plan.writeDates, previousStates)
    : [{ previous: null, dates: plan.writeDates }]

  await prisma.$transaction(async (tx) => {
    // A confirmed series edit may clear the exact locked days it named —
    // inside the same transaction as the write, so a failed write cannot leave
    // the locks half-removed. The unlock writes an audit event too (#264 PR 2).
    if (plan.unlockDates && plan.unlockDates.length > 0) {
      await unlockDayLocks(tx, {
        staffId,
        venueId,
        dates: plan.unlockDates,
        actorId: options?.actorId ?? null,
      })
    }
    if (dates.length > 0) {
      // Read the touched rows BEFORE the write: they decide which dates are
      // created and whether a leave-processed marker survives the write.
      const before = await tx.staffAvailability.findMany({
        where: { staffId, date: { in: dates } },
        select: {
          date: true,
          deletedAt: true,
          type: true,
          isAllDay: true,
          startTime: true,
          endTime: true,
          segments: true,
          timeOff: true,
          status: true,
          leaveProcessedAt: true,
        },
      })
      const have = new Set(before.map((r) => formatDateKey(r.date)))
      const toCreate = plan.writeDates.filter((d) => !have.has(d))

      for (const group of groups) {
        if (group.dates.length === 0) continue
        await tx.staffAvailability.updateMany({
          where: { staffId, date: { in: group.dates.map(utcDay) } },
          data: { ...rowDataFor(group.previous), deletedAt: null },
        })
      }
      if (toCreate.length > 0) {
        for (const group of previousStateGroups(toCreate, previousStates)) {
          await tx.staffAvailability.createMany({
            data: group.dates.map((d) => ({ staffId, venueId, date: utcDay(d), ...rowDataFor(group.previous) })),
          })
        }
      }

      // #270 — an approved leave day's paid/external marker survives a write
      // that leaves the leave unchanged (a lock, a re-tag, a no-op series
      // edit) and is cleared when the leave actually changes, is removed or
      // the row is new. A second updateMany keeps the marker out of
      // `sharedRowData`, so a normal availability write never stamps it.
      const clearDates = before
        .filter((row) => !!row.leaveProcessedAt)
        .filter((row) => leaveContentChanged(
          {
            status: row.status,
            deletedAt: row.deletedAt,
            type: row.type as AvailabilityType,
            isAllDay: row.isAllDay,
            startTime: row.startTime,
            endTime: row.endTime,
            windows: row.isAllDay ? [] : normaliseWindows(row.segments ?? []),
            timeOff: row.timeOff,
          },
          payload,
        ))
        .map((row) => row.date)
      if (clearDates.length > 0) {
        await tx.staffAvailability.updateMany({
          where: { staffId, date: { in: clearDates }, leaveProcessedAt: { not: null } },
          data: { leaveProcessedAt: null, leaveProcessedById: null, leaveProcessedNote: null },
        })
      }
    }
    // A lock stamped by this write is a real lock action — record it even
    // though the row itself already carries `lockedAt` (#264 PR 2).
    if (lock && plan.writeDates.length > 0) {
      await recordAvailabilityLockEvents(
        plan.writeDates.map((date) => ({
          venueId,
          staffId,
          date,
          action: 'LOCK' as const,
          actorId: lock.byId,
          reason: lock.reason ?? null,
        })),
        tx as unknown as LockEventClient,
      )
    }
    await applyRemovals(tx, staffId, plan)
    await applySeriesTakeovers(tx, staffId, plan)
  })
}

interface PreviousStateGroup {
  previous: AvailabilitySnapshot | null
  dates: string[]
}

/** Group write dates by their snapshot so the writes stay one per distinct state. */
function previousStateGroups(
  writeDates: string[],
  previousStates: Map<string, AvailabilitySnapshot | null> | null,
): PreviousStateGroup[] {
  const byKey = new Map<string, PreviousStateGroup>()
  for (const date of writeDates) {
    const previous = previousStates?.get(date) ?? null
    const key = previous ? JSON.stringify(previous) : ''
    const group = byKey.get(key)
    if (group) group.dates.push(date)
    else byKey.set(key, { previous, dates: [date] })
  }
  return [...byKey.values()]
}

/** Execute a CLEAR plan. */
export async function executeClear(staffId: string, plan: AvailabilityPlan): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await applyRemovals(tx, staffId, plan)
  })
}

/** Clear the lock columns on exactly the named days and record the unlock. Used
 *  by a confirmed series unlock / an applied request retry. Notes and every
 *  other field stay untouched. */
async function unlockDayLocks(
  tx: Prisma.TransactionClient,
  input: {
    staffId: string
    venueId: string
    dates: string[]
    actorId?: string | null
    reason?: string | null
  },
): Promise<string[]> {
  const unique = [...new Set(input.dates.filter(Boolean))]
  if (unique.length === 0) return []
  const rows = await tx.staffAvailability.findMany({
    where: { staffId: input.staffId, venueId: input.venueId, deletedAt: null, date: { in: unique.map(utcDay) }, lockedAt: { not: null } },
    select: { date: true },
    orderBy: { date: 'asc' },
  })
  if (rows.length === 0) return []
  const unlocked = rows.map((row) => formatDateKey(row.date)).sort()
  await tx.staffAvailability.updateMany({
    where: { staffId: input.staffId, venueId: input.venueId, date: { in: unlocked.map(utcDay) }, lockedAt: { not: null } },
    data: { lockedAt: null, lockedById: null, lockedReason: null },
  })
  await recordAvailabilityLockEvents(
    unlocked.map((date) => ({
      venueId: input.venueId,
      staffId: input.staffId,
      date,
      action: 'UNLOCK' as const,
      actorId: input.actorId ?? null,
      reason: input.reason ?? null,
    })),
    tx as unknown as LockEventClient,
  )
  return unlocked
}

/** Re-pin a series' remaining rows to its first / last live date. A series
 *  with no rows left no longer exists (nothing to update). */
async function repinSeriesRows(tx: Prisma.TransactionClient, staffId: string, seriesId: string) {
  const remaining = await tx.staffAvailability.findMany({
    where: { staffId, seriesId, deletedAt: null },
    select: { date: true },
    orderBy: { date: 'asc' },
  })
  if (remaining.length === 0) return
  const start = formatDateKey(remaining[0].date)
  const end = formatDateKey(remaining[remaining.length - 1].date)
  await tx.staffAvailability.updateMany({
    where: { staffId, seriesId, deletedAt: null },
    data: { seriesStartDate: utcDay(start), seriesEndDate: utcDay(end) },
  })
}

/** Apply a plan's take-over / merge decisions.
 *
 * - a taken-over series keeps the dates this edit did not write; its start and
 *   end are recomputed from every remaining row (so `loadSeriesSummaries`
 *   cannot read a stale end), and a fully consumed series simply has no rows.
 * - a merged series is absorbed: every one of its rows is re-tagged to the
 *   surviving series and carries the survivor's declared range. */
async function applySeriesTakeovers(tx: Prisma.TransactionClient, staffId: string, plan: AvailabilityPlan) {
  for (const seriesId of plan.takeoverSeriesIds ?? []) {
    if (seriesId === plan.seriesId) continue
    await repinSeriesRows(tx, staffId, seriesId)
  }
  if (!plan.mergeSeriesIds || plan.mergeSeriesIds.length === 0 || !plan.seriesId) return
  for (const seriesId of plan.mergeSeriesIds) {
    if (seriesId === plan.seriesId) continue
    await tx.staffAvailability.updateMany({
      where: { staffId, seriesId, deletedAt: null },
      data: {
        seriesId: plan.seriesId,
        seriesStartDate: plan.seriesStartDate ? utcDay(plan.seriesStartDate) : null,
        seriesEndDate: plan.seriesEndDate ? utcDay(plan.seriesEndDate) : null,
      },
    })
  }
}

async function applyRemovals(tx: Prisma.TransactionClient, staffId: string, plan: AvailabilityPlan) {
  if (plan.removeDates.length > 0) {
    await tx.staffAvailability.updateMany({
      where: { staffId, date: { in: plan.removeDates.map(utcDay) } },
      data: { deletedAt: new Date() },
    })
  }
  const seriesForSync = plan.syncSeriesId ?? plan.seriesId
  if (plan.syncSeriesEnd && seriesForSync) {
    const remaining = await tx.staffAvailability.findMany({
      where: { staffId, seriesId: seriesForSync, deletedAt: null },
      select: { date: true, seriesStartDate: true },
      orderBy: { date: 'asc' },
    })
    if (remaining.length > 0) {
      // #264 — an edit or removal must never move a declared series start
      // forward. A shrink / detach can remove the first remaining rows, but the
      // series still starts where it always did, so a later ALL edit can reach
      // the days before it. Keep the earliest of: the plan's declared start,
      // whatever start is already stored on a remaining row, and the first
      // remaining date (this only ever moves the start backwards).
      const candidates: string[] = []
      if (plan.seriesStartDate) candidates.push(plan.seriesStartDate)
      for (const row of remaining) {
        if (row.seriesStartDate) candidates.push(formatDateKey(row.seriesStartDate))
      }
      candidates.push(formatDateKey(remaining[0].date))
      const start = candidates.sort()[0]
      await tx.staffAvailability.updateMany({
        where: { staffId, seriesId: seriesForSync, deletedAt: null },
        data: {
          seriesStartDate: utcDay(start),
          seriesEndDate: utcDay(formatDateKey(remaining[remaining.length - 1].date)),
        },
      })
    }
  }
}

// ── Save / clear (worker + admin share these) ─────────────────────────────

export interface SaveInput {
  staffId: string
  venueId: string
  dateKey: string
  raw: unknown
  repeat: Repeat | null
  scope: AvailabilityScope | null
  seriesId: string | null
  reason: string | null
  /** Admin only: stamp a day-level lock on every written day (approval). */
  lockById?: string | null
  lockReason?: string | null
  /** The caller confirmed taking over the conflicting series / detached days. */
  confirmOverlap?: boolean
  /** Admin: KEEP_BOTH takes over; MERGE also absorbs (worker: KEEP_BOTH only). */
  overlapAction?: SeriesOverlapAction | null
  /** Admin: unlock exactly the listed locked target days, then retry. */
  confirmUnlock?: boolean
  /** Admin: perform only the confirmed unlock (no availability write). The
   *  client then retries the save so any remaining overlap is confirmed. */
  unlockOnly?: boolean
  /** Who is performing an admin write — stamped on lock/unlock audit events. */
  actorId?: string | null
}

async function storeRequest(
  input: { staffId: string; venueId: string; dateKey: string; reason: string | null },
  plan: AvailabilityPlan,
): Promise<string> {
  // Only a worker's own comment may become the request reason. The day note is
  // NOT a fallback — it can be a manager comment and would misattribute words.
  let reason = input.reason?.trim() || null
  if (!reason) {
    const workerComment = await prisma.availabilityComment.findFirst({
      where: {
        staffId: input.staffId,
        date: utcDay(input.dateKey),
        source: 'WORKER_APP',
        deletedAt: null,
      },
      orderBy: [{ createdAt: 'desc' }, { updatedAt: 'desc' }],
      select: { body: true },
    })
    reason = workerComment?.body.trim() || null
  }
  const planDates = requestTargetDates(plan)
  const planDateSet = new Set(planDates)

  const request = await prisma.$transaction(async (tx) => {
    // One live request per day. A newer request retires every PENDING request
    // from the same person whose target dates it intersects: a fully covered
    // older request becomes SUPERSEDED, a partially overlapping one is trimmed
    // to the days the newer request does not cover (so a one-day fix cannot
    // wipe the other nine days of a pending FROM request).
    const older = await tx.availabilityEditRequest.findMany({
      where: { staffId: input.staffId, venueId: input.venueId, status: 'PENDING', deletedAt: null },
      select: { id: true, date: true, payload: true },
    })
    const supersededIds: string[] = []
    const trimmed: { id: string; payload: Prisma.InputJsonValue }[] = []
    for (const row of older) {
      const payload = (row.payload ?? null) as RequestPayloadWithDates | null
      const targets = requestTargetDates(payload)
      // Legacy/empty payloads have no explicit dates — their anchor is the plan.
      const effective = targets.length > 0 ? targets : [formatDateKey(row.date)]
      const covered = effective.filter((d) => planDateSet.has(d))
      if (covered.length === 0) continue
      const trim = trimRequestTargets(payload, covered)
      if (trim.superseded) {
        supersededIds.push(row.id)
      } else if (trim.changed && trim.payload) {
        trimmed.push({ id: row.id, payload: trim.payload as unknown as Prisma.InputJsonValue })
      }
    }
    if (supersededIds.length > 0) {
      await tx.availabilityEditRequest.updateMany({
        where: { id: { in: supersededIds } },
        data: {
          status: 'SUPERSEDED',
          reviewedAt: new Date(),
          reviewNote: 'SUPERSEDED BY A NEWER REQUEST',
        },
      })
    }
    for (const row of trimmed) {
      await tx.availabilityEditRequest.update({ where: { id: row.id }, data: { payload: row.payload } })
    }
    return tx.availabilityEditRequest.create({
      data: {
        staffId: input.staffId,
        venueId: input.venueId,
        scope: plan.scope,
        date: utcDay(input.dateKey),
        seriesId: plan.seriesId,
        action: plan.action,
        payload: plan as unknown as Prisma.InputJsonValue,
        reason,
      },
    })
  })
  return request.id
}

/**
 * Worker save. Validates the payload, plans the change and either writes it or
 * (when approved rows are touched) files an edit request. Admins pass
 * `gate.bypass` and get a direct write with APPROVED status.
 */
export async function saveAvailability(input: SaveInput, gate: AvailabilityGate): Promise<SaveOutcome> {
  const built = buildAvailabilityPayload(input.raw)
  if (!built.ok) return { error: built.error }

  const planned = await planSet(
    {
      staffId: input.staffId,
      dateKey: input.dateKey,
      payload: built.payload,
      repeat: input.repeat,
      scope: input.scope,
      seriesId: input.seriesId,
      confirmOverlap: input.confirmOverlap === true,
      overlapAction: input.overlapAction ?? null,
      confirmUnlock: input.confirmUnlock === true,
    },
    gate,
  )
  if (!planned.ok) return { error: planned.error, locked: planned.locked }

  // An explicit "UNLOCK n DAYS & CONTINUE": clear exactly the locked target
  // days and report them. The client then retries the same plan, so a remaining
  // overlap still gets its own confirmation and the availability itself is
  // never partially written.
  if (input.unlockOnly === true) {
    if (!gate.bypass) return { error: 'NOT ALLOWED' }
    // The documented contract requires the explicit confirmation flag. Without
    // it this is just an unconfirmed save: report the same 409 shape.
    if (input.confirmUnlock !== true) {
      return {
        mode: 'CONFLICT',
        needs: conflictNeeds(planned.conflicts, planned.takeoverDates, planned.locked),
        conflicts: planned.conflicts,
        takeoverDates: planned.takeoverDates,
        locked: planned.locked,
      }
    }
    const unlocked = planned.locked
    // Nothing was locked: this is a no-op, not an unlock. The client may retry
    // the plan (which still asks about any overlap).
    if (unlocked.length === 0) return { mode: 'UNCHANGED', skipped: planned.skipped }
    const result = await unlockAvailabilityDays({
      staffId: input.staffId,
      venueId: input.venueId,
      dates: unlocked,
      actorId: input.actorId ?? input.lockById ?? null,
    })
    // A race may have unlocked the days already: that is not an UNLOCKED
    // result, and the client should just retry/inspect the plan.
    if (result.count === 0) return { mode: 'UNCHANGED', skipped: planned.skipped }
    return { mode: 'UNLOCKED', unlocked: result.unlocked }
  }

  let currentRows: PlanDateRow[] = []
  if (!gate.bypass) {
    const planDates = [...planned.plan.writeDates, ...planned.plan.removeDates]
    if (planDates.length > 0) {
      // Server-authoritative "no change, no request": compare the plan against
      // what is stored BEFORE filing a request or rewriting the row. Admins
      // bypass this — an identical admin re-save still confirms a declaration.
      currentRows = await loadPlanRows(input.staffId, planDates)
      // A takeover is a structural change even when every day already has the
      // same availability: the shared / detached days move to the edited
      // series, so the no-op shortcut must not skip it.
      const takesOverDates = planned.conflicts.length > 0 || planned.takeoverDates.length > 0
      if (!takesOverDates && planIsNoChange(planned.plan, currentRows)) {
        return { mode: 'UNCHANGED', skipped: planned.skipped }
      }
    }
  }

  // A series edit that would take dates from another series, absorb a detached
  // day or change a manager-locked day needs an explicit confirmation first.
  // Nothing has been written yet, so a 409 leaves every row untouched.
  const overlapConfirmed = input.confirmOverlap === true
  const unlockedConfirmed = gate.bypass
    ? input.confirmUnlock === true
    : input.confirmOverlap === true
  const takesOver = planned.conflicts.length > 0 || planned.takeoverDates.length > 0
  const needsConfirm = (takesOver && !overlapConfirmed)
    || (planned.locked.length > 0 && !unlockedConfirmed)
  if (needsConfirm) {
    return {
      mode: 'CONFLICT',
      needs: conflictNeeds(planned.conflicts, planned.takeoverDates, planned.locked),
      conflicts: planned.conflicts,
      takeoverDates: planned.takeoverDates,
      locked: planned.locked,
    }
  }

  if (!gate.bypass) {
    const planDates = [...planned.plan.writeDates, ...planned.plan.removeDates]
    if (planDates.length > 0) {
      if (planPastCutoff(planned.plan, gate)) {
        const requestId = await storeRequest(input, planned.plan)
        return { mode: 'REQUEST', requestId, skipped: planned.skipped }
      }
      if (currentRows.some(isProtectedRow)) {
        const requestId = await storeRequest(input, planned.plan)
        return { mode: 'REQUEST', requestId, skipped: planned.skipped }
      }
      // #266 — live leave must not be silently removed by making the day fully
      // available again. Deliberately narrower than `isProtectedRow`: changing
      // your own PENDING leave window still saves directly, only "remove all
      // leave" asks a manager. A series plan touching any time-off date becomes
      // one request (conservative: no silent loss).
      if (freeTimeCoversDay(built.payload) && currentRows.some(isLiveTimeOffRow)) {
        const requestId = await storeRequest(input, planned.plan)
        return { mode: 'REQUEST', requestId, skipped: planned.skipped }
      }
    }
  }

  // A single-day admin override may stamp a day-level lock. A series write —
  // even one that currently has a single remaining occurrence — must never
  // lock. Series/future days are protected by the cut-off gate and the
  // approved-UNAVAILABLE edit-request path, and individual locks are manual,
  // single-day, detached rows. Mirrors `applyEditRequest`.
  const lock = gate.bypass && input.lockById && planned.plan.scope === 'THIS' && planned.plan.writeDates.length === 1
    ? { byId: input.lockById, reason: input.lockReason ?? null }
    : undefined
  const status: AvailabilityStatus = gate.bypass ? 'APPROVED' : initialStatus(built.payload)
  // Only a direct PENDING write captures what it replaces — a request path
  // returns above without touching the row.
  const previousStates = status === 'PENDING'
    ? capturePreviousStates(planned.plan.writeDates, currentRows)
    : null
  await executeSet(
    input.staffId,
    input.venueId,
    planned.plan,
    status,
    lock,
    { previousStates, actorId: input.actorId ?? input.lockById ?? null },
  )
  return { mode: 'SAVED', plan: planned.plan, skipped: planned.skipped }
}

/** A clear can only save, file a request, or report no change — never a
 *  conflict/unlock (there is no overlap or unlock path on a removal). */
export type ClearOutcome =
  | { mode: 'SAVED'; plan: AvailabilityPlan; skipped: string[] }
  | { mode: 'REQUEST'; requestId: string; skipped: string[] }
  | { mode: 'UNCHANGED'; skipped: string[] }
  | { error: string; locked?: string[] }

/** Worker clear. Approved rows are protected the same way. */
export async function clearAvailability(
  input: { staffId: string; venueId: string; dateKey: string; scope: AvailabilityScope | null; seriesId: string | null; reason: string | null },
  gate: AvailabilityGate,
): Promise<ClearOutcome> {
  const planned = await planClear(
    { staffId: input.staffId, dateKey: input.dateKey, scope: input.scope, seriesId: input.seriesId },
    gate,
  )
  if (!planned.ok) return { error: planned.error, locked: planned.locked }

  if (!gate.bypass && planned.plan.removeDates.length > 0) {
    // Clearing days that are already empty changes nothing.
    const currentRows = await loadPlanRows(input.staffId, planned.plan.removeDates)
    if (planIsNoChange(planned.plan, currentRows)) {
      return { mode: 'UNCHANGED', skipped: planned.skipped }
    }
    if (planPastCutoff(planned.plan, gate)) {
      const requestId = await storeRequest(input, planned.plan)
      return { mode: 'REQUEST', requestId, skipped: planned.skipped }
    }
    if (currentRows.some(isProtectedRow)) {
      const requestId = await storeRequest(input, planned.plan)
      return { mode: 'REQUEST', requestId, skipped: planned.skipped }
    }
  }

  await executeClear(input.staffId, planned.plan)
  return { mode: 'SAVED', plan: planned.plan, skipped: planned.skipped }
}

/**
 * Unlock day-level locks and record one UNLOCK event per truly-locked row.
 *
 * Scope is always one staff member + one venue. Callers pass either row `ids`
 * (the locked-days pop-up, UNLOCK & APPLY) or date keys (delete-series). Rows
 * that are already unlocked, soft-deleted or belong to another venue are left
 * alone — never an error, just skipped. One transaction, so a bulk unlock of a
 * 104-day series is a single round trip and its history cannot be half-written.
 */
export async function unlockAvailabilityDays(input: {
  staffId: string
  venueId: string
  /** Row ids to unlock (takes precedence when both are supplied). */
  ids?: string[]
  /** Date keys (YYYY-MM-DD) to unlock when no ids are supplied. */
  dates?: string[]
  actorId?: string | null
  reason?: string | null
}): Promise<{ unlocked: string[]; count: number }> {
  const ids = [...new Set((input.ids ?? []).filter(Boolean))]
  const dates = [...new Set((input.dates ?? []).filter(Boolean))]
  if (ids.length === 0 && dates.length === 0) return { unlocked: [], count: 0 }
  const scope = ids.length > 0
    ? { id: { in: ids } }
    : { date: { in: dates.map(utcDay) } }

  return prisma.$transaction(async (tx) => {
    const rows = await tx.staffAvailability.findMany({
      where: {
        staffId: input.staffId,
        venueId: input.venueId,
        ...scope,
        deletedAt: null,
        lockedAt: { not: null },
      },
      select: { id: true, date: true },
      orderBy: { date: 'asc' },
    })
    const unlocked = rows.map((row) => formatDateKey(row.date)).sort()
    if (rows.length === 0) return { unlocked: [], count: 0 }
    await tx.staffAvailability.updateMany({
      where: { id: { in: rows.map((row) => row.id) }, lockedAt: { not: null } },
      data: { lockedAt: null, lockedById: null, lockedReason: null },
    })
    await recordAvailabilityLockEvents(
      unlocked.map((date) => ({
        venueId: input.venueId,
        staffId: input.staffId,
        date,
        action: 'UNLOCK' as const,
        actorId: input.actorId ?? null,
        reason: input.reason ?? null,
      })),
      tx as unknown as LockEventClient,
    )
    return { unlocked, count: unlocked.length }
  })
}

export type SeriesRemovalOutcome =
  | { mode: 'REQUEST'; requestId: string; skipped: string[] }
  | { error: string; locked?: string[]; status: number }

/**
 * Worker request to remove a weekly series from the clicked day onwards.
 *
 * This NEVER deletes anything: it files an `AvailabilityEditRequest` with a
 * CLEAR/FROM plan for the future occurrences only. Manager-locked days are
 * filtered out and reported as `skipped`, and past/today-plus-lockDays dates
 * are already excluded by `planClear`'s worker gate. A duplicate pending
 * removal for the same series is rejected with a 409.
 */
export async function requestSeriesRemoval(
  input: {
    staffId: string
    venueId: string
    dateKey: string
    seriesId: string
    reason: string | null
  },
  gate: AvailabilityGate,
): Promise<SeriesRemovalOutcome> {
  if (input.dateKey < gate.todayKey) {
    return { error: 'THAT DAY IS IN THE PAST', status: 400 }
  }

  const existing = await prisma.availabilityEditRequest.findFirst({
    where: {
      staffId: input.staffId,
      venueId: input.venueId,
      seriesId: input.seriesId,
      action: 'CLEAR',
      status: 'PENDING',
      deletedAt: null,
    },
    select: { id: true },
  })
  if (existing) return { error: 'SERIES REMOVAL ALREADY REQUESTED', status: 409 }

  const planned = await planClear(
    { staffId: input.staffId, dateKey: input.dateKey, scope: 'FROM', seriesId: input.seriesId },
    gate,
  )
  if (!planned.ok) {
    return { error: planned.error, locked: planned.locked, status: planned.locked ? 409 : 400 }
  }

  const locked = await lockedDatesAmong(input.staffId, planned.plan.removeDates)
  const lockedSet = new Set(locked)
  const removeDates = planned.plan.removeDates.filter((d) => !lockedSet.has(d))
  if (removeDates.length === 0) {
    return { error: 'NO REMOVABLE DAYS IN RANGE', locked: locked.length > 0 ? locked : undefined, status: 400 }
  }

  const plan: AvailabilityPlan = { ...planned.plan, removeDates, writeDates: [] }
  const requestId = await storeRequest(input, plan)
  return {
    mode: 'REQUEST',
    requestId,
    skipped: [...new Set([...planned.skipped, ...locked])].sort(),
  }
}

// ── Edit requests (admin) ─────────────────────────────────────────────────

/** Admin cancel: soft-delete PENDING declarations by id, or every still-pending
 *  occurrence of a series. Approved rows are never touched — the grid editor's
 *  clear handles those. The cancelling manager is stamped on the existing review
 *  columns so the history popup can say who cancelled a declaration. */
export async function cancelPendingAvailability(input: {
  venueId: string
  ids?: string[]
  staffId?: string | null
  seriesId?: string | null
  /** The manager cancelling — omitted by callers that are not a review. */
  actorId?: string | null
}): Promise<number> {
  const ids = (input.ids ?? []).filter((x): x is string => typeof x === 'string' && !!x)
  const where = ids.length > 0
    ? { id: { in: ids } }
    : input.seriesId && input.staffId
      ? { seriesId: input.seriesId, staffId: input.staffId }
      : null
  if (!where) return 0
  const result = await prisma.staffAvailability.updateMany({
    where: { ...where, venueId: input.venueId, deletedAt: null, status: 'PENDING', lockedAt: null },
    data: {
      deletedAt: new Date(),
      // Status/actor stamp only — no invented note on top of the manager's action.
      ...(input.actorId ? { reviewedById: input.actorId, reviewedAt: new Date() } : {}),
    },
  })
  return result.count
}

export interface EditRequestRow {
  id: string
  staffId: string
  venueId: string
  scope: string
  date: Date
  seriesId: string | null
  action: string
  payload: unknown
  reason: string | null
  status: string
  reviewNote: string | null
  createdAt: Date
  reviewedById?: string | null
  reviewedAt?: Date | null
  deletedAt?: Date | null
}

export function mapEditRequest(row: EditRequestRow) {
  const payload = row.payload as AvailabilityPlan | null
  return {
    id: row.id,
    staffId: row.staffId,
    date: formatDateKey(row.date),
    scope: row.scope as AvailabilityScope,
    seriesId: row.seriesId,
    action: row.action as 'SET' | 'CLEAR',
    payload,
    /** Every day this request actually targets — the web badge lights these,
     *  not only the anchor date. */
    targetDates: requestTargetDates(payload),
    reason: row.reason,
    status: row.status,
    reviewNote: row.reviewNote,
    reviewedById: row.reviewedById ?? null,
    reviewedAt: row.reviewedAt ? row.reviewedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  }
}

export interface ApplyEditResult {
  applied: boolean
  reason?: 'RESOLVED' | 'LOCKED' | 'PAST'
  /** Dates left alone because they are now in the past or manager-locked. */
  skipped: string[]
  /** Number of dates actually written/removed. */
  wrote: number
}

/**
 * Apply a stored edit request exactly as planned (admin authority), with an
 * apply-time guard: a request filed today and applied next week must not
 * delete days that are now past, and manager-locked days stay protected even
 * if they were editable when the request was filed.
 *
 * If every target is now past or locked nothing is written, the request is
 * left PENDING and the caller reports the block — never a silent no-op that
 * retires the request as if it had landed.
 */
export async function applyEditRequest(
  id: string,
  actorId: string,
  reviewNote?: string | null,
  options?: { todayKey?: string },
): Promise<ApplyEditResult> {
  const request = await prisma.availabilityEditRequest.findUnique({ where: { id } })
  if (!request || request.deletedAt || request.status !== 'PENDING') {
    return { applied: false, reason: 'RESOLVED', skipped: [], wrote: 0 }
  }

  const storedPlan = request.payload as unknown as AvailabilityPlan | null
  if (!storedPlan) return { applied: false, reason: 'RESOLVED', skipped: [], wrote: 0 }

  let todayKey = options?.todayKey
  if (!todayKey) {
    const venue = await prisma.venue.findUnique({
      where: { id: request.venueId },
      select: { timezone: true },
    })
    todayKey = formatDateKey(getTodayDate(venue?.timezone ?? undefined))
  }

  const writeDates = storedPlan.writeDates ?? []
  const removeDates = storedPlan.removeDates ?? []
  // A stored plan that targets nothing is already resolved — there is nothing
  // to apply and it is not a "past" failure, so don't report misleadingly.
  if (writeDates.length === 0 && removeDates.length === 0) {
    return { applied: false, reason: 'RESOLVED', skipped: [], wrote: 0 }
  }
  const locked = await lockedDatesAmong(request.staffId, [...writeDates, ...removeDates])
  const lockedSet = new Set(locked)
  const past = [...writeDates, ...removeDates].filter((d) => d < todayKey)
  const skipped = [...new Set([...past, ...locked])].sort()

  const plan: AvailabilityPlan = {
    ...storedPlan,
    seriesStartDate: storedPlan.seriesStartDate ?? null,
    takeoverSeriesIds: storedPlan.takeoverSeriesIds ?? [],
    mergeSeriesIds: storedPlan.mergeSeriesIds ?? [],
    // An applied request never unlocks anything: locked days are skipped above.
    unlockDates: [],
    writeDates: writeDates.filter((d) => d >= todayKey && !lockedSet.has(d)),
    removeDates: removeDates.filter((d) => d >= todayKey && !lockedSet.has(d)),
  }

  // Nothing executable: do not run the plan (this also stops a CLEAR from
  // re-pinning the series end) and do not change the request status.
  const wrote = plan.writeDates.length + plan.removeDates.length
  if (wrote === 0) {
    return { applied: false, reason: locked.length ? 'LOCKED' : 'PAST', skipped, wrote: 0 }
  }

  if (request.action === 'SET') {
    // Only a single-day THIS request locks. A series SET must not lock its
    // written days — those are protected by the cut-off gate instead.
    const lock = request.scope === 'THIS' && plan.writeDates.length === 1
      ? { byId: actorId }
      : undefined
    await executeSet(request.staffId, request.venueId, plan, 'APPROVED', lock)
  } else {
    await executeClear(request.staffId, plan)
  }

  await prisma.availabilityEditRequest.update({
    where: { id },
    data: {
      status: 'APPLIED',
      reviewedById: actorId,
      reviewedAt: new Date(),
      reviewNote: reviewNote?.trim() || null,
    },
  })
  return { applied: true, skipped, wrote }
}

/**
 * Supersede the staff member's PENDING edit requests whose entire target date
 * set now sits inside `dates` (a declaration that has just been confirmed).
 * A partially-overlapping request stays PENDING so a manager must resolve it
 * explicitly. Returns the number of requests retired.
 */
export async function supersedeRequestsCoveredBy(input: {
  staffId: string
  venueId: string
  dates: string[]
  actorId: string
}): Promise<number> {
  const covered = new Set(input.dates)
  if (covered.size === 0) return 0
  const pending = await prisma.availabilityEditRequest.findMany({
    where: { staffId: input.staffId, venueId: input.venueId, status: 'PENDING', deletedAt: null },
    select: { id: true, payload: true },
  })
  const ids = pending
    .filter((r) => {
      const targets = requestTargetDates(r.payload as { writeDates?: string[]; removeDates?: string[] } | null)
      return targets.length > 0 && targets.every((d) => covered.has(d))
    })
    .map((r) => r.id)
  if (ids.length === 0) return 0
  const result = await prisma.availabilityEditRequest.updateMany({
    where: { id: { in: ids } },
    data: {
      status: 'SUPERSEDED',
      reviewedById: input.actorId,
      reviewedAt: new Date(),
      reviewNote: 'CONFIRMED DECLARATION COVERS THIS REQUEST',
    },
  })
  return result.count
}

/** Worker withdraws (cancels) their own pending edit request. The approved
 *  availability rows stay exactly as they are — the request just stops
 *  waiting. Only the owning staff member can withdraw, and only while PENDING.
 *  The existing review stamp records the actor so the history popup shows who
 *  withdrew it (the row is soft-deleted and reads as WITHDRAWN). */
export async function withdrawEditRequest(id: string, staffId: string): Promise<boolean> {
  const request = await prisma.availabilityEditRequest.findUnique({ where: { id } })
  if (!request || request.deletedAt || request.status !== 'PENDING' || request.staffId !== staffId) return false
  await prisma.availabilityEditRequest.update({
    where: { id },
    data: {
      status: 'DISCARDED',
      reviewedById: staffId,
      reviewedAt: new Date(),
      deletedAt: new Date(),
    },
  })
  return true
}

/** Mark a request APPLIED without executing its stored plan — used after a
 *  manager saved their own override for the same day, so the superseded
 *  request leaves the queue without writing twice. */
export async function markEditRequestApplied(id: string, actorId: string, reviewNote?: string | null): Promise<boolean> {
  const request = await prisma.availabilityEditRequest.findUnique({ where: { id } })
  if (!request || request.deletedAt || request.status !== 'PENDING') return false
  await prisma.availabilityEditRequest.update({
    where: { id },
    data: {
      status: 'APPLIED',
      reviewedById: actorId,
      reviewedAt: new Date(),
      reviewNote: reviewNote?.trim() || null,
    },
  })
  return true
}

/** Discard a stored edit request — the approved rows stay as they are. */
export async function discardEditRequest(id: string, actorId: string, reviewNote?: string | null): Promise<boolean> {
  const request = await prisma.availabilityEditRequest.findUnique({ where: { id } })
  if (!request || request.deletedAt || request.status !== 'PENDING') return false
  await prisma.availabilityEditRequest.update({
    where: { id },
    data: {
      status: 'DISCARDED',
      reviewedById: actorId,
      reviewedAt: new Date(),
      reviewNote: reviewNote?.trim() || null,
    },
  })
  return true
}

// ── Reads ─────────────────────────────────────────────────────────────────

/** Series summaries (start / end / count) for a set of series ids. The stored
 *  `seriesStartDate` is authoritative — a takeover can remove the first rows,
 *  and an ALL edit must still expand from the declared start. */
export async function loadSeriesSummaries(staffIds: string[], seriesIds: string[]) {
  const ids = [...new Set(seriesIds.filter(Boolean))]
  if (ids.length === 0) return [] as { id: string; staffId: string; startDate: string; endDate: string | null; count: number }[]
  const rows = await prisma.staffAvailability.findMany({
    where: { staffId: { in: staffIds }, seriesId: { in: ids }, deletedAt: null },
    select: { staffId: true, seriesId: true, date: true, seriesStartDate: true, seriesEndDate: true },
    orderBy: { date: 'asc' },
  })
  const bySeries = new Map<string, { staffId: string; dates: string[]; start: string | null; end: Date | null }>()
  for (const r of rows) {
    if (!r.seriesId) continue
    const bucket = bySeries.get(r.seriesId) ?? { staffId: r.staffId, dates: [], start: null, end: null }
    bucket.dates.push(formatDateKey(r.date))
    if (r.seriesStartDate) {
      const key = formatDateKey(r.seriesStartDate)
      if (!bucket.start || key < bucket.start) bucket.start = key
    }
    if (r.seriesEndDate) bucket.end = r.seriesEndDate
    bySeries.set(r.seriesId, bucket)
  }
  return [...bySeries.entries()].map(([id, b]) => ({
    id,
    staffId: b.staffId,
    startDate: b.start ?? b.dates[0],
    endDate: b.end ? formatDateKey(b.end) : null,
    count: b.dates.length,
  }))
}

/**
 * Pending edit requests for a staff member whose target dates intersect
 * `[startKey, endKey]`.
 *
 * The anchor (`date`) is the request's first target day, so a request anchored
 * before the visible range can still cover days inside it (a FROM/REPEAT
 * request opened in a previous week/month). Filtering on the anchor alone hid
 * those requests from the worker calendar, so the query only bounds the anchor
 * to `<= end` and then keeps requests with any target inside the range.
 */
export async function loadPendingRequests(staffId: string, startKey: string, endKey: string) {
  const rows = await prisma.availabilityEditRequest.findMany({
    where: {
      staffId,
      status: 'PENDING',
      deletedAt: null,
      date: { lte: new Date(`${endKey}T23:59:59Z`) },
    },
    orderBy: { date: 'asc' },
  })
  return rows
    .map(mapEditRequest)
    .filter((req) => {
      // A legacy request without explicit dates is judged by its anchor.
      const targets = req.targetDates.length > 0 ? req.targetDates : [req.date]
      return targets.some((d) => d >= startKey && d <= endKey)
    })
}
