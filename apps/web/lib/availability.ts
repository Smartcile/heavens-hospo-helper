// Pure staff-availability logic for the worker availability calendar, the
// admin availability page and the Roster Editor overlay.
//
// A day carries full 15-minute windows: AVAILABLE / UNAVAILABLE. Declaring an
// AVAILABLE window auto-fills the rest of the day as UNAVAILABLE (the "anything
// I didn't mark available is time I can't work" rule); declaring only
// UNAVAILABLE windows is a partial block-out against the default. Weekly
// repeats materialise one row per occurrence sharing a `seriesId`.
//
// Prisma-free: the same functions run in the browser (live UI) and on the
// server (authoritative validation), so the worker calendar and the admin
// overlay can never disagree about what a colour means.

import { formatDateDayDMY, mondayOf, shiftDay } from '@/lib/date-nav'

export type AvailabilityType = 'UNAVAILABLE' | 'PREFERRED' | 'AVAILABLE'
export type AvailabilityState = 'UNAVAILABLE' | 'AVAILABLE' | 'PARTIAL' | 'DEFAULT'
export type AvailabilityWindowType = 'AVAILABLE' | 'UNAVAILABLE'
export type AvailabilityStatus = 'PENDING' | 'APPROVED' | 'DECLINED'
export type AvailabilityScope = 'THIS' | 'FROM' | 'ALL'

export interface AvailabilityWindow {
  type: AvailabilityWindowType
  startTime: string // "HH:mm" — 15-minute steps
  endTime: string // "HH:mm" or "24:00"
}

/** The availability half of a save payload / stored plan (client-safe shape). */
export interface AvailabilityPayloadLike {
  isAllDay: boolean
  type: AvailabilityType
  windows: AvailabilityWindow[]
  timeOff: boolean
  notes: string | null
}

export interface AvailabilityEntry {
  id?: string
  staffId?: string // admin views only
  date: string // YYYY-MM-DD
  type: AvailabilityType // dominant / all-day state
  isAllDay: boolean
  startTime: string | null // legacy single window
  endTime: string | null
  windows: AvailabilityWindow[]
  status: AvailabilityStatus
  timeOff: boolean
  notes: string | null
  reason: string | null
  reviewNote: string | null
  seriesId: string | null
  seriesEndDate: string | null // null with a seriesId = no end date
  /** Manager/admin lock. Set manually or on approval; survives reloads. */
  lockedAt: string | null
  lockedById: string | null
  lockedReason: string | null
  /** When this day was last declined (ISO). Kept after a restore so the day
   *  shows a "was declined" marker; cleared by a later write/approval. */
  declinedAt: string | null
  /** Approved time off only (#270): stamped when a manager marks the day paid or
   *  logged externally. Operational checklist, not payroll. Cleared when the
   *  day's leave content changes. */
  leaveProcessedAt: string | null
  leaveProcessedById: string | null
  leaveProcessedNote: string | null
}

export interface AvailabilitySeries {
  id: string
  startDate: string
  endDate: string | null
  count: number
}

export interface AvailabilityPreset {
  key: string
  label: string
  startTime: string
  endTime: string
}

/** 15-minute resolution — the only times the editor and server accept. */
export const SLOT_MINUTES = 15
export const MINUTES_PER_DAY = 24 * 60

/** Weekly series with no end date materialise this many occurrences (2 years). */
export const SERIES_HORIZON_WEEKS = 104

export type Repeat = { weeks: number } | { noEnd: true }

// ── Day state ─────────────────────────────────────────────────────────────

/** Casuals opt IN to shifts; FT/PT block OUT exceptions. */
export function isCasual(employmentType: string | null | undefined): boolean {
  return (employmentType ?? '').trim().toUpperCase() === 'CASUAL'
}

/** The logical state for a day from its (optional) entry. A DECLINED request is
 *  not in force — it reads as DEFAULT (with the badge shown separately).
 *  Windowed days are judged by their FREE time: all day free = AVAILABLE, no
 *  free time = UNAVAILABLE, some free time = PARTIAL ("can work the morning,
 *  not the night" must never read as a blanket unavailable). */
export function availabilityState(entry: {
  type?: AvailabilityType
  isAllDay?: boolean
  startTime?: string | null
  endTime?: string | null
  windows?: AvailabilityWindow[] | null
  status?: AvailabilityStatus
} | undefined | null): AvailabilityState {
  if (!entry) return 'DEFAULT'
  if (entry.status === 'DECLINED') return 'DEFAULT'
  if (entry.isAllDay !== false) {
    return entry.type === 'UNAVAILABLE' ? 'UNAVAILABLE' : 'AVAILABLE'
  }
  const windows = entryWindows(entry)
  if (windows.length === 0) return 'DEFAULT'
  const free = freeWindows(entry)
  if (free.length === 0) return 'UNAVAILABLE'
  if (free.length === 1 && minutesOfTime(free[0].startTime) === 0 && minutesOfTime(free[0].endTime) === MINUTES_PER_DAY) {
    return 'AVAILABLE'
  }
  return 'PARTIAL'
}

/** A stored entry's windows — explicit `windows`, or the legacy single window. */
export function entryWindows(entry: {
  type?: AvailabilityType
  isAllDay?: boolean
  startTime?: string | null
  endTime?: string | null
  windows?: AvailabilityWindow[] | null
}): AvailabilityWindow[] {
  const windows = normaliseWindows(entry.windows ?? [])
  if (windows.length > 0) return windows
  if (entry.isAllDay !== false) return []
  if (entry.startTime && entry.endTime && isValidAvailabilityTime(entry.startTime) && isValidAvailabilityTime(entry.endTime)) {
    const snapped = snapWindow({
      type: entry.type === 'UNAVAILABLE' ? 'UNAVAILABLE' : 'AVAILABLE',
      startTime: entry.startTime,
      endTime: entry.endTime,
    })
    return snapped ? [snapped] : []
  }
  return []
}

/**
 * Snap a raw HH:mm window onto the 15-minute grid (start down, end up) —
 * legacy rows created before the grid existed still render and conflict
 * correctly instead of vanishing.
 */
export function snapWindow(window: AvailabilityWindow): AvailabilityWindow | null {
  if (minutesOfTime(window.endTime) <= minutesOfTime(window.startTime)) return null
  const start = Math.floor(minutesOfTime(window.startTime) / SLOT_MINUTES) * SLOT_MINUTES
  let end = Math.ceil(minutesOfTime(window.endTime) / SLOT_MINUTES) * SLOT_MINUTES
  if (end <= start) end = Math.min(MINUTES_PER_DAY, start + SLOT_MINUTES)
  return { type: window.type, startTime: fromMinutes(start), endTime: fromMinutes(end) }
}

/** The subset of a stored edit-request plan the UI needs to preview a proposal. */
export interface EditRequestProposalLike {
  action?: 'SET' | 'CLEAR'
  availability?: AvailabilityPayloadLike | null
}

