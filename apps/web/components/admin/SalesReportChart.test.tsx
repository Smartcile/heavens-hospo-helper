import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { SalesReportChart } from '@/components/admin/SalesReportChart'
import type { SwiftPosGroupedSalesRow } from '@/lib/swiftpos-grouped'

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
})
