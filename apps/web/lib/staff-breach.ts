// Staff CONDUCT breach register — pure rules shared by the admin panel, the
// worker app and both route sets. Prisma-free on purpose: the components that
// render a breach are client components and must not drag the pg driver into
// the browser bundle.
//
// Deliberately separate from `lib/breach-notices.ts`: that module is the
// parking / vehicle / infringement TICKET queue (`BreachNotice`), with its own
// WAIVED / DECLINED / PAID lifecycle. A staff breach is a manager's conduct
// record against another person; it is OPEN until RESOLVED, and the subject can
// acknowledge it from their phone.
//
// Adding a breach kind is a library entry, not a migration (same convention as
// `BeoBlock` / `ShiftNote.category`).

import { formatDateDMY } from './date-nav'

export type StaffBreachStatus = 'OPEN' | 'RESOLVED'
export type StaffBreachSource = 'ADMIN' | 'WORKER'
export type StaffBreachSeverity = 'MINOR' | 'SERIOUS' | 'CRITICAL'
export type StaffBreachAction = 'RESOLVE' | 'REOPEN'

export interface StaffBreachOption {
  key: string
  label: string
}

/** Kind registry — the stored value is the key. */
export const STAFF_BREACH_KINDS: StaffBreachOption[] = [
  { key: 'ATTENDANCE', label: 'ATTENDANCE / LATENESS' },
  { key: 'UNIFORM', label: 'UNIFORM / PRESENTATION' },
  { key: 'SAFETY', label: 'SAFETY' },
  { key: 'FOOD_SAFETY', label: 'FOOD SAFETY' },
  { key: 'SERVICE', label: 'CUSTOMER SERVICE' },
  { key: 'CONDUCT', label: 'CONDUCT' },
  { key: 'POLICY', label: 'POLICY / PROCEDURE' },
  { key: 'OTHER', label: 'OTHER' },
]

/** Severity registry — the stored value is the key. */
export const STAFF_BREACH_SEVERITIES: StaffBreachOption[] = [
  { key: 'MINOR', label: 'MINOR' },
  { key: 'SERIOUS', label: 'SERIOUS' },
  { key: 'CRITICAL', label: 'CRITICAL' },
]

export const STAFF_BREACH_STATUSES: StaffBreachStatus[] = ['OPEN', 'RESOLVED']

export const STAFF_BREACH_SUMMARY_MAX = 160
export const STAFF_BREACH_DETAIL_MAX = 2000
export const STAFF_BREACH_NOTE_MAX = 1000

const DAY_KEY_RE = /^\d{4}-\d{2}-\d{2}$/

/** True when `value` is a real YYYY-MM-DD calendar day (no month/day rollover). */
export function isDayKey(value: string): boolean {
  if (!DAY_KEY_RE.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

/** UTC day key for "today" — callers pass the venue-local day where they can. */
export function todayKey(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10)
}

/** A stored `@db.Date` / ISO string rendered as a YYYY-MM-DD key. */
export function dayKeyOf(value: string | Date): string {
  return typeof value === 'string' ? value.slice(0, 10) : value.toISOString().slice(0, 10)
}

/** "2026-11-12" or a Date → "12-11-2026" (day-first, never US ordering). */
export function describeBreachDate(value: string | Date): string {
  return formatDateDMY(dayKeyOf(value))
}

/**
 * The venue-local calendar day (YYYY-MM-DD) for a timestamp. `occurredOn` is a
 * true @db.Date and needs no conversion; an ACK / RESOLVE *instant* does — a
 * 9am NZDT action is still the previous UTC day, and must render as today.
 * An unknown zone falls back to UTC rather than throwing inside a render.
 */
export function dayKeyInTimeZone(
  value: string | Date,
  timeZone?: string | null,
): string {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone || 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date)
    const year = parts.find((part) => part.type === 'year')?.value
    const month = parts.find((part) => part.type === 'month')?.value
    const day = parts.find((part) => part.type === 'day')?.value
    if (year && month && day) return `${year}-${month}-${day}`
  } catch {
    // Invalid IANA zone — fall through to UTC.
  }
  return date.toISOString().slice(0, 10)
}

