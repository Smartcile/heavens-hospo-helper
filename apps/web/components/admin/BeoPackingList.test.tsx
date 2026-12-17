import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { BeoPackingList } from '@/components/admin/BeoPackingList'
import type { EventEquipmentRow } from '@/lib/event-equipment'

const ROWS: EventEquipmentRow[] = [
  {
    inventoryItemId: 'i1',
    name: 'NAPKIN',
    unit: 'EA',
    totalQty: 100,
    sources: [
      { menuItemId: 'm1', menuItemName: 'ROAST LAMB', qty: 100, note: 'PER GUEST' },
      { menuItemId: 'm2', menuItemName: 'CANAPE', qty: 20, note: null },
    ],
  },
  {
    inventoryItemId: 'i2',
    name: 'SERVING BOARD',
    unit: 'EA',
    totalQty: 1,
    sources: [{ menuItemId: 'm1', menuItemName: 'ROAST LAMB', qty: 1, note: null }],
  },
]

describe('BeoPackingList', () => {
  it('renders equipment rows with totals and per-dish source breakdown', () => {
    render(<BeoPackingList rows={ROWS} />)

    expect(screen.getByText('NAPKIN')).toBeTruthy()
    expect(screen.getByText('× 100')).toBeTruthy()
    expect(screen.getByText('SERVING BOARD')).toBeTruthy()
    expect(screen.getByText('× 1')).toBeTruthy()
    expect(screen.getByText('ROAST LAMB × 100 — PER GUEST · CANAPE × 20')).toBeTruthy()
    expect(screen.getByText('ROAST LAMB × 1')).toBeTruthy()
    expect(screen.getByText(/PACKING QUANTITIES ARE ADVISORY/)).toBeTruthy()
  })

  it('shows an empty state and advisory note when there is nothing to pack', () => {
    render(<BeoPackingList rows={[]} />)

    expect(screen.getByText(/NO EQUIPMENT OR CONSUMABLES TO PACK/)).toBeTruthy()
    expect(screen.getByText(/NOT A STOCK DEDUCTION/)).toBeTruthy()
  })

  it('degrades safely when rows are missing', () => {
    expect(() =>
      render(<BeoPackingList rows={undefined as unknown as EventEquipmentRow[]} />),
    ).not.toThrow()
    expect(screen.getByText(/NO EQUIPMENT OR CONSUMABLES TO PACK/)).toBeTruthy()
  })
})
