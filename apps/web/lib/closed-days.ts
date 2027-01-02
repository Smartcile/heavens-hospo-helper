// Venue closed days (#706) — shared date/area rules, pure and Prisma-free.
//
// One `VenueClosedDay` record is the single source of truth for a venue closure.
// Each of the four areas (tasks, calendar, roster, budget) can be deselected per
// closure so a day can be closed to customers while still being operational.
// `BudgetDay.isWorkingDay` is only a synchronised projection written by
// `lib/closed-days.server.ts`.

import { formatDateKey, isTaskDueOnDate, type SchedulableTask } from '@/lib/scheduling'
import { formatBudgetMoney } from '@/lib/budget-math'

export type ClosedDayArea = 'tasks' | 'calendar' | 'roster' | 'budget'

export const CLOSED_DAY_AREAS: readonly ClosedDayArea[] = ['tasks', 'calendar', 'roster', 'budget']

export interface ClosedDayAreas {
  tasks: boolean
  calendar: boolean
  roster: boolean
  budget: boolean
}

export const DEFAULT_CLOSED_AREAS: ClosedDayAreas = {
  tasks: true,
  calendar: true,
  roster: true,
  budget: true,
}

export const CLOSED_DAY_AREA_LABELS: Record<ClosedDayArea, string> = {
  tasks: 'TASKS',
  calendar: 'CALENDAR',
  roster: 'ROSTER',
  budget: 'BUDGET',
}

export const CLOSED_DAY_AREA_CONSEQUENCES: Record<ClosedDayArea, string> = {
  tasks: 'Tasks due that day are not required and do not count as missed or overdue. Completion history is kept.',
  calendar: 'The day is shown as closed on the admin and worker calendar.',
  roster: 'The roster shows the day as closed and warns before assigning a shift. Existing shifts are kept.',
  budget: 'The budget day is closed at $0, its pin is cleared and revenue amounts are zeroed.',
}

/** Existing edit grants that may write a venue closure (no new permission key). */
export const CLOSED_DAY_READ_PERMISSIONS = [
  'calendar.calendar.view',
  'team.roster.view',
  'performance.budget.view',
] as const

export const CLOSED_DAY_WRITE_PERMISSIONS = [
  'calendar.calendar.edit',
  'team.roster.edit',
  'performance.budget.edit',
] as const

/** True when the viewer holds at least one of the listed grants. */
export function hasAnyGrant(grants: readonly string[], keys: readonly string[]): boolean {
  return keys.some((key) => grants.includes(key))
}

export interface ClosedDayRecord {
  id: string
  venueId: string
  /** YYYY-MM-DD (UTC-anchored @db.Date key). */
  date: string
  label: string | null
  areas: ClosedDayAreas
}

export interface ClosedDayImpact {
  date: string
  tasksDue: number
  shifts: number
  publishedShifts: number
  openShifts: number
  budgetDay: {
    exists: boolean
    revenue: number
    pinnedAmount: number | null
    year: number | null
    month: number | null
  }
}

export interface ClosedDayPreview {
  closure: ClosedDayRecord | null
  impact: ClosedDayImpact
}

export interface ParsedClosurePayload {
  date: string
  label: string | null
  areas: ClosedDayAreas
}

export const REOPEN_CLOSED_DAY_COPY =
  'SHIFTS AND TASK COMPLETIONS ARE KEPT. BUDGET AMOUNTS ARE NOT RESTORED AUTOMATICALLY — THEY REGENERATE ON THE NEXT BUDGET SAVE.'

const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/

/** True for a real calendar day in canonical YYYY-MM-DD form. */
export function isValidDateKey(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const match = DATE_KEY_RE.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  )
}

/** UTC-anchored Date for a YYYY-MM-DD key (never local-time parsed). */
export function dateFromKey(key: string): Date {
  return new Date(`${key}T00:00:00Z`)
}

/** Trim, uppercase and cap a closure label at 80 chars; blank → null. */
export function normaliseClosedLabel(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  return trimmed.toUpperCase().slice(0, 80)
}

