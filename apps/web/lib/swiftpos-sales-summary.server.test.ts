import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  prisma: {
    budgetDay: { findMany: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))

import { loadSwiftPosBudgetRange } from '@/lib/swiftpos-sales-summary.server'
import { tradingDayKeyToDate } from '@/lib/swiftpos-trading-day'

function budgetDay(
  date: string,
  isWorkingDay: boolean,
  allocations: Array<{ name: string; amount: number }>,
) {
  return {
    date: tradingDayKeyToDate(date),
    isWorkingDay,
    allocations: allocations.map((allocation) => ({
      amount: allocation.amount,
      category: { name: allocation.name },
    })),
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.prisma.budgetDay.findMany.mockResolvedValue([])
})

describe('loadSwiftPosBudgetRange', () => {
  it('reads live venue periods and live categories in one query across the whole range', async () => {
    await loadSwiftPosBudgetRange('venue-1', '2026-11-29', '2026-12-02')
    expect(mocks.prisma.budgetDay.findMany).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.budgetDay.findMany).toHaveBeenCalledWith({
      where: {
        date: {
          gte: tradingDayKeyToDate('2026-11-29'),
          lte: tradingDayKeyToDate('2026-12-02'),
        },
        period: { venueId: 'venue-1', deletedAt: null },
      },
      select: {
        date: true,
        isWorkingDay: true,
        allocations: {
          where: { category: { deletedAt: null } },
          select: { amount: true, category: { select: { name: true } } },
        },
      },
    })
  })

  it('sums live REVENUE allocations only, keeps closed days at $0 and missing days null', async () => {
    mocks.prisma.budgetDay.findMany.mockResolvedValue([
      budgetDay('2026-11-29', true, [
        { name: 'REVENUE', amount: 300 },
        { name: 'COGS', amount: 400 },
      ]),
      budgetDay('2026-11-30', true, [
        { name: 'Revenue', amount: 125.5 },
        { name: 'WAGES', amount: 90 },
      ]),
      budgetDay('2026-12-01', false, [{ name: 'REVENUE', amount: 999 }]),
      // 2026-12-02 missing → null
    ])
    const block = await loadSwiftPosBudgetRange('venue-1', '2026-11-29', '2026-12-02')
    expect(block).toMatchObject({
      access: true,
      state: 'OK',
      from: '2026-11-29',
      to: '2026-12-02',
      total: 425.5,
      missingDayCount: 1,
      days: [
        { date: '2026-11-29', amount: 300, closed: false },
        { date: '2026-11-30', amount: 125.5, closed: false },
        { date: '2026-12-01', amount: 0, closed: true },
        { date: '2026-12-02', amount: null, closed: false },
      ],
    })
  })

  it('returns NO_BUDGET when the range has no live BudgetDay rows and ZERO_BUDGET for a zero revenue total', async () => {
    const empty = await loadSwiftPosBudgetRange('venue-1', '2026-12-14', '2026-12-15')
    expect(empty.state).toBe('NO_BUDGET')
    expect(empty.total).toBeNull()
    expect(empty.missingDayCount).toBe(2)

    mocks.prisma.budgetDay.findMany.mockResolvedValue([
      budgetDay('2026-12-14', true, [{ name: 'COGS', amount: 500 }]),
      budgetDay('2026-12-15', false, [{ name: 'REVENUE', amount: 100 }]),
    ])
    const zero = await loadSwiftPosBudgetRange('venue-1', '2026-12-14', '2026-12-15')
    expect(zero.state).toBe('ZERO_BUDGET')
    expect(zero.total).toBe(0)
    expect(zero.missingDayCount).toBe(0)
  })
})
