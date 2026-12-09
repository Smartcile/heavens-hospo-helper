import { describe, it, expect } from 'vitest'
import { generateDailyBudgetsNormalized, computeBreakdowns, formatBudgetMoney } from '@/lib/budget-math'
import type { CategoryInput, DayInput, BreakdownInput } from '@/lib/budget-math'

const revenueCat: CategoryInput = { id: 'rev', name: 'REVENUE', percentage: 100 }

function makeDays(year: number, month: number, count: number): DayInput[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `day-${i + 1}`,
    date: new Date(Date.UTC(year, month - 1, i + 1)),
    dayOfWeek: new Date(Date.UTC(year, month - 1, i + 1)).getUTCDay(),
    isWorkingDay: new Date(Date.UTC(year, month - 1, i + 1)).getUTCDay() !== 0 && new Date(Date.UTC(year, month - 1, i + 1)).getUTCDay() !== 6,
  }))
}

const defaultWeights = { mon: 15, tue: 15, wed: 15, thu: 15, fri: 15, sat: 10, sun: 15 }

describe('generateDailyBudgetsNormalized', () => {
  it('allocates budget across working days', () => {
    const days = makeDays(2026, 7, 31)
    const result = generateDailyBudgetsNormalized(50000, [revenueCat], defaultWeights, days)
    expect(result.allocations).toHaveLength(31)
    expect(result.metadata.targetTotal).toBe(50000)
  })

  it('handles zero working days', () => {
    const days: DayInput[] = [{ id: '1', date: new Date('2026-01-01'), dayOfWeek: 0, isWorkingDay: false }]
    const result = generateDailyBudgetsNormalized(50000, [revenueCat], defaultWeights, days)
    expect(result.metadata.allocatedTotal).toBe(0)
    expect(result.metadata.variance).toBe(-50000)
  })

  it('handles zero total weight', () => {
    const days: DayInput[] = [{ id: '1', date: new Date('2026-01-01'), dayOfWeek: 1, isWorkingDay: true }]
    const zeroWeights = { mon: 0, tue: 0, wed: 0, thu: 0, fri: 0, sat: 0, sun: 0 }
    const result = generateDailyBudgetsNormalized(50000, [revenueCat], zeroWeights, days)
    expect(result.metadata.allocatedTotal).toBe(0)
  })

  it('respects existing allocation override for single-category budgets', () => {
    const days = makeDays(2026, 7, 31)
    const existing = new Map<string, number>()
    const firstWorkingDay = days.find(d => d.isWorkingDay)
    if (!firstWorkingDay) return
    existing.set(firstWorkingDay.id, 5000)
    const result = generateDailyBudgetsNormalized(50000, [revenueCat], defaultWeights, days, existing)
    const workingAllocs = result.allocations.filter(a => a.isWorkingDay)
    expect(workingAllocs.length).toBeGreaterThan(0)
    // Existing allocation is honored (may get bumped by post-rounding correction)
    const firstWorking = workingAllocs[0]
    expect(firstWorking.dayTotal).toBeGreaterThanOrEqual(5000)
  })

  it('ensures allocated does not go below target', () => {
    const days = makeDays(2026, 7, 5).filter(d => d.isWorkingDay)
    const result = generateDailyBudgetsNormalized(10000, [revenueCat], defaultWeights, days)
    expect(result.metadata.allocatedTotal).toBeGreaterThanOrEqual(result.metadata.targetTotal)
  })
})

