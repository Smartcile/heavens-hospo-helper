// Pure helpers for the availability locked-days pop-up (#264 PR 2).
//
// Locking is day-level only. A "series" in this file is context shown next to a
// locked day — never a series-wide lock. The helpers are Prisma-free and
// client-safe: the GET route and the modal share the same filter/group/summary
// rules, so the list and the history tab can never describe a row differently.

import { formatDateDMY, localDayKey } from '@/lib/date-nav'
import type { AvailabilityStatus, AvailabilityType, AvailabilityWindow } from '@/lib/availability'

/** The GET caps: a 104-week series must never flood the payload. */
export const LOCKED_ROWS_CAP = 500
export const LOCK_EVENTS_CAP = 1000
/** The bulk unlock route refuses a selection larger than this. */
export const UNLOCK_IDS_CAP = 200

export const LOCKED_STATUSES = ['ALL', 'PENDING', 'APPROVED', 'DECLINED'] as const
export type LockedStatusFilter = (typeof LOCKED_STATUSES)[number]

/** Show every row, only series occurrences, or only standalone days. */
export const LOCK_SERIES_MODES = ['ALL', 'SERIES', 'STANDALONE'] as const
export type LockSeriesMode = (typeof LOCK_SERIES_MODES)[number]

export interface LockedAvailabilityRow {
  id: string
  staffId: string
  staffName?: string | null
  date: string
  status: AvailabilityStatus
  type: AvailabilityType
  isAllDay: boolean
  windows: AvailabilityWindow[]
  timeOff?: boolean
  notes?: string | null
  lockedAt: string | null
  lockedById?: string | null
  lockedByName?: string | null
  lockedReason?: string | null
  /** Present when the day is an occurrence of a weekly series. */
  seriesId?: string | null
  seriesStartDate?: string | null
  seriesEndDate?: string | null
}

export interface AvailabilityLockEventRow {
  id: string
  staffId: string
  staffName?: string | null
  date: string
  action: 'LOCK' | 'UNLOCK'
  actorId?: string | null
  actorName?: string | null
  reason?: string | null
  createdAt: string
}

export interface LockedRowFilters {
  status?: LockedStatusFilter | string | null
  staffId?: string | null
  from?: string | null
  to?: string | null
  series?: LockSeriesMode | string | null
}

export interface LockedSeriesGroup {
  staffId: string
  staffName: string
  seriesId: string
  /** The series' declared range (falls back to the locked rows' range). */
  startDate: string
  endDate: string | null
  dates: string[]
  rows: LockedAvailabilityRow[]
  count: number
}

export interface LockedPersonGroup {
  staffId: string
  staffName: string
  rows: LockedAvailabilityRow[]
  series: LockedSeriesGroup[]
  standalone: LockedAvailabilityRow[]
}

export interface LockHistorySummary {
  staffId: string
  date: string
  lockCount: number
  unlockCount: number
  lastLockedAt: string | null
  lastLockedByName: string | null
  lastUnlockedAt: string | null
  lastUnlockedByName: string | null
}

export interface LockedCounts {
  total: number
  pending: number
  approved: number
  declined: number
  people: number
  series: number
  standalone: number
}

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/

export function isLockedStatusFilter(value: string | null | undefined): value is LockedStatusFilter {
  return !!value && (LOCKED_STATUSES as readonly string[]).includes(value.toUpperCase())
}

export function isLockSeriesMode(value: string | null | undefined): value is LockSeriesMode {
  return !!value && (LOCK_SERIES_MODES as readonly string[]).includes(value.toUpperCase())
}

export function normaliseLockedStatus(value: string | null | undefined): LockedStatusFilter {
  const upper = (value ?? '').toUpperCase()
  return isLockedStatusFilter(upper) ? upper : 'ALL'
}

export function normaliseLockSeriesMode(value: string | null | undefined): LockSeriesMode {
  const upper = (value ?? '').toUpperCase()
  return isLockSeriesMode(upper) ? upper : 'ALL'
}

