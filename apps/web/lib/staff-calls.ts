// Staff call logging (#665) — client-safe view types, validation and
// formatting. All database work lives in `lib/staff-calls.server.ts`.

import { formatDateTime } from '@/lib/utils'

export const STAFF_CALL_NOTE_MAX = 500
export const STAFF_CALL_FUTURE_TOLERANCE_MS = 5 * 60 * 1000
export const STAFF_CALL_HISTORY_LIMIT = 20

export interface StaffCallView {
  id: string
  /** The person called (the staff directory subject). */
  staffId: string
  /** The caller (worker session staff id). */
  calledById: string
  calledByName: string
  /** ISO timestamp (UTC). */
  calledAt: string
  note: string | null
}

export type StaffCallValidation =
  | { ok: true; calledAt: Date; note: string | null }
  | { ok: false; error: string }

/**
 * Validate a call-log payload. `calledAt` defaults to `now`; an invalid date or
 * one more than 5 minutes in the future is rejected. `note` is trimmed and
 * capped at 500 characters (blank = null).
 */
export function validateStaffCallInput(
  input: { calledAt?: unknown; note?: unknown },
  now: Date = new Date(),
): StaffCallValidation {
  let calledAt = now
  if (input.calledAt !== undefined && input.calledAt !== null && input.calledAt !== '') {
    if (typeof input.calledAt !== 'string') return { ok: false, error: 'CALL TIME IS INVALID' }
    const parsed = new Date(input.calledAt.trim())
    if (Number.isNaN(parsed.getTime())) return { ok: false, error: 'CALL TIME IS INVALID' }
    if (parsed.getTime() > now.getTime() + STAFF_CALL_FUTURE_TOLERANCE_MS) {
      return { ok: false, error: 'CALL TIME CANNOT BE IN THE FUTURE' }
    }
    calledAt = parsed
  }

  let note: string | null = null
  if (input.note !== undefined && input.note !== null) {
    if (typeof input.note !== 'string') return { ok: false, error: 'NOTE IS INVALID' }
    const trimmed = input.note.trim()
    if (trimmed.length > STAFF_CALL_NOTE_MAX) {
      return { ok: false, error: 'NOTE MUST BE 500 CHARACTERS OR LESS' }
    }
    note = trimmed || null
  }

  return { ok: true, calledAt, note }
}

/** Human-friendly local date/time for a stored call timestamp. */
export function staffCallWhen(iso: string): string {
  return formatDateTime(iso)
}

/** Format a Date for an `<input type="datetime-local">` default (local time). */
export function toDatetimeLocalValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`
}
