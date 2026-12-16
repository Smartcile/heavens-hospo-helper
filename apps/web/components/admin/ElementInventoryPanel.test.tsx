import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { ElementInventoryPanel } from '@/components/admin/ElementInventoryPanel'

const ITEMS = [
  { id: 'i1', name: 'GLASS', unit: 'EA', category: { name: 'TABLEWARE' } },
  { id: 'i2', name: 'BOTTLE OPENER', unit: 'EA', category: { name: 'TOOLS' } },
]

let puts: Record<string, unknown>[] = []

function mockFetch() {
  return vi.fn((url: string, init?: RequestInit) => {
    const u = String(url)
    const json = (data: unknown) =>
      Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(data) })
    if (u.includes('/inventory') && init?.method === 'PUT') {
      puts.push(JSON.parse(String(init.body)))
      return json({ ok: true })
    }
    if (u.endsWith('/inventory') && u.includes('/floorplan/')) return json([])
    if (u.startsWith('/api/admin/inventory')) return json(ITEMS)
    return json([])
  }) as unknown as typeof fetch
}

describe('ElementInventoryPanel', () => {
  beforeEach(() => {
    puts = []
    globalThis.fetch = mockFetch()
  })
  afterEach(() => vi.restoreAllMocks())

  it('filters the item picker and assigns the picked item', async () => {
    render(<ElementInventoryPanel elementId="e1" floorPlanId="fp1" />)
    await waitFor(() => expect(screen.getByText('+ ADD')).toBeTruthy())

    fireEvent.click(screen.getByText('+ ADD'))
    const picker = screen.getByLabelText('SELECT ITEM')
    fireEvent.focus(picker)
    fireEvent.change(picker, { target: { value: 'GLASS' } })
    expect(screen.getByRole('option', { name: 'GLASS (TABLEWARE)' })).toBeTruthy()
    expect(screen.queryByRole('option', { name: 'BOTTLE OPENER (TOOLS)' })).toBeNull()
    fireEvent.click(screen.getByRole('option', { name: 'GLASS (TABLEWARE)' }))
    expect((picker as HTMLInputElement).value).toBe('GLASS (TABLEWARE)')

    const add = screen.getByRole('button', { name: 'ADD' }) as HTMLButtonElement
    expect(add.disabled).toBe(false)
    fireEvent.click(add)

    await waitFor(() => expect(puts).toHaveLength(1))
    expect(puts[0]).toEqual({ assignments: [{ itemId: 'i1', quantity: 1 }] })
  })
})