/**
 * Turn a stored edit-request proposal into an `AvailabilityEntry` so the normal
 * day editor can open pre-filled with the worker's proposed state. Returns null
 * for a CLEAR request (there is no proposed day to edit) or an empty payload.
 */
export function proposalToEntry(input: {
  date: string
  payload: EditRequestProposalLike | null | undefined
  staffId?: string
  seriesId?: string | null
  seriesEndDate?: string | null
  status?: AvailabilityStatus
}): AvailabilityEntry | null {
  const proposal = input.payload
  if (!proposal || proposal.action === 'CLEAR') return null
  const availability = proposal.availability
  if (!availability) return null
  const isAllDay = availability.isAllDay !== false
  const windows = isAllDay ? [] : normaliseWindows(availability.windows)
  if (!isAllDay && windows.length === 0) return null
  const type: AvailabilityType = isAllDay
    ? availability.type
    : windows.some((w) => w.type === 'UNAVAILABLE') ? 'UNAVAILABLE' : 'AVAILABLE'
  return {
    staffId: input.staffId,
    date: input.date,
    type,
    isAllDay,
    startTime: null,
    endTime: null,
    windows,
    status: input.status ?? 'PENDING',
    timeOff: availability.timeOff === true,
    notes: availability.notes ?? null,
    reason: null,
    reviewNote: null,
    seriesId: input.seriesId ?? null,
    seriesEndDate: input.seriesEndDate ?? null,
    lockedAt: null,
    lockedById: null,
    lockedReason: null,
    declinedAt: null,
    leaveProcessedAt: null,
    leaveProcessedById: null,
    leaveProcessedNote: null,
  }
}

/** True when a manager has locked this day (manual or approval auto-lock). */
export function isEntryLocked(entry: { lockedAt?: string | null } | null | undefined): boolean {
  return !!entry?.lockedAt
}

/**
 * The lock columns stamped by a manager review. A **single-day** APPROVE locks
 * the day; DECLINE and a series/multi-day approval never do. Keep the rule here
 * so the review route and its tests cannot drift.
 */
export function approvalLockFields(
  approve: boolean,
  actorId: string,
  at: Date = new Date(),
): { lockedAt: Date; lockedById: string; lockedReason: null } | Record<string, never> {
  return approve ? { lockedAt: at, lockedById: actorId, lockedReason: null } : {}
}

/**
 * Every day an edit request targets (its write and remove dates), sorted and
 * deduped. An empty array means the payload carried no plan dates — callers
 * fall back to the request's anchor day.
 */
export function requestTargetDates(
  payload: { writeDates?: string[] | null; removeDates?: string[] | null } | null | undefined,
): string[] {
  const dates = [...(payload?.writeDates ?? []), ...(payload?.removeDates ?? [])].filter(Boolean)
  return [...new Set(dates)].sort()
}

/** The minimal state compared by `availabilitySignature` / `sameAvailability`. */
export interface AvailabilityComparable {
  isAllDay: boolean
  type: AvailabilityType
  startTime?: string | null
  endTime?: string | null
  windows?: AvailabilityWindow[] | null
  timeOff: boolean
}

/**
 * A canonical signature for a day's availability: which of the 96 quarter-hour
 * slots are free, plus the time-off flag. An all-day declaration maps to its
 * full-day equivalent and a windowed day runs through the free-window algebra,
 * so a legacy partial segment and its auto-complemented form compare equal.
 * `notes` is deliberately excluded — it mirrors the comment thread and must
 * never make a re-save look like a change. PREFERRED (the legacy casual opt-in)
 * is marked so it never silently becomes plain AVAILABLE.
 */
export function availabilitySignature(entry: AvailabilityComparable): string {
  const free = freeWindows(entry)
  let slots = ''
  for (let start = 0; start < MINUTES_PER_DAY; start += SLOT_MINUTES) {
    const end = start + SLOT_MINUTES
    const isFree = free.some((w) => minutesOfTime(w.startTime) < end && start < minutesOfTime(w.endTime))
    slots += isFree ? '1' : '0'
  }
  return `${entry.type === 'PREFERRED' ? 'P' : '-'}${entry.timeOff ? '1' : '0'}:${slots}`
}

/**
 * True when the proposed entry changes nothing about the current one. A
 * missing current entry is always a change. Callers compare per write date so
 * an identical resubmission can be rejected before filing a request (or
 * rewriting a row).
 */
export function sameAvailability(
  current: AvailabilityComparable | null | undefined,
  next: AvailabilityComparable,
): boolean {
  if (!current) return false
  return availabilitySignature(current) === availabilitySignature(next)
}

/**
 * The part of an APPROVED day a DECLINE restores. Only the availability fields,
 * the time-off flag and the approved status — never the lock, series membership,
 * notes or review stamps (restoring those would resurrect a manager action).
 */
export interface AvailabilitySnapshot {
  status: 'APPROVED'
  type: AvailabilityType
  isAllDay: boolean
  windows: AvailabilityWindow[]
  timeOff: boolean
}

/**
 * True only for an existing APPROVED row: a PENDING declaration is the one that
 * must capture what it replaces, a PENDING row keeps the earliest snapshot it
 * already carries, and a DECLINED row's "original" is DEFAULT (nothing to
 * restore).
 */
export function shouldCapturePrevious(row: { status?: string | null } | null | undefined): boolean {
  return !!row && row.status === 'APPROVED'
}

/**
 * Snapshot an APPROVED day before a PENDING declaration overwrites it. Windows
 * go through the shared normaliser (legacy single-window rows are included), so
 * a restored day renders and conflicts exactly like any other day.
 */
export function availabilitySnapshot(row: {
  type: AvailabilityType
  isAllDay: boolean
  startTime?: string | null
  endTime?: string | null
  windows?: AvailabilityWindow[] | null
  timeOff: boolean
}): AvailabilitySnapshot {
  return {
    status: 'APPROVED',
    type: row.type,
    isAllDay: row.isAllDay,
    windows: entryWindows(row),
    timeOff: row.timeOff,
  }
}

/**
 * Read a stored `previousState` snapshot. Only an APPROVED snapshot is ever
 * restored — a PENDING/DECLINED proposal is not a previous state — and a
 * windowed day with no readable windows is treated as unreadable (null), so a
 * malformed snapshot can never wipe a day.
 */
export function restoreSnapshot(value: unknown): AvailabilitySnapshot | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (raw.status !== 'APPROVED') return null
  if (raw.type !== 'AVAILABLE' && raw.type !== 'UNAVAILABLE' && raw.type !== 'PREFERRED') return null
  if (typeof raw.isAllDay !== 'boolean' || typeof raw.timeOff !== 'boolean') return null
  const windows = raw.isAllDay ? [] : normaliseWindows(raw.windows)
  if (!raw.isAllDay && windows.length === 0) return null
  return { status: 'APPROVED', type: raw.type, isAllDay: raw.isAllDay, windows, timeOff: raw.timeOff }
}

export interface RequestPayloadWithDates {
  writeDates?: string[] | null
  removeDates?: string[] | null
}

