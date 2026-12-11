const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const

/**
 * Budget money formatter. Whole-dollar amounts stay compact ($2,500); a pinned
 * amount (or a total that carries one) can have cents, so those are shown with
 * two decimals ($12.50) instead of being silently rounded away.
 */
export function formatBudgetMoney(value: number): string {
  const hasCents = Math.abs(value - Math.round(value)) >= 0.005
  return value.toLocaleString('en-NZ', {
    style: 'currency',
    currency: 'NZD',
    minimumFractionDigits: hasCents ? 2 : 0,
    maximumFractionDigits: hasCents ? 2 : 0,
  })
}

export interface DayWeight {
  mon: number
  tue: number
  wed: number
  thu: number
  fri: number
  sat: number
  sun: number
}

export interface CategoryInput {
  id: string
  name: string
  percentage: number
}

export interface DayInput {
  id: string
  date: Date
  dayOfWeek: number // 0=Sun
  isWorkingDay: boolean
}

export interface CategoryDayAllocation {
  categoryId: string
  categoryName: string
  amount: number
}

export interface DailyBudgetAllocation {
  dayId: string
  date: Date
  dayOfWeek: number
  dayName: string
  isWorkingDay: boolean
  allocations: CategoryDayAllocation[]
  dayTotal: number
}

export interface BudgetMathMetadata {
  targetTotal: number
  allocatedTotal: number
  variance: number
}

export interface BudgetMathResult {
  allocations: DailyBudgetAllocation[]
  metadata: BudgetMathMetadata
}

export interface BreakdownInput {
  id: string
  name: string
  departmentId?: string | null
  departmentName?: string | null
  percentage: number // % of daily REVENUE
}

export interface BreakdownAllocation {
  categoryId: string
  categoryName: string
  departmentId: string | null
  departmentName: string | null
  amount: number
}

export interface DailyBudgetWithBreakdowns {
  dayId: string
  date: Date
  dayOfWeek: number
  dayName: string
  isWorkingDay: boolean
  revenue: number
  breakdowns: BreakdownAllocation[]
}

export interface BudgetMathResultWithBreakdowns {
  allocations: DailyBudgetWithBreakdowns[]
  metadata: BudgetMathMetadata
}

export function computeBreakdowns(
  result: BudgetMathResult,
  breakdownCategories: BreakdownInput[]
): BudgetMathResultWithBreakdowns {
  const allocations: DailyBudgetWithBreakdowns[] = result.allocations.map((day) => {
    const revenue = day.dayTotal
    const breakdowns: BreakdownAllocation[] = []

    if (day.isWorkingDay && revenue > 0) {
      for (const cat of breakdownCategories) {
        if (cat.percentage <= 0) continue
        const raw = revenue * (cat.percentage / 100)
        // Breakdown lines are whole-dollar splits, NOT the day-total step — the
        // visible grid text (`BudgetDailyGrid.buildBreakdownText`) rounds each
        // percentage to whole dollars and adds a REMAINDER so the lines sum to
        // the day. This helper matches that renderer.
        const amount = roundNearest(raw, BREAKDOWN_ROUND_TO)
        breakdowns.push({
          categoryId: cat.id,
          categoryName: cat.name,
          departmentId: cat.departmentId ?? null,
          departmentName: cat.departmentName ?? null,
          amount,
        })
      }
    }

    return {
      dayId: day.dayId,
      date: day.date,
      dayOfWeek: day.dayOfWeek,
      dayName: day.dayName,
      isWorkingDay: day.isWorkingDay,
      revenue,
      breakdowns,
    }
  })

  return { allocations, metadata: result.metadata }
}

/** Every generated day total is a multiple of this (nearest $100). */
const DAY_ROUND_TO = 100
/** Breakdown lines are whole-dollar; see `computeBreakdowns`. */
const BREAKDOWN_ROUND_TO = 1

function roundNearest(value: number, nearest: number): number {
  return Math.round(value / nearest) * nearest
}

