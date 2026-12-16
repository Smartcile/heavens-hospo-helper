// Staff-event email importer — pure copy-paste-LLM prompt + tolerant parser.
// The admin pastes an email into an external LLM, then pastes the JSON answer
// back. Rows are previewed/edited before the route creates DRAFT events.

import { extractJsonBlock, normaliseMenuName } from '@/lib/menu-import'
import { normaliseImportKey } from './similarity'
import type { ImportExisting, ImportIssue, ImportParseResult, ImportRow } from './types'

export interface StaffEventImportValues {
  title: string
  date: string // YYYY-MM-DD
  /** Closing day for a multi-day event; "" = the same day as `date`. */
  endDate: string
  startTime: string // HH:mm ("" for all-day)
  endTime: string // HH:mm ("" for all-day)
  allDay: boolean
  location: string
  description: string
  attendanceRequired: boolean
  allowMaybe: boolean
  requireDeclineReason: boolean
  audienceKind: 'DEPARTMENT' | 'SECTION' | 'POSITION' | null
  audienceName: string | null
}

export function buildStaffEventImportPrompt({ venueName }: { venueName?: string } = {}): string {
  const venue = venueName?.trim() ? ` for ${venueName.trim()}` : ''
  return [
    `I'm importing a staff attendance event${venue} into a hospitality system.`,
    `Read the email or document and return STRICT JSON in one fenced \`\`\`json block.`,
    `Do not add commentary outside the block.`,
    ``,
    `JSON shape:`,
    `{`,
    `  "event": {`,
    `    "title": "TEAM BRIEFING",`,
    `    "date": "2026-11-12",`,
    `    "endDate": "",`,
    `    "startTime": "18:00",`,
    `    "endTime": "20:00",`,
    `    "allDay": false,`,
    `    "location": "FUNCTION ROOM",`,
    `    "description": "Monthly all-staff briefing.",`,
    `    "attendanceRequired": true,`,
    `    "allowMaybe": true,`,
    `    "requireDeclineReason": false,`,
    `    "audience": "KITCHEN"`,
    `  }`,
    `}`,
    ``,
    `Rules:`,
    `- title and audience names are UPPERCASE, exactly as the venue uses them.`,
    `- date is YYYY-MM-DD. Times are 24-hour HH:mm — convert an AM/PM time ("5:00 PM" is "17:00").`,
    `- A time range in the email ("5:00 PM - 7:00 PM", "18:00-20:00") is one startTime and one endTime. Never put the whole range in one field.`,
    `- endDate is YYYY-MM-DD and is ONLY for an event that closes on a later day. Leave it blank for a same-day event.`,
    `- allDay replaces the times; leave startTime and endTime out for an all-day event.`,
    `- If the email gives no end time, leave endTime out rather than inventing one.`,
    `- audience is optional. Prefix it with "DEPARTMENT:", "SECTION:" or "POSITION:" when the kind is not obvious, e.g. "POSITION: DUTY MANAGER".`,
    `- attendanceRequired, allowMaybe and requireDeclineReason are true or false.`,
    `- description is plain text. Never invent a date, time, place or audience that is not in the email.`,
    `- If the email contains several events, return only the first and say so in the description.`,
  ].join('\n')
}

function toStringValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function toBool(value: unknown): boolean {
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') return ['TRUE', 'YES', '1'].includes(value.trim().toUpperCase())
  return false
}

function datePart(value: string): string {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})/)
  return match ? `${match[1]}-${match[2]}-${match[3]}` : ''
}

/**
 * Every clock time in a value, AM/PM aware: "5:00 PM" → 17:00, "5pm" → 17:00,
 * "18:00" → 18:00, "7 PM - 9 PM" → [19:00, 21:00]. Twelve-hour answers used to
 * land 12 hours out (or blank), which made a correct email look like it had no
 * end time at all.
 */
function timesIn(value: string): string[] {
  if (!value) return []
  // An ISO date-time collapses to its time part first: the date's own digits
  // ("2026-11-12") must never be read as a clock time.
  const iso = value.match(/T(\d{2}):(\d{2})/)
  const source = iso ? `${iso[1]}:${iso[2]}` : value
  const out: string[] = []
  // A clock time needs a colon or a meridiem — a bare pair of digits is a date.
  const re = /(\d{1,2}):(\d{2})\s*(am|pm)?|(\d{1,2})\s*(am|pm)/gi
  let match: RegExpExecArray | null
  while ((match = re.exec(source)) !== null) {
    let hour = Number(match[1] ?? match[4])
    const minute = match[1] ? Number(match[2]) : 0
    const suffix = (match[3] ?? match[5] ?? '').toLowerCase()
    if (suffix === 'pm' && hour < 12) hour += 12
    if (suffix === 'am' && hour === 12) hour = 0
    if (!Number.isFinite(hour) || !Number.isFinite(minute)) continue
    if (hour > 23 || minute > 59) continue
    out.push(`${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`)
  }
  return out
}

/**
 * A timed event with a start but no end defaults to start + 1 hour. Always a
 * visible WARNING in the preview — the operator can edit it before importing —
 * so an email that only names a start still produces a usable event instead of
 * a dead-end SKIP.
 */