export interface ClosedDayRowFlags {
  affectsTasks?: boolean | null
  affectsCalendar?: boolean | null
  affectsRoster?: boolean | null
  affectsBudget?: boolean | null
}

/** Map area booleans (either `areas` or DB `affects*` flags) to a full area set. */
export function areasFromFlags(
  flags: Partial<ClosedDayAreas> | ClosedDayRowFlags | null | undefined,
): ClosedDayAreas {
  if (!flags) return { ...DEFAULT_CLOSED_AREAS }
  const f = flags as Record<string, boolean | null | undefined>
  return {
    tasks: f.tasks ?? f.affectsTasks ?? true,
    calendar: f.calendar ?? f.affectsCalendar ?? true,
    roster: f.roster ?? f.affectsRoster ?? true,
    budget: f.budget ?? f.affectsBudget ?? true,
  }
}

/** Map a full area set to the Prisma `affects*` columns. */
export function areaRowData(areas: ClosedDayAreas): {
  affectsTasks: boolean
  affectsCalendar: boolean
  affectsRoster: boolean
  affectsBudget: boolean
} {
  return {
    affectsTasks: areas.tasks,
    affectsCalendar: areas.calendar,
    affectsRoster: areas.roster,
    affectsBudget: areas.budget,
  }
}

export type ParseClosureResult =
  | { ok: true; value: ParsedClosurePayload }
  | { ok: false; error: string }

/** Validate a closure PUT/preview payload (`date`, optional `label`, `areas`). */
export function parseClosurePayload(raw: unknown): ParseClosureResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'INVALID CLOSURE PAYLOAD' }
  }
  const input = raw as Record<string, unknown>
  if (!isValidDateKey(input.date)) return { ok: false, error: 'INVALID DATE' }

  let label: string | null = null
  if (input.label !== undefined && input.label !== null) {
    if (typeof input.label !== 'string') return { ok: false, error: 'INVALID LABEL' }
    label = normaliseClosedLabel(input.label)
  }

  let areas: ClosedDayAreas = { ...DEFAULT_CLOSED_AREAS }
  if (input.areas !== undefined && input.areas !== null) {
    if (typeof input.areas !== 'object' || Array.isArray(input.areas)) {
      return { ok: false, error: 'INVALID AREAS' }
    }
    const rawAreas = input.areas as Record<string, unknown>
    const next: ClosedDayAreas = { ...DEFAULT_CLOSED_AREAS }
    for (const area of CLOSED_DAY_AREAS) {
      const flag = rawAreas[area]
      if (flag === undefined) continue
      if (typeof flag !== 'boolean') return { ok: false, error: 'INVALID AREAS' }
      next[area] = flag
    }
    areas = next
  }

  return { ok: true, value: { date: input.date, label, areas } }
}

/** True when any record closes `dateKey` for `area`. */
export function isClosedForArea(
  records: readonly Pick<ClosedDayRecord, 'date' | 'areas'>[] | null | undefined,
  dateKey: string,
  area: ClosedDayArea,
): boolean {
  if (!records) return false
  return records.some((record) => record.date === dateKey && record.areas[area])
}

/** The closure record for a date, or null. */
export function closedRecordForDate(
  records: readonly ClosedDayRecord[] | null | undefined,
  dateKey: string,
): ClosedDayRecord | null {
  if (!records) return null
  return records.find((record) => record.date === dateKey) ?? null
}

/** Records whose closure affects `area`. */
export function filterClosedDaysForArea(
  records: readonly ClosedDayRecord[],
  area: ClosedDayArea,
): ClosedDayRecord[] {
  return records.filter((record) => record.areas[area])
}

/** YYYY-MM-DD keys closed for `area`. */
export function closedDateKeysForArea(
  records: readonly ClosedDayRecord[],
  area: ClosedDayArea,
): Set<string> {
  const keys = new Set<string>()
  for (const record of records) {
    if (record.areas[area]) keys.add(record.date)
  }
  return keys
}

