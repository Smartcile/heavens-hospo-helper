// Calendar notifications — the pure brain (Phase 1 of #269).
//
// A notification is a dated calendar placement over an ordinary Notice. The
// Notice owns title/body/targeting/ack; the wrapper owns kind, date range,
// recurrence, location and visibility. Nothing here imports Prisma, so the
// admin form, both calendar routes and the tests share one set of rules.
//
// Visibility semantics:
//   EVERYONE  → the notice's own targeting (audiences + explicit people).
//   MANAGERS  → only managers/admins matching the chosen audiences are resolved
//               into NoticeRecipient rows; NO NoticeAudience is written (the
//               notice OR semantics would otherwise leak it to the whole dept).
//   ADMIN     → only admins.
// An explicit person must be eligible for the chosen visibility, and a person
// who is not active at the venue is rejected — never silently dropped.

import { isValidTime } from '@/lib/calendar'
import type { NoticeAudienceKind, NoticeAudienceRow } from '@/lib/notice-audience'
import {
  describeRecurrence,
  expandRrule,
  occurrenceDurationMs,
} from '@/lib/recurrence'

export type CalendarNotificationKind = 'ACCESS_CLOSURE' | 'ACTIVATION' | 'NOTICE'
export type CalendarVisibilityValue = 'EVERYONE' | 'MANAGERS' | 'ADMIN'

export interface CalendarNotificationKindDef {
  key: CalendarNotificationKind
  label: string
  glyph: string
  tone: 'danger' | 'success' | 'default'
}

/** Code, not schema: a new kind is a library entry, not a migration. */
export const CALENDAR_NOTIFICATION_KINDS: CalendarNotificationKindDef[] = [
  { key: 'ACCESS_CLOSURE', label: 'ACCESS CLOSURE', glyph: '▬', tone: 'danger' },
  { key: 'ACTIVATION', label: 'ACTIVATION', glyph: '▬', tone: 'success' },
  { key: 'NOTICE', label: 'NOTICE', glyph: '▬', tone: 'default' },
]

export const CALENDAR_VISIBILITIES: { value: CalendarVisibilityValue; label: string }[] = [
  { value: 'EVERYONE', label: 'EVERYONE TARGETED' },
  { value: 'MANAGERS', label: 'MANAGERS ONLY' },
  { value: 'ADMIN', label: 'ADMIN ONLY' },
]

export function calendarNotificationKind(key: string | null | undefined): CalendarNotificationKindDef {
  return CALENDAR_NOTIFICATION_KINDS.find((k) => k.key === key) ?? CALENDAR_NOTIFICATION_KINDS[2]
}

export function notificationVisibleToRole(
  visibility: CalendarVisibilityValue,
  role: string | null | undefined,
): boolean {
  if (visibility === 'ADMIN') return role === 'ADMIN'
  if (visibility === 'MANAGERS') return role === 'ADMIN' || role === 'MANAGER'
  return true
}

// --- form field builder -----------------------------------------------------

