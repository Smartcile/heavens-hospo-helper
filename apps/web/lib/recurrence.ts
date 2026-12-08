// RFC 5545 RRULE subset, expanded inside an explicit window.
//
// The iCal importer used to carry this loop inline. Calendar notifications need
// the same expansion against a month window, and meetings/other readers need a
// human label, so the brain lives here: pure, Prisma-free and client-safe.
//
// Supported keys: FREQ=DAILY|WEEKLY|MONTHLY|YEARLY, INTERVAL, BYDAY (weekly),
// UNTIL, COUNT. The notification builder deliberately offers only daily/weekly,
// but the importer has always expanded monthly/yearly feeds and must stay
// byte-for-byte identical, so the generic expander supports them too.
//
// COUNT counts from the series start, including occurrences before the window —
// a "3 times" daily rule does not restart when the window moves.

import { formatDateDMY } from '@/lib/date-nav'

const DAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']
const DAY_LABELS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']

function parseRule(rule: string): Record<string, string> {
  const parsed: Record<string, string> = {}
  for (const part of rule.split(';')) {
    const eq = part.indexOf('=')
    if (eq !== -1) parsed[part.slice(0, eq).toUpperCase()] = part.slice(eq + 1).toUpperCase()
  }
  return parsed
}

/**
 * Parse an RRULE UNTIL value (YYYYMMDD or YYYYMMDDTHHMMSS, optional Z).
 * A date-only UNTIL includes that whole day (RFC 5545 semantics): a 09:00 daily
 * event ending 20 Nov must still occur on 20 Nov. Parsing it as midnight would
 * drop the final occurrence. All-day feeds start at midnight, so they are
 * unchanged.
 */
function parseUntil(value: string): Date | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2}))?Z?$/.exec(value.trim().toUpperCase())
  if (!m) return null
  if (!m[4]) {
    return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 23, 59, 59, 999))
  }
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]))
}

/**
 * Expand an RRULE inside [windowStart, windowEnd]. Occurrences outside the
 * window are not returned, but COUNT is still consumed from the series start.
 * A seed that lands in-window is always included when nothing else matched
 * (the importer's long-standing safety net for odd rules).
 */
export function expandRrule(
  start: Date,
  rule: string,
  windowStart: Date,
  windowEnd: Date,
): Date[] {
  const parsed = parseRule(rule)
  const freq = parsed.FREQ
  if (!freq) return [start]

  const interval = Math.max(1, parseInt(parsed.INTERVAL ?? '1', 10) || 1)
  const count = parsed.COUNT ? parseInt(parsed.COUNT, 10) : null
  const until = parsed.UNTIL ? parseUntil(parsed.UNTIL) : null

  const byDays = (parsed.BYDAY ?? '')
    .split(',')
    .map((d) => DAY_CODES.indexOf(d.replace(/^[+-]?\d+/, '')))
    .filter((i) => i >= 0)

  const out: Date[] = []
  let emitted = 0
  // Cursor advances by FREQ*INTERVAL; for weekly+BYDAY we emit each matching day in the week.
  const cursor = new Date(start.getTime())
  let guard = 0

  while (guard++ < 5000) {
    if (until && cursor.getTime() > until.getTime()) break
    if (count && emitted >= count) break
    if (cursor.getTime() > windowEnd.getTime()) break

    if (freq === 'WEEKLY' && byDays.length > 0) {
      // Walk the 7 days of the cursor's week, emitting matching weekdays.
      const weekStart = new Date(cursor.getTime())
      for (let i = 0; i < 7; i++) {
        const day = new Date(weekStart.getTime() + i * 86400000)
        if (day.getTime() < start.getTime()) continue
        if (!byDays.includes(day.getUTCDay())) continue
        if (until && day.getTime() > until.getTime()) break
        if (count && emitted >= count) break
        if (day.getTime() >= windowStart.getTime() && day.getTime() <= windowEnd.getTime()) {
          out.push(new Date(day.getTime()))
        }
        emitted++
      }
      cursor.setUTCDate(cursor.getUTCDate() + 7 * interval)
      continue
    }

    if (cursor.getTime() >= windowStart.getTime()) out.push(new Date(cursor.getTime()))
    emitted++

    if (freq === 'DAILY') cursor.setUTCDate(cursor.getUTCDate() + interval)
    else if (freq === 'WEEKLY') cursor.setUTCDate(cursor.getUTCDate() + 7 * interval)
    else if (freq === 'MONTHLY') cursor.setUTCMonth(cursor.getUTCMonth() + interval)
    else if (freq === 'YEARLY') cursor.setUTCFullYear(cursor.getUTCFullYear() + interval)
    else break
  }

  // Always include the seed if it lands in-window and nothing matched it.
  if (
    out.length === 0 &&
    start.getTime() >= windowStart.getTime() &&
    start.getTime() <= windowEnd.getTime()
  ) {
    out.push(start)
  }
  return out
}

/**
 * A short human label for an RRULE, or null when there is no usable rule.
 * Example: "EVERY 2 WEEKS ON MON, WED · UNTIL 12-11-2026".
 */
export function describeRecurrence(
  rule: string | null | undefined,
  start?: Date | null,
): string | null {
  const text = (rule ?? '').trim()
  if (!text) return null
  const parsed = parseRule(text)
  const freq = parsed.FREQ
  if (!freq) return null

  const interval = Math.max(1, parseInt(parsed.INTERVAL ?? '1', 10) || 1)
  let label: string
  switch (freq) {
    case 'DAILY':
      label = interval > 1 ? `EVERY ${interval} DAYS` : 'EVERY DAY'
      break
    case 'WEEKLY': {
      label = interval > 1 ? `EVERY ${interval} WEEKS` : 'EVERY WEEK'
      const days = (parsed.BYDAY ?? '')
        .split(',')
        .map((d) => DAY_CODES.indexOf(d.replace(/^[+-]?\d+/, '')))
        .filter((i) => i >= 0)
        .map((i) => DAY_LABELS[i])
      if (days.length > 0) label += ` ON ${days.join(', ')}`
      break
    }
    case 'MONTHLY':
      label = interval > 1 ? `EVERY ${interval} MONTHS` : 'EVERY MONTH'
      break
    case 'YEARLY':
      label = interval > 1 ? `EVERY ${interval} YEARS` : 'EVERY YEAR'
      break
    default:
      return null
  }

  const until = parsed.UNTIL ? parseUntil(parsed.UNTIL) : null
  if (until) label += ` · UNTIL ${formatDateDMY(until.toISOString().slice(0, 10))}`
  else if (parsed.COUNT) {
    const count = parseInt(parsed.COUNT, 10)
    if (Number.isFinite(count) && count > 0) label += ` · ${count} TIMES`
  } else if (start) {
    label += ' · NO END DATE'
  }
  return label
}

/** The duration of one occurrence in ms (0 for a point-in-time notification). */
export function occurrenceDurationMs(startsAt: Date, endsAt: Date | null | undefined): number {
  if (!endsAt) return 0
  return Math.max(0, endsAt.getTime() - startsAt.getTime())
}