describe('generateDailyBudgetsNormalized — pinned and closed days (#295)', () => {
  const dayTotal = (result: ReturnType<typeof generateDailyBudgetsNormalized>, dayId: string) =>
    result.allocations.find((a) => a.dayId === dayId)?.dayTotal ?? 0

  it('keeps a pinned day exactly at its amount and shares only the remainder', () => {
    const days = makeDays(2026, 7, 31)
    const firstWorking = days.find((d) => d.isWorkingDay)!
    const pins = new Map([[firstWorking.id, 5000.5]])
    const result = generateDailyBudgetsNormalized(50000, [revenueCat], defaultWeights, days, undefined, pins)

    expect(dayTotal(result, firstWorking.id)).toBe(5000.5)
    // The month still reconciles exactly — pins are never $500-rounded.
    expect(result.metadata.allocatedTotal).toBe(50000)
    expect(result.metadata.variance).toBe(0)

    const unpinnedTotal = result.allocations
      .filter((a) => a.isWorkingDay && a.dayId !== firstWorking.id)
      .reduce((sum, a) => sum + a.dayTotal, 0)
    expect(Math.round(unpinnedTotal * 100) / 100).toBe(44999.5)
  })

  it('pins beat legacy existingAllocations', () => {
    const days = makeDays(2026, 7, 31)
    const firstWorking = days.find((d) => d.isWorkingDay)!
    const existing = new Map([[firstWorking.id, 9000]])
    const pins = new Map([[firstWorking.id, 1000]])
    const result = generateDailyBudgetsNormalized(50000, [revenueCat], defaultWeights, days, existing, pins)
    expect(dayTotal(result, firstWorking.id)).toBe(1000)
  })

  it('gives a pinned closed day zero and keeps the month reconciled', () => {
    const days = makeDays(2026, 7, 31)
    const sunday = days.find((d) => !d.isWorkingDay)!
    const pins = new Map([[sunday.id, 5000]])
    const result = generateDailyBudgetsNormalized(50000, [revenueCat], defaultWeights, days, undefined, pins)
    expect(dayTotal(result, sunday.id)).toBe(0)
    expect(result.metadata.allocatedTotal).toBe(50000)
  })

  it('re-spreads a closed day across the remaining open days', () => {
    const days = makeDays(2026, 7, 31)
    const closed = days.find((d) => d.isWorkingDay)!
    const toggled = days.map((d) => (d.id === closed.id ? { ...d, isWorkingDay: false } : d))
    const result = generateDailyBudgetsNormalized(50000, [revenueCat], defaultWeights, toggled, undefined, new Map())
    expect(dayTotal(result, closed.id)).toBe(0)
    expect(result.metadata.allocatedTotal).toBe(50000)
    expect(result.metadata.variance).toBe(0)
  })

  it('pins above the total give unpinned days zero and a positive variance', () => {
    const days = makeDays(2026, 7, 31)
    const firstWorking = days.find((d) => d.isWorkingDay)!
    const pins = new Map([[firstWorking.id, 60000]])
    const result = generateDailyBudgetsNormalized(50000, [revenueCat], defaultWeights, days, undefined, pins)

    expect(dayTotal(result, firstWorking.id)).toBe(60000)
    expect(result.metadata.allocatedTotal).toBe(60000)
    expect(result.metadata.variance).toBe(10000)
    const unpinned = result.allocations.filter((a) => a.isWorkingDay && a.dayId !== firstWorking.id)
    expect(unpinned.every((a) => a.dayTotal === 0)).toBe(true)
  })

  it('every open day pinned: no hang, pins intact, negative variance for the unallocated rest', () => {
    const days: DayInput[] = [
      { id: 'wd1', date: new Date(Date.UTC(2026, 6, 1)), dayOfWeek: 3, isWorkingDay: true },
      { id: 'wd2', date: new Date(Date.UTC(2026, 6, 2)), dayOfWeek: 4, isWorkingDay: true },
    ]
    const pins = new Map([['wd1', 1000], ['wd2', 2000]])
    const result = generateDailyBudgetsNormalized(50000, [revenueCat], defaultWeights, days, undefined, pins)
    expect(dayTotal(result, 'wd1')).toBe(1000)
    expect(dayTotal(result, 'wd2')).toBe(2000)
    expect(result.metadata.allocatedTotal).toBe(3000)
    expect(result.metadata.variance).toBe(-47000)
  })

  it('exact total with a non-round pin and an empty pin map', () => {
    const days = makeDays(2026, 7, 31)
    const firstWorking = days.find((d) => d.isWorkingDay)!
    const pinned = generateDailyBudgetsNormalized(
      50000, [revenueCat], defaultWeights, days, undefined, new Map([[firstWorking.id, 1234.56]])
    )
    expect(pinned.metadata.allocatedTotal).toBe(50000)

    const auto = generateDailyBudgetsNormalized(50000, [revenueCat], defaultWeights, days, undefined, new Map())
    expect(auto.metadata.allocatedTotal).toBe(50000)
    expect(auto.metadata.variance).toBe(0)
  })

  it('legacy no-pin calls keep the $500-step behaviour', () => {
    const days = makeDays(2026, 7, 31)
    const result = generateDailyBudgetsNormalized(50321, [revenueCat], defaultWeights, days)
    const pinnedStyle = generateDailyBudgetsNormalized(50321, [revenueCat], defaultWeights, days, undefined, new Map())
    // The exact-residual path only applies when a pin map is supplied.
    expect(result.metadata.allocatedTotal).toBe(50500)
    expect(pinnedStyle.metadata.allocatedTotal).toBe(50321)
    expect(result.metadata.allocatedTotal % 500).toBe(0)
  })

  it('takes back rounding overshoot instead of overspending (negative residual)', () => {
    // 22 Mondays at weight 15: each rounds $2,272.73 up to $2,500 → $55,000.
    const days: DayInput[] = Array.from({ length: 22 }, (_, i) => ({
      id: `m${i + 1}`,
      date: new Date(Date.UTC(2026, 6, i + 1)),
      dayOfWeek: 1,
      isWorkingDay: true,
    }))
    const weights = { mon: 15, tue: 0, wed: 0, thu: 0, fri: 0, sat: 0, sun: 0 }
    const result = generateDailyBudgetsNormalized(50000, [revenueCat], weights, days, undefined, new Map())

    expect(result.metadata.allocatedTotal).toBe(50000)
    expect(result.metadata.variance).toBe(0)
    // The $5,000 overshoot is removed from the highest-weight (earliest) days,
    // never leaving a negative day.
    const totals = result.allocations.map((a) => a.dayTotal)
    expect(totals.every((t) => t >= 0)).toBe(true)
    expect(totals.reduce((sum, t) => sum + t, 0)).toBe(50000)
    expect(totals.slice(0, 2)).toEqual([0, 0])
    expect(totals[2]).toBe(2500)
  })
})