export interface TrimRequestResult<T extends RequestPayloadWithDates> {
  /** Every target was covered, so the older request should be retired. */
  superseded: boolean
  /** The trimmed payload (dates replaced), or null when superseded. */
  payload: (T & { writeDates: string[]; removeDates: string[] }) | null
  /** True when dates were removed, so the caller should persist the payload. */
  changed: boolean
}

/**
 * Trim an older pending request's target dates so the dates a newer request
 * now covers are removed from it while the rest of its plan is kept.
 *
 * - every target covered (or no dates at all) → superseded;
 * - partial overlap → a smaller `writeDates` / `removeDates` set;
 * - no overlap → returned untouched.
 *
 * Anchor, scope, seriesId and action are preserved so the trimmed request still
 * applies exactly what is left.
 */
export function trimRequestTargets<T extends RequestPayloadWithDates>(
  payload: T | null | undefined,
  coveredDates: string[],
): TrimRequestResult<T> {
  const covered = new Set(coveredDates.filter(Boolean))
  const writeDates = (payload?.writeDates ?? []).filter(Boolean)
  const removeDates = (payload?.removeDates ?? []).filter(Boolean)
  if (writeDates.length === 0 && removeDates.length === 0) {
    return { superseded: true, payload: null, changed: true }
  }
  const keptWrite = writeDates.filter((d) => !covered.has(d))
  const keptRemove = removeDates.filter((d) => !covered.has(d))
  if (keptWrite.length === 0 && keptRemove.length === 0) {
    return { superseded: true, payload: null, changed: true }
  }
  const changed = keptWrite.length !== writeDates.length || keptRemove.length !== removeDates.length
  if (!changed) {
    return { superseded: false, changed: false, payload: payload ? { ...payload, writeDates, removeDates } : null }
  }
  return { superseded: false, changed: true, payload: { ...(payload as T), writeDates: keptWrite, removeDates: keptRemove } }
}

export interface AvailabilityMeta {
  label: string
  /** Badge pill classes: `border ${badge}`. */
  badge: string
  /** Cell background tint (empty string = no tint). */
  tint: string
  /** Dot colour class. */
  dot: string
}

/** Display metadata for a state. A casual's DEFAULT is a warning ("UNSET" —
 *  they have not logged a preference); a FT/PT DEFAULT is fine. */
export function availabilityMeta(
  state: AvailabilityState,
  employmentType: string | null | undefined,
): AvailabilityMeta {
  if (state === 'UNAVAILABLE') {
    return { label: 'UNAVAILABLE', badge: 'border-danger text-danger', tint: 'bg-danger/10', dot: 'bg-danger' }
  }
  if (state === 'PARTIAL') {
    return { label: 'SPLIT', badge: 'border-warning text-warning', tint: 'bg-warning/10', dot: 'bg-warning' }
  }
  if (state === 'AVAILABLE') {
    return { label: 'AVAILABLE', badge: 'border-success text-success', tint: 'bg-success/10', dot: 'bg-success' }
  }
  return isCasual(employmentType)
    ? { label: 'UNSET', badge: 'border-grey-mid text-warning', tint: '', dot: 'bg-warning' }
    : { label: 'AVAILABLE', badge: 'border-grey-mid text-grey-light', tint: '', dot: 'bg-grey-mid' }
}

/** Approval badge metadata. */
export function statusMeta(status: AvailabilityStatus): { label: string; badge: string } {
  if (status === 'PENDING') return { label: 'PENDING', badge: 'border-warning text-warning' }
  if (status === 'DECLINED') return { label: 'DECLINED', badge: 'border-danger text-danger' }
  return { label: 'APPROVED', badge: 'border-success text-success' }
}

/** True when a day must be confirmed by a manager: any UNAVAILABLE time, or a
 *  time-off request tick. Pure-AVAILABLE days save instantly. */
export function needsApproval(entry: {
  type: AvailabilityType
  isAllDay: boolean
  windows: AvailabilityWindow[]
  timeOff: boolean
}): boolean {
  if (entry.timeOff) return true
  if (entry.isAllDay) return entry.type === 'UNAVAILABLE'
  return entry.windows.some((w) => w.type === 'UNAVAILABLE')
}

export function initialStatus(entry: {
  type: AvailabilityType
  isAllDay: boolean
  windows: AvailabilityWindow[]
  timeOff: boolean
}): AvailabilityStatus {
  return needsApproval(entry) ? 'PENDING' : 'APPROVED'
}

// ── Time helpers ──────────────────────────────────────────────────────────

/** "HH:mm" (or "24:00") → minutes since midnight. */
export function minutesOfTime(value: string): number {
  const [h, m] = value.split(':').map(Number)
  return (h || 0) * 60 + (m || 0)
}

/** Minutes since midnight → "HH:mm" ("24:00" for 1440). */
export function fromMinutes(minutes: number): string {
  const m = Math.max(0, Math.min(MINUTES_PER_DAY, Math.round(minutes)))
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

/** Guard for the legacy single-window HH:mm shape (00:00–23:59). */
export function isValidAvailabilityTime(value: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value)
}

/** A 15-minute start time 00:00 … 23:45. */
export function isQuarterTime(value: string): boolean {
  return isValidAvailabilityTime(value) && minutesOfTime(value) % SLOT_MINUTES === 0
}

/** A 15-minute window end — 00:15 … 24:00. */
export function isValidWindowEnd(value: string): boolean {
  if (value === '24:00') return true
  return isQuarterTime(value)
}

/** Every 15-minute boundary in the day: 00:00 … 23:45. */
export function quarterHourOptions(): string[] {
  const out: string[] = []
  for (let m = 0; m < MINUTES_PER_DAY; m += SLOT_MINUTES) out.push(fromMinutes(m))
  return out
}

/** Every 15-minute window end: 00:15 … 23:45 plus 24:00 (midnight). */
export function quarterHourEndOptions(): string[] {
  const out: string[] = []
  for (let m = SLOT_MINUTES; m < MINUTES_PER_DAY; m += SLOT_MINUTES) out.push(fromMinutes(m))
  out.push('24:00')
  return out
}

/** Do two [start, end) windows overlap? */
export function windowsOverlap(
  a: { startTime: string; endTime: string },
  b: { startTime: string; endTime: string },
): boolean {
  return minutesOfTime(a.startTime) < minutesOfTime(b.endTime)
    && minutesOfTime(b.startTime) < minutesOfTime(a.endTime)
}

/**
 * Validate, order and de-overlap a window list (earliest start wins on an
 * overlap) and merge adjacent same-type windows. Invalid input is dropped.
 */
