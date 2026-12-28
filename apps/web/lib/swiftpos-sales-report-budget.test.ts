import { describe, expect, it } from 'vitest'
import {
  SALES_REPORT_BUDGET_NO_ACCESS_COPY,
  SALES_REPORT_BUDGET_NO_BUDGET_COPY,
  SALES_REPORT_BUDGET_ZERO_COPY,
  buildSalesReportBudgetBlock,
  buildSalesReportBudgetChartOverlay,
  buildSalesReportBudgetGrid,
  compareSalesReportBudget,
  formatSalesReportBudgetPercent,
  normaliseSalesReportBudget,
  salesReportBudgetDaysByDate,
  salesReportBudgetMissingCaveat,
  salesReportBudgetStateNote,
  salesReportBudgetSummary,
  salesReportBudgetUsable,
} from '@/lib/swiftpos-sales-report-budget'

const day = (date: string, revenue: number, isWorkingDay = true) => ({
  date,
  revenue,
  isWorkingDay,
})

describe('buildSalesReportBudgetBlock', () => {
  it('marks closed days $0, missing days null, excludes missing from the total and resolves OK', () => {
    const block = buildSalesReportBudgetBlock({
      from: '2026-12-14',
      to: '2026-12-16',
      days: [
        day('2026-12-14', 500),
        day('2026-12-15', 999, false),
      ],
    })
    expect(block.access).toBe(true)
    expect(block.state).toBe('OK')
    expect(block.from).toBe('2026-12-14')
    expect(block.to).toBe('2026-12-16')
    expect(block.total).toBe(500)
    expect(block.missingDayCount).toBe(1)
    expect(block.days).toEqual([
      { date: '2026-12-14', amount: 500, closed: false },
      { date: '2026-12-15', amount: 0, closed: true },
      { date: '2026-12-16', amount: null, closed: false },
    ])
  })

  it('returns NO_BUDGET with no rows and ZERO_BUDGET when rows exist but REVENUE totals 0', () => {
    const none = buildSalesReportBudgetBlock({
      from: '2026-12-14',
      to: '2026-12-15',
      days: [],
    })
    expect(none.state).toBe('NO_BUDGET')
    expect(none.total).toBeNull()
    expect(none.missingDayCount).toBe(2)
    expect(none.days?.map((entry) => entry.amount)).toEqual([null, null])

    const closedOnly = buildSalesReportBudgetBlock({
      from: '2026-12-14',
      to: '2026-12-15',
      days: [day('2026-12-14', 250, false), day('2026-12-15', 0)],
    })
    expect(closedOnly.state).toBe('ZERO_BUDGET')
    expect(closedOnly.total).toBe(0)
    expect(closedOnly.missingDayCount).toBe(0)
    expect(closedOnly.days?.map((entry) => entry.amount)).toEqual([0, 0])
  })

  it('sums multi-month ranges across live periods in one block and ignores out-of-range/invalid entries', () => {
    const block = buildSalesReportBudgetBlock({
      from: '2026-11-29',
      to: '2026-12-02',
      days: [
        day('2026-11-28', 999), // before range
        day('2026-11-29', 100.1),
        day('2026-11-30', 200),
        day('2026-12-01', -50),
        day('2026-12-02', 25),
        day('not-a-date', 500),
      ],
    })
    expect(block.state).toBe('OK')
    expect(block.total).toBe(275.1)
    expect(block.missingDayCount).toBe(0)
    expect(block.days).toHaveLength(4)
  })

  it('handles an invalid range without throwing', () => {
    const block = buildSalesReportBudgetBlock({
      from: '2026-12-15',
      to: '2026-12-14',
      days: [day('2026-12-14', 10)],
    })
    expect(block.state).toBe('NO_BUDGET')
    expect(block.total).toBeNull()
    expect(block.days).toEqual([])
  })
})

