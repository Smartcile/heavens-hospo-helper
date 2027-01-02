// Server half of the meeting metrics (#269 Phase 2). Prisma/network only —
// never import from a client component.
//
// Seven permissioned groups are captured at create and on explicit refresh.
// Nothing here is live-bound, and a group the capturer lacks the grant for is
// stored as SKIPPED (no values at all), never as a zero. SwiftPOS is a live
// external pull: it is best-effort, bounded by a timeout and never allowed to
// block a meeting save.

import { prisma } from '@hospo-ops/db'
import { operationalStaffWhere } from '@/lib/staff-profile'
import { wallClockNow } from '@/lib/staff-events'
import { formatDateKey } from '@/lib/scheduling'
import { computeMissedTasks } from '@/lib/missed-tasks'
import { loadClosedDateKeys } from '@/lib/closed-days.server'
import { loadRosterWeekMetrics } from '@/lib/roster-metrics.server'
import { trainingStatusForVenue } from '@/lib/training-status.server'
import { runSwiftPosSalesReport } from '@/lib/swiftpos-sales.server'
import {
  SWIFTPOS_CONSUMER_SELECT,
  resolveSwiftPosVenue,
  type SwiftPosConsumerVenueRow,
} from '@/lib/swiftpos-source.server'
import {
  MEETING_METRIC_GROUP_DEFS,
  buildMeetingMetrics,
  metricValue,
  skippedMetricGroup,
  unavailableMetricGroup,
  type MeetingMetricGroup,
  type MeetingMetricGroupKey,
  type MeetingMetricStatus,
  type MeetingMetricUnit,
  type MeetingMetricsPeriod,
  type MeetingMetricsSnapshot,
} from '@/lib/meeting-metrics'

export const DEFAULT_SWIFTPOS_TIMEOUT_MS = 10_000

export interface MeetingMetricsCaptureOptions {
  venueId: string
  /** UTC-anchored first day (@db.Date semantics). */
  from: Date
  /** UTC-anchored last day (@db.Date semantics). */
  to: Date
  /** True when the capturer may read that permission key. */
  can: (key: string) => boolean
  /** Bounds the live SwiftDOSnet pull. */
  swiftPosTimeoutMs?: number
  /** Injectable clock for deterministic tests. */
  now?: Date
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function statusGroup(
  key: MeetingMetricGroupKey,
  capturedAt: string,
  status: MeetingMetricStatus,
  values: MeetingMetricGroup['values'],
  extra: { note?: string; complete?: boolean } = {},
): MeetingMetricGroup {
  const def = MEETING_METRIC_GROUP_DEFS.find((g) => g.key === key)
  return {
    key,
    label: def?.label ?? key,
    capturedAt,
    status,
    values,
    ...(extra.note ? { note: extra.note } : {}),
    ...(extra.complete === undefined ? {} : { complete: extra.complete }),
  }
}

async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
): Promise<{ value: T } | { timeout: true }> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<{ timeout: true }>((resolve) => {
    timer = setTimeout(() => resolve({ timeout: true }), ms)
  })
  try {
    const result = await Promise.race([promise.then((value) => ({ value })), timeout])
    return result
  } finally {
    if (timer) clearTimeout(timer)
  }
}

// --- individual readers (exported so tests can pin one group's rules) -------

export async function captureRosterGroup(
  venueId: string,
  from: Date,
  to: Date,
  capturedAt: string,
): Promise<MeetingMetricGroup> {
  const [roster, activeStaff] = await Promise.all([
    loadRosterWeekMetrics(venueId, from, to),
    prisma.staff.count({ where: { venueId, deletedAt: null, isActive: true, ...operationalStaffWhere() } }),
  ])
  const rosteredHeadcount = new Set(roster.shifts.map((s) => s.staffId)).size
  return statusGroup('ROSTER', capturedAt, 'OK', [
    metricValue('paidHours', 'PAID HOURS', round2(roster.summary.totalPaidHours), 'hours'),
    metricValue('labourCost', 'LABOUR COST', round2(roster.summary.totalCost), 'money'),
    metricValue('staffingRatio', 'STAFFING RATIO', round2(roster.summary.staffingRatio), 'percent'),
    metricValue('rosteredHeadcount', 'ROSTERED HEADCOUNT', rosteredHeadcount, 'count'),
    metricValue('activeStaff', 'ACTIVE STAFF', activeStaff, 'count'),
  ])
}

