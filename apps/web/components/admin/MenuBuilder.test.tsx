import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MenuBuilder } from '@/components/admin/MenuBuilder'
import type { MenuShape } from '@/lib/menu-lines'

const MENU: MenuShape = {
  id: 'm1',
  name: 'BEVERAGE',
  description: null,
  minPax: null,
  maxPax: null,
  isActive: true,
  wooCategoryId: null,
  groups: [{ id: 'g1', name: 'TAP BEER', sortOrder: 0 }],
  items: [
    {
      id: 'l1',
      kind: 'PRODUCT',
      groupId: 'g1',
      menuItemId: 'p1',
      inventoryItemId: null,
      name: 'ASAHI 5%',
      price: 16.5,
      dietaryInfo: null,
      isActive: true,
      imageUrl: null,
      unit: null,
      minQty: null,
      maxQty: null,
      sortOrder: 0,
      sizes: [
        { label: '400ML', price: 16.5 },
        { label: '1.4L', price: 56 },
      ],
      options: [
        {
          id: 'og1',
          name: 'SIDE',
          minSelect: 1,
          maxSelect: 1,
          choices: [
            { id: 'c1', name: 'FRIES', priceDelta: 0, isDefault: true },
            { id: 'c2', name: 'SALAD', priceDelta: 0, isDefault: false },
            { id: 'c3', name: 'FRIES + SALAD', priceDelta: 3, isDefault: false },
          ],
        },
      ],
    },
  ],
}

function mockFetch() {
  return vi.fn((url: string, init?: RequestInit) => {
    if (init?.method === 'PUT' || init?.method === 'POST') {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ id: 'm1' }) })
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve([]) })
  }) as unknown as typeof fetch
}

function renderBuilder(menu: MenuShape | null = null, over: Partial<React.ComponentProps<typeof MenuBuilder>> = {}) {
  return render(
    <MenuBuilder
      menu={menu}
      venueId="v1"
      products={[]}
      inventory={[{ id: 's1', name: 'COKE', unit: 'EA', category: { name: 'SOFT DRINK', tab: 'BEVERAGE' } }]}
      onClose={() => {}}
      onSaved={() => {}}
      onOpenServes={() => {}}
      {...over}
    />,
  )
}

describe('MenuBuilder', () => {
  beforeEach(() => { globalThis.fetch = mockFetch() })
  afterEach(() => { vi.restoreAllMocks() })

  it('renders the menu lines and a live preview with groups + sizes', () => {
    renderBuilder(MENU)
    expect(screen.getAllByText('TAP BEER').length).toBeGreaterThan(0)
    expect(screen.getAllByText('ASAHI 5%').length).toBeGreaterThan(0)
    expect(screen.getByText('400ML')).toBeTruthy()
    expect(screen.getByText('1.4L')).toBeTruthy()
    expect(screen.getByText(/SIDE \(CHOOSE 1\)/)).toBeTruthy()
    expect(screen.getByText(/FRIES \+ SALAD \+\$3\.00/)).toBeTruthy()
  })

  it('adds a group', () => {
    renderBuilder(MENU)
    fireEvent.click(screen.getByText('+ ADD GROUP'))
    expect(screen.getAllByPlaceholderText('GROUP NAME').length).toBe(2)
  })

  it('saves a stock item line via the menu PUT', async () => {
    renderBuilder(MENU)

    fireEvent.change(screen.getByPlaceholderText('SEARCH PRODUCTS OR STOCK ITEMS...'), { target: { value: 'COKE' } })
    fireEvent.click(screen.getByText('COKE'))
    fireEvent.click(screen.getByText('SAVE MENU'))

    await waitFor(() => {
      const calls = (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls
      const put = calls.find((c) => (c[1] as { method?: string } | undefined)?.method === 'PUT' && String(c[0]).includes('/api/admin/menus/m1'))
      expect(put).toBeTruthy()
      const body = JSON.parse((put![1] as { body: string }).body)
      expect(body.items.some((i: { inventoryItemId?: string }) => i.inventoryItemId === 's1')).toBe(true)
      expect(body.groups[0]).toMatchObject({ id: 'g1', name: 'TAP BEER' })
    })
  })

  it('saves the per-person pricing and group selection rules', async () => {
    renderBuilder(MENU)

    fireEvent.click(screen.getByText('PER PERSON: OFF'))
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '95' } })
    const anys = screen.getAllByPlaceholderText('ANY')
    fireEvent.change(anys[0], { target: { value: '1' } })
    fireEvent.change(anys[1], { target: { value: '2' } })
    fireEvent.click(screen.getByText('SAVE MENU'))

    await waitFor(() => {
      const calls = (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls
      const put = calls.find((c) => (c[1] as { method?: string } | undefined)?.method === 'PUT' && String(c[0]).includes('/api/admin/menus/m1'))
      expect(put).toBeTruthy()
      const body = JSON.parse((put![1] as { body: string }).body)
      expect(body.pricingMode).toBe('PER_PERSON')
      expect(body.pricePerPerson).toBe(95)
      expect(body.groups[0]).toMatchObject({ id: 'g1', minSelect: 1, maxSelect: 2 })
    })
  })

  it('refuses a negative group selection limit', () => {
    renderBuilder(MENU)
    const anys = screen.getAllByPlaceholderText('ANY')
    fireEvent.change(anys[0], { target: { value: '-1' } })
    fireEvent.click(screen.getByText('SAVE MENU'))
    const calls = (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls
    expect(calls.some((c) => (c[1] as { method?: string } | undefined)?.method === 'PUT')).toBe(false)
  })

  // REFERENCE TABLE → jumps from a saved menu to its product-reference table.
  it('opens the reference table from a saved menu', () => {
    const onOpenReferenceTable = vi.fn()
    renderBuilder(MENU, { onOpenReferenceTable })
    fireEvent.click(screen.getByText('REFERENCE TABLE →'))
    expect(onOpenReferenceTable).toHaveBeenCalledWith('m1')
  })

  it('hides the reference-table shortcut on a new menu', () => {
    const onOpenReferenceTable = vi.fn()
    renderBuilder(null, { onOpenReferenceTable })
    expect(screen.queryByText('REFERENCE TABLE →')).toBeNull()
  })

  it('hides the reference-table shortcut when the playbook is not viewable', () => {
    renderBuilder(MENU, { onOpenReferenceTable: vi.fn(), canViewGuides: false })
    expect(screen.queryByText('REFERENCE TABLE →')).toBeNull()
  })

  it('hides the shortcut when the menu has no table and the session cannot create one', () => {
    renderBuilder(MENU, { onOpenReferenceTable: vi.fn(), canCreateGuides: false, hasReferenceTable: false })
    expect(screen.queryByText('REFERENCE TABLE →')).toBeNull()
  })

  it('still opens an existing reference table without create access', () => {
    const onOpenReferenceTable = vi.fn()
    renderBuilder(MENU, { onOpenReferenceTable, canCreateGuides: false, hasReferenceTable: true })
    fireEvent.click(screen.getByText('REFERENCE TABLE →'))
    expect(onOpenReferenceTable).toHaveBeenCalledWith('m1')
  })
})
