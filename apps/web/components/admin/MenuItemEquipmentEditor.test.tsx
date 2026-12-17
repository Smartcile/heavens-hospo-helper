import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { MenuItemEquipmentEditor } from '@/components/admin/MenuItemEquipmentEditor'

const puts: { links: { inventoryItemId: string; qty: unknown; note: unknown; qtyBasis: unknown }[] }[] = []

function mockFetch() {
  return vi.fn((url: string, init?: RequestInit) => {
    const u = String(url)
    const json = (d: unknown) =>
      Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(d) }) as unknown as Response
    if (u === '/api/admin/menu-items/m1/equipment' && init?.method === 'PUT') {
      const body = JSON.parse(String(init.body)) as { links: { inventoryItemId: string; qty: unknown; note: unknown; qtyBasis: unknown }[] }
      puts.push(body)
      return json(
        body.links.map((l) => ({
          inventoryItemId: l.inventoryItemId,
          qty: l.qty == null ? null : Number(l.qty),
          note: l.note,
          qtyBasis: l.qtyBasis,
        })),
      )
    }
    if (u === '/api/admin/menu-items/m1/equipment') {
      return json([
        { inventoryItemId: 'i1', qty: 2, note: 'ONE BOARD', qtyBasis: null },
      ])
    }
    if (u.startsWith('/api/admin/inventory')) {
      return json([{ id: 'i1', name: 'SERVING BOARD', category: { name: 'OTHER' } }])
    }
    return json(null)
  }) as unknown as typeof fetch
}

describe('MenuItemEquipmentEditor — qtyBasis (#463)', () => {
  beforeEach(() => {
    puts.length = 0
    globalThis.fetch = mockFetch()
  })
  afterEach(() => { vi.restoreAllMocks() })

  it('defaults a legacy null basis to PER_UNIT and saves an edited FIXED basis', async () => {
    render(<MenuItemEquipmentEditor menuItemId="m1" venueId="v1" />)

    const select = (await screen.findByLabelText('Qty basis')) as HTMLSelectElement
    expect(select.value).toBe('PER_UNIT')

    fireEvent.change(select, { target: { value: 'FIXED' } })
    fireEvent.click(screen.getByText('SAVE EQUIPMENT'))

    await waitFor(() => expect(puts).toHaveLength(1))
    expect(puts[0].links).toEqual([
      { inventoryItemId: 'i1', qty: '2', note: 'ONE BOARD', qtyBasis: 'FIXED' },
    ])
  })
})
