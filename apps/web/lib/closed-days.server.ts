// Server half of venue closed days (#706). Prisma only — never import from a
// client component. Pure rules live in `lib/closed-days.ts`.

import { prisma, type Prisma } from '@hospo-ops/db'
import { formatDateKey, isTaskDueOnDate } from '@/lib/scheduling'
import {
  DEFAULT_CLOSED_AREAS,
  areaRowData,
  areasFromFlags,
  dateFromKey,
  normaliseClosedLabel,
  type ClosedDayArea,
  type ClosedDayAreas,
  type ClosedDayImpact,
  type ClosedDayPreview,
  type ClosedDayRecord,
} from '@/lib/closed-days'

export interface ClosedDayRow {
  id: string
  venueId: string
  date: Date
  label: string | null
  affectsTasks: boolean
  affectsCalendar: boolean
  affectsRoster: boolean
  affectsBudget: boolean
}

const ROW_SELECT = {
  id: true,
  venueId: true,
  date: true,
  label: true,
  affectsTasks: true,
  affectsCalendar: true,
  affectsRoster: true,
  affectsBudget: true,
} as const

const AREA_COLUMN: Record<ClosedDayArea, 'affectsTasks' | 'affectsCalendar' | 'affectsRoster' | 'affectsBudget'> = {
  tasks: 'affectsTasks',
  calendar: 'affectsCalendar',
  roster: 'affectsRoster',
  budget: 'affectsBudget',
}

export function closedDayFromRow(row: ClosedDayRow): ClosedDayRecord {
  return {
    id: row.id,
    venueId: row.venueId,
    date: formatDateKey(row.date),
    label: row.label,
    areas: areasFromFlags(row),
  }
}

function toUtcDate(value: Date | string): Date {
  if (typeof value === 'string') return dateFromKey(value)
  return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()))
}

/** Live closures for a venue in an inclusive date range, sorted by date. */
export async function loadVenueClosedDays(
  venueId: string,
  from: Date | string,
  to: Date | string,
): Promise<ClosedDayRecord[]> {
  const rows = await prisma.venueClosedDay.findMany({
    where: {
      venueId,
      deletedAt: null,
      date: { gte: toUtcDate(from), lte: toUtcDate(to) },
    },
    select: ROW_SELECT,
    orderBy: { date: 'asc' },
  })
  return rows.map(closedDayFromRow)
}

/** Live closures for several venues in an inclusive date range (per venue). */
export async function loadVenueClosedDaysForVenues(
  venueIds: readonly string[],
  from: Date | string,
  to: Date | string,
): Promise<Map<string, ClosedDayRecord[]>> {
  const uniqueIds = [...new Set(venueIds)]
  const result = new Map<string, ClosedDayRecord[]>()
  for (const venueId of uniqueIds) result.set(venueId, [])
  if (uniqueIds.length === 0) return result

  const rows = await prisma.venueClosedDay.findMany({
    where: {
      venueId: { in: uniqueIds },
      deletedAt: null,
      date: { gte: toUtcDate(from), lte: toUtcDate(to) },
    },
    select: ROW_SELECT,
    orderBy: { date: 'asc' },
  })
  for (const row of rows) {
    const record = closedDayFromRow(row)
    result.get(record.venueId)?.push(record)
  }
  return result
}

/** YYYY-MM-DD keys closed for one area and venue in a date range. */
export async function loadClosedDateKeys(
  venueId: string,
  from: Date | string,
  to: Date | string,
  area: ClosedDayArea,
): Promise<Set<string>> {
  const column = AREA_COLUMN[area]
  const rows = await prisma.venueClosedDay.findMany({
    where: {
      venueId,
      deletedAt: null,
      date: { gte: toUtcDate(from), lte: toUtcDate(to) },
      [column]: true,
    },
    select: { date: true },
    orderBy: { date: 'asc' },
  })
  return new Set(rows.map((row) => formatDateKey(row.date)))
}

/** Per-venue closed date keys for multi-venue task computations. */
export async function loadClosedDateKeysForVenues(
  venueIds: readonly string[],
  from: Date | string,
  to: Date | string,
  area: ClosedDayArea,
): Promise<Map<string, Set<string>>> {
  const uniqueIds = [...new Set(venueIds)]
  const result = new Map<string, Set<string>>()
  for (const venueId of uniqueIds) result.set(venueId, new Set())
  if (uniqueIds.length === 0) return result

  const column = AREA_COLUMN[area]
  const rows = await prisma.venueClosedDay.findMany({
    where: {
      venueId: { in: uniqueIds },
      deletedAt: null,
      date: { gte: toUtcDate(from), lte: toUtcDate(to) },
      [column]: true,
    },
    select: { venueId: true, date: true },
    orderBy: { date: 'asc' },
  })
  for (const row of rows) {
    result.get(row.venueId)?.add(formatDateKey(row.date))
  }
  return result
}

/** A live closure for one venue/date (optionally only when `area` is affected). */
export async function closedDayForDate(
  venueId: string,
  date: Date | string,
  area?: ClosedDayArea,
): Promise<ClosedDayRecord | null> {
  const row = await prisma.venueClosedDay.findFirst({
    where: {
      venueId,
      deletedAt: null,
      date: toUtcDate(date),
      ...(area ? { [AREA_COLUMN[area]]: true } : {}),
    },
    select: ROW_SELECT,
  })
  return row ? closedDayFromRow(row) : null
}