export function generateDailyBudgets(
  totalBudget: number,
  categories: CategoryInput[],
  dailyWeights: DayWeight,
  days: DayInput[]
): BudgetMathResult {
  const allocations: DailyBudgetAllocation[] = []

  let totalAllocated = 0

  for (const day of days) {
    const dayResult: DailyBudgetAllocation = {
      dayId: day.id,
      date: day.date,
      dayOfWeek: day.dayOfWeek,
      dayName: DAY_NAMES[day.dayOfWeek].toUpperCase(),
      isWorkingDay: day.isWorkingDay,
      allocations: [],
      dayTotal: 0,
    }

    if (!day.isWorkingDay) {
      allocations.push(dayResult)
      continue
    }

    const weightKey = DAY_NAMES[day.dayOfWeek]
    const dayWeight = dailyWeights[weightKey]

    let dayTotal = 0

    for (const cat of categories) {
      if (cat.percentage <= 0) continue
      const catMonthly = totalBudget * (cat.percentage / 100)
      const raw = catMonthly * (dayWeight / 100)
      const rounded = roundNearest(raw, DAY_ROUND_TO)

      dayResult.allocations.push({
        categoryId: cat.id,
        categoryName: cat.name,
        amount: rounded,
      })
      dayTotal += rounded
    }

    dayResult.dayTotal = dayTotal
    totalAllocated += dayTotal

    allocations.push(dayResult)
  }

  return {
    allocations,
    metadata: {
      targetTotal: totalBudget,
      allocatedTotal: Math.round(totalAllocated * 100) / 100,
      variance: Math.round((totalAllocated - totalBudget) * 100) / 100,
    },
  }
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100
}

function dayShape(day: DayInput): DailyBudgetAllocation {
  return {
    dayId: day.id,
    date: day.date,
    dayOfWeek: day.dayOfWeek,
    dayName: DAY_NAMES[day.dayOfWeek].toUpperCase(),
    isWorkingDay: day.isWorkingDay,
    allocations: [],
    dayTotal: 0,
  }
}

