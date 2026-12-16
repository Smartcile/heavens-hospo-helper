// Pure weekly-series helpers for staff availability.
//
// A series is materialised: every occurrence is one StaffAvailability row
// sharing a `seriesId`. The rows a series currently owns can drift from the
// range it was declared over (an overlapping series can take dates over), so
// these helpers work from the *declared* range (`seriesStartDate` /
// `seriesEndDate`) and the cadence algorithm, not from whichever rows happen
// to still be tagged.
//
// Prisma-free: the worker phone, the admin grid and the API routes share the
// exact same overlap detection, so a conflict can never be confirmed on one
// surface and silently skipped on another.

import { shiftDay } from '@/lib/date-nav'
import { AVAILABILITY_WEEKDAYS, SERIES_HORIZON_WEEKS } from '@/lib/availability'

export interface SeriesRowLike {
  id?: string
  staffId?: string
  date: string
  seriesId: string | null
  seriesStartDate?: string | null
  seriesEndDate?: string | null
  deletedAt?: Date | string | null
}

export interface SeriesRange {
  seriesId: string
  startDate: string
  endDate: string | null
  weekday: number
  dates: string[]
}

export interface SeriesConflict {
  seriesId: string
  /** The dates this edit would take from the other series. */
  dates: string[]
  /** The other series' declared range (so the confirmation names it). */
  startDate: string
  endDate: string | null
  count: number
}

export interface SeriesRangeLike {
  startDate: string
  endDate: string | null
}

const DAY_MS = 86_400_000

function isDeleted(row: SeriesRowLike): boolean {
  return !!row.deletedAt
}

/** Weekday index 0 (Sunday) – 6 (Saturday) for a `YYYY-MM-DD` key. */
export function weekdayOf(dateKey: string): number {
  return new Date(`${dateKey}T00:00:00Z`).getUTCDay()
}

/** Every 7-day date from `startKey` up to and including `endKey`.
 *  A null end materialises the existing 104-week horizon (2 years), matching
 *  how a "no end date" series is stored — never infinity. */
export function weeklyDatesBetween(
  startKey: string,
  endKey: string | null,
  horizonWeeks = SERIES_HORIZON_WEEKS,
): string[] {
  if (!startKey) return []
  const end = endKey ?? shiftDay(startKey, (Math.max(1, horizonWeeks) - 1) * 7)
  if (end < startKey) return []
  const out: string[] = []
  for (let i = 0; ; i += 1) {
    const date = shiftDay(startKey, i * 7)
    if (date > end) break
    out.push(date)
    if (out.length > 1000) break // defensive: a corrupt horizon can never loop
  }
  return out
}

/**
 * Summarise the range a series was declared over. The stored `seriesStartDate`
 * wins (it survives a takeover that removes the first rows); otherwise the
 * earliest remaining row is used, matching pre-#264 data.
 */
export function seriesRangeFromRows(seriesId: string, rows: SeriesRowLike[]): SeriesRange | null {
  const owned = rows.filter((r) => r.seriesId === seriesId && !isDeleted(r))
  if (owned.length === 0) return null
  const dates = [...new Set(owned.map((r) => r.date))].sort()
  const storedStart = owned.map((r) => r.seriesStartDate ?? null).filter((d): d is string => !!d).sort()[0]
  const storedEnd = owned.map((r) => r.seriesEndDate ?? null).filter((d): d is string => !!d).sort().pop()
  return {
    seriesId,
    startDate: storedStart ?? dates[0],
    endDate: storedEnd ?? null,
    weekday: weekdayOf(storedStart ?? dates[0]),
    dates,
  }
}

/**
 * The other series a set of target dates would take dates from.
 *
 * `rows` must include every row of the candidate series (so each conflict's
 * declared range is correct) plus the target-date rows. Only a shared date
 * counts — the same weekday with a non-overlapping range is not a conflict.
 */
export function findSeriesOverlaps(input: {
  targetDates: string[]
  /** The series being edited (its own dates are never a conflict). */
  currentSeriesId: string | null
  rows: SeriesRowLike[]
}): SeriesConflict[] {
  const targets = new Set(input.targetDates.filter(Boolean))
  if (targets.size === 0) return []
  const seriesIds = new Set(
    input.rows
      .filter((r) => !isDeleted(r) && r.seriesId && r.seriesId !== input.currentSeriesId)
      .map((r) => r.seriesId as string),
  )
  const conflicts: SeriesConflict[] = []
  for (const seriesId of seriesIds) {
    const range = seriesRangeFromRows(seriesId, input.rows)
    if (!range) continue
    const shared = range.dates.filter((d) => targets.has(d)).sort()
    if (shared.length === 0) continue
    conflicts.push({
      seriesId,
      dates: shared,
      startDate: range.startDate,
      endDate: range.endDate,
      count: shared.length,
    })
  }
  return conflicts.sort((a, b) => a.startDate.localeCompare(b.startDate))
}

/** Standalone (detached / one-off) days inside the target dates. They are
 *  taken over by an expanded series edit after confirmation (owner decision
 *  for #264), so the confirmation must name them. */
export function standaloneDatesInRange(targetDates: string[], rows: SeriesRowLike[]): string[] {
  const targets = new Set(targetDates.filter(Boolean))
  return [...new Set(
    rows
      .filter((r) => !isDeleted(r) && r.seriesId === null && targets.has(r.date))
      .map((r) => r.date),
  )].sort()
}

/** The union of two series ranges. A no-end range wins (stays open). */
export function mergeSeriesRange(a: SeriesRangeLike, b: SeriesRangeLike): { startDate: string; endDate: string | null } {
  const startDate = a.startDate <= b.startDate ? a.startDate : b.startDate
  const endDate = a.endDate === null || b.endDate === null
    ? null
    : (a.endDate >= b.endDate ? a.endDate : b.endDate)
  return { startDate, endDate }
}

/** "12 THURSDAYS, 02-01-2026 → 19-03-2026" — the overlap confirmation copy. */
export function describeSeriesConflict(conflict: SeriesConflict): string {
  const weekday = AVAILABILITY_WEEKDAYS[weekdayOf(conflict.startDate)] ?? ''
  const label = `${conflict.count} ${weekday}${conflict.count === 1 ? '' : 'S'}`
  const from = formatDMY(conflict.startDate)
  if (!conflict.endDate) return `${label}, FROM ${from}, NO END DATE`
  const to = formatDMY(conflict.endDate)
  if (conflict.endDate === conflict.startDate) return `${label}, ${from}`
  return `${label}, ${from} → ${to}`
}

function formatDMY(key: string): string {
  const [y, m, d] = key.split('-')
  if (!y || !m || !d) return key
  return `${d}-${m}-${y}`
}

/**
 * How many cadence days an edit will write, from the scope's start to its
 * declared end (null = the 104-week horizon). The editor compares this with
 * the days the series currently owns, so a FROM edit cannot look like it will
 * change "2 of 40" days when it will actually rewrite the whole range.
 */
export function expectedSeriesDayCount(input: {
  scope: 'FROM' | 'ALL'
  anchor: string
  seriesStartDate: string | null
  seriesEndDate: string | null
}): number {
  const start = input.scope === 'ALL' ? (input.seriesStartDate ?? input.anchor) : input.anchor
  if (!input.seriesEndDate) return SERIES_HORIZON_WEEKS
  const days = Math.floor((Date.parse(`${input.seriesEndDate}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / DAY_MS)
  if (!Number.isFinite(days) || days < 0) return 0
  return Math.floor(days / 7) + 1
}
