import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { FurnitureForm } from '@/components/admin/FurnitureForm'
import type { FurnitureView } from '@hospo-ops/types'

const CHAIR: FurnitureView = {
  id: 'chair-1',
  venueId: 'venue-1',
  name: 'BISTRO CHAIR',
  furnitureType: 'CHAIR',
  shape: 'RECTANGLE',
  width: 38,
  depth: 40,
  vertices: null,
  colour: '#333333',
  imageUrl: null,
  totalQty: 10,
  placedCount: 0,
  defaultChairCount: 0,
  seatingDensity: null,
  maxHeadChairs: 1,
  tableNumbers: null,
  chairItemId: null,
  categoryId: 'cat',
  isActive: true,
  bomItems: [],
}

const TABLE: FurnitureView = {
  id: 'f1',
  venueId: 'venue-1',
  name: 'LONG TABLE',
  furnitureType: 'TABLE',
  shape: 'RECTANGLE',
  width: 120,
  depth: 60,
  vertices: null,
  colour: '#e6c347',
  imageUrl: null,
  totalQty: 4,
  placedCount: 0,
  defaultChairCount: 6,
  seatingDensity: 60,
  maxHeadChairs: 1,
  tableNumbers: ['1'],
  chairItemId: 'chair-1',
  categoryId: 'cat',
  isActive: true,
  bomItems: [
    { inventoryItemId: 'inv-fork', name: 'DINNER FORK', unit: 'EA', quantity: 2, perChair: true },
    // No name here: the form resolves it from the inventory list.
    { inventoryItemId: 'inv-salt', unit: 'EA', quantity: 1, perChair: false },
  ],
}

const INVENTORY = [
  { id: 'inv-fork', name: 'DINNER FORK', unit: 'EA' },
  { id: 'inv-salt', name: 'SALT SHAKER', unit: 'EA' },
]

function mockApi(puts: { url: string; body: any }[]) {
  vi.spyOn(global, 'fetch').mockImplementation(((url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    if (method === 'PUT') {
      puts.push({ url, body: JSON.parse(String(init?.body ?? '{}')) })
      return Promise.resolve({ ok: true, json: async () => ({}) } as Response)
    }
    if (url === '/api/admin/furniture?type=CHAIR') {
      return Promise.resolve({ ok: true, json: async () => [CHAIR] } as Response)
    }
    if (url === '/api/admin/inventory') {
      return Promise.resolve({ ok: true, json: async () => INVENTORY } as Response)
    }
    if (url === '/api/admin/furniture/f1') {
      return Promise.resolve({ ok: true, json: async () => TABLE } as Response)
    }
    return Promise.resolve({ ok: true, json: async () => [] } as Response)
  }) as typeof fetch)
}

describe('FurnitureForm table-top preview', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('passes resolved BOM names and the selected chair dimensions to the preview, and keeps the save payload unchanged', async () => {
    const puts: { url: string; body: any }[] = []
    mockApi(puts)
    const { container } = render(
      <FurnitureForm furnitureId="f1" onSaved={vi.fn()} onCancel={vi.fn()} />,
    )

    // Real chair footprint from the selected chair item (38×40), not 45 default.
    const chairRect = await waitFor(() => {
      const el = container.querySelector('[data-testid="table-top-chair"] rect')
      if (!el) throw new Error('preview chair not rendered')
      return el
    })
    expect(chairRect.getAttribute('width')).toBe('38')
    expect(chairRect.getAttribute('height')).toBe('40')

    // BOM names resolved for the preview (one from the API, one via inventory).
    const cutlery = await waitFor(() => {
      const items = container.querySelectorAll('[data-kind="CUTLERY"]')
      if (items.length === 0) throw new Error('cutlery markers not rendered')
      return items
    })
    // 120×60 table at 60 cm/chair with 1 max head chair → 6 seats.
    expect(cutlery).toHaveLength(6)
    expect(cutlery[0].getAttribute('aria-label')).toBe('DINNER FORK ×2')

    const salt = container.querySelector('[data-kind="SALT_PEPPER"]')!
    expect(salt.getAttribute('aria-label')).toBe('SALT SHAKER')

    fireEvent.click(screen.getByText('SAVE'))
    await waitFor(() => expect(puts).toHaveLength(1))
    expect(puts[0].url).toBe('/api/admin/furniture/f1')
    expect(puts[0].body.bomItems).toEqual([
      { inventoryItemId: 'inv-fork', quantity: 2, perChair: true },
      { inventoryItemId: 'inv-salt', quantity: 1, perChair: false },
    ])
  })
})