export function generateDailyBudgetsNormalized(
  totalBudget: number,
  categories: CategoryInput[],
  dailyWeights: DayWeight,
  days: DayInput[],
  existingAllocations?: Map<string, number>,
  pinnedAmounts?: Map<string, number>
): BudgetMathResult {
  const allocations: DailyBudgetAllocation[] = []

  // A pin is a durable day total: it wins over `existingAllocations`, is paid
  // out on `categories[0]` (the caller always passes one REVENUE category) and
  // is never rounded (pins keep their exact amount, cents included). A closed
  // day is never pinned, even if one is sent.
  function pinFor(day: DayInput): number | null {
    if (!day.isWorkingDay || !pinnedAmounts) return null
    const raw = pinnedAmounts.get(day.id)
    if (raw === undefined || !Number.isFinite(raw) || raw < 0) return null
    return raw
  }

  const pinnedTotal = days.reduce((sum, day) => sum + (pinFor(day) ?? 0), 0)
  const unpinnedWorkingDays = days.filter((d) => d.isWorkingDay && pinFor(d) === null)

  let totalWeight = 0
  for (const day of unpinnedWorkingDays) {
    totalWeight += dailyWeights[DAY_NAMES[day.dayOfWeek]]
  }

  // No open, unpinned day to spread across (all closed, zero weights, or all
  // open days pinned). Pins still return; the metadata carries the remainder.
  if (totalWeight === 0 || unpinnedWorkingDays.length === 0) {
    for (const day of days) {
      const dayResult = dayShape(day)
      const pin = pinFor(day)
      if (pin !== null && categories.length > 0) {
        dayResult.allocations.push({
          categoryId: categories[0].id,
          categoryName: categories[0].name,
          amount: pin,
        })
        dayResult.dayTotal = pin
      }
      allocations.push(dayResult)
    }
    const allocatedTotal = roundMoney(pinnedTotal)
    return {
      allocations,
      metadata: {
        targetTotal: totalBudget,
        allocatedTotal,
        variance: roundMoney(allocatedTotal - totalBudget),
      },
    }
  }

  // Only what is left after the pins is shared by the open, unpinned days.
  const remaining = Math.max(0, totalBudget - pinnedTotal)
  const eligibleIds = new Set(unpinnedWorkingDays.map((d) => d.id))

  let totalAllocated = 0

  for (const day of days) {
    const dayResult = dayShape(day)

    if (!day.isWorkingDay) {
      allocations.push(dayResult)
      continue
    }

    const pin = pinFor(day)
    if (pin !== null) {
      if (categories.length > 0) {
        dayResult.allocations.push({
          categoryId: categories[0].id,
          categoryName: categories[0].name,
          amount: pin,
        })
      }
      dayResult.dayTotal = pin
      totalAllocated += pin
      allocations.push(dayResult)
      continue
    }

    const existingAmount = existingAllocations?.get(day.id)

    const weightKey = DAY_NAMES[day.dayOfWeek]
    const dayWeight = dailyWeights[weightKey]
    const normalizedWeight = dayWeight / totalWeight

    let dayTotal = 0

    for (const cat of categories) {
      if (cat.percentage <= 0) continue
      const catMonthly = remaining * (cat.percentage / 100)
      const raw = catMonthly * normalizedWeight
      let rounded = roundNearest(raw, DAY_ROUND_TO)

      if (existingAmount !== undefined && existingAmount !== rounded && categories.length === 1) {
        rounded = existingAmount
      }

      dayResult.allocations.push({
        categoryId: cat.id,
        categoryName: cat.name,
        amount: rounded,
      })
      dayTotal += rounded
    }

    dayResult.dayTotal = dayTotal
    totalAllocated += dayTotal

    allocations.push(dayResult)
  }

  const eligible = allocations.filter((a) => eligibleIds.has(a.dayId))
  const byPriority = () =>
    [...eligible].sort(
      (a, b) =>
        dailyWeights[DAY_NAMES[b.dayOfWeek]] - dailyWeights[DAY_NAMES[a.dayOfWeek]] ||
        a.date.getTime() - b.date.getTime()
    )

  if (pinnedAmounts !== undefined) {
    // $100-rounded residual correction (the UI always supplies a pin map).
    // Positive remainder lands on the highest-weight open/unpinned day
    // (earliest date on ties). Every generated day is a $100 multiple, so the
    // month lands on the nearest $100 to the target (after pins); the real
    // difference is carried by the metadata VARIANCE (≤ $50, plus any pin
    // cents), never forced into an odd day. Rounding can still overshoot, so a
    // negative remainder is taken back from the same priority order and never
    // below zero.
    let residual = roundNearest(roundMoney(totalBudget - totalAllocated), DAY_ROUND_TO)
    if (residual > 0) {
      const target = byPriority()[0]
      if (target && target.allocations.length > 0) {
        target.allocations[0].amount = roundMoney(target.allocations[0].amount + residual)
        target.dayTotal = roundMoney(target.dayTotal + residual)
        totalAllocated = roundMoney(totalAllocated + residual)
      }
    } else if (residual < 0) {
      for (const day of byPriority()) {
        if (residual >= 0) break
        const slice = day.allocations[0]
        if (!slice) continue
        const take = Math.min(slice.amount, -residual)
        if (take <= 0) continue
        slice.amount = roundMoney(slice.amount - take)
        day.dayTotal = roundMoney(day.dayTotal - take)
        totalAllocated = roundMoney(totalAllocated - take)
        residual = roundMoney(residual + take)
      }
    }
  } else if (totalAllocated < totalBudget) {
    // Legacy $100-step top-up for callers that do not pass a pin map. Guard
    // the empty pool: today's `priorityDays[idx % 0]` would crash.
    const priorityDays = byPriority()
    if (priorityDays.length > 0) {
      let idx = 0
      while (totalAllocated < totalBudget) {
        const day = priorityDays[idx % priorityDays.length]
        if (!day.allocations[0]) break
        day.allocations[0].amount += DAY_ROUND_TO
        day.dayTotal += DAY_ROUND_TO
        totalAllocated += DAY_ROUND_TO
        idx++
        // Defensive: never spin forever on a pathological input.
        if (idx > priorityDays.length * 1000) break
      }
    }
  }

  return {
    allocations,
    metadata: {
      targetTotal: totalBudget,
      allocatedTotal: roundMoney(totalAllocated),
      variance: roundMoney(totalAllocated - totalBudget),
    },
  }
}