export function normaliseWindows(input: unknown): AvailabilityWindow[] {
  if (!Array.isArray(input)) return []
  const parsed: AvailabilityWindow[] = []
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue
    const { type, startTime, endTime } = raw as Partial<AvailabilityWindow>
    if (type !== 'AVAILABLE' && type !== 'UNAVAILABLE') continue
    if (typeof startTime !== 'string' || typeof endTime !== 'string') continue
    if (!isQuarterTime(startTime) || !isValidWindowEnd(endTime)) continue
    if (minutesOfTime(endTime) <= minutesOfTime(startTime)) continue
    parsed.push({ type, startTime, endTime })
  }
  parsed.sort((a, b) =>
    minutesOfTime(a.startTime) - minutesOfTime(b.startTime)
    || minutesOfTime(a.endTime) - minutesOfTime(b.endTime))

  const out: AvailabilityWindow[] = []
  let cursor = 0
  for (const w of parsed) {
    const start = Math.max(minutesOfTime(w.startTime), cursor)
    const end = minutesOfTime(w.endTime)
    if (end <= start) continue
    const last = out[out.length - 1]
    if (last && last.type === w.type && start <= minutesOfTime(last.endTime)) {
      last.endTime = w.endTime
    } else {
      out.push({ type: w.type, startTime: fromMinutes(start), endTime: w.endTime })
    }
    cursor = end
  }
  return out
}

/**
 * The auto-complement: once a day has at least one AVAILABLE window, every gap
 * becomes an explicit UNAVAILABLE window — "available 7am–3pm" means
 * unavailable after 3pm without extra clicks. UNAVAILABLE-only days are left
 * as partial block-outs.
 */
export function autoComplement(windows: AvailabilityWindow[]): AvailabilityWindow[] {
  const clean = normaliseWindows(windows)
  if (!clean.some((w) => w.type === 'AVAILABLE')) return clean
  const out: AvailabilityWindow[] = []
  let cursor = 0
  for (const w of clean) {
    const start = minutesOfTime(w.startTime)
    if (start > cursor) {
      out.push({ type: 'UNAVAILABLE', startTime: fromMinutes(cursor), endTime: w.startTime })
    }
    out.push(w)
    cursor = minutesOfTime(w.endTime)
  }
  if (cursor < MINUTES_PER_DAY) {
    out.push({ type: 'UNAVAILABLE', startTime: fromMinutes(cursor), endTime: '24:00' })
  }
  return out
}

/** Add a window (the new window wins on overlap) and re-run the complement. */
export function addWindow(windows: AvailabilityWindow[], next: AvailabilityWindow): AvailabilityWindow[] {
  const nextStart = minutesOfTime(next.startTime)
  const nextEnd = minutesOfTime(next.endTime)
  const trimmed = normaliseWindows(windows).flatMap((w) => {
    const s = minutesOfTime(w.startTime)
    const e = minutesOfTime(w.endTime)
    if (e <= nextStart || s >= nextEnd) return [w]
    const parts: AvailabilityWindow[] = []
    if (s < nextStart) parts.push({ ...w, endTime: next.startTime })
    if (e > nextEnd) parts.push({ ...w, startTime: next.endTime })
    return parts
  })
  return autoComplement([...trimmed, next])
}

/** Same window list, in the same order. */
function sameWindows(a: AvailabilityWindow[], b: AvailabilityWindow[]): boolean {
  return a.length === b.length && a.every((w, i) =>
    w.type === b[i].type && w.startTime === b[i].startTime && w.endTime === b[i].endTime)
}

/**
 * Add a window from the editor's `+ ADD WINDOW` button, so the button still
 * yields an editable row. A plain `addWindow` silently returns the same list
 * when the requested window is already AVAILABLE (e.g. the usual
 * 00:00–09:00 / 09:00–17:00 / 17:00–24:00 full-day partition), which made the
 * button look dead. In that case split the covering AVAILABLE block so a new,
 * independently editable row appears without changing what the day means.
 */
export function addWorkingWindow(
  windows: AvailabilityWindow[],
  preferred: AvailabilityWindow = { type: 'AVAILABLE', startTime: '09:00', endTime: '17:00' },
): AvailabilityWindow[] {
  const before = normaliseWindows(windows)
  const added = addWindow(before, preferred)
  if (!sameWindows(before, added)) return added

  const preferredStart = minutesOfTime(preferred.startTime)
  const preferredEnd = minutesOfTime(preferred.endTime)
  let index = before.findIndex((w) =>
    w.type === 'AVAILABLE'
    && minutesOfTime(w.startTime) <= preferredStart
    && minutesOfTime(w.endTime) >= preferredEnd)
  if (index < 0) index = before.findIndex((w) => w.type === 'AVAILABLE')
  if (index < 0) return added

  const target = before[index]
  const start = minutesOfTime(target.startTime)
  const end = minutesOfTime(target.endTime)
  if (end - start < SLOT_MINUTES * 2) return added

  let mid = Math.floor(((start + end) / 2) / SLOT_MINUTES) * SLOT_MINUTES
  if (mid <= start) mid = start + SLOT_MINUTES
  if (mid >= end) mid = end - SLOT_MINUTES

  const next = [...before]
  next.splice(
    index,
    1,
    { ...target, endTime: fromMinutes(mid) },
    { ...target, startTime: fromMinutes(mid) },
  )
  return next
}

/**
 * Edit a window in a PARTITION (a list that covers the day, e.g. the
 * 00:00–09:00 / 09:00–17:00 / 17:00–24:00 shape) by moving the boundary with
 * it: pushing a boundary later pulls the neighbouring window's edge along, so
 * the day stays one clean red/green run instead of sprouting a new little
 * block. Only available for partitions — in a partial block-out the marks are
 * independent and `addWindow` is the right operation.
 */
export function spliceWindow(
  windows: AvailabilityWindow[],
  index: number,
  next: AvailabilityWindow,
): AvailabilityWindow[] {
  const clean = normaliseWindows(windows)
  if (index < 0 || index >= clean.length) return addWindow(clean, next)
  const old = clean[index]
  if (minutesOfTime(next.endTime) <= minutesOfTime(next.startTime)) return clean

  const updated = clean.map((w, i) => (i === index ? { ...next } : { ...w }))
  const movedStart = minutesOfTime(next.startTime) !== minutesOfTime(old.startTime)
  const movedEnd = minutesOfTime(next.endTime) !== minutesOfTime(old.endTime)
  if (movedStart && index > 0) {
    updated[index - 1] = { ...updated[index - 1], endTime: next.startTime }
  }
  if (movedEnd && index < updated.length - 1) {
    updated[index + 1] = { ...updated[index + 1], startTime: next.endTime }
  }
  return normaliseWindows(autoComplement(normaliseWindows(updated)))
}

/** Remove a window by index (the rest keeps its shape — no re-complement). */
export function removeWindow(windows: AvailabilityWindow[], index: number): AvailabilityWindow[] {
  return normaliseWindows(windows.filter((_, i) => i !== index))
}

/** A partition (an AVAILABLE window exists) cannot drop its gap windows. */
export function windowsArePartition(windows: AvailabilityWindow[]): boolean {
  return windows.some((w) => w.type === 'AVAILABLE')
}

