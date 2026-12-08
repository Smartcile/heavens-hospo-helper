// Pure, client-safe helpers for the approved-time-off "processed" marker
// (#270). Approved time off is also the record that the person must be paid
// holiday pay — or logged in an external system — so a manager stamps each
// approved time-off day once it has been dealt with.
//
// The marker is operational, not payroll: no amounts, no pay codes and no
// external sync. This module owns the state rule, the list filters, the note
// limit, the write-lifecycle comparison and the audit comment wording, so the
// list, the day editor and the routes cannot drift. Prisma-free on purpose:
// the popup renders in the browser.

import { sameAvailability, type AvailabilityComparable } from '@/lib/availability'

export type LeaveProcessingState = 'TO_PROCESS' | 'PROCESSED' | 'NOT_APPLICABLE'
export type LeaveProcessedFilter = 'TO_PROCESS' | 'PROCESSED' | 'ALL'

/** Matches the availability comment cap so a note never exceeds a comment. */
export const LEAVE_NOTE_MAX_LENGTH = 500

export interface LeaveStateLike {
  timeOff?: boolean | null
  status?: string | null
  leaveProcessedAt?: string | null
}

/**
 * The marker's state for one day. Only an APPROVED time-off day is processable;
 * a PENDING/DECLINED declaration or a normal availability day is not the leave
 * record and never appears in the list.
 */
export function leaveProcessingState(row: LeaveStateLike | null | undefined): LeaveProcessingState {
  if (!row?.timeOff || row.status !== 'APPROVED') return 'NOT_APPLICABLE'
  return row.leaveProcessedAt ? 'PROCESSED' : 'TO_PROCESS'
}

/** True when an approved time-off day still needs paying / an external entry. */
export function isLeaveToProcess(row: LeaveStateLike | null | undefined): boolean {
  return leaveProcessingState(row) === 'TO_PROCESS'
}

export interface LeaveRowLike extends LeaveStateLike {
  staffId?: string | null
  /** YYYY-MM-DD */
  date: string
}

export interface LeaveFilters {
  staffId?: string | null
  /** Default TO_PROCESS — the list is a worklist first. */
  processed?: LeaveProcessedFilter | null
  from?: string | null
  to?: string | null
}

/** Person / processed-state / inclusive-window filtering for the leave list. */
export function filterLeaveRows<T extends LeaveRowLike>(rows: T[], filters: LeaveFilters = {}): T[] {
  const processed = filters.processed ?? 'TO_PROCESS'
  return rows.filter((row) => {
    if (filters.staffId && row.staffId !== filters.staffId) return false
    if (filters.from && row.date < filters.from) return false
    if (filters.to && row.date > filters.to) return false
    const state = leaveProcessingState(row)
    // The list is the leave record: a non-approved or non-time-off day is
    // never listed, even with SHOW PROCESSED.
    if (state === 'NOT_APPLICABLE') return false
    if (processed === 'TO_PROCESS' && state !== 'TO_PROCESS') return false
    if (processed === 'PROCESSED' && state !== 'PROCESSED') return false
    return true
  })
}

/** Counts for the toolbar badge and the list header. */
export function summariseLeaveProcessing(
  rows: LeaveStateLike[],
): { total: number; toProcess: number; processed: number } {
  let toProcess = 0
  let processed = 0
  for (const row of rows) {
    const state = leaveProcessingState(row)
    if (state === 'TO_PROCESS') toProcess += 1
    else if (state === 'PROCESSED') processed += 1
  }
  return { total: toProcess + processed, toProcess, processed }
}

/**
 * True when a write changes the day's leave, so a previously stamped processed
 * marker must be cleared. A missing or soft-deleted row is a new day, and a
 * DECLINED row is not leave in force — both count as changed. The comparison
 * reuses `sameAvailability`, whose signature already includes `timeOff`, so an
 * identical write (a lock, a re-tag, a no-op series edit) keeps the marker.
 */
export function leaveContentChanged(
  current: ({ status?: string | null; deletedAt?: Date | string | null } & AvailabilityComparable) | null | undefined,
  next: AvailabilityComparable,
): boolean {
  if (!current) return true
  if (current.status === 'DECLINED') return true
  if (current.deletedAt) return true
  return !sameAvailability(current, next)
}

/** Trim + cap the optional note. An empty note is stored as null. */
export function normaliseLeaveNote(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (!text) return null
  return text.slice(0, LEAVE_NOTE_MAX_LENGTH)
}

/**
 * The SYSTEM comment body recorded for each PROCESS / UNDO action. UNDO only
 * clears the current marker — the comment stays, so "was processed then undone"
 * survives in the day's thread. The whole body is capped at the 500-character
 * comment limit, so a long note is truncated rather than rejected.
 */
export function leaveProcessedCommentBody(action: 'PROCESS' | 'UNDO', note?: string | null): string {
  const base = action === 'PROCESS'
    ? 'TIME OFF PROCESSED — PAID OR ENTERED EXTERNALLY'
    : 'TIME OFF MARKED NOT PROCESSED — BACK ON THE LIST'
  const clean = normaliseLeaveNote(note)
  if (!clean) return base
  const separator = ' — '
  const room = LEAVE_NOTE_MAX_LENGTH - base.length - separator.length
  if (room <= 0) return base
  return `${base}${separator}${clean.slice(0, room)}`
}
