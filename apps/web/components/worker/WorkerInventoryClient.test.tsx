import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { WorkerInventoryClient } from './WorkerInventoryClient'

const DETAIL_USAGE = {
  recipes: [{ id: 'r1', name: 'BREAD' }],
  products: [{ id: 'm1', name: 'SOURDOUGH', howToServe: 'SLICE THICK' }],
  serves: [
    {
      id: 's1',
      menuItemId: 'm1',
      menuItemName: 'SOURDOUGH',
      label: 'SLICE',
      method: 'MADE',
      howToServe: 'SLICE THICK',
      recipeId: 'r1',
      recipeName: 'BREAD',
    },
  ],
  menus: [{ id: 'menu1', name: 'ALL DAY' }],
  summary: { recipeCount: 1, productCount: 1, serveCount: 1, menuCount: 1 },
}

const EMPTY_USAGE = {
  recipes: [],
  products: [],
  serves: [],
  menus: [],
  summary: { recipeCount: 0, productCount: 0, serveCount: 0, menuCount: 0 },
}

function makeState(canEdit = true) {
  return {
    canEdit,
    posted: [] as { itemId: string; body: { code: string; label: string | null } }[],
    items: [
      {
        id: 'i1',
        name: 'FLOUR',
        unit: 'KG',
        storageType: 'AMBIENT',
        onHand: { qty: 7.5, unit: 'KG' },
        category: { id: 'c1', name: 'FOOD' },
        barcodes: [{ id: 'b1', code: '00123', label: 'EACH' }],
      },
      {
        id: 'i2',
        name: 'SUGAR',
        unit: 'KG',
        storageType: 'AMBIENT',
        onHand: { qty: 0, unit: 'KG' },
        category: { id: 'c1', name: 'FOOD' },
        barcodes: [],
      },
    ],
    details: {
      i1: {
        item: {
          id: 'i1',
          name: 'FLOUR',
          unit: 'KG',
          storageType: 'AMBIENT',
          onHand: { qty: 7.5, unit: 'KG' },
          category: 'FOOD',
          categoryId: 'c1',
          storageLocations: [
            {
              id: 'loc1',
              sectionName: 'DRY STORE',
              departmentName: 'KITCHEN',
              qty: 5,
              notes: 'TOP SHELF',
            },
          ],
          barcodes: [{ id: 'b1', code: '00123', label: 'EACH' }],
        },
        usage: DETAIL_USAGE,
      },
      i2: {
        item: {
          id: 'i2',
          name: 'SUGAR',
          unit: 'KG',
          storageType: 'AMBIENT',
          onHand: { qty: 0, unit: 'KG' },
          category: 'FOOD',
          categoryId: 'c1',
          storageLocations: [],
          barcodes: [],
        },
        usage: EMPTY_USAGE,
      },
    } as Record<string, { item: any; usage: any }>,
  }
}

type FakeState = ReturnType<typeof makeState>

