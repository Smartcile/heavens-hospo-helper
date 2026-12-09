// Meeting metrics — the pure brain (#269 Phase 2).
//
// A METRICS block stores a SNAPSHOT, never a live binding: minutes must stay
// reproducible after budgets/orders are edited. Each group is captured under its
// own permission and carries its own `capturedAt`, so a restricted manager's
// refresh only rewrites the groups they can actually read.
//
// The seven groups (owner decision #8): roster/labour, budgeted revenue,
// SwiftPOS sales, local orders, bookings/covers, tasks and training. SwiftPOS
// and local orders may describe the same sale — show both, never sum them.
//
// Pure and Prisma-free: the server capture, the API filter and the editor share
// one shape.

export type MeetingMetricGroupKey =
  | 'ROSTER'
  | 'BUDGET'
  | 'SWIFTPOS'
  | 'LOCAL_ORDERS'
  | 'BOOKINGS'
  | 'TASKS'
  | 'TRAINING'

export type MeetingMetricStatus = 'OK' | 'UNAVAILABLE' | 'SKIPPED'

export type MeetingMetricUnit = 'money' | 'hours' | 'percent' | 'count' | 'text'

export interface MeetingMetricValue {
  key: string
  label: string
  value: number | string | null
  unit?: MeetingMetricUnit
  note?: string
}

export interface MeetingMetricGroup {
  key: MeetingMetricGroupKey
  label: string
  capturedAt: string
  status: MeetingMetricStatus
  values: MeetingMetricValue[]
  note?: string
  /** SwiftPOS: false when a location/terminal call failed or was truncated. */
  complete?: boolean
}

export interface MeetingMetricsPeriod {
  from: string
  to: string
}

export interface MeetingMetricsSnapshot {
  capturedAt: string
  period: MeetingMetricsPeriod
  groups: MeetingMetricGroup[]
  /** Venue timezone the capture belongs to; legacy snapshots omit it (UTC). */
  timezone?: string
}

/** A data window longer than a year is almost certainly a mistake. */
export const MAX_MEETING_METRICS_PERIOD_DAYS = 366

/** Inclusive day count for a period (`from`/`to` are `YYYY-MM-DD`). */
export function meetingMetricsPeriodDays(period: MeetingMetricsPeriod): number {
  const from = Date.parse(`${period.from}T00:00:00Z`)
  const to = Date.parse(`${period.to}T00:00:00Z`)
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return 0
  return Math.floor((to - from) / 86_400_000) + 1
}

/** The user-facing error for an over-long window, or null when it is fine. */
export function meetingMetricsPeriodError(period: MeetingMetricsPeriod): string | null {
  return meetingMetricsPeriodDays(period) > MAX_MEETING_METRICS_PERIOD_DAYS
    ? 'THE DATA WINDOW IS TOO LONG'
    : null
}

export interface MeetingMetricGroupDef {
  key: MeetingMetricGroupKey
  label: string
  permission: string
}

export const MEETING_METRIC_GROUP_DEFS: MeetingMetricGroupDef[] = [
  { key: 'ROSTER', label: 'ROSTER / LABOUR', permission: 'team.roster.view' },
  { key: 'BUDGET', label: 'BUDGETED REVENUE', permission: 'performance.budget.view' },
  { key: 'SWIFTPOS', label: 'SWIFTPOS SALES', permission: 'ops.inventory.view' },
  { key: 'LOCAL_ORDERS', label: 'LOCAL ORDERS', permission: 'orders.orders.view' },
  { key: 'BOOKINGS', label: 'BOOKINGS / COVERS', permission: 'bookings.bookings.view' },
  { key: 'TASKS', label: 'TASKS', permission: 'execution.tasks.view' },
  { key: 'TRAINING', label: 'TRAINING', permission: 'training.playbook.view' },
]

export const MEETING_METRIC_GROUP_KEYS: MeetingMetricGroupKey[] = MEETING_METRIC_GROUP_DEFS.map(
  (g) => g.key,
)

export function meetingMetricGroupDef(key: string): MeetingMetricGroupDef | undefined {
  return MEETING_METRIC_GROUP_DEFS.find((g) => g.key === key)
}

