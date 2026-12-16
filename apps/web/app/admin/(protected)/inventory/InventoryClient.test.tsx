import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { InventoryClient } from './InventoryClient'

const CATEGORY = { id: 'c-food', name: 'FOOD', isBuiltIn: false, venueId: null, tab: 'FOOD', showDeepFields: true, showEquipmentFields: false }
const FLOUR = {
  id: 'i-flour',
  name: 'FLOUR - 00',
  categoryId: 'c-food',
  unit: 'EA',
  defaultParLevel: 0,
  totalQty: 0,
  placedCount: 0,
  category: { id: 'c-food', name: 'FOOD', tab: 'FOOD' },
  densityGramsPerMl: null,
  weightPerUnitGrams: null,
}
const REFS = [{ id: 'r1', name: 'FLOUR - 00', densityGramsPerMl: 0.528, weightPerUnitGrams: null, notes: '1 CUP ≈ 132G', isBuiltIn: true }]

let putBody: any = null

interface Blocker { kind: string; count: number; label: string; href: string }

function fetchImpl(deleteBlockers?: Blocker[]) {
  return (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    if (url.includes('/api/admin/inventory/') && method === 'DELETE' && deleteBlockers) {
      return Promise.resolve({
        ok: false,
        status: 409,
        json: async () => ({ error: 'IN USE', blockers: deleteBlockers }),
      } as Response)
    }
    if (url.includes('/api/admin/inventory/categories')) {
      return Promise.resolve({ ok: true, json: async () => [CATEGORY] } as Response)
    }
    if (url.includes('/api/admin/ingredient-references')) {
      return Promise.resolve({ ok: true, json: async () => REFS } as Response)
    }
    if (url.includes('/api/admin/stock/hierarchy')) {
      return Promise.resolve({ ok: true, json: async () => ({ sections: [] }) } as Response)
    }
    if (url.includes('/api/admin/inventory/') && method === 'PUT') {
      putBody = JSON.parse(String(init?.body))
      return Promise.resolve({ ok: true, json: async () => ({}) } as Response)
    }
    if (url.includes('/api/admin/inventory')) {
      return Promise.resolve({ ok: true, json: async () => [FLOUR] } as Response)
    }
    return Promise.resolve({ ok: true, json: async () => [] } as Response)
  }
}

function mockFetch(deleteBlockers?: Blocker[]) {
  vi.spyOn(global, 'fetch').mockImplementation(fetchImpl(deleteBlockers))
}

describe('InventoryClient — density capture', () => {
  beforeEach(() => {
    putBody = null
    vi.spyOn(console, 'error').mockImplementation(() => {})
    mockFetch()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  async function openFlourModal() {
    render(<InventoryClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'FOOD' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'FOOD' }))
    await waitFor(() => expect(screen.getAllByText(/^FLOUR - 00/).length).toBeGreaterThan(0))
    // The FOOD item row carries the CUSTOM badge (pantry refs live in their
    // own tab now, so the item row is the only FLOUR - 00 on this page).
    const nameEl = screen.getAllByText(/^FLOUR - 00/).find((el) => el.textContent?.includes('CUSTOM'))
    const row = nameEl?.closest('div')?.parentElement
    expect(row).toBeTruthy()
    const edit = within(row as HTMLElement).getByRole('button', { name: 'EDIT' })
    fireEvent.click(edit)
    await waitFor(() => expect(screen.getByText('DENSITY — CONVERTS VOLUME ↔ WEIGHT')).toBeTruthy())
  }

  it('auto-suggests a known ingredient density and applies it on click', async () => {
    await openFlourModal()
    await waitFor(() => expect(screen.getByText(/KNOWN: FLOUR - 00/)).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'APPLY DENSITY?' }))
    expect((screen.getByPlaceholderText('e.g. 0.528') as HTMLInputElement).value).toBe('0.528')
  })

  it('converts a "1 CUP = X G" weight to g/mL and saves it', async () => {
    await openFlourModal()
    fireEvent.change(screen.getByPlaceholderText('e.g. 132'), { target: { value: '132' } })
    await waitFor(() => expect(screen.getAllByText(/1 CUP ≈ 132G/).length).toBeGreaterThan(0))

    fireEvent.click(screen.getByRole('button', { name: 'SAVE' }))

    await waitFor(() => expect(putBody).toBeTruthy())
    expect(putBody.densityGramsPerMl).toBeCloseTo(0.528, 3)
    expect(putBody.weightPerUnitGrams).toBeNull()
  })

  it('shows the blockers instead of deleting an item that is still in use', async () => {
    vi.mocked(global.fetch).mockImplementation(fetchImpl([
      { kind: 'RECIPE', count: 2, label: 'Used in 2 recipes', href: '/admin/ops?tab=inventory&sub=recipes' },
      { kind: 'STOCKTAKE', count: 1, label: 'Counted in a stocktake', href: '/admin/ops?tab=inventory&sub=stocktake' },
    ]))

    render(<InventoryClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'FOOD' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'FOOD' }))
    await waitFor(() => expect(screen.getAllByText(/^FLOUR - 00/).length).toBeGreaterThan(0))

    fireEvent.click(screen.getAllByRole('button', { name: 'DLT' })[0])

    expect(await screen.findByText('ITEM IS STILL IN USE')).toBeTruthy()
    expect(screen.getByText('Used in 2 recipes')).toBeTruthy()
    expect(screen.getByText('Counted in a stocktake')).toBeTruthy()
    expect(screen.getByText(/This item is still in use \(3 links\)/)).toBeTruthy()
  })
})