function isDayKey(value: string | null | undefined): value is string {
  return !!value && DAY_KEY.test(value)
}

function staffNameOf(row: LockedAvailabilityRow): string {
  return row.staffName?.trim() || 'STAFF'
}

/** Filter (status / person / date window / series-vs-standalone) and sort. */
export function filterLockedRows(
  rows: LockedAvailabilityRow[],
  filters: LockedRowFilters = {},
): LockedAvailabilityRow[] {
  const status = normaliseLockedStatus(filters.status)
  const series = normaliseLockSeriesMode(filters.series)
  const from = isDayKey(filters.from) ? filters.from : null
  const to = isDayKey(filters.to) ? filters.to : null
  const staffId = filters.staffId?.trim() || null
  return rows
    .filter((row) => !!row.lockedAt)
    .filter((row) => status === 'ALL' || row.status === status)
    .filter((row) => !staffId || row.staffId === staffId)
    .filter((row) => !from || row.date >= from)
    .filter((row) => !to || row.date <= to)
    .filter((row) => series === 'ALL' || (series === 'SERIES' ? !!row.seriesId : !row.seriesId))
    .sort((a, b) => a.date.localeCompare(b.date) || staffNameOf(a).localeCompare(staffNameOf(b)) || a.id.localeCompare(b.id))
}

/**
 * Group locked days by person, then by their series (context only) with the
 * standalone days kept separately. Series groups collapse every locked
 * occurrence; the pop-up labels them "N OF M DAYS LOCKED" from the same data.
 */
export function groupLockedByPerson(rows: LockedAvailabilityRow[]): LockedPersonGroup[] {
  const people = new Map<string, LockedPersonGroup>()
  for (const row of rows) {
    const person = people.get(row.staffId) ?? {
      staffId: row.staffId,
      staffName: staffNameOf(row),
      rows: [],
      series: [],
      standalone: [],
    }
    person.rows.push(row)
    if (!row.seriesId) person.standalone.push(row)
    people.set(row.staffId, person)
  }

  for (const person of people.values()) {
    person.rows.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
    person.standalone.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
    const bySeries = new Map<string, LockedAvailabilityRow[]>()
    for (const row of person.rows) {
      if (!row.seriesId) continue
      bySeries.set(row.seriesId, [...(bySeries.get(row.seriesId) ?? []), row])
    }
    person.series = [...bySeries.entries()]
      .map(([seriesId, seriesRows]) => {
        const sorted = [...seriesRows].sort((a, b) => a.date.localeCompare(b.date))
        const dates = sorted.map((r) => r.date)
        const declaredStart = sorted.map((r) => r.seriesStartDate).filter(isDayKey).sort()[0]
        const declaredEnds = sorted.map((r) => r.seriesEndDate).filter(isDayKey).sort()
        return {
          staffId: person.staffId,
          staffName: person.staffName,
          seriesId,
          startDate: declaredStart ?? dates[0],
          endDate: declaredEnds.length > 0 ? declaredEnds[declaredEnds.length - 1] : dates[dates.length - 1] ?? null,
          dates,
          rows: sorted,
          count: sorted.length,
        }
      })
      .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.seriesId.localeCompare(b.seriesId))
  }

  return [...people.values()].sort((a, b) => a.staffName.localeCompare(b.staffName) || a.staffId.localeCompare(b.staffId))
}

/** The series groups across every person, and every standalone day. */
export function groupLockedRows(rows: LockedAvailabilityRow[]): {
  series: LockedSeriesGroup[]
  standalone: LockedAvailabilityRow[]
} {
  const people = groupLockedByPerson(rows)
  return {
    series: people.flatMap((p) => p.series).sort((a, b) => a.startDate.localeCompare(b.startDate)),
    standalone: people.flatMap((p) => p.standalone).sort((a, b) => a.date.localeCompare(b.date)),
  }
}

