import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { SetupInventoryPanel } from '@/components/admin/SetupInventoryPanel'
import type { SetupItemTotal } from '@hospo-ops/types'

function totals(over: Partial<SetupItemTotal>[] = []): SetupItemTotal[] {
  return over.map((t, i) => ({
    itemId: `item-${i}`,
    itemName: `ITEM ${i}`,
    required: 1,
    available: 5,
    shortage: 0,
    ...t,
  }))
}

describe('SetupInventoryPanel', () => {
  it('renders live totals without a click-to-check action', () => {
    render(
      <SetupInventoryPanel
        activeSetupId="s1"
        totals={totals([
          { itemId: 'fork', itemName: 'DINNER FORK', required: 20, available: 30, unit: 'EA' },
          { itemId: 'salt', itemName: 'SALT SHAKER', required: 5, available: 5 },
        ])}
      />,
    )
    expect(screen.getByText('INVENTORY TOTALS')).toBeTruthy()
    expect(screen.getByText('ALL ITEMS SUFFICIENT')).toBeTruthy()
    expect(screen.getByText('DINNER FORK')).toBeTruthy()
    expect(screen.getByText('20 EA REQUIRED / 30 EA AVAILABLE')).toBeTruthy()
    expect(screen.getByText('SALT SHAKER')).toBeTruthy()
    expect(screen.getByText('5 REQUIRED / 5 AVAILABLE')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.queryByText('CHECK')).toBeNull()
  })

  it('flags shortage rows while still showing sufficient lines', () => {
    render(
      <SetupInventoryPanel
        activeSetupId="s1"
        totals={totals([
          { itemId: 'fork', itemName: 'DINNER FORK', required: 20, available: 10, shortage: 10 },
          { itemId: 'salt', itemName: 'SALT SHAKER', required: 2, available: 5 },
        ])}
      />,
    )
    const shortRow = screen.getByTestId('setup-total-fork')
    expect(shortRow.getAttribute('data-shortage')).toBe('true')
    expect(shortRow.textContent).toContain('DINNER FORK')
    expect(shortRow.textContent).toContain('10 SHORT')
    expect(shortRow.textContent).toContain('20 REQUIRED / 10 AVAILABLE')

    const okRow = screen.getByTestId('setup-total-salt')
    expect(okRow.getAttribute('data-shortage')).toBe('false')
    expect(okRow.textContent).not.toContain('SHORT')
    expect(screen.queryByText('ALL ITEMS SUFFICIENT')).toBeNull()
    expect(screen.getByText('1 SHORT')).toBeTruthy()
  })

  it('shows a no-items state when the layout has no attached BOM items', () => {
    render(<SetupInventoryPanel activeSetupId="s1" totals={[]} />)
    expect(screen.getByText('NO ATTACHED ITEMS ON THIS LAYOUT')).toBeTruthy()
    // No green OK badge when there is nothing to tally.
    expect(screen.queryByText('OK')).toBeNull()
  })

  it('shows the select-setup state when no layout is active', () => {
    render(<SetupInventoryPanel activeSetupId={null} totals={null} />)
    expect(screen.getByText('SELECT A SETUP TO SEE INVENTORY TOTALS')).toBeTruthy()
    expect(screen.queryByTestId('setup-inventory-panel')).toBeNull()
  })
})