export function defaultEndTime(startTime: string): string {
  const match = startTime.match(/^(\d{1,2}):(\d{2})$/)
  if (!match) return ''
  const total = (Number(match[1]) * 60 + Number(match[2]) + 60) % (24 * 60)
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

function parseAudience(source: Record<string, unknown>): { kind: StaffEventImportValues['audienceKind']; name: string | null } {
  const raw = toStringValue(source.audience ?? source.audienceName)
  if (raw) {
    const prefixed = raw.match(/^(DEPARTMENT|SECTION|POSITION)\s*:\s*(.+)$/i)
    if (prefixed) {
      return { kind: prefixed[1].toUpperCase() as StaffEventImportValues['audienceKind'], name: prefixed[2].trim().toUpperCase() }
    }
    return { kind: null, name: raw.toUpperCase() }
  }
  const department = toStringValue(source.department)
  if (department) return { kind: 'DEPARTMENT', name: department.toUpperCase() }
  const section = toStringValue(source.section)
  if (section) return { kind: 'SECTION', name: section.toUpperCase() }
  const position = toStringValue(source.position)
  if (position) return { kind: 'POSITION', name: position.toUpperCase() }
  return { kind: null, name: null }
}

function parseEvent(source: Record<string, unknown>, index: number): { row?: ImportRow<StaffEventImportValues>; issues: ImportIssue[] } {
  const issues: ImportIssue[] = []
  const id = `e${index}`
  const title = normaliseMenuName(source.title ?? source.name)
  if (!title) {
    return { issues: [{ code: 'STAFF_EVENT_TITLE_MISSING', severity: 'ERROR', rowId: id, message: 'THE EVENT HAS NO TITLE - SKIPPED' }] }
  }

  const allDay = toBool(source.allDay)
  const date = datePart(toStringValue(source.date ?? source.start ?? source.startsAt))
  if (!date) {
    issues.push({ code: 'STAFF_EVENT_DATE_INVALID', severity: 'ERROR', rowId: id, field: 'date', message: `"${title}" HAS NO VALID DATE` })
  }

  // A closing day is only ever a later date; blank means the event closes on
  // the day it starts.
  const endDateInput = datePart(toStringValue(source.endDate ?? source.end ?? source.endsAt))
  const endDate = endDateInput || date
  if (date && endDateInput && endDateInput < date) {
    issues.push({ code: 'STAFF_EVENT_END_DATE_INVALID', severity: 'ERROR', rowId: id, field: 'endDate', message: `"${title}" ENDS BEFORE IT STARTS` })
  }

  const startTimes = allDay ? [] : timesIn(toStringValue(source.startTime ?? source.start ?? source.startsAt))
  const endTimes = allDay ? [] : timesIn(toStringValue(source.endTime ?? source.end ?? source.endsAt))
  const startTime = startTimes[0] ?? ''
  // One field holding the whole range ("18:00-20:00", "7 PM - 9 PM") still
  // says when the event ends.
  let endTime = endTimes[0] ?? startTimes[1] ?? ''
  if (!allDay && !startTime) {
    issues.push({ code: 'STAFF_EVENT_START_INVALID', severity: 'ERROR', rowId: id, field: 'startTime', message: `"${title}" HAS NO VALID START TIME` })
  }
  if (!allDay && startTime && !endTime) {
    endTime = defaultEndTime(startTime)
    issues.push({
      code: 'STAFF_EVENT_END_DEFAULTED',
      severity: 'WARNING',
      rowId: id,
      field: 'endTime',
      message: `"${title}" HAS NO END TIME - DEFAULTED TO ${endTime}. CHECK IT BEFORE IMPORTING.`,
    })
  }

  const audience = parseAudience(source)
  const hasError = issues.some((issue) => issue.severity === 'ERROR')

  return {
    row: {
      id,
      values: {
        title,
        date,
        endDate,
        startTime,
        endTime,
        allDay,
        location: toStringValue(source.location),
        description: toStringValue(source.description),
        attendanceRequired: toBool(source.attendanceRequired),
        allowMaybe: toBool(source.allowMaybe),
        requireDeclineReason: toBool(source.requireDeclineReason),
        audienceKind: audience.kind,
        audienceName: audience.name,
      },
      include: !hasError,
      action: hasError ? 'SKIP' : 'CREATE',
      match: { status: 'NEW' },
      issues,
    },
    issues,
  }
}

export function parseStaffEventImportAnswer(raw: string): ImportParseResult<StaffEventImportValues> | { error: string } {
  const json = extractJsonBlock(raw)
  if (!json) return { error: 'NO JSON FOUND IN THE ANSWER' }

  let root: unknown
  try {
    root = JSON.parse(json)
  } catch {
    return { error: 'THE ANSWER IS NOT VALID JSON' }
  }

  const container = Array.isArray(root) ? root : [root]
  const first = container[0]
  if (!first || typeof first !== 'object') return { error: 'NO EVENT FOUND IN THE ANSWER' }

  const object = first as Record<string, unknown>
  const events = Array.isArray(object.events) ? object.events : null
  const source = object.event && typeof object.event === 'object'
    ? (object.event as Record<string, unknown>)
    : events && events[0] && typeof events[0] === 'object'
      ? (events[0] as Record<string, unknown>)
      : object

  if (!source.title && !source.name) return { error: 'NO EVENT FOUND IN THE ANSWER' }

  const parsed = parseEvent(source, 0)
  if (!parsed.row) return { error: parsed.issues[0]?.message ?? 'NO EVENT FOUND IN THE ANSWER' }
  return { rows: [parsed.row], issues: parsed.issues }
}

/** Match a re-import of the same title + date to the existing event. */
export function matchStaffEventRows(
  rows: ImportRow<StaffEventImportValues>[],
  existing: ImportExisting[],
): ImportRow<StaffEventImportValues>[] {
  const byKey = new Map<string, ImportExisting>()
  for (const item of existing) byKey.set(normaliseImportKey(item.name), item)

  return rows.map((row) => {
    const key = normaliseImportKey(`${row.values.title}|${row.values.date}`)
    const match = byKey.get(key)
    if (!match) return row
    return {
      ...row,
      action: 'SKIP',
      include: false,
      match: { status: 'MATCH', targetId: match.id, label: match.name, deleted: !!match.deletedAt },
    }
  })
}