export function lockEventKey(staffId: string, date: string): string {
  return `${staffId}:${date}`
}

/**
 * A day-first label for an instant in the DEVICE/venue-local day, matching the
 * modal's `when()`. Never slice the raw ISO string: a 09:00 lock in UTC+13 is
 * still the same calendar day even though its UTC date is the day before.
 */
function localStampLabel(iso: string | null | undefined): string | null {
  if (!iso) return null
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  return formatDateDMY(localDayKey(d))
}

/** "LOCKED 3× · LAST UNLOCKED 04-12-2026 BY SAM" — empty with no events. */
export function describeLockHistory(summary: LockHistorySummary | null | undefined): string {
  if (!summary || (summary.lockCount === 0 && summary.unlockCount === 0)) return ''
  const parts: string[] = []
  if (summary.lockCount > 0) parts.push(`LOCKED ${summary.lockCount}×`)
  const lastUnlocked = localStampLabel(summary.lastUnlockedAt)
  if (lastUnlocked) {
    const by = summary.lastUnlockedByName ? ` BY ${summary.lastUnlockedByName.toUpperCase()}` : ''
    parts.push(`LAST UNLOCKED ${lastUnlocked}${by}`)
  }
  return parts.join(' · ')
}

/**
 * Fold every lock/unlock event into one summary per person + day. Events are
 * sorted by `createdAt` so the last actor wins even if the API returned them in
 * a different order.
 */
export function summariseLockEvents(events: AvailabilityLockEventRow[]): Map<string, LockHistorySummary> {
  const sorted = [...events].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
  const out = new Map<string, LockHistorySummary>()
  for (const event of sorted) {
    const key = lockEventKey(event.staffId, event.date)
    const summary = out.get(key) ?? {
      staffId: event.staffId,
      date: event.date,
      lockCount: 0,
      unlockCount: 0,
      lastLockedAt: null,
      lastLockedByName: null,
      lastUnlockedAt: null,
      lastUnlockedByName: null,
    }
    if (event.action === 'LOCK') {
      summary.lockCount += 1
      summary.lastLockedAt = event.createdAt
      summary.lastLockedByName = event.actorName ?? null
    } else {
      summary.unlockCount += 1
      summary.lastUnlockedAt = event.createdAt
      summary.lastUnlockedByName = event.actorName ?? null
    }
    out.set(key, summary)
  }
  return out
}

/** Rows that predate the event table show when they were locked instead. */
export function describeLockedSince(lockedAt: string | null | undefined): string {
  const label = localStampLabel(lockedAt)
  return label ? `LOCKED SINCE ${label}` : ''
}

export function lockCounts(rows: LockedAvailabilityRow[]): LockedCounts {
  const counts: LockedCounts = {
    total: rows.length,
    pending: 0,
    approved: 0,
    declined: 0,
    people: 0,
    series: 0,
    standalone: 0,
  }
  const people = new Set<string>()
  for (const row of rows) {
    people.add(row.staffId)
    if (row.status === 'PENDING') counts.pending += 1
    else if (row.status === 'DECLINED') counts.declined += 1
    else counts.approved += 1
    if (row.seriesId) counts.series += 1
    else counts.standalone += 1
  }
  counts.people = people.size
  return counts
}

/** Cap a response without hiding that more rows exist. */
export function capLockedRows<T>(
  rows: T[],
  cap = LOCKED_ROWS_CAP,
): { rows: T[]; truncated: boolean } {
  const limit = Math.max(0, Math.floor(cap))
  return { rows: rows.slice(0, limit), truncated: rows.length > limit }
}

export function capLockEvents<T>(
  events: T[],
  cap = LOCK_EVENTS_CAP,
): { events: T[]; truncated: boolean } {
  const limit = Math.max(0, Math.floor(cap))
  return { events: events.slice(0, limit), truncated: events.length > limit }
}