export async function captureBudgetGroup(
  venueId: string,
  from: Date,
  to: Date,
  capturedAt: string,
): Promise<MeetingMetricGroup> {
  const days = await prisma.budgetDay.findMany({
    where: { date: { gte: from, lte: to }, period: { venueId, deletedAt: null } },
    include: { allocations: { include: { category: { select: { name: true } } } } },
  })
  let total = 0
  for (const day of days) {
    for (const allocation of day.allocations) {
      if (allocation.category.name.toUpperCase() === 'REVENUE') total += allocation.amount
    }
  }
  return statusGroup('BUDGET', capturedAt, 'OK', [
    metricValue('budgetedRevenue', 'BUDGETED REVENUE', round2(total), 'money'),
    metricValue('budgetDays', 'BUDGETED DAYS', days.length, 'count'),
  ])
}

export async function captureLocalOrdersGroup(
  venueId: string,
  from: Date,
  to: Date,
  capturedAt: string,
): Promise<MeetingMetricGroup> {
  const agg = await prisma.wooOrder.aggregate({
    where: {
      venueId,
      deletedAt: null,
      status: { not: 'CANCELLED' },
      serviceDate: { gte: from, lte: to },
    },
    _sum: { totalAmount: true },
    _count: { _all: true },
  })
  return statusGroup('LOCAL_ORDERS', capturedAt, 'OK', [
    metricValue('orderCount', 'ORDER COUNT', agg._count._all, 'count'),
    metricValue('orderRevenue', 'LOCAL ORDER REVENUE', round2(agg._sum.totalAmount ?? 0), 'money'),
  ])
}

export async function captureBookingsGroup(
  venueId: string,
  from: Date,
  to: Date,
  capturedAt: string,
): Promise<MeetingMetricGroup> {
  const agg = await prisma.booking.aggregate({
    where: {
      venueId,
      deletedAt: null,
      status: { notIn: ['CANCELLED', 'NO_SHOW'] },
      date: { gte: from, lte: to },
    },
    _sum: { partySize: true },
    _count: { _all: true },
  })
  return statusGroup('BOOKINGS', capturedAt, 'OK', [
    metricValue('bookingCount', 'BOOKING COUNT', agg._count._all, 'count'),
    metricValue('covers', 'COVERS', agg._sum.partySize ?? 0, 'count'),
  ])
}

export async function captureTasksGroup(
  venueId: string,
  from: Date,
  to: Date,
  capturedAt: string,
  timezone: string,
  now: Date = new Date(),
): Promise<MeetingMetricGroup> {
  const fromKey = formatDateKey(from)
  const toKey = formatDateKey(to)
  // Venue-local "today" from the injected clock (never the server's own tz).
  const wall = wallClockNow(now, timezone)
  const today = new Date(
    Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate()),
  )
  // computeMissedTasks walks the N days BEFORE today, so inspect from the
  // meeting period's first day onwards and keep only hits inside [from, to].
  const daysBack = Math.max(0, Math.ceil((today.getTime() - from.getTime()) / 86_400_000))
  const toEnd = new Date(to.getTime() + 86_400_000 - 1)

  const tasks = await prisma.task.findMany({
    where: { venueId, deletedAt: null, isActive: true, createdAt: { lte: toEnd } },
    select: {
      id: true,
      title: true,
      venueId: true,
      createdAt: true,
      scheduleType: true,
      scheduleDays: true,
      customCron: true,
      intervalMonths: true,
      monthlyOption: true,
      monthlyDay: true,
      isOneOff: true,
      dueDate: true,
      rolloverEnabled: true,
    },
  })
  if (tasks.length === 0) {
    return statusGroup('TASKS', capturedAt, 'OK', [
      metricValue('done', 'DONE', 0, 'count'),
      metricValue('missed', 'MISSED', 0, 'count'),
      metricValue('notRequired', 'NOT REQUIRED', 0, 'count'),
      metricValue('completionPercent', 'COMPLETION', 0, 'percent'),
    ])
  }
  const taskIds = tasks.map((t) => t.id)
  const closedFrom = new Date(today.getTime() - daysBack * 86_400_000)
  const closedTaskKeys = await loadClosedDateKeys(venueId, closedFrom, today, 'tasks')
  const [completions, pushes] = await Promise.all([
    prisma.taskCompletion.findMany({
      where: {
        taskId: { in: taskIds },
        scheduledDate: { gte: from, lte: to },
        deletedAt: null,
      },
      select: { taskId: true, scheduledDate: true, outcome: true },
    }),
    prisma.taskPush.findMany({
      where: { taskId: { in: taskIds }, fromDate: { gte: from, lte: to }, deletedAt: null },
      select: { taskId: true, fromDate: true },
    }),
  ])

  const repaired = daysBack > 0
    ? computeMissedTasks({
        tasks,
        completions,
        pushes,
        days: daysBack,
        todayByVenue: new Map([[venueId, today]]),
        closedDateKeysByVenue: new Map([[venueId, closedTaskKeys]]),
      })
    : { totalMissed: 0, items: [] }
  const missed = repaired.items.filter((hit) => {
    const key = formatDateKey(hit.date)
    return key >= fromKey && key <= toKey
  }).length

  const done = completions.filter((c) => c.outcome === 'DONE').length
  const notRequired = completions.filter((c) => c.outcome === 'NOT_REQUIRED').length
  const completionPercent = done + missed > 0 ? round2((done / (done + missed)) * 100) : 0

  return statusGroup('TASKS', capturedAt, 'OK', [
    metricValue('done', 'DONE', done, 'count'),
    metricValue('missed', 'MISSED', missed, 'count'),
    metricValue('notRequired', 'NOT REQUIRED', notRequired, 'count'),
    metricValue('completionPercent', 'COMPLETION', completionPercent, 'percent', 'DONE ÷ (DONE + MISSED)'),
  ])
}