async function syncBudgetProjection(
  tx: Prisma.TransactionClient,
  venueId: string,
  date: Date,
  closed: boolean,
): Promise<void> {
  const days = await tx.budgetDay.findMany({
    where: { date, period: { venueId, deletedAt: null } },
    select: { id: true },
  })
  if (days.length === 0) return
  const ids = days.map((day) => day.id)
  if (closed) {
    await tx.budgetDay.updateMany({
      where: { id: { in: ids } },
      data: { isWorkingDay: false, pinnedAmount: null },
    })
    await tx.budgetDayAllocation.updateMany({
      where: {
        budgetDayId: { in: ids },
        category: { name: 'REVENUE', deletedAt: null },
      },
      data: { amount: 0 },
    })
  } else {
    await tx.budgetDay.updateMany({
      where: { id: { in: ids } },
      data: { isWorkingDay: true },
    })
  }
}

export interface SaveVenueClosureInput {
  venueId: string
  date: Date | string
  label?: string | null
  areas?: Partial<ClosedDayAreas> | null
  closed: boolean
  actorId?: string | null
}

/**
 * Save/reopen a venue closure and keep `BudgetDay.isWorkingDay` in sync in one
 * transaction. `closed: true` upserts (or revives a soft-deleted row) with the
 * chosen area flags; closing with the budget area selected projects the closure
 * into every live budget period's day for that date (`isWorkingDay=false`,
 * `pinnedAmount=null`, REVENUE zeroed). Reopening or deselecting budget sets
 * the day back to working — existing #295 semantics: amounts regenerate on the
 * next budget save, not here.
 */
export async function saveVenueClosure(
  input: SaveVenueClosureInput,
): Promise<ClosedDayRecord | null> {
  const day = toUtcDate(input.date)
  const label = normaliseClosedLabel(input.label)
  const areas = areasFromFlags(input.areas ?? DEFAULT_CLOSED_AREAS)
  const actorId = input.actorId ?? null

  const row = await prisma.$transaction(async (tx) => {
    if (input.closed) {
      const saved = await tx.venueClosedDay.upsert({
        where: { venueId_date: { venueId: input.venueId, date: day } },
        create: {
          venueId: input.venueId,
          date: day,
          label,
          ...areaRowData(areas),
          createdById: actorId,
        },
        update: {
          label,
          ...areaRowData(areas),
          deletedAt: null,
        },
        select: ROW_SELECT,
      })
      await syncBudgetProjection(tx, input.venueId, day, areas.budget)
      return saved
    }

    await tx.venueClosedDay.updateMany({
      where: { venueId: input.venueId, date: day, deletedAt: null },
      data: { deletedAt: new Date() },
    })
    await syncBudgetProjection(tx, input.venueId, day, false)
    return null
  })

  return row ? closedDayFromRow(row) : null
}

/** Impact counts + current closure for the close/edit/reopen preview modal. */
export async function previewClosureImpact(
  venueId: string,
  date: Date | string,
): Promise<ClosedDayPreview> {
  const day = toUtcDate(date)
  const dateKey = formatDateKey(day)

  const [tasks, shifts, publishedShifts, openShifts, budgetDay, closure] = await Promise.all([
    prisma.task.findMany({
      where: { venueId, deletedAt: null, isActive: true },
      select: {
        scheduleType: true,
        scheduleDays: true,
        customCron: true,
        intervalMonths: true,
        monthlyOption: true,
        monthlyDay: true,
        createdAt: true,
        isOneOff: true,
        dueDate: true,
        rolloverEnabled: true,
      },
    }),
    prisma.shift.count({ where: { venueId, date: day, deletedAt: null } }),
    prisma.shift.count({ where: { venueId, date: day, deletedAt: null, status: 'PUBLISHED' } }),
    prisma.openShift.count({ where: { venueId, date: day, deletedAt: null, status: 'OPEN' } }),
    prisma.budgetDay.findFirst({
      where: { date: day, period: { venueId, deletedAt: null } },
      select: {
        pinnedAmount: true,
        period: { select: { year: true, month: true } },
        allocations: {
          where: { category: { name: 'REVENUE', deletedAt: null } },
          select: { amount: true },
        },
      },
    }),
    closedDayForDate(venueId, dateKey),
  ])

  const tasksDue = tasks.filter((task) => isTaskDueOnDate(task, day)).length
  const revenue = budgetDay
    ? budgetDay.allocations.reduce((sum, allocation) => sum + allocation.amount, 0)
    : 0

  const impact: ClosedDayImpact = {
    date: dateKey,
    tasksDue,
    shifts,
    publishedShifts,
    openShifts,
    budgetDay: budgetDay
      ? {
          exists: true,
          revenue,
          pinnedAmount: budgetDay.pinnedAmount,
          year: budgetDay.period.year,
          month: budgetDay.period.month,
        }
      : { exists: false, revenue: 0, pinnedAmount: null, year: null, month: null },
  }

  return { closure, impact }
}