describe('normaliseSalesReportBudget', () => {
  it('returns null for absent or malformed payloads', () => {
    expect(normaliseSalesReportBudget(undefined)).toBeNull()
    expect(normaliseSalesReportBudget(null)).toBeNull()
    expect(normaliseSalesReportBudget('budget')).toBeNull()
    expect(normaliseSalesReportBudget({})).toBeNull()
    expect(normaliseSalesReportBudget({ access: true, state: 'NOPE' })).toBeNull()
  })

  it('never leaks amounts when access is false', () => {
    expect(normaliseSalesReportBudget({ access: false })).toEqual({
      access: false,
      state: 'NO_ACCESS',
    })
    expect(
      normaliseSalesReportBudget({
        access: false,
        state: 'NO_ACCESS',
        total: 1234,
        days: [{ date: '2026-12-15', amount: 1234, closed: false }],
      }),
    ).toEqual({ access: false, state: 'NO_ACCESS' })
    expect(normaliseSalesReportBudget({ access: true, state: 'NO_ACCESS', total: 5 })).toEqual({
      access: false,
      state: 'NO_ACCESS',
    })
  })

  it('parses a valid block tolerantly, dedupes/sorts days and strips bad entries', () => {
    const parsed = normaliseSalesReportBudget({
      access: true,
      state: 'ok',
      from: '2026-12-14',
      to: '2026-12-15',
      total: '125.555',
      missingDayCount: '1',
      days: [
        { date: '2026-12-15', amount: '25.555', closed: true },
        { date: '2026-12-14', amount: 100, closed: false },
        { date: '2026-12-14', amount: 999, closed: false },
        { date: '2026-12-16', amount: 'not-a-number' },
        { date: 'bad', amount: 50 },
        null,
      ],
    })
    expect(parsed).toEqual({
      access: true,
      state: 'OK',
      from: '2026-12-14',
      to: '2026-12-15',
      total: 125.56,
      missingDayCount: 1,
      days: [
        { date: '2026-12-14', amount: 100, closed: false },
        { date: '2026-12-15', amount: 25.56, closed: true },
        { date: '2026-12-16', amount: null, closed: false },
      ],
    })
  })
})

describe('budget state helpers', () => {
  const okBlock = buildSalesReportBudgetBlock({
    from: '2026-12-14',
    to: '2026-12-15',
    days: [day('2026-12-14', 500), day('2026-12-15', 300)],
  })

  it('maps the widget-matching state copy', () => {
    expect(salesReportBudgetStateNote({ access: false, state: 'NO_ACCESS' })).toBe(
      SALES_REPORT_BUDGET_NO_ACCESS_COPY,
    )
    expect(salesReportBudgetStateNote({ access: true, state: 'NO_BUDGET' })).toBe(
      SALES_REPORT_BUDGET_NO_BUDGET_COPY,
    )
    expect(salesReportBudgetStateNote({ access: true, state: 'ZERO_BUDGET' })).toBe(
      SALES_REPORT_BUDGET_ZERO_COPY,
    )
    expect(salesReportBudgetStateNote(okBlock)).toBeNull()
    expect(salesReportBudgetStateNote(undefined)).toBeNull()
  })

  it('flags usable budgets (OK / ZERO_BUDGET) and missing-day caveats', () => {
    expect(salesReportBudgetUsable(okBlock)).toBe(true)
    expect(salesReportBudgetUsable({ access: true, state: 'ZERO_BUDGET' })).toBe(true)
    expect(salesReportBudgetUsable({ access: true, state: 'NO_BUDGET' })).toBe(false)
    expect(salesReportBudgetUsable({ access: false, state: 'NO_ACCESS' })).toBe(false)
    expect(salesReportBudgetUsable(undefined)).toBe(false)

    expect(salesReportBudgetMissingCaveat(okBlock)).toBeNull()
    expect(salesReportBudgetMissingCaveat({ access: true, state: 'NO_BUDGET', missingDayCount: 2 })).toBeNull()
    const partial = buildSalesReportBudgetBlock({
      from: '2026-12-14',
      to: '2026-12-15',
      days: [day('2026-12-14', 500)],
    })
    expect(salesReportBudgetMissingCaveat(partial)).toBe(
      'BUDGET MISSING FOR 1 DAY — EXCLUDED FROM THE RANGE TOTAL, NEVER EXTRAPOLATED.',
    )
    const two = buildSalesReportBudgetBlock({
      from: '2026-12-14',
      to: '2026-12-16',
      days: [day('2026-12-14', 500)],
    })
    expect(salesReportBudgetMissingCaveat(two)).toContain('2 DAYS')
  })

  it('keys days by date only for accessible blocks', () => {
    expect(Object.keys(salesReportBudgetDaysByDate(okBlock)).sort()).toEqual([
      '2026-12-14',
      '2026-12-15',
    ])
    expect(salesReportBudgetDaysByDate({ access: false, state: 'NO_ACCESS' })).toEqual({})
    expect(salesReportBudgetDaysByDate(undefined)).toEqual({})
  })
})