export type NoticePriorityValue = 'INFO' | 'IMPORTANT' | 'URGENT'
const PRIORITIES: NoticePriorityValue[] = ['INFO', 'IMPORTANT', 'URGENT']
const VISIBILITIES: CalendarVisibilityValue[] = ['EVERYONE', 'MANAGERS', 'ADMIN']
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function trim(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function validDate(value: string): boolean {
  return DATE_RE.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
}

function upper(value: unknown): string {
  return trim(value).toUpperCase()
}

export interface CalendarNotificationFields {
  kind: CalendarNotificationKind
  title: string
  body: string
  priority: NoticePriorityValue
  pinned: boolean
  requiresAck: boolean
  startsAt: Date
  /** End of the base occurrence (the last day at 23:59 for an all-day block). */
  endsAt: Date | null
  allDay: boolean
  location: string | null
  visibility: CalendarVisibilityValue
  recurrenceRule: string | null
  /** When the linked Notice should retire; null = until it is deleted. */
  noticeEndsAt: Date | null
}

export interface CalendarNotificationInput {
  kind?: unknown
  title?: unknown
  body?: unknown
  priority?: unknown
  pinned?: unknown
  requiresAck?: unknown
  date?: unknown
  startTime?: unknown
  endTime?: unknown
  endDate?: unknown
  allDay?: unknown
  location?: unknown
  visibility?: unknown
  recurrenceRule?: unknown
}

export type CalendarNotificationFieldsResult =
  | { ok: true; value: CalendarNotificationFields }
  | { ok: false; error: string }

/**
 * Validate a notification form payload and build the persisted Notice + wrapper
 * fields. Times are venue-local wall clock stored in UTC fields (the
 * staff-event/manual-event convention).
 */
export function buildCalendarNotificationFields(
  input: CalendarNotificationInput,
): CalendarNotificationFieldsResult {
  const title = trim(input.title)
  if (!title) return { ok: false, error: 'TITLE IS REQUIRED' }
  const body = trim(input.body)
  if (!body) return { ok: false, error: 'BODY IS REQUIRED' }

  const kindRaw = upper(input.kind) || 'NOTICE'
  if (!CALENDAR_NOTIFICATION_KINDS.some((k) => k.key === kindRaw)) {
    return { ok: false, error: 'UNKNOWN NOTIFICATION KIND' }
  }
  const kind = kindRaw as CalendarNotificationKind

  const date = trim(input.date)
  if (!validDate(date)) return { ok: false, error: 'A VALID DATE IS REQUIRED' }

  const endDateInput = trim(input.endDate)
  const endDate = endDateInput || date
  if (endDateInput && !validDate(endDateInput)) return { ok: false, error: 'THE END DATE IS INVALID' }
  if (endDate < date) return { ok: false, error: 'THE END DATE IS BEFORE THE START DATE' }

  const allDay = !!input.allDay
  const startsAt = new Date(`${date}T${allDay ? '00:00' : trim(input.startTime)}:00Z`)
  let endsAt: Date | null

  if (allDay) {
    endsAt = new Date(`${endDate}T23:59:00Z`)
  } else {
    if (!isValidTime(trim(input.startTime))) {
      return { ok: false, error: 'A VALID START TIME IS REQUIRED' }
    }
    const endTime = trim(input.endTime)
    if (!isValidTime(endTime)) return { ok: false, error: 'A VALID END TIME IS REQUIRED' }
    endsAt = new Date(`${endDate}T${endTime}:00Z`)
    // An end at or before the start only rolls to the next day on a same-day
    // event; an explicit later end date says where it closes.
    if (endDate === date && endsAt.getTime() <= startsAt.getTime()) {
      endsAt = new Date(endsAt.getTime() + 86_400_000)
    }
  }

  const visibilityRaw = upper(input.visibility) || 'EVERYONE'
  if (!VISIBILITIES.includes(visibilityRaw as CalendarVisibilityValue)) {
    return { ok: false, error: 'UNKNOWN VISIBILITY' }
  }
  const visibility = visibilityRaw as CalendarVisibilityValue

  const priorityRaw = upper(input.priority) || 'INFO'
  if (!PRIORITIES.includes(priorityRaw as NoticePriorityValue)) {
    return { ok: false, error: 'UNKNOWN PRIORITY' }
  }

  const recurrence = normaliseRecurrenceRule(input.recurrenceRule)
  if (!recurrence.ok) return recurrence

  const noticeEndsAt = notificationNoticeEndsAt({
    startsAt,
    endsAt,
    recurrenceRule: recurrence.rule,
  })

  return {
    ok: true,
    value: {
      kind,
      title,
      body,
      priority: priorityRaw as NoticePriorityValue,
      pinned: !!input.pinned,
      requiresAck: !!input.requiresAck,
      startsAt,
      endsAt,
      allDay,
      location: trim(input.location) || null,
      visibility,
      recurrenceRule: recurrence.rule,
      noticeEndsAt,
    },
  }
}

/**
 * The linked Notice's end: the base range end for a one-off, the series end for
 * a recurring notification and null for an infinite rule (active until deleted).
 */
export function notificationNoticeEndsAt(input: {
  startsAt: Date
  endsAt: Date | null
  recurrenceRule: string | null
}): Date | null {
  const { startsAt, endsAt, recurrenceRule } = input
  if (!recurrenceRule) return endsAt

  const duration = occurrenceDurationMs(startsAt, endsAt)
  const parsed = parseRruleParts(recurrenceRule)
  if (!parsed) return endsAt

  if (parsed.until) {
    const untilEnd = new Date(parsed.until.getTime())
    untilEnd.setUTCHours(23, 59, 0, 0)
    const baseEnd = endsAt ?? startsAt
    return untilEnd.getTime() > baseEnd.getTime() ? untilEnd : baseEnd
  }

  if (parsed.count) {
    // COUNT is consumed from the series start. This bound covers every emitted
    // occurrence (weekly BYDAY can emit up to 7 per week), so the last expanded
    // date is the real last occurrence — never a capped earlier date. If the
    // expansion somehow falls short, treat the end as indefinite rather than
    // claiming a wrong final date.
    const spanDays = parsed.freq === 'WEEKLY'
      ? parsed.count * parsed.interval * 7 + 1
      : parsed.count * parsed.interval + 1
    const bound = new Date(startsAt.getTime() + spanDays * 86_400_000)
    const occurrences = expandRrule(startsAt, recurrenceRule, startsAt, bound)
    if (occurrences.length < parsed.count) return null
    const last = occurrences[occurrences.length - 1]
    if (!last) return endsAt
    return new Date(last.getTime() + duration)
  }

  // Infinite rule — the notice stays active until the notification is deleted.
  return null
}

// --- recurrence builder -----------------------------------------------------

export interface RecurrenceBuilder {
  mode: 'NONE' | 'DAILY' | 'WEEKLY'
  interval: number
  /** Weekly only: 0=Sun … 6=Sat. */
  byDay: number[]
  /** Blank = no end. */
  until: string
}

const DAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']

/** Serialise the simple form builder into the RRULE subset. */
export function buildRecurrenceRule(builder: RecurrenceBuilder): string | null {
  if (builder.mode === 'NONE') return null
  const interval = Math.max(1, Math.floor(builder.interval) || 1)
  if (interval > 52) return null
  const parts = [`FREQ=${builder.mode}`]
  if (interval > 1) parts.push(`INTERVAL=${interval}`)
  if (builder.mode === 'WEEKLY') {
    const days = [...new Set(builder.byDay)]
      .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
      .sort((a, b) => a - b)
      .map((d) => DAY_CODES[d])
    if (days.length === 0) return null
    parts.push(`BYDAY=${days.join(',')}`)
  }
  const until = builder.until.trim()
  if (until) {
    if (!validDate(until)) return null
    parts.push(`UNTIL=${until.replace(/-/g, '')}`)
  }
  return parts.join(';')
}

/** Read an RRULE back into the simple builder (edit form). */
export function parseRecurrenceBuilder(rule: string | null | undefined): RecurrenceBuilder {
  const empty: RecurrenceBuilder = { mode: 'NONE', interval: 1, byDay: [], until: '' }
  const parsed = parseRruleParts(rule)
  if (!parsed) return empty
  if (parsed.freq !== 'DAILY' && parsed.freq !== 'WEEKLY') return empty
  return {
    mode: parsed.freq,
    interval: parsed.interval,
    byDay: parsed.byDay,
    until: parsed.until ? parsed.until.toISOString().slice(0, 10) : '',
  }
}

interface ParsedRrule {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY'
  interval: number
  byDay: number[]
  until: Date | null
  count: number | null
}

function parseRruleParts(rule: string | null | undefined): ParsedRrule | null {
  const text = (rule ?? '').trim()
  if (!text) return null
  const parts: Record<string, string> = {}
  for (const part of text.split(';')) {
    const eq = part.indexOf('=')
    if (eq !== -1) parts[part.slice(0, eq).toUpperCase()] = part.slice(eq + 1).toUpperCase()
  }
  const freq = parts.FREQ as ParsedRrule['freq'] | undefined
  if (!freq || !['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(freq)) return null
  const interval = Math.max(1, parseInt(parts.INTERVAL ?? '1', 10) || 1)
  const byDay = (parts.BYDAY ?? '')
    .split(',')
    .map((d) => DAY_CODES.indexOf(d.replace(/^[+-]?\d+/, '')))
    .filter((d) => d >= 0)
  let until: Date | null = null
  if (parts.UNTIL) {
    const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2}))?(Z)?$/.exec(parts.UNTIL)
    if (!m) return null
    until = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], m[4] ? +m[4] : 0, m[5] ? +m[5] : 0, m[6] ? +m[6] : 0))
  }
  let count: number | null = null
  if (parts.COUNT) {
    count = parseInt(parts.COUNT, 10)
    if (!Number.isFinite(count) || count < 1) return null
  }
  return { freq, interval, byDay, until, count }
}