/**
 * True when the list is already its normalised shape. `addWorkingWindow` can
 * deliberately return two adjacent AVAILABLE rows so a full day gains an
 * editable row; those are NOT a partition for editing purposes — an edit must
 * go through `addWindow`, not `spliceWindow` (which would merge them back).
 */
export function windowsAreNormalised(windows: AvailabilityWindow[]): boolean {
  return sameWindows(normaliseWindows(windows), windows)
}

/** "07:00–15:00" for one window. */
export function formatWindow(w: { startTime: string; endTime: string }): string {
  return `${w.startTime}–${w.endTime}`
}

/** A one-line summary of a day's windows: "ALL DAY", "07:00–15:00 +2" … */
export function describeWindows(windows: AvailabilityWindow[], isAllDay: boolean, type: AvailabilityType): string {
  if (isAllDay || windows.length === 0) return 'ALL DAY'
  const first = formatWindow(windows[0])
  if (windows.length === 1) return first
  return `${first} +${windows.length - 1}`
}

// ── Free-time windows ─────────────────────────────────────────────────────

interface MinuteInterval {
  start: number
  end: number
}

function subtractInterval(list: MinuteInterval[], cut: MinuteInterval): MinuteInterval[] {
  const out: MinuteInterval[] = []
  for (const iv of list) {
    if (cut.end <= iv.start || cut.start >= iv.end) {
      out.push(iv)
      continue
    }
    if (cut.start > iv.start) out.push({ start: iv.start, end: cut.start })
    if (cut.end < iv.end) out.push({ start: cut.end, end: iv.end })
  }
  return out
}

function mergeIntervals(list: MinuteInterval[]): MinuteInterval[] {
  const sorted = [...list].sort((a, b) => a.start - b.start)
  const out: MinuteInterval[] = []
  for (const iv of sorted) {
    const last = out[out.length - 1]
    if (last && iv.start <= last.end) last.end = Math.max(last.end, iv.end)
    else out.push({ ...iv })
  }
  return out
}

/**
 * The day's genuinely free windows. A partition day (any AVAILABLE window)
 * frees exactly those windows; a block-out day (UNAVAILABLE-only) frees the
 * whole day minus the blocked windows. No free time = [].
 */
export function freeWindows(entry: {
  type?: AvailabilityType
  isAllDay?: boolean
  startTime?: string | null
  endTime?: string | null
  windows?: AvailabilityWindow[] | null
}): AvailabilityWindow[] {
  if (entry.isAllDay !== false) {
    return entry.type === 'UNAVAILABLE' ? [] : [{ type: 'AVAILABLE', startTime: '00:00', endTime: '24:00' }]
  }
  const windows = entryWindows(entry)
  if (windows.length === 0) {
    return entry.type === 'UNAVAILABLE' ? [] : [{ type: 'AVAILABLE', startTime: '00:00', endTime: '24:00' }]
  }
  const available = windows.filter((w) => w.type === 'AVAILABLE')
  let free: MinuteInterval[] =
    available.length > 0
      ? mergeIntervals(available.map((w) => ({ start: minutesOfTime(w.startTime), end: minutesOfTime(w.endTime) })))
      : [{ start: 0, end: MINUTES_PER_DAY }]
  for (const block of windows.filter((w) => w.type === 'UNAVAILABLE')) {
    free = subtractInterval(free, { start: minutesOfTime(block.startTime), end: minutesOfTime(block.endTime) })
  }
  return mergeIntervals(free).map((iv) => ({
    type: 'AVAILABLE' as const,
    startTime: fromMinutes(iv.start),
    endTime: fromMinutes(iv.end),
  }))
}

/** Free windows still ahead of `minutes` — the "today" evaluation (past
 *  windows are history; the window containing now is clipped to now). */
export function freeWindowsFrom(
  entry: {
    type?: AvailabilityType
    isAllDay?: boolean
    startTime?: string | null
    endTime?: string | null
    windows?: AvailabilityWindow[] | null
  },
  minutes: number,
): AvailabilityWindow[] {
  const out: AvailabilityWindow[] = []
  for (const w of freeWindows(entry)) {
    const end = minutesOfTime(w.endTime)
    if (end <= minutes) continue
    out.push({
      type: 'AVAILABLE',
      startTime: fromMinutes(Math.max(minutesOfTime(w.startTime), minutes)),
      endTime: w.endTime,
    })
  }
  return out
}

/** True when any free time is left after `minutes` (free NOW). */
export function isFreeAt(entry: Parameters<typeof freeWindows>[0], minutes: number): boolean {
  return freeWindowsFrom(entry, minutes).length > 0
}

/** "FREE ALL DAY" / "FREE 07:00–12:00" / "FREE 07:00–12:00 +1" / "NO FREE TIME".
 *  Pass `minutes` to evaluate only what is left today. */
export function describeFreeWindows(
  entry: Parameters<typeof freeWindows>[0],
  minutes?: number,
): string {
  const free = typeof minutes === 'number' ? freeWindowsFrom(entry, minutes) : freeWindows(entry)
  if (free.length === 0) return 'NO FREE TIME'
  if (free.length === 1 && minutesOfTime(free[0].startTime) === 0 && minutesOfTime(free[0].endTime) === MINUTES_PER_DAY) {
    return 'FREE ALL DAY'
  }
  const first = formatWindow(free[0])
  return free.length === 1 ? `FREE ${first}` : `FREE ${first} +${free.length - 1}`
}

// ── Time off blocks time (#266) ───────────────────────────────────────────

/**
 * True when a day is fully free (its free time covers 00:00–24:00), so it
 * blocks no time at all. A time-off day must not be in this state: the blocked
 * windows are the leave.
 */
export function freeTimeCoversDay(entry: Parameters<typeof freeWindows>[0]): boolean {
  const free = freeWindows(entry)
  return free.length === 1
    && minutesOfTime(free[0].startTime) === 0
    && minutesOfTime(free[0].endTime) === MINUTES_PER_DAY
}

/** The invariant's message — one wording authority for the route and the editor. */
export const TIME_OFF_BLOCKS_ERROR = 'TIME OFF MUST BLOCK SOME OF THE DAY — UNTICK TIME OFF OR MARK TIME UNAVAILABLE'

/**
 * The time-off invariant: a time-off day must block at least some time — the
 * blocked windows are the leave. Days without the flag always pass (a fully
 * available day is normal). A half day (morning AVAILABLE + afternoon
 * UNAVAILABLE) passes because the blocked window is the leave.
 */
export function timeOffBlocksTime(entry: Parameters<typeof freeWindows>[0] & { timeOff?: boolean }): boolean {
  if (!entry.timeOff) return true
  return !freeTimeCoversDay(entry)
}

/** The editor state the time-off toggle reads and writes. */
export interface TimeOffDraftLike {
  isAllDay: boolean
  type: AvailabilityType
  windows: AvailabilityWindow[]
  timeOff: boolean
}

/**
 * Editor-only transform for the false→true time-off toggle edge: a fully free
 * day becomes all-day UNAVAILABLE (leave must block time), while a partially
 * blocked day is left untouched (its blocked windows already are the leave).
 * Unticking — or a day that already blocks time — never changes the windows:
 * only the toggle transition may rewrite a draft, never a loaded row.
 */
