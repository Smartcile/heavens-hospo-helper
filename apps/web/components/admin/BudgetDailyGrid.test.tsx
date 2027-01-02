import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { BudgetDailyGrid, type BudgetDayState } from '@/components/admin/BudgetDailyGrid'
import type { BudgetMathResultWithBreakdowns } from '@/lib/budget-math'
import type { BudgetEventsSummary } from '@/lib/budget-events'

const DAY_INPUTS: BudgetDayState[] = [
  { id: 'd1', date: '2026-12-01T00:00:00.000Z', isWorkingDay: true, label: null, pinnedAmount: null },
  { id: 'd2', date: '2026-12-02T00:00:00.000Z', isWorkingDay: true, label: 'CHRISTMAS DAY — CLOSED', pinnedAmount: 1234 },
  { id: 'd3', date: '2026-12-03T00:00:00.000Z', isWorkingDay: false, label: null, pinnedAmount: null },
]

function makeResult(days: BudgetDayState[] = DAY_INPUTS): BudgetMathResultWithBreakdowns {
  return {
    allocations: days.map((d) => {
      const date = new Date(d.date)
      return {
        dayId: d.id,
        date,
        dayOfWeek: date.getUTCDay(),
        dayName: ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'][date.getUTCDay()],
        isWorkingDay: d.isWorkingDay,
        revenue: d.isWorkingDay ? (d.pinnedAmount ?? 2000) : 0,
        breakdowns: [],
      }
    }),
    metadata: { targetTotal: 50000, allocatedTotal: 50000, variance: 0 },
  }
}

const EVENTS: BudgetEventsSummary = {
  total: 3,
  monthByArea: [
    { areaId: 'a1', areaName: 'BAR', colour: '#60A5FA', count: 2 },
    { areaId: 'a2', areaName: 'RESTAURANT', colour: '#FACC15', count: 1 },
  ],
  byDay: {
    '2026-12-02': {
      total: 2,
      byArea: [
        { areaId: 'a1', areaName: 'BAR', colour: '#60A5FA', count: 2 },
      ],
      events: [
        {
          id: 'e1', title: 'PRIVATE FUNCTION', areaId: 'a1', areaName: 'BAR', colour: '#60A5FA',
          allDay: false, startTime: '12:00', endTime: '15:00', pax: 60,
        },
        {
          id: 'e2', title: 'QUIZ NIGHT', areaId: 'a1', areaName: 'BAR', colour: '#60A5FA',
          allDay: true, startTime: 'ALL DAY', endTime: null, pax: null,
        },
      ],
    },
  },
}

function renderGrid(overrides: Partial<Parameters<typeof BudgetDailyGrid>[0]> = {}) {
  const props = {
    result: makeResult(),
    allocations: DAY_INPUTS.map((d) => ({
      categoryId: 'rev',
      budgetDayId: d.id,
      amount: d.isWorkingDay ? (d.pinnedAmount ?? 2000) : 0,
      note: '',
    })),
    revenueCategoryId: 'rev',
    breakdownCategories: [],
    days: DAY_INPUTS,
    totalBudget: 50000,
    events: EVENTS,
    onToggleClosed: vi.fn(),
    onLabelChange: vi.fn(),
    onPinChange: vi.fn(),
    ...overrides,
  }
  render(<BudgetDailyGrid {...props} />)
  return props
}