export type RecurrenceRuleResult =
  | { ok: true; rule: string | null }
  | { ok: false; error: string }

/**
 * Validate a submitted RRULE against the notification subset and return a
 * canonical (uppercase) rule. Blank means one-off.
 */
export function normaliseRecurrenceRule(raw: unknown): RecurrenceRuleResult {
  const text = trim(raw)
  if (!text) return { ok: true, rule: null }
  const parsed = parseRruleParts(text)
  if (!parsed) return { ok: false, error: 'THE RECURRENCE RULE IS INVALID' }
  if (parsed.freq !== 'DAILY' && parsed.freq !== 'WEEKLY') {
    return { ok: false, error: 'ONLY DAILY OR WEEKLY REPEATS ARE SUPPORTED' }
  }
  if (parsed.interval > 52) {
    return { ok: false, error: 'A REPEAT CANNOT BE MORE THAN 52 DAYS OR WEEKS APART' }
  }
  if (parsed.byDay.length > 0 && parsed.freq !== 'WEEKLY') {
    return { ok: false, error: 'BYDAY ONLY APPLIES TO A WEEKLY REPEAT' }
  }
  if (parsed.count && parsed.until) {
    return { ok: false, error: 'USE EITHER AN END DATE OR A COUNT, NOT BOTH' }
  }
  if (parsed.count && parsed.count > 500) return { ok: false, error: 'A REPEAT CAN RUN AT MOST 500 TIMES' }

  const parts = [`FREQ=${parsed.freq}`]
  if (parsed.interval > 1) parts.push(`INTERVAL=${parsed.interval}`)
  if (parsed.byDay.length > 0) {
    parts.push(`BYDAY=${[...new Set(parsed.byDay)].sort((a, b) => a - b).map((d) => DAY_CODES[d]).join(',')}`)
  }
  if (parsed.until) parts.push(`UNTIL=${parsed.until.toISOString().slice(0, 10).replace(/-/g, '')}`)
  if (parsed.count) parts.push(`COUNT=${parsed.count}`)
  return { ok: true, rule: parts.join(';') }
}