export function applyTimeOffToDraft(draft: TimeOffDraftLike): TimeOffDraftLike {
  if (!draft.timeOff || !freeTimeCoversDay(draft)) return draft
  return { ...draft, isAllDay: true, type: 'UNAVAILABLE', windows: [] }
}

/**
 * True when a manager-facing edit-request proposal takes a day's leave away:
 * the current day is live time off and the proposal either clears the day or
 * leaves it fully free. A DECLINED current row is not live leave (the server
 * treats it the same way), so it never warns. Used on the request card — it
 * never blocks anything.
 */
export function requestRemovesTimeOff(
  current: { timeOff?: boolean; status?: AvailabilityStatus | string | null } | null | undefined,
  proposed: Parameters<typeof freeWindows>[0] | null | undefined,
  action: 'SET' | 'CLEAR',
): boolean {
  if (!current?.timeOff || current.status === 'DECLINED') return false
  if (action === 'CLEAR') return true
  return !!proposed && freeTimeCoversDay(proposed)
}

// ── Conflicts + locks ─────────────────────────────────────────────────────

/**
 * True when a rostered shift window overlaps UNAVAILABLE time on the day.
 * All-day UNAVAILABLE blocks anything; windowed entries conflict only on a
 * real overlap. AVAILABLE and DECLINED entries never block.
 */
export function conflictsWithShift(
  entry: {
    type: AvailabilityType
    isAllDay: boolean
    startTime: string | null
    endTime: string | null
    windows?: AvailabilityWindow[] | null
    status?: AvailabilityStatus
  } | undefined | null,
  startTime: string,
  endTime: string,
): boolean {
  if (!entry || entry.status === 'DECLINED') return false
  if (entry.isAllDay !== false) return entry.type === 'UNAVAILABLE'
  const shift = { startTime, endTime }
  return entryWindows(entry).some((w) => w.type === 'UNAVAILABLE' && windowsOverlap(w, shift))
}

/** Every scope a day editor may offer. */
export const ALL_AVAILABILITY_SCOPES: AvailabilityScope[] = ['THIS', 'FROM', 'ALL']

/**
 * The scopes a worker may choose. A series edit can detach one day (THIS) or
 * apply from the clicked day onwards (FROM). ALL is deliberately excluded —
 * past days are never editable, so FROM already covers the useful range, and a
 * hand-crafted ALL must not be able to widen an edit.
 */
export const WORKER_EDIT_SCOPES: AvailabilityScope[] = ['THIS', 'FROM']

/**
 * Clamp a requested scope to the scopes the caller is allowed to use. A
 * missing or disallowed scope falls back to THIS (the narrowest change), so a
 * stale client can never widen an edit.
 */
export function clampAvailabilityScope(
  scope: AvailabilityScope | null,
  allowedScopes?: AvailabilityScope[],
): AvailabilityScope {
  const allowed = allowedScopes && allowedScopes.length > 0 ? allowedScopes : ALL_AVAILABILITY_SCOPES
  const requested = scope ?? 'THIS'
  if (allowed.includes(requested)) return requested
  return allowed.includes('THIS') ? 'THIS' : (allowed[0] ?? 'THIS')
}

/** A date before today (venue-local) is history — workers never edit it. */
export function isPastDate(dateKey: string, todayKey: string): boolean {
  return dateKey < todayKey
}

/**
 * The worker-level edit gate for a date: not in the past, and not inside the
 * venue's near-term lock-out. Managers/admins bypass.
 */
export function canWorkerEditDate(dateKey: string, lockDays: number, todayKey: string): boolean {
  return !isPastDate(dateKey, todayKey) && !isDateLocked(dateKey, lockDays, todayKey)
}

/**
 * The availability cut-off: any date before (today + lockDays) is locked.
 * lockDays 0 (or unset) = no near-term lock (past dates still blocked above).
 */
export function isDateLocked(dateKey: string, lockDays: number, todayKey: string): boolean {
  if (!lockDays || lockDays <= 0) return false
  return dateKey < shiftDay(todayKey, lockDays)
}

// ── Weekly request cut-off ────────────────────────────────────────────────

export interface AvailabilityCutoff {
  day: number // 0 = Sunday … 6 = Saturday
  time: string // "HH:mm"
}

export const AVAILABILITY_WEEKDAYS = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'] as const

/** Validate + normalise a venue's cut-off payload. Null = no cut-off. */
export function parseAvailabilityCutoff(raw: unknown): AvailabilityCutoff | null {
  if (!raw || typeof raw !== 'object') return null
  const row = raw as { day?: unknown; time?: unknown }
  const day = Math.floor(Number(row.day))
  if (!Number.isFinite(day) || day < 0 || day > 6) return null
  if (typeof row.time !== 'string' || !isQuarterTime(row.time)) return null
  return { day, time: row.time }
}

/**
 * The deadline for a date's roster week: the most recent occurrence of the
 * cut-off weekday before that week's Monday. Changes for the week auto-approve
 * until this moment, then become manager requests.
 */
export function cutoffDeadlineKey(dateKey: string, cutoff: AvailabilityCutoff): string {
  const monday = mondayOf(dateKey)
  const offset = ((cutoff.day - 1) % 7 + 7) % 7
  return shiftDay(monday, -7 + offset)
}

/** True once the deadline for `dateKey`'s week has passed. */
export function isPastCutoff(
  dateKey: string,
  cutoff: AvailabilityCutoff,
  nowKey: string,
  nowMinutes: number,
): boolean {
  const deadline = cutoffDeadlineKey(dateKey, cutoff)
  if (nowKey !== deadline) return nowKey > deadline
  return nowMinutes >= minutesOfTime(cutoff.time)
}

/**
 * Venue-local "now": the wall-clock date key and minutes since local midnight.
 * The one place a route reads the clock for the cut-off gate, so the worker
 * save gate and the admin warning chips cannot disagree.
 */
export function venueNow(timezone?: string | null): { key: string; minutes: number } {
  const now = new Date()
  const tz = timezone || 'Pacific/Auckland'
  const dateFmt = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
  const timeFmt = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false })
  const p = dateFmt.formatToParts(now)
  const t = timeFmt.formatToParts(now)
  const y = p.find((x) => x.type === 'year')?.value
  const m = p.find((x) => x.type === 'month')?.value
  const d = p.find((x) => x.type === 'day')?.value
  const hh = Number(t.find((x) => x.type === 'hour')?.value ?? '0') % 24
  const mm = Number(t.find((x) => x.type === 'minute')?.value ?? '0')
  return { key: `${y}-${m}-${d}`, minutes: hh * 60 + mm }
}

export type RequestCutoffState = 'NONE' | 'NEXT_ROSTER_WEEK' | 'PAST_CUTOFF'