/** An ACK / RESOLVE instant rendered as the venue-local day, day-first. */
export function describeBreachInstant(
  value: string | Date,
  timeZone?: string | null,
): string {
  const key = dayKeyInTimeZone(value, timeZone)
  return key ? formatDateDMY(key) : ''
}

export function isStaffBreachKind(value: unknown): value is string {
  return typeof value === 'string' && STAFF_BREACH_KINDS.some((k) => k.key === value)
}

export function isStaffBreachSeverity(value: unknown): value is StaffBreachSeverity {
  return typeof value === 'string' && STAFF_BREACH_SEVERITIES.some((s) => s.key === value)
}

export function isStaffBreachStatus(value: unknown): value is StaffBreachStatus {
  return value === 'OPEN' || value === 'RESOLVED'
}

export function staffBreachKindLabel(kind: string): string {
  return STAFF_BREACH_KINDS.find((k) => k.key === kind)?.label ?? 'OTHER'
}

export function staffBreachSeverityLabel(severity: string): string {
  return STAFF_BREACH_SEVERITIES.find((s) => s.key === severity)?.label ?? 'MINOR'
}

export function staffBreachStatusLabel(status: string): string {
  return status === 'RESOLVED' ? 'RESOLVED' : 'OPEN'
}

export function staffBreachAckLabel(row: { acknowledgedAt: string | Date | null }): string {
  return row.acknowledgedAt ? 'ACKED' : 'NOT ACKED'
}

export interface StaffBreachInput {
  staffId?: unknown
  kind?: unknown
  severity?: unknown
  occurredOn?: unknown
  summary?: unknown
  detail?: unknown
  linkedGuideId?: unknown
}

export interface StaffBreachValues {
  staffId: string
  kind: string
  severity: StaffBreachSeverity
  /** YYYY-MM-DD — stored in a @db.Date column at UTC midnight. */
  occurredOn: string
  /** ALL CAPS, one line. */
  summary: string
  detail: string | null
  linkedGuideId: string | null
}

export type StaffBreachValidation =
  | { ok: true; value: StaffBreachValues }
  | { ok: false; error: string }

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function optionalText(value: unknown, max: number): string | null {
  const clean = text(value)
  return clean ? clean.slice(0, max) : null
}

/**
 * Validate + normalise a breach record. Mandatory: subject, kind, severity,
 * occurred date and summary. Detail and the correction guide stay optional.
 * `source` / `reportedById` / `status` are NOT part of the input — the server
 * stamps them, so a request body can never spoof where a breach came from.
 */
export function normaliseBreachInput(
  input: StaffBreachInput,
  options: { today?: string } = {},
): StaffBreachValidation {
  const staffId = text(input.staffId)
  if (!staffId) return { ok: false, error: 'CHOOSE A STAFF MEMBER' }

  const rawKind = text(input.kind).toUpperCase()
  if (!rawKind) return { ok: false, error: 'CHOOSE A BREACH TYPE' }
  if (!isStaffBreachKind(rawKind)) return { ok: false, error: 'CHOOSE A BREACH TYPE' }

  const rawSeverity = text(input.severity).toUpperCase()
  if (!rawSeverity) return { ok: false, error: 'CHOOSE A SEVERITY' }
  if (!isStaffBreachSeverity(rawSeverity)) return { ok: false, error: 'CHOOSE A SEVERITY' }

  const occurredOn = text(input.occurredOn)
  if (!isDayKey(occurredOn)) return { ok: false, error: 'A VALID BREACH DATE IS REQUIRED' }
  const today = isDayKey(options.today ?? '') ? (options.today as string) : todayKey()
  if (occurredOn > today) return { ok: false, error: 'THE BREACH DATE CANNOT BE IN THE FUTURE' }

  const summary = text(input.summary).toUpperCase()
  if (!summary) return { ok: false, error: 'ADD A SHORT SUMMARY OF THE BREACH' }
  if (summary.length > STAFF_BREACH_SUMMARY_MAX) {
    return { ok: false, error: `THE SUMMARY MUST BE ${STAFF_BREACH_SUMMARY_MAX} CHARACTERS OR LESS` }
  }

  const detail = optionalText(input.detail, STAFF_BREACH_DETAIL_MAX)
  if (text(input.detail).length > STAFF_BREACH_DETAIL_MAX) {
    return { ok: false, error: `THE DETAIL MUST BE ${STAFF_BREACH_DETAIL_MAX} CHARACTERS OR LESS` }
  }

  return {
    ok: true,
    value: {
      staffId,
      kind: rawKind,
      severity: rawSeverity,
      occurredOn,
      summary,
      detail,
      linkedGuideId: optionalText(input.linkedGuideId, 100),
    },
  }
}