// --- target resolution ------------------------------------------------------

export interface NotificationAudienceStaff {
  id: string
  role: string
  departmentId: string | null
  sectionIds: ReadonlySet<string>
  positionIds: ReadonlySet<string>
}

export interface NotificationTargets {
  audiences: NoticeAudienceRow[]
  recipientIds: string[]
}

export type NotificationTargetsResult =
  | { ok: true; value: NotificationTargets }
  | { ok: false; error: string; invalidStaffIds: string[] }

function audienceMatches(person: NotificationAudienceStaff, audiences: readonly NoticeAudienceRow[]): boolean {
  return audiences.some(
    (a) =>
      (a.kind === 'DEPARTMENT' && person.departmentId === a.targetId) ||
      (a.kind === 'SECTION' && person.sectionIds.has(a.targetId)) ||
      (a.kind === 'POSITION' && person.positionIds.has(a.targetId)),
  )
}

function roleEligible(visibility: CalendarVisibilityValue, role: string): boolean {
  if (visibility === 'ADMIN') return role === 'ADMIN'
  if (visibility === 'MANAGERS') return role === 'ADMIN' || role === 'MANAGER'
  return true
}

/**
 * Resolve who the notice is delivered to for a visibility.
 *
 * - EVERYONE keeps the notice's own targeting (audiences + explicit people).
 * - MANAGERS / ADMIN write recipients only. An explicit person must be eligible
 *   for that visibility, so a floor staff member cannot be leaked a
 *   manager-only closure. Invalid people are reported, never dropped.
 */