/** Areas turned off for this closure (empty when every area is affected). */
export function deselectedAreas(areas: Partial<ClosedDayAreas> | null | undefined): ClosedDayArea[] {
  const full = areasFromFlags(areas)
  return CLOSED_DAY_AREAS.filter((area) => !full[area])
}

/**
 * Small grid/roster note for the deselected areas, e.g. `NOT AFFECTING: ROSTER`.
 * Empty string when every area is affected.
 */
export function describeDeselectedAreas(areas: Partial<ClosedDayAreas> | null | undefined): string {
  const off = deselectedAreas(areas)
  if (off.length === 0) return ''
  return `NOT AFFECTING: ${off.map((area) => CLOSED_DAY_AREA_LABELS[area]).join(', ')}`
}

/** One-line description of a closure for badges/titles. */
export function describeClosedDay(
  record: { label?: string | null; areas?: Partial<ClosedDayAreas> | null } | null | undefined,
): string {
  if (!record) return ''
  const base = record.label?.trim() ? `CLOSED — ${record.label.trim()}` : 'CLOSED'
  const off = describeDeselectedAreas(record.areas ?? DEFAULT_CLOSED_AREAS)
  return off ? `${base} · ${off}` : base
}

/**
 * Tasks due on a date, except when the date is a task-closed venue day.
 * Wraps `isTaskDueOnDate` (which stays untouched) so every caller shares the
 * same rule.
 */
export function isTaskExpectedOnDate(
  task: SchedulableTask,
  date: Date,
  closedDateKeys?: ReadonlySet<string> | readonly string[] | null,
): boolean {
  if (!isTaskDueOnDate(task, date)) return false
  if (!closedDateKeys) return true
  const key = formatDateKey(date)
  if (Array.isArray(closedDateKeys)) return !closedDateKeys.includes(key)
  return !(closedDateKeys as ReadonlySet<string>).has(key)
}

/** Plain-English impact lines for the closure preview modal. */
export function buildClosedDayImpactCopy(impact: ClosedDayImpact): string[] {
  const lines: string[] = []
  if (impact.tasksDue > 0) {
    lines.push(
      `${impact.tasksDue} TASK${impact.tasksDue === 1 ? '' : 'S'} DUE ON THIS DAY WILL NOT BE REQUIRED.`,
    )
  } else {
    lines.push('NO TASKS ARE DUE ON THIS DAY.')
  }
  if (impact.shifts > 0) {
    const published = impact.publishedShifts > 0 ? ` (${impact.publishedShifts} PUBLISHED)` : ''
    lines.push(
      `${impact.shifts} SHIFT${impact.shifts === 1 ? '' : 'S'} ROSTERED${published} — SHIFTS ARE KEPT, NEVER DELETED.`,
    )
  } else {
    lines.push('NO SHIFTS ARE ROSTERED ON THIS DAY.')
  }
  if (impact.openShifts > 0) {
    lines.push(`${impact.openShifts} OPEN SHIFT${impact.openShifts === 1 ? '' : 'S'} ON THIS DAY.`)
  }
  if (impact.budgetDay.exists) {
    const pin =
      impact.budgetDay.pinnedAmount != null
        ? ` AND A ${formatBudgetMoney(impact.budgetDay.pinnedAmount)} PIN`
        : ''
    lines.push(
      `BUDGET DAY IS SET UP WITH ${formatBudgetMoney(impact.budgetDay.revenue)} REVENUE${pin}.`,
    )
  } else {
    lines.push('NO BUDGET DAY EXISTS FOR THIS DATE YET.')
  }
  return lines
}

/** Merge closure lists by date (incoming wins), sorted by date. */
export function mergeClosureRecords(
  base: readonly ClosedDayRecord[],
  incoming: readonly ClosedDayRecord[],
): ClosedDayRecord[] {
  const byDate = new Map<string, ClosedDayRecord>()
  for (const record of base) byDate.set(record.date, record)
  for (const record of incoming) byDate.set(record.date, record)
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date))
}