/**
 * Lifecycle: OPEN → RESOLVED (with a note) and RESOLVED → OPEN (REOPEN).
 * Anything else is a 409. ACK is recorded independently and never changes the
 * status, so a manager can resolve without waiting for the subject.
 */
export function canTransitionBreach(status: string, action: StaffBreachAction): boolean {
  if (action === 'RESOLVE') return status === 'OPEN'
  return status === 'RESOLVED'
}

/** Null when the transition is allowed, otherwise the 409 message. */
export function breachTransitionError(status: string, action: StaffBreachAction): string | null {
  if (canTransitionBreach(status, action)) return null
  return action === 'RESOLVE' ? 'THIS BREACH IS ALREADY RESOLVED' : 'THIS BREACH IS ALREADY OPEN'
}

export interface StaffBreachFilters {
  status?: StaffBreachStatus
  kind?: string
  severity?: StaffBreachSeverity
  staffId?: string
  /** Inclusive YYYY-MM-DD bounds. */
  from?: string
  to?: string
}

/** Anything with a `.get(key)` — URLSearchParams or a Next.js search-params map. */
export interface BreachFilterSource {
  get(key: string): string | null | undefined
}

/** Parse + validate the list filters, dropping anything unrecognised. */
export function parseBreachFilters(params: BreachFilterSource): StaffBreachFilters {
  const filters: StaffBreachFilters = {}

  const status = (params.get('status') ?? '').trim().toUpperCase()
  if (isStaffBreachStatus(status)) filters.status = status

  const kind = (params.get('kind') ?? '').trim().toUpperCase()
  if (isStaffBreachKind(kind)) filters.kind = kind

  const severity = (params.get('severity') ?? '').trim().toUpperCase()
  if (isStaffBreachSeverity(severity)) filters.severity = severity

  const staffId = (params.get('staffId') ?? '').trim()
  if (staffId) filters.staffId = staffId

  const from = (params.get('from') ?? '').trim()
  const to = (params.get('to') ?? '').trim()
  if (isDayKey(from)) filters.from = from
  if (isDayKey(to)) filters.to = to
  // A reversed range is a typo, not an empty result — swap it.
  if (filters.from && filters.to && filters.from > filters.to) {
    const swap = filters.from
    filters.from = filters.to
    filters.to = swap
  }

  return filters
}

interface BreachSortable {
  status: string
  occurredOn: string | Date
  createdAt: string | Date
}

/**
 * OPEN first (the work still to do), then most recent occurrence, then newest
 * record. Stable for equal rows so a re-render never reshuffles the list.
 */
export function sortBreaches<T extends BreachSortable>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => {
    const aOpen = a.status === 'OPEN' ? 0 : 1
    const bOpen = b.status === 'OPEN' ? 0 : 1
    if (aOpen !== bOpen) return aOpen - bOpen
    const aDay = dayKeyOf(a.occurredOn)
    const bDay = dayKeyOf(b.occurredOn)
    if (aDay !== bDay) return aDay < bDay ? 1 : -1
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  })
}

/** One-line list summary: `SAFETY · SERIOUS · 12-11-2026 · OPEN · NOT ACKED`. */
export function breachSummary(row: {
  kind: string
  severity: string
  occurredOn: string | Date
  status: string
  acknowledgedAt: string | Date | null
}): string {
  return [
    staffBreachKindLabel(row.kind),
    staffBreachSeverityLabel(row.severity),
    describeBreachDate(row.occurredOn),
    staffBreachStatusLabel(row.status),
    staffBreachAckLabel(row),
  ].join(' · ')
}