/**
 * How a pending request's target dates sit against the weekly roster cut-off.
 * PAST_CUTOFF means the roster for at least one target week may already be
 * built; NEXT_ROSTER_WEEK means a target lands in the upcoming roster week
 * currently being built. Warning only — it never blocks a manager.
 *
 * Note on the week window: `cutoffDeadlineKey` puts a week's deadline in the
 * week *before* it, so a target in the calendar week containing `nowKey` is
 * always past its own deadline and PAST_CUTOFF reports it first. The week a
 * manager is actually rostering is therefore the upcoming Monday–Sunday, and
 * that is what NEXT_ROSTER_WEEK flags.
 */
export function requestCutoffState(
  targetDates: string[],
  cutoff: AvailabilityCutoff | null,
  nowKey: string,
  nowMinutes: number,
): RequestCutoffState {
  const dates = targetDates.filter(Boolean)
  if (!cutoff || dates.length === 0) return 'NONE'
  if (dates.some((d) => isPastCutoff(d, cutoff, nowKey, nowMinutes))) return 'PAST_CUTOFF'
  const weekStart = mondayOf(nowKey)
  const upcomingStart = shiftDay(weekStart, 7)
  const upcomingEnd = shiftDay(weekStart, 13)
  if (dates.some((d) => d >= upcomingStart && d <= upcomingEnd)) return 'NEXT_ROSTER_WEEK'
  return 'NONE'
}

/** "THURSDAY 17:00" — the settings + worker hint label. */
export function describeAvailabilityCutoff(cutoff: AvailabilityCutoff): string {
  return `${AVAILABILITY_WEEKDAYS[cutoff.day]} ${cutoff.time}`
}

// ── Weekly series ─────────────────────────────────────────────────────────

/** `occurrences` weekly date keys starting at startKey (minimum 1). */
export function repeatWeekly(startKey: string, occurrences: number): string[] {
  const n = Math.max(1, Math.floor(occurrences) || 1)
  return Array.from({ length: n }, (_, i) => shiftDay(startKey, i * 7))
}

/** The last date of a `weeks`-long weekly series starting at startKey. */
export function seriesEndDateKey(startKey: string, weeks: number): string {
  const dates = repeatWeekly(startKey, weeks)
  return dates[dates.length - 1]
}

/** How many whole weeks a start→end series spans (minimum 1). */
export function weeksForSeries(startKey: string, endKey: string): number {
  const days = Math.round((Date.parse(`${endKey}T00:00:00Z`) - Date.parse(`${startKey}T00:00:00Z`)) / 86_400_000)
  return Math.max(1, Math.floor(days / 7) + 1)
}

/** Every occurrence date for a repeat, capped at the materialisation horizon. */
export function occurrencesForRepeat(startKey: string, repeat: Repeat): string[] {
  if ('noEnd' in repeat) return repeatWeekly(startKey, SERIES_HORIZON_WEEKS)
  return repeatWeekly(startKey, repeat.weeks)
}

/** "NO END DATE" / "ENDS 22 OCT 2026". */
export function describeSeriesEnd(endDate: string | null): string {
  if (!endDate) return 'NO END DATE'
  const [y, m, d] = endDate.split('-').map(Number)
  const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']
  return `ENDS ${String(d).padStart(2, '0')} ${months[(m || 1) - 1]} ${y}`
}

/**
 * The exact days an operation skipped, day-first and capped so a 104-week
 * series can never flood a phone flash — `THU 04-12-2026, FRI 05-12-2026`
 * (+N MORE past the cap). Shared by the worker save/removal flashes, the admin
 * save/apply notices and the overlap confirmation so the wording cannot drift.
 */
export function describeSkippedDates(dates: string[], cap = 5): string {
  const sorted = [...new Set(dates.filter(Boolean))].sort()
  if (sorted.length === 0) return ''
  const shown = sorted.slice(0, Math.max(1, cap)).map((d) => formatDateDayDMY(d))
  const extra = sorted.length - shown.length
  return extra > 0 ? `${shown.join(', ')} +${extra} MORE` : shown.join(', ')
}

/** Summarise a series' dates into start/end/count for display + editing. */
export function summariseSeries(id: string, dates: string[]): AvailabilitySeries {
  const sorted = [...dates].filter(Boolean).sort()
  return {
    id,
    startDate: sorted[0] ?? '',
    endDate: sorted[sorted.length - 1] ?? null,
    count: sorted.length,
  }
}

// ── Venue presets ─────────────────────────────────────────────────────────

/** Which availability editor a preset section belongs to. */
export type AvailabilityPresetAudience = 'BOTH' | 'ADMIN' | 'WORKER'

export const AVAILABILITY_PRESET_AUDIENCES: AvailabilityPresetAudience[] = ['BOTH', 'ADMIN', 'WORKER']

/** One named group of quick-pick presets shown in the day editor. */
export interface AvailabilityPresetSection {
  id: string
  name: string
  sortOrder: number
  audience: AvailabilityPresetAudience
  presets: AvailabilityPreset[]
}

/** Keep the Settings editor (and a phone) usable — see #249. */
export const MAX_AVAILABILITY_PRESET_SECTIONS = 12
export const MAX_AVAILABILITY_PRESETS_TOTAL = 20

export const DEFAULT_AVAILABILITY_PRESETS: AvailabilityPreset[] = [
  { key: 'MORNING', label: 'MORNING', startTime: '07:00', endTime: '12:00' },
  { key: 'AFTERNOON', label: 'AFTERNOON', startTime: '12:00', endTime: '17:00' },
  { key: 'EVENING', label: 'EVENING', startTime: '17:00', endTime: '23:00' },
]

/** The built-in one-section config, used when a venue has none saved. */
export const DEFAULT_AVAILABILITY_PRESET_SECTIONS: AvailabilityPresetSection[] = [
  {
    id: 'quick-picks',
    name: 'QUICK PICKS',
    sortOrder: 0,
    audience: 'BOTH',
    presets: DEFAULT_AVAILABILITY_PRESETS.map((p) => ({ ...p })),
  },
]

function defaultPresetSections(): AvailabilityPresetSection[] {
  return DEFAULT_AVAILABILITY_PRESET_SECTIONS.map((section) => ({
    ...section,
    presets: section.presets.map((p) => ({ ...p })),
  }))
}

function slugPresetKey(label: string, index: number): string {
  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return slug || `preset-${index + 1}`
}

/** One stored preset → a valid preset, or null when the row is unusable. */
function normalisePresetRow(raw: unknown, index: number): AvailabilityPreset | null {
  if (!raw || typeof raw !== 'object') return null
  const row = raw as Partial<AvailabilityPreset>
  const start = typeof row.startTime === 'string' ? row.startTime : ''
  const end = typeof row.endTime === 'string' ? row.endTime : ''
  if (!isQuarterTime(start) || !isValidWindowEnd(end)) return null
  if (minutesOfTime(end) <= minutesOfTime(start)) return null
  const label = typeof row.label === 'string' && row.label.trim()
    ? row.label.trim().toUpperCase()
    : (typeof row.key === 'string' && row.key.trim() ? row.key.trim().toUpperCase() : `PRESET ${index + 1}`)
  const key = typeof row.key === 'string' && row.key.trim()
    ? row.key.trim()
    : slugPresetKey(label, index)
  return { key, label, startTime: start, endTime: end }
}

