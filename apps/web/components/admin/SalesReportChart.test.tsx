import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { SalesReportChart } from '@/components/admin/SalesReportChart'
import type { SwiftPosGroupedSalesRow } from '@/lib/swiftpos-grouped'
import { buildSalesReportBudgetBlock } from '@/lib/swiftpos-sales-report-budget'

const row = (key: string, label: string, gross: number): SwiftPosGroupedSalesRow => ({
  key,
  label,
  gross,
  net: gross,
  gst: 0,
  receipts: 1,
  qty: 1,
  avg: null,
})

describe('SalesReportChart', () => {
  it('renders ranked horizontal bars sorted by gross with a top-N note', () => {
    render(
      <SalesReportChart
        rows={[
          row('a', 'CHEAP', 10),
          row('b', 'EXPENSIVE', 90),
          row('c', 'MIDDLE', 40),
        ]}
        groupBy="product"
      />,
    )
    const svg = screen.getByRole('img', { name: 'SALES BY PRODUCT — GROSS CHART' })
    const groups = Array.from(svg.querySelectorAll('g'))
    expect(groups.map((g) => g.getAttribute('data-key'))).toEqual(['b', 'c', 'a'])
    expect(svg.querySelector('title')?.textContent).toContain('EXPENSIVE=$90.00')
    expect(svg.querySelectorAll('rect').length).toBe(3)
  })

  it('notes hidden ranked rows beyond the chart cap', () => {
    const rows = Array.from({ length: 25 }, (_, i) =>
      row(`p${i}`, `PRODUCT ${i}`, i + 1),
    )
    render(<SalesReportChart rows={rows} groupBy="product" />)
    expect(screen.getByText(/TOP 20 BY GROSS — 5 MORE ROWS NOT CHARTED/)).toBeTruthy()
  })

  it('renders temporal bars in numeric hour order and returns nothing for no rows', () => {
    const { container } = render(
      <SalesReportChart
        rows={[row('14', '14:00', 20), row('9', '09:00', 10)]}
        groupBy="hour"
      />,
    )
    const svg = screen.getByRole('img', { name: 'SALES BY HOUR — GROSS CHART' })
    expect(Array.from(svg.querySelectorAll('g')).map((g) => g.getAttribute('data-key'))).toEqual([
      '9',
      '14',
    ])
    expect(svg.querySelector('title')?.textContent).toContain('09:00=$10.00')
    container.remove()

    const empty = render(<SalesReportChart rows={[]} groupBy="day" />)
    expect(empty.container.querySelector('svg')).toBeNull()
  })

  it('renders a single temporal bar and zero-height bars for negative/zero values', () => {
    const single = render(
      <SalesReportChart rows={[row('2026-12-15', '2026-12-15', 42)]} groupBy="day" />,
    )
    const singleSvg = single.getByRole('img', { name: 'SALES BY DAY — GROSS CHART' })
    const singleRects = Array.from(singleSvg.querySelectorAll('rect'))
    expect(singleRects).toHaveLength(1)
    expect(Number(singleRects[0].getAttribute('height'))).toBeGreaterThan(0)
    expect(singleSvg.querySelector('title')?.textContent).toContain('2026-12-15=$42.00')
    single.unmount()

    render(
      <SalesReportChart
        rows={[row('2026-12-14', '2026-12-14', -25), row('2026-12-15', '2026-12-15', 0)]}
        groupBy="day"
      />,
    )
    const svg = screen.getByRole('img', { name: 'SALES BY DAY — GROSS CHART' })
    const rects = Array.from(svg.querySelectorAll('rect'))
    expect(rects.map((rect) => rect.getAttribute('height'))).toEqual(['0', '0'])
    expect(svg.querySelector('title')?.textContent).toContain('2026-12-14=$-25.00')
    expect(Array.from(svg.querySelectorAll('rect title')).map((node) => node.textContent)).toContain(
      '2026-12-14: $-25.00 gross · 1 receipts',
    )
  })

  it('shows the venue and SHARED FROM source in the chart block and accessible label (#626)', () => {
    render(
      <SalesReportChart
        rows={[row('14', '14:00', 20), row('9', '09:00', 10)]}
        groupBy="hour"
        venueName="EVENTS VENUE"
        sharedFrom="AKARANA EATERY"
      />,
    )
    expect(screen.getByText('EVENTS VENUE')).toBeTruthy()
    const badge = screen.getByText('SHARED FROM AKARANA EATERY')
    expect(badge.className).toContain('border-info/60')
    expect(badge.className).toContain('text-info')
    const svg = screen.getByRole('img', {
      name: 'EVENTS VENUE (SHARED FROM AKARANA EATERY) — SALES BY HOUR — GROSS CHART',
    })
    expect(svg.querySelector('title')?.textContent).toContain('EVENTS VENUE')
    expect(svg.querySelector('title')?.textContent).toContain('SHARED FROM AKARANA EATERY')
  })

  it('shows the venue without a shared label on the ranked chart when sharedFrom is null (#626)', () => {
    render(
      <SalesReportChart
        rows={[row('a', 'CHEAP', 10)]}
        groupBy="product"
        venueName="EVENTS VENUE"
        sharedFrom={null}
      />,
    )
    expect(screen.getByText('EVENTS VENUE')).toBeTruthy()
    expect(screen.queryByText(/SHARED FROM/)).toBeNull()
    const svg = screen.getByRole('img', { name: 'EVENTS VENUE — SALES BY PRODUCT — GROSS CHART' })
    expect(svg.querySelector('title')?.textContent).toContain('EVENTS VENUE')
  })

  it('omits the venue caption when venue props are not provided', () => {
    render(<SalesReportChart rows={[row('a', 'CHEAP', 10)]} groupBy="product" />)
    expect(screen.queryByText(/SHARED FROM/)).toBeNull()
    expect(
      screen.getByRole('img', { name: 'SALES BY PRODUCT — GROSS CHART' }),
    ).toBeTruthy()
  })

  it('renders negative ranked values with the real figure in the label and title', () => {
    render(
      <SalesReportChart
        rows={[row('a', 'NEGATIVE', -5), row('b', 'ZERO', 0)]}
        groupBy="product"
      />,
    )
    const svg = screen.getByRole('img', { name: 'SALES BY PRODUCT — GROSS CHART' })
    expect(Array.from(svg.querySelectorAll('g')).map((g) => g.getAttribute('data-key'))).toEqual([
      'b',
      'a',
    ])
    expect(svg.textContent).toContain('$-5.00')
    expect(svg.querySelectorAll('rect')).toHaveLength(2)
    expect(Array.from(svg.querySelectorAll('rect')).map((rect) => rect.getAttribute('width'))).toEqual([
      '0',
      '0',
    ])
  })

  it('overlays the daily budget line and scales the y-axis max to include budget (#625)', () => {
    const budget = buildSalesReportBudgetBlock({
      from: '2026-12-14',
      to: '2026-12-15',
      days: [
        { date: '2026-12-14', isWorkingDay: true, revenue: 500 },
        { date: '2026-12-15', isWorkingDay: true, revenue: 100 },
      ],
    })
    render(
      <SalesReportChart
        rows={[
          row('2026-12-14', '2026-12-14', 100),
          row('2026-12-15', '2026-12-15', 200),
        ]}
        groupBy="day"
        budget={budget}
      />,
    )
    const svg = screen.getByRole('img', { name: 'SALES BY DAY — GROSS CHART' })
    expect(screen.getByText('DASHED LINE — DAILY BUDGET (GST INCL)')).toBeTruthy()
    const budgetLine = svg.querySelector('g[data-budget-line="true"]')
    expect(budgetLine).not.toBeNull()
    expect(budgetLine?.querySelector('polyline')).not.toBeNull()
    const circles = Array.from(budgetLine?.querySelectorAll('circle') ?? [])
    expect(circles.map((circle) => circle.getAttribute('data-budget-key'))).toEqual([
      '2026-12-14',
      '2026-12-15',
    ])
    expect(circles.map((circle) => circle.getAttribute('data-budget'))).toEqual(['500', '100'])
    expect(circles[0].querySelector('title')?.textContent).toBe(
      '2026-12-14: $500.00 budget',
    )

    const bars = Array.from(svg.querySelectorAll('g[data-key]'))
    expect(bars.map((bar) => bar.getAttribute('data-budget'))).toEqual(['500', '100'])
    // Gross 200 out of max 500 (budget > gross) → 200/500 × 124px plot height.
    const secondBar = bars[1].querySelector('rect')
    expect(Number(secondBar?.getAttribute('height'))).toBeCloseTo((200 / 500) * 124, 2)
    expect(secondBar?.querySelector('title')?.textContent).toContain('· budget $100.00')
    expect(svg.querySelector('title')?.textContent).toContain(
      'budget: 2026-12-14=$500.00, 2026-12-15=$100.00',
    )
  })

  it('leaves missing budget days as gaps and ignores budgets on non-day groupBys (#625)', () => {
    const budget = buildSalesReportBudgetBlock({
      from: '2026-12-14',
      to: '2026-12-16',
      days: [
        { date: '2026-12-14', isWorkingDay: true, revenue: 500 },
        { date: '2026-12-16', isWorkingDay: true, revenue: 300 },
      ],
    })
    const dayChart = render(
      <SalesReportChart
        rows={[
          row('2026-12-14', '2026-12-14', 100),
          row('2026-12-15', '2026-12-15', 200),
          row('2026-12-16', '2026-12-16', 300),
        ]}
        groupBy="day"
        budget={budget}
      />,
    )
    const daySvg = dayChart.getByRole('img', { name: 'SALES BY DAY — GROSS CHART' })
    const bars = Array.from(daySvg.querySelectorAll('g[data-key]'))
    expect(bars.map((bar) => bar.getAttribute('data-budget'))).toEqual(['500', null, '300'])
    // Non-adjacent known budgets are isolated circles, not a connecting line.
    expect(daySvg.querySelector('polyline')).toBeNull()
    expect(daySvg.querySelectorAll('circle')).toHaveLength(2)
    dayChart.unmount()

    const weekChart = render(
      <SalesReportChart
        rows={[row('2026-12-14', 'WEEK 51', 100)]}
        groupBy="week"
        budget={budget}
      />,
    )
    const weekSvg = weekChart.getByRole('img', { name: 'SALES BY WEEK — GROSS CHART' })
    expect(weekSvg.querySelector('g[data-budget-line="true"]')).toBeNull()
    expect(weekSvg.querySelector('g[data-key]')?.getAttribute('data-budget')).toBeNull()
    expect(screen.queryByText('DASHED LINE — DAILY BUDGET (GST INCL)')).toBeNull()
  })
})