describe('InventoryClient — searchable pickers', () => {
  beforeEach(() => {
    putBody = null
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const categories = [
      { id: 'c-food', name: 'FOOD', isBuiltIn: false, venueId: null, tab: 'FOOD', showDeepFields: true, showEquipmentFields: true },
      { id: 'c-bev', name: 'BEVERAGE', isBuiltIn: false, venueId: null, tab: 'BEVERAGE', showDeepFields: true, showEquipmentFields: false },
    ]
    const item = {
      ...FLOUR,
      category: { id: 'c-food', name: 'FOOD', tab: 'FOOD' },
    }
    vi.spyOn(global, 'fetch').mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const json = (data: unknown) => Promise.resolve({ ok: true, json: async () => data } as Response)
      if (url.includes('/api/admin/inventory/categories')) return json(categories)
      if (url.includes('/api/admin/uoms')) {
        return json([
          { id: 'u-ea', name: 'EACH', baseUnit: 'ea' },
          { id: 'u-kg', name: 'KG', baseUnit: 'kg' },
        ])
      }
      if (url.includes('/api/admin/suppliers')) {
        return json([
          { id: 's-acme', name: 'ACME FOODS' },
          { id: 's-bid', name: 'BIDFOOD' },
        ])
      }
      if (url.includes('/api/admin/sections')) {
        return json([{ id: 'sec1', name: 'BAR', department: { id: 'd1', name: 'FOH' } }])
      }
      if (url.includes('/api/admin/inventory/') && method === 'PUT') {
        putBody = JSON.parse(String(init?.body))
        return json({})
      }
      if (url.includes('/api/admin/stock/hierarchy')) return json({ sections: [] })
      if (url.includes('/api/admin/inventory')) return json([item])
      return json([])
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('filters category, UOM and supplier pickers and saves the picked values', async () => {
    render(<InventoryClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'FOOD' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'FOOD' }))
    await waitFor(() => expect(screen.getAllByText(/^FLOUR - 00/).length).toBeGreaterThan(0))
    const nameEl = screen.getAllByText(/^FLOUR - 00/).find((el) => el.textContent?.includes('CUSTOM'))
    const row = nameEl?.closest('div')?.parentElement
    expect(row).toBeTruthy()
    fireEvent.click(within(row as HTMLElement).getByRole('button', { name: 'EDIT' }))
    await waitFor(() => expect(screen.getByText('DENSITY — CONVERTS VOLUME ↔ WEIGHT')).toBeTruthy())

    const categoryPicker = screen.getByLabelText('CATEGORY')
    expect((categoryPicker as HTMLInputElement).value).toBe('FOOD')
    fireEvent.focus(categoryPicker)
    fireEvent.change(categoryPicker, { target: { value: 'BEV' } })
    expect(screen.getByRole('option', { name: 'BEVERAGE' })).toBeTruthy()
    expect(screen.queryByRole('option', { name: 'FOOD' })).toBeNull()
    fireEvent.click(screen.getByRole('option', { name: 'BEVERAGE' }))
    expect((categoryPicker as HTMLInputElement).value).toBe('BEVERAGE')

    const countingPicker = screen.getByLabelText('COUNTING UOM')
    fireEvent.focus(countingPicker)
    fireEvent.change(countingPicker, { target: { value: 'KG' } })
    fireEvent.click(screen.getByRole('option', { name: 'KG' }))
    expect((countingPicker as HTMLInputElement).value).toBe('KG')

    const supplierPicker = screen.getByLabelText('SUPPLIER')
    fireEvent.focus(supplierPicker)
    fireEvent.change(supplierPicker, { target: { value: 'BID' } })
    expect(screen.getByRole('option', { name: 'BIDFOOD' })).toBeTruthy()
    expect(screen.queryByRole('option', { name: 'ACME FOODS' })).toBeNull()
    fireEvent.click(screen.getByRole('option', { name: 'BIDFOOD' }))
    expect((supplierPicker as HTMLInputElement).value).toBe('BIDFOOD')

    fireEvent.click(screen.getByRole('button', { name: 'SAVE' }))
    await waitFor(() => expect(putBody).toBeTruthy())
    expect(putBody.categoryId).toBe('c-bev')
    expect(putBody.countingUnitId).toBe('u-kg')
    expect(putBody.supplierId).toBe('s-bid')
  })
})