interface RawPresetSection {
  id?: unknown
  name?: unknown
  sortOrder?: unknown
  audience?: unknown
  presets?: unknown
}

/**
 * The stored `Venue.availabilityPresets` JSON in its sectioned shape. A legacy
 * flat array (the old morning/afternoon/evening list) is read as one `BOTH`
 * section named `QUICK PICKS`, so old venues keep their presets.
 *
 * Invalid times are dropped, labels/keys fall back sensibly, and the total is
 * capped so the Settings editor and the phone stay usable.
 */
function normalisePresetSections(raw: unknown): AvailabilityPresetSection[] {
  const legacy = Array.isArray(raw)
  let rows: unknown[]
  if (legacy) {
    rows = [{ id: 'quick-picks', name: 'QUICK PICKS', sortOrder: 0, audience: 'BOTH', presets: raw }]
  } else if (raw && typeof raw === 'object' && Array.isArray((raw as { sections?: unknown }).sections)) {
    rows = (raw as { sections: unknown[] }).sections
  } else {
    return defaultPresetSections()
  }

  const parsed: AvailabilityPresetSection[] = []
  const seenIds = new Set<string>()
  let totalPresets = 0
  for (let i = 0; i < rows.length && parsed.length < MAX_AVAILABILITY_PRESET_SECTIONS; i++) {
    const source = rows[i]
    if (!source || typeof source !== 'object') continue
    const row = source as RawPresetSection
    const name = typeof row.name === 'string' && row.name.trim()
      ? row.name.trim().toUpperCase()
      : `SECTION ${parsed.length + 1}`
    const baseId = typeof row.id === 'string' && row.id.trim()
      ? row.id.trim()
      : slugPresetKey(name, parsed.length)
    // Ids key the editor's rows; a duplicated stored id would collide. The
    // counter is bounded, so a candidate that is itself taken (`x`, `x-3`, `x`)
    // can never spin forever.
    let id = baseId
    let n = 2
    while (seenIds.has(id)) id = `${baseId}-${n++}`
    seenIds.add(id)
    const audience = AVAILABILITY_PRESET_AUDIENCES.includes(row.audience as AvailabilityPresetAudience)
      ? row.audience as AvailabilityPresetAudience
      : 'BOTH'
    const sortOrder = typeof row.sortOrder === 'number' && Number.isFinite(row.sortOrder)
      ? row.sortOrder
      : i

    const presets: AvailabilityPreset[] = []
    const seenKeys = new Set<string>()
    const presetRows = Array.isArray(row.presets) ? row.presets : []
    for (const presetRow of presetRows) {
      if (totalPresets >= MAX_AVAILABILITY_PRESETS_TOTAL) break
      const preset = normalisePresetRow(presetRow, presets.length)
      if (!preset || seenKeys.has(preset.key)) continue
      seenKeys.add(preset.key)
      presets.push(preset)
      totalPresets++
    }

    parsed.push({ id, name, sortOrder, audience, presets })
  }

  if (parsed.length === 0) return defaultPresetSections()
  // A legacy flat array whose every row was invalid is corrupt rather than a
  // deliberate empty config — keep the built-in picks working.
  if (legacy && totalPresets === 0) return defaultPresetSections()

  // Honour the stored ordering (Settings writes both the array order and the
  // sortOrder) and renumber so the next save is deterministic.
  return parsed
    .map((section, index) => ({ section, index }))
    .sort((a, b) => a.section.sortOrder - b.section.sortOrder || a.index - b.index)
    .map(({ section }, index) => ({ ...section, sortOrder: index }))
}

/**
 * The venue's quick-pick preset sections, validated against the 15-minute
 * grid. With an `audience`, only sections shown to that editor are returned
 * (`BOTH` + that audience) and empty groups are dropped; without one every
 * section is returned for the Settings editor.
 */
export function resolveAvailabilityPresets(
  raw: unknown,
  audience?: AvailabilityPresetAudience,
): AvailabilityPresetSection[] {
  const sections = normalisePresetSections(raw)
  if (!audience) return sections
  return sections.filter((section) =>
    (section.audience === 'BOTH' || section.audience === audience) && section.presets.length > 0)
}

/** A preset as an AVAILABLE window ready to add to a day. */
export function presetWindow(preset: AvailabilityPreset): AvailabilityWindow {
  return { type: 'AVAILABLE', startTime: preset.startTime, endTime: preset.endTime }
}

/** Is the preset's whole window already AVAILABLE? Drives the toggle state. */
export function presetIsApplied(windows: AvailabilityWindow[], preset: AvailabilityPreset): boolean {
  const start = minutesOfTime(preset.startTime)
  const end = minutesOfTime(preset.endTime)
  if (end <= start) return false
  const available = normaliseWindows(windows)
    .filter((w) => w.type === 'AVAILABLE')
    .map((w) => [minutesOfTime(w.startTime), minutesOfTime(w.endTime)] as const)
    .sort((a, b) => a[0] - b[0])
  let cursor = start
  for (const [s, e] of available) {
    if (e <= cursor) continue
    if (s > cursor) return false
    cursor = Math.max(cursor, e)
    if (cursor >= end) return true
  }
  return cursor >= end
}

/**
 * Stackable quick-pick toggle. Not applied → add the preset as an AVAILABLE
 * window (the 15-minute normalisation merges it with adjacent AVAILABLE
 * blocks). Fully applied → remove that AVAILABLE coverage again, so tapping a
 * selected pick clears it.
 */
export function togglePresetWindow(windows: AvailabilityWindow[], preset: AvailabilityPreset): AvailabilityWindow[] {
  const start = minutesOfTime(preset.startTime)
  const end = minutesOfTime(preset.endTime)
  if (end <= start) return normaliseWindows(windows)
  if (!presetIsApplied(windows, preset)) return addWindow(windows, presetWindow(preset))

  const remaining: AvailabilityWindow[] = []
  for (const w of normaliseWindows(windows)) {
    const s = minutesOfTime(w.startTime)
    const e = minutesOfTime(w.endTime)
    if (w.type !== 'AVAILABLE' || e <= start || s >= end) {
      remaining.push(w)
      continue
    }
    if (s < start) remaining.push({ ...w, endTime: preset.startTime })
    if (e > end) remaining.push({ ...w, startTime: preset.endTime })
  }
  // A list with no AVAILABLE window is a partial block-out (the rest of the
  // day reads as free), so the removed interval needs an explicit UNAVAILABLE
  // window when it was the last available coverage.
  if (!remaining.some((w) => w.type === 'AVAILABLE')) {
    remaining.push({ type: 'UNAVAILABLE', startTime: preset.startTime, endTime: preset.endTime })
  }
  return autoComplement(remaining)
}