/** The group permissions, in library order. */
export function meetingMetricPermissions(): string[] {
  return MEETING_METRIC_GROUP_DEFS.map((g) => g.permission)
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

/** Build a validated snapshot from capture results. Unknown groups are dropped. */
export function buildMeetingMetrics(input: {
  capturedAt: Date | string
  period: MeetingMetricsPeriod
  groups: readonly MeetingMetricGroup[]
  timezone?: string
}): MeetingMetricsSnapshot {
  const capturedAt =
    typeof input.capturedAt === 'string' ? input.capturedAt : input.capturedAt.toISOString()
  const order = new Map(MEETING_METRIC_GROUP_KEYS.map((key, i) => [key, i]))
  const seen = new Set<string>()
  const groups: MeetingMetricGroup[] = []
  for (const group of input.groups) {
    const def = meetingMetricGroupDef(group.key)
    if (!def || seen.has(group.key)) continue
    seen.add(group.key)
    groups.push({
      key: def.key,
      label: group.label || def.label,
      capturedAt: group.capturedAt || capturedAt,
      status: group.status,
      values: Array.isArray(group.values) ? clone(group.values) : [],
      ...(group.note ? { note: group.note } : {}),
      ...(group.complete === undefined ? {} : { complete: group.complete }),
    })
  }
  groups.sort((a, b) => (order.get(a.key) ?? 99) - (order.get(b.key) ?? 99))
  return {
    capturedAt,
    period: { ...input.period },
    groups,
    ...(input.timezone ? { timezone: input.timezone } : {}),
  }
}

/**
 * Strip the groups a viewer is not granted. A SKIPPED group they ARE granted is
 * kept as a placeholder (empty values + note), so they can REFRESH it without
 * ever seeing values they lack the grant for. Groups without a permission are
 * never shown.
 */
export function filterMeetingMetrics(
  snapshot: MeetingMetricsSnapshot | null | undefined,
  can: (key: string) => boolean,
): MeetingMetricsSnapshot | null {
  if (!snapshot) return null
  return {
    ...snapshot,
    period: { ...snapshot.period },
    groups: snapshot.groups
      .filter((group) => {
        const def = meetingMetricGroupDef(group.key)
        return !!def && can(def.permission)
      })
      .map((group) => clone(group)),
  }
}

/**
 * Merge a refresh into an existing snapshot. Only groups the refresher can
 * access are replaced/added; every other stored group keeps its original
 * capturedAt and values, so a restricted manager can never erase revenue.
 */
export function mergeRefreshedGroups(
  existing: MeetingMetricsSnapshot | null | undefined,
  refreshed: MeetingMetricsSnapshot,
  can: (key: string) => boolean,
): MeetingMetricsSnapshot {
  const byKey = new Map<string, MeetingMetricGroup>()
  for (const group of existing?.groups ?? []) byKey.set(group.key, clone(group))

  let changed = false
  for (const group of refreshed.groups) {
    const def = meetingMetricGroupDef(group.key)
    if (!def || !can(def.permission)) continue
    byKey.set(group.key, clone(group))
    changed = true
  }

  const groups = MEETING_METRIC_GROUP_KEYS.map((key) => byKey.get(key)).filter(
    (group): group is MeetingMetricGroup => !!group,
  )
  const capturedAt = changed ? refreshed.capturedAt : (existing?.capturedAt ?? refreshed.capturedAt)
  return buildMeetingMetrics({
    capturedAt,
    period: refreshed.period,
    groups,
    timezone: refreshed.timezone ?? existing?.timezone,
  })
}

/** The groups a capture should attempt for this viewer (the rest are SKIPPED). */
export function captureGroupKeys(can: (key: string) => boolean): MeetingMetricGroupKey[] {
  return MEETING_METRIC_GROUP_DEFS.filter((g) => can(g.permission)).map((g) => g.key)
}

/** A skipped placeholder — captured nothing because the capturer lacks the grant. */
export function skippedMetricGroup(
  key: MeetingMetricGroupKey,
  capturedAt: string,
): MeetingMetricGroup {
  const def = meetingMetricGroupDef(key)
  return {
    key,
    label: def?.label ?? key,
    capturedAt,
    status: 'SKIPPED',
    values: [],
    note: 'NOT CAPTURED — YOU DO NOT HAVE ACCESS TO THIS FIGURE',
  }
}

/** An unavailable placeholder — the reader failed (never silently zero). */
export function unavailableMetricGroup(
  key: MeetingMetricGroupKey,
  capturedAt: string,
  note: string,
): MeetingMetricGroup {
  const def = meetingMetricGroupDef(key)
  return {
    key,
    label: def?.label ?? key,
    capturedAt,
    status: 'UNAVAILABLE',
    values: [],
    note,
  }
}

export function metricValue(
  key: string,
  label: string,
  value: number | string | null,
  unit?: MeetingMetricUnit,
  note?: string,
): MeetingMetricValue {
  return { key, label, value, ...(unit ? { unit } : {}), ...(note ? { note } : {}) }
}

/** Format one captured value for display. */
export function formatMeetingMetric(
  value: number | string | null | undefined,
  unit?: MeetingMetricUnit,
): string {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'string') return value
  if (!Number.isFinite(value)) return '—'
  switch (unit) {
    case 'money':
      return value.toLocaleString('en-NZ', {
        style: 'currency',
        currency: 'NZD',
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })
    case 'hours':
      return `${value.toFixed(2).replace(/\.00$/, '')} HRS`
    case 'percent':
      return `${value.toFixed(1).replace(/\.0$/, '')}%`
    case 'count':
      return Math.round(value).toLocaleString('en-NZ')
    case 'text':
      return String(value)
    default:
      return value.toLocaleString('en-NZ', { maximumFractionDigits: 2 })
  }
}

/**
 * `CAPTURED <date>` label for a group, day-first, in the venue timezone when it
 * is known (a 23:30 UTC capture belongs to the next day in Auckland). Falls
 * back to the stored UTC date for a legacy snapshot with no timezone.
 */
export function capturedLabel(
  capturedAt: string | null | undefined,
  timezone?: string | null,
): string | null {
  if (!capturedAt) return null
  if (timezone) {
    try {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).formatToParts(new Date(capturedAt))
      const get = (type: Intl.DateTimeFormatPartTypes) =>
        parts.find((part) => part.type === type)?.value
      const year = get('year')
      const month = get('month')
      const day = get('day')
      if (year && month && day) return `CAPTURED ${day}-${month}-${year}`
    } catch {
      // An unknown timezone falls through to the stored UTC date.
    }
  }
  const key = capturedAt.slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return null
  const [year, month, day] = key.split('-')
  return `CAPTURED ${day}-${month}-${year}`
}

/** True when a group has any value a reader can discuss. */
export function metricGroupHasValues(group: MeetingMetricGroup): boolean {
  return group.status === 'OK' && group.values.length > 0
}

/** A one-line group summary for a collapsed card. */
export function summariseMeetingMetricGroup(
  group: MeetingMetricGroup,
  max = 3,
): string {
  if (group.status !== 'OK') return group.status
  const values = group.values
    .filter((v) => v.value !== null && v.value !== '')
    .slice(0, max)
    .map((v) => `${v.label} ${formatMeetingMetric(v.value, v.unit)}`)
  return values.length ? values.join(' · ') : 'NO VALUES'
}