describe('BudgetDailyGrid (#295)', () => {
  it('renders the CLOSED toggle as pressed for a closed day, with $0 and no pin input', () => {
    renderGrid()
    const closed = screen.getByLabelText('CLOSED DAY 3')
    expect(closed.getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByLabelText('PIN DAY 3')).toBeNull()
    expect(screen.getByLabelText('PIN DAY 1')).toBeTruthy()
  })

  it('calls onToggleClosed when the CLOSED toggle is clicked', () => {
    const props = renderGrid()
    fireEvent.click(screen.getByLabelText('CLOSED DAY 1'))
    expect(props.onToggleClosed).toHaveBeenCalledWith('d1')
  })

  it('shows and edits the day label, including on a closed day', () => {
    const props = renderGrid()
    expect(screen.getByLabelText('LABEL DAY 2')).toHaveValue('CHRISTMAS DAY — CLOSED')
    fireEvent.change(screen.getByLabelText('LABEL DAY 1'), { target: { value: 'PRIVATE FUNCTION' } })
    expect(props.onLabelChange).toHaveBeenCalledWith('d1', 'PRIVATE FUNCTION')
  })

  it('shows a pinned amount and clears it through the pin input', () => {
    const props = renderGrid()
    const pin = screen.getByLabelText('PIN DAY 2')
    expect(pin).toHaveValue('1234')
    expect(screen.getByLabelText('PIN DAY 1')).toHaveValue('')
    fireEvent.change(pin, { target: { value: '' } })
    expect(props.onPinChange).toHaveBeenCalledWith('d2', '')
  })

  it('types a decimal pin keystroke by keystroke without normalising it to 125', () => {
    const props = renderGrid()
    const pin = screen.getByLabelText('PIN DAY 1')

    for (const value of ['1', '12', '12.', '12.5']) {
      fireEvent.change(pin, { target: { value } })
      expect(pin).toHaveValue(value)
    }
    expect(props.onPinChange).toHaveBeenLastCalledWith('d1', '12.5')

    fireEvent.blur(pin)
    expect(props.onPinChange).toHaveBeenLastCalledWith('d1', '12.5')
  })

  it('still types a whole-dollar pin keystroke by keystroke', () => {
    const props = renderGrid()
    const pin = screen.getByLabelText('PIN DAY 1')

    for (const value of ['5', '50', '500']) {
      fireEvent.change(pin, { target: { value } })
      expect(pin).toHaveValue(value)
    }
    fireEvent.blur(pin)
    expect(props.onPinChange).toHaveBeenLastCalledWith('d1', '500')
  })

  it('renders per-area event chips and expands the detail', () => {
    renderGrid()
    const chip = screen.getByText('2× BAR ▸')
    expect(chip.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(chip)
    expect(chip.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText(/PRIVATE FUNCTION · 12:00–15:00 · 60 PAX/)).toBeTruthy()
    expect(screen.getByText(/QUIZ NIGHT · ALL DAY/)).toBeTruthy()
  })

  it('renders the month area totals strip', () => {
    renderGrid()
    expect(screen.getByText('MONTH EVENTS')).toBeTruthy()
    expect(screen.getByText('2× BAR')).toBeTruthy()
    expect(screen.getByText('1× RESTAURANT')).toBeTruthy()
  })

  it('keeps the visible breakdown lines whole-dollar and summing to the day (never $100)', () => {
    const days = DAY_INPUTS.map((d) => (d.id === 'd1' ? { ...d, pinnedAmount: 3150 } : d))
    renderGrid({
      days,
      result: makeResult(days),
      allocations: days.map((d) => ({
        categoryId: 'rev',
        budgetDayId: d.id,
        amount: d.isWorkingDay ? (d.pinnedAmount ?? 2000) : 0,
        note: '',
      })),
      breakdownCategories: [{ id: 'bev', name: 'BEV', departmentId: '', percentage: 30 }],
    })
    // 30% of $3,150 = $945, remainder $2,205 — the two lines add up to the day.
    expect(screen.getByText('BEV: $945 | REMAINDER: $2,205')).toBeTruthy()
  })

  it('warns visibly when pins exceed the budget', () => {
    const pinned = DAY_INPUTS.map((d) => (d.isWorkingDay ? { ...d, pinnedAmount: 60000 } : d))
    renderGrid({ days: pinned, result: makeResult(pinned), totalBudget: 50000 })
    expect(screen.getByText(/PINS EXCEED THE TOTAL BUDGET BY \$70,000/)).toBeTruthy()
  })

  it('warns when no open unpinned day remains for the rest of the budget', () => {
    const pinned = DAY_INPUTS.map((d) => (d.isWorkingDay ? { ...d, pinnedAmount: 1000 } : d))
    renderGrid({ days: pinned, result: makeResult(pinned), totalBudget: 50000 })
    expect(screen.getByText(/NO OPEN UNPINNED DAY LEFT/)).toBeTruthy()
  })

  it('renders the empty-events month line', () => {
    renderGrid({ events: null })
    expect(screen.getByText('NO EVENTS THIS MONTH')).toBeTruthy()
  })

  it('shows the closure opt-out note, CLOSED button title and edit link (#706)', () => {
    const onEditClosure = vi.fn()
    renderGrid({
      closedDays: [{
        id: 'c1',
        venueId: 'v1',
        date: '2026-12-03',
        label: 'STOCKTAKE',
        areas: { tasks: true, calendar: true, roster: false, budget: true },
      }],
      onEditClosure,
    })
    expect(screen.getByLabelText('CLOSED DAY 3').getAttribute('title'))
      .toBe('CLOSED — STOCKTAKE · NOT AFFECTING: ROSTER')
    expect(screen.getByText('NOT AFFECTING: ROSTER')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('EDIT CLOSED DAY 3'))
    expect(onEditClosure).toHaveBeenCalledWith('d3')
  })
})