describe('formatBudgetMoney', () => {
  it('keeps whole dollars compact and shows cents when the amount has them', () => {
    expect(formatBudgetMoney(2500)).toBe('$2,500')
    expect(formatBudgetMoney(0)).toBe('$0')
    expect(formatBudgetMoney(12.5)).toBe('$12.50')
    expect(formatBudgetMoney(1234.56)).toBe('$1,234.56')
  })
})

describe('computeBreakdowns', () => {
  it('computes category breakdowns from revenue', () => {
    const days = makeDays(2026, 7, 1)
    const result = generateDailyBudgetsNormalized(10000, [revenueCat], defaultWeights, days)
    const breakdownCats: BreakdownInput[] = [
      { id: 'bev', name: 'BEVERAGE', percentage: 30 },
      { id: 'food', name: 'FOOD', percentage: 50 },
      { id: 'rem', name: 'REMAINDER', percentage: 20 },
    ]
    const withBreakdowns = computeBreakdowns(result, breakdownCats)
    expect(withBreakdowns.allocations).toHaveLength(1)
    if (withBreakdowns.allocations[0].isWorkingDay) {
      expect(withBreakdowns.allocations[0].breakdowns.length).toBeGreaterThan(0)
    }
  })

  it('handles non-working days (empty breakdowns)', () => {
    const days: DayInput[] = [{ id: '1', date: new Date('2026-01-01'), dayOfWeek: 0, isWorkingDay: false }]
    const result = generateDailyBudgetsNormalized(10000, [revenueCat], defaultWeights, days)
    const breakdownCats: BreakdownInput[] = [{ id: 'bev', name: 'BEVERAGE', percentage: 30 }]
    const withBreakdowns = computeBreakdowns(result, breakdownCats)
    expect(withBreakdowns.allocations[0].breakdowns).toEqual([])
  })

  it('skips zero-percentage categories', () => {
    const days = makeDays(2026, 7, 1)
    const result = generateDailyBudgetsNormalized(10000, [revenueCat], defaultWeights, days)
    const breakdownCats: BreakdownInput[] = [
      { id: 'zero', name: 'ZERO', percentage: 0 },
    ]
    const withBreakdowns = computeBreakdowns(result, breakdownCats)
    const working = withBreakdowns.allocations.find(d => d.isWorkingDay)
    if (working) {
      expect(working.breakdowns).toEqual([])
    }
  })
})