describe('compareSalesReportBudget + summary', () => {
  it('computes variance and achieved % with the zero-budget and no-budget rules', () => {
    const over = compareSalesReportBudget(1200, 1000)
    expect(over).toEqual({
      actual: 1200,
      budget: 1000,
      variance: 200,
      achievedPercent: 120,
      status: 'ABOVE',
    })
    const under = compareSalesReportBudget(800, 1000)
    expect(under.variance).toBe(-200)
    expect(under.achievedPercent).toBe(80)
    expect(under.status).toBe('BELOW')

    const zero = compareSalesReportBudget(250, 0)
    expect(zero.variance).toBe(250)
    expect(zero.achievedPercent).toBeNull()
    expect(zero.status).toBe('ZERO_BUDGET')

    const none = compareSalesReportBudget(250, null)
    expect(none.budget).toBeNull()
    expect(none.variance).toBeNull()
    expect(none.achievedPercent).toBeNull()
    expect(none.status).toBe('NO_BUDGET')

    expect(formatSalesReportBudgetPercent(120)).toBe('120.0%')
    expect(formatSalesReportBudgetPercent(null)).toBe('—')
    expect(formatSalesReportBudgetPercent(undefined)).toBe('—')
  })

  it('summarises the range from vendor totals.gross and the known-day budget total', () => {
    const block = buildSalesReportBudgetBlock({
      from: '2026-12-14',
      to: '2026-12-16',
      days: [day('2026-12-14', 500), day('2026-12-15', 500)],
    })
    const summary = salesReportBudgetSummary(1250, block)
    expect(summary).toEqual({
      state: 'OK',
      actual: 1250,
      budget: 1000,
      variance: 250,
      achievedPercent: 125,
      status: 'ABOVE',
      missingDayCount: 1,
    })
    expect(salesReportBudgetSummary(100, { access: false, state: 'NO_ACCESS' })).toBeNull()
    expect(salesReportBudgetSummary(100, undefined)).toBeNull()
  })
})

