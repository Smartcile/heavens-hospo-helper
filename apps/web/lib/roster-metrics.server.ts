// The shared roster-week reader (Phase 0 of #269).
//
// `/api/admin/roster` renders this week grid and meeting metrics read the same
// labour figures. Keeping the query + role-rate resolution + summary here means
// the two surfaces cannot drift on paid hours, labour cost or staffing ratio.
//
// Prisma — never import from a client component.

import { prisma } from '@hospo-ops/db'
import { formatDateKey } from '@/lib/scheduling'
import {
  positionWeekTotals,
  rosterWeekSummary,
  staffWeekTotals,
  type RosterShift,
  type RosterWeekSummary,
  type StaffPositionTotal,
  type StaffWeekTotal,
} from '@/lib/roster-math'
import { resolveStaffRate } from '@/lib/staff-rate'
import { operationalStaffWhere } from '@/lib/staff-profile'

export interface RosterWeekMetrics {
  /** Shifts in the range, mapped to the grid payload shape. */
  shifts: RosterShift[]
  /** Budget module REVENUE allocation per date, for the footer ratio. */
  budgetedSalesByDate: Record<string, number>
  summary: RosterWeekSummary
  /** Server-computed per-staff totals keyed by staffId (real rates). */
  staffTotals: Record<string, StaffWeekTotal>
  /** Server-computed per-position totals (anonymous aggregates, real rates). */
  positionTotals: StaffPositionTotal[]
}

/**
 * Read one week (or any range) of shifts, resolve each person's role rate and
 * summarise paid hours / labour cost / budgeted sales. `start` and `end` are the
 * UTC-anchored dates the route already uses.
 */
export async function loadRosterWeekMetrics(
  venueId: string,
  start: Date,
  end: Date,
): Promise<RosterWeekMetrics> {
  const [shifts, staff, budgetDays] = await Promise.all([
    prisma.shift.findMany({
      where: { venueId, deletedAt: null, date: { gte: start, lte: end } },
      include: { position: { select: { name: true, colour: true } } },
      orderBy: { startTime: 'asc' },
    }),
    prisma.staff.findMany({
      where: { venueId, deletedAt: null, isActive: true, ...operationalStaffWhere() },
      select: {
        id: true,
        hourlyRate: true,
        positions: {
          select: {
            positionId: true,
            hourlyRate: true,
            position: { select: { hourlyRate: true } },
          },
        },
      },
    }),
    prisma.budgetDay.findMany({
      where: { date: { gte: start, lte: end } },
      include: {
        allocations: { include: { category: { select: { name: true } } } },
      },
    }),
  ])

  const budgetedSalesByDate: Record<string, number> = {}
  for (const day of budgetDays) {
    const key = formatDateKey(day.date)
    budgetedSalesByDate[key] = day.allocations
      .filter((a) => a.category.name.toUpperCase() === 'REVENUE')
      .reduce((sum, a) => sum + a.amount, 0)
  }

  const shiftsOut: RosterShift[] = shifts.map((s) => ({
    id: s.id,
    staffId: s.staffId,
    date: formatDateKey(s.date),
    startTime: s.startTime,
    endTime: s.endTime,
    breakMinutes: s.breakMinutes,
    colour: s.colour,
    tag: s.tag,
    note: s.note,
    status: s.status,
    positionId: s.positionId,
    positionName: s.position?.name ?? null,
    positionColour: s.position?.colour ?? null,
    calendarEventId: s.calendarEventId,
  }))

  // Role-resolved rates for the labour-cost footer.
  const rates = staff.map((s) => ({
    staffId: s.id,
    hourlyRate: s.hourlyRate,
    positions: s.positions
      .map((sp) => ({
        positionId: sp.positionId,
        rate: resolveStaffRate({
          staffPositionRate: sp.hourlyRate,
          positionRate: sp.position.hourlyRate,
          staffRate: s.hourlyRate,
        }),
      }))
      .filter((p): p is { positionId: string; rate: number } => p.rate != null),
  }))

  return {
    shifts: shiftsOut,
    budgetedSalesByDate,
    summary: rosterWeekSummary(shiftsOut, rates, budgetedSalesByDate),
    staffTotals: Object.fromEntries(staffWeekTotals(shiftsOut, rates)),
    positionTotals: positionWeekTotals(shiftsOut, rates),
  }
}