export async function captureTrainingGroup(
  venueId: string,
  capturedAt: string,
): Promise<MeetingMetricGroup> {
  const status = await trainingStatusForVenue(venueId)
  if (!status) return unavailableMetricGroup('TRAINING', capturedAt, 'VENUE NOT FOUND')
  const needingAction = status.staff.filter((row) => row.level !== 'GREEN').length
  return statusGroup('TRAINING', capturedAt, 'OK', [
    metricValue('green', 'GREEN', status.summary.green, 'count'),
    metricValue('yellow', 'YELLOW', status.summary.yellow, 'count'),
    metricValue('red', 'RED', status.summary.red, 'count'),
    metricValue('needingAction', 'PEOPLE NEEDING ACTION', needingAction, 'count'),
  ])
}

/**
 * Live SwiftDOSnet sales, best-effort. A failure stores UNAVAILABLE + a reason;
 * an unconnected venue is unavailable (not zero). A partial/truncated report is
 * status OK with `complete: false`, so a truncated figure is never presented as
 * the whole picture. SwiftPOS and local orders are shown separately, never
 * summed.
 */
export async function captureSwiftPosGroup(
  venueId: string,
  from: Date,
  to: Date,
  capturedAt: string,
  options: { swiftPosTimeoutMs?: number } = {},
): Promise<MeetingMetricGroup> {
  const timeoutMs = options.swiftPosTimeoutMs ?? DEFAULT_SWIFTPOS_TIMEOUT_MS
  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: { ...SWIFTPOS_CONSUMER_SELECT, swiftPosLastCheck: true },
  })
  if (!venue) return unavailableMetricGroup('SWIFTPOS', capturedAt, 'VENUE NOT FOUND')
  // Resolve the effective source (#423): own or live shared connection. A
  // broken share is reported unavailable, never silently treated as local.
  const resolved = await resolveSwiftPosVenue(venueId, {
    venue: venue as unknown as SwiftPosConsumerVenueRow,
  })
  if (!resolved.ok) return unavailableMetricGroup('SWIFTPOS', capturedAt, resolved.error)
  if (!resolved.context.connection) {
    return unavailableMetricGroup('SWIFTPOS', capturedAt, 'SWIFTPOS NOT CONNECTED')
  }

  let result: Awaited<ReturnType<typeof runSwiftPosSalesReport>>
  try {
    const raced = await withTimeout(
      runSwiftPosSalesReport({
        venueId,
        from: formatDateKey(from),
        to: formatDateKey(to),
        venue: venue as never,
      }),
      timeoutMs,
    )
    if ('timeout' in raced) {
      return unavailableMetricGroup(
        'SWIFTPOS',
        capturedAt,
        `SWIFTDOSNET DID NOT ANSWER WITHIN ${Math.round(timeoutMs / 1000)}S`,
      )
    }
    result = raced.value
  } catch (e) {
    return unavailableMetricGroup('SWIFTPOS', capturedAt, (e as Error).message)
  }

  if (!result.ok) {
    const reason =
      typeof result.body.error === 'string' ? result.body.error : 'SWIFTDOSNET REPORT FAILED'
    return unavailableMetricGroup('SWIFTPOS', capturedAt, reason)
  }

  const sales = result.combined.sales
  const net = round2(sales.reduce((sum, sale) => sum + sale.net, 0))
  const gross = round2(sales.reduce((sum, sale) => sum + sale.gross, 0))
  const qty = sales.reduce((sum, sale) => sum + sale.qty, 0)
  const notes: string[] = []
  if (result.combined.partial) notes.push('PARTIAL — AT LEAST ONE LOCATION/TERMINAL CALL FAILED')
  if (result.combined.truncated) notes.push('TRUNCATED — NOT EVERY ROW WAS RETURNED')

  return statusGroup(
    'SWIFTPOS',
    capturedAt,
    'OK',
    [
      metricValue('net', 'NET SALES', net, 'money'),
      metricValue('gross', 'GROSS SALES', gross, 'money'),
      metricValue('qty', 'QTY SOLD', qty, 'count'),
      metricValue('productLines', 'PRODUCT LINES', sales.length, 'count'),
    ],
    {
      complete: result.combined.complete,
      ...(notes.length ? { note: notes.join(' · ') } : {}),
    },
  )
}