describe('buildSalesReportBudgetGrid', () => {
  it('builds the full from..to calendar grid with no-sales, missing and closed days', () => {
    const block = buildSalesReportBudgetBlock({
      from: '2026-12-14',
      to: '2026-12-17',
      days: [
        day('2026-12-14', 500),
        day('2026-12-15', 999, false),
        day('2026-12-17', 300),
      ],
    })
    const grid = buildSalesReportBudgetGrid({
      from: '2026-12-14',
      to: '2026-12-17',
      rows: [
        { key: '2026-12-14', gross: 600 },
        { key: '2026-12-16', gross: 50 },
        { key: '2026-12-16', gross: 50 },
        { key: '2026-12-18', gross: 999 }, // outside range
        { key: 'week-1', gross: 999 },
      ],
      budget: block,
    })
    expect(grid).toHaveLength(4)
    expect(grid[0]).toMatchObject({
      date: '2026-12-14',
      actual: 600,
      budget: 500,
      closed: false,
      hasSales: true,
      variance: 100,
      achievedPercent: 120,
      status: 'ABOVE',
    })
    expect(grid[1]).toMatchObject({
      date: '2026-12-15',
      actual: 0,
      budget: 0,
      closed: true,
      hasSales: false,
      variance: 0,
      achievedPercent: null,
      status: 'ZERO_BUDGET',
    })
    expect(grid[2]).toMatchObject({
      date: '2026-12-16',
      actual: 100,
      budget: null, // missing BudgetDay
      closed: false,
      hasSales: true,
      variance: null,
      achievedPercent: null,
      status: 'NO_BUDGET',
    })
    expect(grid[3]).toMatchObject({
      date: '2026-12-17',
      actual: 0,
      budget: 300,
      hasSales: false,
      variance: -300,
      achievedPercent: 0,
      status: 'BELOW',
    })
  })

  it('shows null budget for every day when no budget block/access exists', () => {
    const grid = buildSalesReportBudgetGrid({
      from: '2026-12-14',
      to: '2026-12-15',
      rows: [],
      budget: { access: false, state: 'NO_ACCESS' },
    })
    expect(grid.map((row) => row.budget)).toEqual([null, null])
    expect(grid.map((row) => row.actual)).toEqual([0, 0])
    expect(buildSalesReportBudgetGrid({ from: 'bad', to: '2026-12-15', rows: [], budget: null })).toEqual([])
  })
})

describe('buildSalesReportBudgetChartOverlay', () => {
  const block = buildSalesReportBudgetBlock({
    from: '2026-12-14',
    to: '2026-12-16',
    days: [day('2026-12-14', 750), day('2026-12-15', 0), day('2026-12-16', 100)],
  })

  it('maps daily keys to budget values and scales the axis max to include budget', () => {
    const overlay = buildSalesReportBudgetChartOverlay(
      [
        { key: '2026-12-14', gross: 400 },
        { key: '2026-12-15', gross: 50 },
        { key: 'week-1', gross: 900 },
      ],
      block,
    )
    expect(overlay.hasBudget).toBe(true)
    expect(overlay.budgetByKey).toEqual({
      '2026-12-14': 750,
      '2026-12-15': 0,
      'week-1': null,
    })
    expect(overlay.maxValue).toBe(900)
  })

  it('leaves non-day keys null and ignores budget when unavailable', () => {
    const noAccess = buildSalesReportBudgetChartOverlay(
      [{ key: '2026-12-14', gross: 400 }],
      { access: false, state: 'NO_ACCESS' },
    )
    expect(noAccess).toEqual({
      budgetByKey: { '2026-12-14': null },
      hasBudget: false,
      maxValue: 400,
    })
    const noBudget = buildSalesReportBudgetChartOverlay(
      [{ key: '2026-12-14', gross: 400 }],
      { access: true, state: 'NO_BUDGET' },
    )
    expect(noBudget.hasBudget).toBe(false)
    expect(noBudget.maxValue).toBe(400)
  })

  it('keeps budget of 0 visible on a ZERO_BUDGET block and reports gaps as null', () => {
    const partial = buildSalesReportBudgetBlock({
      from: '2026-12-14',
      to: '2026-12-15',
      days: [day('2026-12-14', 0)],
    })
    const overlay = buildSalesReportBudgetChartOverlay(
      [
        { key: '2026-12-14', gross: 100 },
        { key: '2026-12-15', gross: 200 },
      ],
      partial,
    )
    expect(overlay.hasBudget).toBe(true)
    expect(overlay.budgetByKey['2026-12-14']).toBe(0)
    expect(overlay.budgetByKey['2026-12-15']).toBeNull()
    expect(overlay.maxValue).toBe(200)
  })
})