function installFetch(state: FakeState) {
  return vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : String(input)
    const method = init?.method ?? 'GET'
    const json = (data: unknown, status = 200) =>
      ({ ok: status >= 200 && status < 300, status, json: async () => data }) as Response

    if (url === '/api/worker/inventory') {
      return json({ items: state.items, canEdit: state.canEdit })
    }
    if (url.startsWith('/api/worker/inventory/lookup')) {
      const code = new URL(url, 'http://localhost').searchParams.get('code') ?? ''
      const itemId =
        code === '0036000291452' ? 'i1' : code === '00400' ? 'i2' : null
      if (!itemId) return json({ error: 'NOT FOUND', code }, 404)
      const detail = state.details[itemId]
      return json({ code, item: { id: detail.item.id, name: detail.item.name } })
    }
    const postMatch = url.match(/^\/api\/worker\/inventory\/([^/]+)\/barcodes$/)
    if (postMatch && method === 'POST') {
      const itemId = postMatch[1]
      const body = JSON.parse(String(init?.body ?? '{}'))
      state.posted.push({ itemId, body })
      const detail = state.details[itemId]
      if (!detail) return json({ error: 'NOT FOUND' }, 404)
      const existing = detail.item.barcodes.find((b: any) => b.code === body.code)
      if (existing) return json({ barcode: existing }, 200)
      const barcode = {
        id: `b${state.posted.length + 10}`,
        code: body.code,
        label: body.label ?? null,
      }
      detail.item.barcodes.push(barcode)
      const listItem = state.items.find((item) => item.id === itemId)
      if (listItem) listItem.barcodes.push(barcode)
      return json({ barcode }, 201)
    }
    const deleteMatch = url.match(/^\/api\/worker\/inventory\/([^/]+)\/barcodes\/([^/]+)$/)
    if (deleteMatch && method === 'DELETE') {
      const [, itemId, barcodeId] = deleteMatch
      const detail = state.details[itemId]
      detail.item.barcodes = detail.item.barcodes.filter((b: any) => b.id !== barcodeId)
      const listItem = state.items.find((item) => item.id === itemId)
      if (listItem) listItem.barcodes = listItem.barcodes.filter((b) => b.id !== barcodeId)
      return json({ ok: true })
    }
    const detailMatch = url.match(/^\/api\/worker\/inventory\/([^/]+)$/)
    if (detailMatch) {
      const detail = state.details[detailMatch[1]]
      if (!detail) return json({ error: 'NOT FOUND' }, 404)
      return json({ item: detail.item, usage: detail.usage, canEdit: state.canEdit })
    }
    return json([])
  })
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('WorkerInventoryClient (#703)', () => {
  it('lists, searches, opens a product breakdown, then adds and removes a barcode', async () => {
    const state = makeState(true)
    const fetchMock = installFetch(state)
    render(<WorkerInventoryClient />)

    await waitFor(() => expect(screen.getByRole('button', { name: /FLOUR/ })).toBeTruthy())
    expect(screen.getByRole('button', { name: /SUGAR/ })).toBeTruthy()
    expect(screen.getByText('ON HAND 7.5 KG')).toBeTruthy()

    // Search by name and by barcode.
    fireEvent.change(screen.getByLabelText('SEARCH PRODUCTS OR BARCODES'), {
      target: { value: 'sugar' },
    })
    expect(screen.queryByRole('button', { name: /FLOUR/ })).toBeNull()
    expect(screen.getByRole('button', { name: /SUGAR/ })).toBeTruthy()
    fireEvent.change(screen.getByLabelText('SEARCH PRODUCTS OR BARCODES'), {
      target: { value: '00123' },
    })
    expect(screen.getByRole('button', { name: /FLOUR/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /SUGAR/ })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /FLOUR/ }))
    await waitFor(() => expect(screen.getByText('STORAGE LOCATIONS')).toBeTruthy())
    expect(screen.getByText(/FOOD · KG · AMBIENT/)).toBeTruthy()
    expect(screen.getByText('ON HAND 7.5 KG')).toBeTruthy()
    expect(screen.getByText(/DRY STORE/)).toBeTruthy()
    expect(screen.getByText('BREAD')).toBeTruthy()
    expect(screen.getAllByText(/HOW TO SERVE: SLICE THICK/).length).toBeGreaterThan(0)
    expect(screen.getByText('ALL DAY')).toBeTruthy()
    expect(
      screen.getByText(/Used in 1 recipe, 1 menu product, 1 serve, 1 menu\./),
    ).toBeTruthy()
    expect(screen.getByText('00123')).toBeTruthy()

    // Add a barcode with an EACH / CASE label.
    fireEvent.change(screen.getByLabelText('BARCODE'), { target: { value: '00456' } })
    fireEvent.change(screen.getByLabelText('LABEL (E.G. EACH / CASE)'), {
      target: { value: 'case' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'ADD' }))

    await waitFor(() => expect(state.posted).toHaveLength(1))
    expect(state.posted[0]).toEqual({
      itemId: 'i1',
      body: { code: '00456', label: 'CASE' },
    })
    await waitFor(() => expect(screen.getByText('00456')).toBeTruthy())
    expect(screen.getByText('CASE')).toBeTruthy()

    // Remove the original barcode.
    const row = screen.getByText('00123').closest('div') as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: 'REMOVE' }))
    await waitFor(() => expect(screen.queryByText('00123')).toBeNull())
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/worker/inventory/i1/barcodes/b1',
      expect.objectContaining({ method: 'DELETE' }),
    )
    expect(screen.getByText('00456')).toBeTruthy()
  })

  it('manual lookup normalises a 12-digit UPC-A and opens the matched product', async () => {
    const state = makeState(true)
    const fetchMock = installFetch(state)
    render(<WorkerInventoryClient />)
    await waitFor(() => expect(screen.getByRole('button', { name: /FLOUR/ })).toBeTruthy())

    fireEvent.change(screen.getByLabelText('SCAN BARCODE'), {
      target: { value: '036000291452' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'LOOK UP' }))

    await waitFor(() => expect(screen.getByText('STORAGE LOCATIONS')).toBeTruthy())
    expect(fetchMock).toHaveBeenCalledWith('/api/worker/inventory/lookup?code=0036000291452')
    expect(screen.getByText('00123')).toBeTruthy()
  })

  it('shows NOT FOUND with the scanned code and links it to a product when edit is allowed', async () => {
    const state = makeState(true)
    installFetch(state)
    render(<WorkerInventoryClient />)
    await waitFor(() => expect(screen.getByRole('button', { name: /FLOUR/ })).toBeTruthy())

    fireEvent.change(screen.getByLabelText('SCAN BARCODE'), { target: { value: '9999' } })
    fireEvent.click(screen.getByRole('button', { name: 'LOOK UP' }))

    await waitFor(() => expect(screen.getByText('NOT FOUND')).toBeTruthy())
    expect(screen.getByText('9999')).toBeTruthy()
    expect(screen.getByText('LINK TO PRODUCT')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('SEARCH PRODUCTS TO LINK'), {
      target: { value: 'sugar' },
    })
    expect(screen.queryByRole('button', { name: /FLOUR/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /SUGAR/ }))

    await waitFor(() =>
      expect(state.posted).toEqual([{ itemId: 'i2', body: { code: '9999' } }]),
    )
    await waitFor(() => expect(screen.getByRole('heading', { name: 'SUGAR' })).toBeTruthy())
    expect(screen.queryByText('NOT FOUND')).toBeNull()
  })

  it('hides the link picker and write controls without worker.inventory.edit', async () => {
    const state = makeState(false)
    installFetch(state)
    render(<WorkerInventoryClient />)
    await waitFor(() => expect(screen.getByRole('button', { name: /FLOUR/ })).toBeTruthy())

    fireEvent.change(screen.getByLabelText('SCAN BARCODE'), { target: { value: '9999' } })
    fireEvent.click(screen.getByRole('button', { name: 'LOOK UP' }))
    await waitFor(() => expect(screen.getByText('NOT FOUND')).toBeTruthy())
    expect(screen.getByText('9999')).toBeTruthy()
    expect(screen.queryByText('LINK TO PRODUCT')).toBeNull()
    expect(screen.getByText(/ASK A MANAGER TO LINK THIS CODE/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'CLEAR' }))
    await waitFor(() => expect(screen.getByRole('button', { name: /FLOUR/ })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /FLOUR/ }))
    await waitFor(() => expect(screen.getByText('STORAGE LOCATIONS')).toBeTruthy())
    expect(screen.getByText('00123')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'ADD' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'REMOVE' })).toBeNull()
    expect(screen.getByText(/BARCODES ARE READ-ONLY/)).toBeTruthy()
  })
})