export function buildNotificationRecipients(
  visibility: CalendarVisibilityValue,
  audiences: readonly NoticeAudienceRow[],
  explicitStaffIds: readonly string[],
  staff: readonly NotificationAudienceStaff[],
): NotificationTargetsResult {
  const byId = new Map(staff.map((s) => [s.id, s]))
  const explicit = [...new Set(explicitStaffIds.map((id) => id.trim()).filter(Boolean))]
  const missing = explicit.filter((id) => !byId.has(id))
  if (missing.length > 0) {
    return {
      ok: false,
      error: 'ONE OR MORE PEOPLE ARE NOT ACTIVE STAFF AT THIS VENUE',
      invalidStaffIds: missing,
    }
  }

  if (visibility === 'EVERYONE') {
    return {
      ok: true,
      value: { audiences: [...audiences], recipientIds: explicit.sort() },
    }
  }

  const ineligible = explicit.filter((id) => {
    const person = byId.get(id)
    return !person || !roleEligible(visibility, person.role)
  })
  if (ineligible.length > 0) {
    return {
      ok: false,
      error:
        visibility === 'ADMIN'
          ? 'AN ADMIN-ONLY NOTIFICATION CAN ONLY TARGET ADMINS'
          : 'A MANAGERS-ONLY NOTIFICATION CAN ONLY TARGET MANAGERS AND ADMINS',
      invalidStaffIds: ineligible,
    }
  }

  const pool = staff.filter((s) => roleEligible(visibility, s.role))
  // An explicit list with no audiences is the target. Falling back to the whole
  // eligible pool here would widen a manager-only edit on every re-save, because
  // MANAGERS/ADMIN never persist audiences.
  const audienceMatched = audiences.length === 0
    ? (explicit.length > 0 ? [] : pool)
    : pool.filter((s) => audienceMatches(s, audiences))
  const recipientIds = [...new Set([...audienceMatched.map((s) => s.id), ...explicit])].sort()
  if (recipientIds.length === 0) {
    // No recipients + no audiences would make the Notice whole-venue, which
    // would leak a manager-only closure to the floor. Refuse instead.
    return {
      ok: false,
      error:
        visibility === 'ADMIN'
          ? 'NO ADMINS MATCH THIS TARGET — ADJUST THE AUDIENCE'
          : 'NO MANAGERS OR ADMINS MATCH THIS TARGET — ADJUST THE AUDIENCE',
      invalidStaffIds: [],
    }
  }
  return { ok: true, value: { audiences: [], recipientIds } }
}

// --- occurrence expansion ---------------------------------------------------

export interface CalendarNotificationLike {
  startsAt: Date
  endsAt?: Date | null
  recurrenceRule?: string | null
}

export interface CalendarNotificationOccurrence {
  startsAt: Date
  endsAt: Date | null
}

/**
 * Occurrences overlapping [windowStart, windowEnd]. A recurring block keeps the
 * first occurrence's duration; an infinite rule is bounded by the window.
 */
export function calendarNotificationOccurrences(
  notification: CalendarNotificationLike,
  windowStart: Date,
  windowEnd: Date,
): CalendarNotificationOccurrence[] {
  const duration = occurrenceDurationMs(notification.startsAt, notification.endsAt)
  const rule = notification.recurrenceRule?.trim()

  if (!rule) {
    const end = notification.endsAt ?? notification.startsAt
    if (notification.startsAt.getTime() > windowEnd.getTime()) return []
    if (end.getTime() < windowStart.getTime()) return []
    return [{ startsAt: notification.startsAt, endsAt: notification.endsAt ?? null }]
  }

  // Include an occurrence that starts just before the window but extends into it.
  const expandStart = new Date(windowStart.getTime() - duration)
  return expandRrule(notification.startsAt, rule, expandStart, windowEnd)
    .filter((start) => start.getTime() + duration >= windowStart.getTime())
    .map((start) => ({
      startsAt: start,
      endsAt: notification.endsAt ? new Date(start.getTime() + duration) : null,
    }))
}

/** Human label for the wrapper, e.g. "EVERY WEEK ON MON · UNTIL 12-11-2026". */
export function describeNotificationRecurrence(notification: CalendarNotificationLike): string | null {
  return describeRecurrence(notification.recurrenceRule, notification.startsAt)
}

export type { NoticeAudienceKind, NoticeAudienceRow }