// --- capture orchestration --------------------------------------------------

/**
 * Capture every group this viewer can access. Groups they cannot access are
 * stored as SKIPPED; a permitted group whose reader throws is UNAVAILABLE with
 * the reason (never silently zero). One venue + timezone read is shared.
 */
export async function captureMeetingMetrics(
  options: MeetingMetricsCaptureOptions,
): Promise<MeetingMetricsSnapshot> {
  const { venueId, from, to, can } = options
  const now = options.now ?? new Date()
  const capturedAt = now.toISOString()
  const period: MeetingMetricsPeriod = { from: formatDateKey(from), to: formatDateKey(to) }
  const timeoutMs = options.swiftPosTimeoutMs ?? DEFAULT_SWIFTPOS_TIMEOUT_MS

  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: { timezone: true },
  })
  const timezone = venue?.timezone ?? 'Pacific/Auckland'

  const jobs: Promise<MeetingMetricGroup>[] = []
  for (const def of MEETING_METRIC_GROUP_DEFS) {
    if (!can(def.permission)) {
      jobs.push(Promise.resolve(skippedMetricGroup(def.key, capturedAt)))
      continue
    }
    const task = (async (): Promise<MeetingMetricGroup> => {
      try {
        switch (def.key) {
          case 'ROSTER':
            return await captureRosterGroup(venueId, from, to, capturedAt)
          case 'BUDGET':
            return await captureBudgetGroup(venueId, from, to, capturedAt)
          case 'SWIFTPOS':
            return await captureSwiftPosGroup(venueId, from, to, capturedAt, {
              swiftPosTimeoutMs: timeoutMs,
            })
          case 'LOCAL_ORDERS':
            return await captureLocalOrdersGroup(venueId, from, to, capturedAt)
          case 'BOOKINGS':
            return await captureBookingsGroup(venueId, from, to, capturedAt)
          case 'TASKS':
            return await captureTasksGroup(venueId, from, to, capturedAt, timezone, now)
          case 'TRAINING':
            return await captureTrainingGroup(venueId, capturedAt)
          default:
            return unavailableMetricGroup(def.key, capturedAt, 'UNKNOWN GROUP')
        }
      } catch (e) {
        return unavailableMetricGroup(def.key, capturedAt, (e as Error).message)
      }
    })()
    jobs.push(task)
  }

  const groups = await Promise.all(jobs)
  return buildMeetingMetrics({ capturedAt, period, groups, timezone })
}

/** The period a new meeting reviews by default: the seven days ending its date. */
export function defaultMeetingMetricsPeriod(meetingStartsAt: Date): { from: Date; to: Date } {
  const to = new Date(
    Date.UTC(
      meetingStartsAt.getUTCFullYear(),
      meetingStartsAt.getUTCMonth(),
      meetingStartsAt.getUTCDate(),
    ),
  )
  const from = new Date(to.getTime() - 6 * 86_400_000)
  return { from, to }
}

/** The reader key a value uses, for tests and future per-value filtering. */
export function metricValueUnit(key: string): MeetingMetricUnit | undefined {
  const units: Record<string, MeetingMetricUnit> = {
    paidHours: 'hours',
    labourCost: 'money',
    staffingRatio: 'percent',
    rosteredHeadcount: 'count',
    activeStaff: 'count',
    budgetedRevenue: 'money',
    budgetDays: 'count',
    net: 'money',
    gross: 'money',
    qty: 'count',
    productLines: 'count',
    orderCount: 'count',
    orderRevenue: 'money',
    bookingCount: 'count',
    covers: 'count',
    done: 'count',
    missed: 'count',
    notRequired: 'count',
    completionPercent: 'percent',
    green: 'count',
    yellow: 'count',
    red: 'count',
    needingAction: 'count',
  }
  return units[key]
}
