import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { WorkerInventoryClient } from './WorkerInventoryClient'

interface TestBarcode {
  id: string
  code: string
  label: string | null
}

interface TestCategory {
  id: string
  name: string
  tab: string | null
  isBuiltIn: boolean
}

interface TestOnHand {
  qty: number
  unit: string
}

interface TestListItem {
  id: string
  name: string
  unit: string
  storageType: string
  onHand: TestOnHand
  category: { id: string; name: string } | null
  barcodes: TestBarcode[]
}

interface TestDetailItem {
  id: string
  name: string
  unit: string
  storageType: string
  onHand: TestOnHand
  category: string | null
  categoryId: string | null
  storageLocations: {
    id: string
    sectionName: string | null
    departmentName: string | null
    qty: number | null
    notes: string | null
  }[]
  barcodes: TestBarcode[]
}

interface TestUsage {
  recipes: { id: string; name: string }[]
  products: { id: string; name: string; howToServe: string | null }[]
  serves: {
    id: string
    menuItemId: string
    menuItemName: string
    label: string | null
    method: string
    howToServe: string | null
    recipeId: string
    recipeName: string
  }[]
  menus: { id: string; name: string }[]
  summary: { recipeCount: number; productCount: number; serveCount: number; menuCount: number }
}

interface TestDetail {
  item: TestDetailItem
  usage: TestUsage
}

interface CreateBody {
  name?: unknown
  categoryId?: unknown
  unit?: unknown
  storageType?: unknown
  totalQty?: unknown
  barcodes?: unknown
}

const DETAIL_USAGE: TestUsage = {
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

const EMPTY_USAGE: TestUsage = {
  recipes: [],
  products: [],
  serves: [],
  menus: [],
  summary: { recipeCount: 0, productCount: 0, serveCount: 0, menuCount: 0 },
}

function makeState(canEdit = true) {
  const details: Record<string, TestDetail> = {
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
  }
  return {
    canEdit,
    posted: [] as { itemId: string; body: Record<string, unknown> }[],
    createPosts: [] as CreateBody[],
    offCalls: [] as string[],
    offResponses: {} as Record<string, { status: number; body: unknown }>,
    categories: [
      { id: 'c1', name: 'FOOD', tab: 'FOOD', isBuiltIn: true },
    ] as TestCategory[],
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
    ] as TestListItem[],
    details,
  }
}

type FakeState = ReturnType<typeof makeState>

function installFetch(state: FakeState) {
  return vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : String(input)
    const method = init?.method ?? 'GET'
    const json = (data: unknown, status = 200) =>
      ({ ok: status >= 200 && status < 300, status, json: async () => data }) as Response

    if (url === '/api/worker/inventory' && method === 'GET') {
      return json({ items: state.items, canEdit: state.canEdit })
    }
    if (url === '/api/worker/inventory' && method === 'POST') {
      const body = JSON.parse(String(init?.body ?? '{}')) as CreateBody
      state.createPosts.push(body)
      const categoryId = typeof body.categoryId === 'string' ? body.categoryId : ''
      const categoryOption =
        state.categories.find((c) => c.id === categoryId) ?? state.categories[0]
      const rawBarcodes = Array.isArray(body.barcodes) ? body.barcodes : []
      const barcodes: TestBarcode[] = rawBarcodes.map((entry, index) => {
        const record =
          entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {}
        return {
          id: `nb${index}`,
          code: typeof record.code === 'string' ? record.code : '',
          label: typeof record.label === 'string' ? record.label : null,
        }
      })
      const name = typeof body.name === 'string' ? body.name : ''
      const unit = typeof body.unit === 'string' ? body.unit : 'EA'
      const storageType = typeof body.storageType === 'string' ? body.storageType : 'AMBIENT'
      const rawQty = Number(body.totalQty ?? 0)
      const totalQty = Number.isFinite(rawQty) ? rawQty : 0
      const created: TestListItem = {
        id: 'i-new',
        name,
        unit,
        storageType,
        onHand: { qty: totalQty, unit },
        category: { id: categoryOption.id, name: categoryOption.name },
        barcodes,
      }
      state.items.push(created)
      state.details['i-new'] = {
        item: {
          id: 'i-new',
          name,
          unit,
          storageType,
          onHand: created.onHand,
          category: categoryOption.name,
          categoryId,
          storageLocations: [],
          barcodes,
        },
        usage: EMPTY_USAGE,
      }
      return json({ item: created }, 201)
    }
    if (url === '/api/worker/inventory/categories') {
      return json({ categories: state.categories })
    }
    if (url.startsWith('/api/worker/inventory/open-food-facts')) {
      const code = new URL(url, 'http://localhost').searchParams.get('code') ?? ''
      state.offCalls.push(code)
      const configured = state.offResponses[code]
      if (configured) return json(configured.body, configured.status)
      return json({ code, status: 'no_match', draft: null })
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
      const bodyRecord = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      state.posted.push({ itemId, body: bodyRecord })
      const detail = state.details[itemId]
      if (!detail) return json({ error: 'NOT FOUND' }, 404)
      const code = typeof bodyRecord.code === 'string' ? bodyRecord.code : ''
      const label = typeof bodyRecord.label === 'string' ? bodyRecord.label : null
      const existing = detail.item.barcodes.find((b) => b.code === code)
      if (existing) return json({ barcode: existing }, 200)
      const barcode: TestBarcode = {
        id: `b${state.posted.length + 10}`,
        code,
        label,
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
      detail.item.barcodes = detail.item.barcodes.filter((b) => b.id !== barcodeId)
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

const OFF_DRAFT = {
  name: 'Nutella',
  brand: 'Ferrero',
  quantity: '400 g',
  imageUrl: 'https://images.openfoodfacts.org/front.jpg',
  ingredients: 'Sugar, palm oil',
  allergens: ['MILK', 'NUTS'],
  categories: ['Spreads'],
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('WorkerInventoryClient (#703)', () => {
  it('lists, searches, opens a product breakdown with ON HAND, then adds and removes a barcode', async () => {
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
    expect(screen.getByRole('button', { name: 'CREATE PRODUCT' })).toBeTruthy()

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

  it('hides the link picker, create actions and write controls without worker.inventory.edit', async () => {
    const state = makeState(false)
    installFetch(state)
    render(<WorkerInventoryClient />)
    await waitFor(() => expect(screen.getByRole('button', { name: /FLOUR/ })).toBeTruthy())
    expect(screen.queryByRole('button', { name: /CREATE PRODUCT/ })).toBeNull()

    fireEvent.change(screen.getByLabelText('SCAN BARCODE'), { target: { value: '9999' } })
    fireEvent.click(screen.getByRole('button', { name: 'LOOK UP' }))
    await waitFor(() => expect(screen.getByText('NOT FOUND')).toBeTruthy())
    expect(screen.getByText('9999')).toBeTruthy()
    expect(screen.queryByText('LINK TO PRODUCT')).toBeNull()
    expect(screen.queryByRole('button', { name: /CREATE PRODUCT/ })).toBeNull()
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

describe('WorkerInventoryClient create product (#704)', () => {
  it('shows + CREATE PRODUCT only with edit access and opens a blank manual form', async () => {
    const state = makeState(false)
    installFetch(state)
    const first = render(<WorkerInventoryClient />)
    await waitFor(() => expect(screen.getByRole('button', { name: /FLOUR/ })).toBeTruthy())
    expect(screen.queryByRole('button', { name: '+ CREATE PRODUCT' })).toBeNull()
    first.unmount()

    const editable = makeState(true)
    installFetch(editable)
    render(<WorkerInventoryClient />)
    await waitFor(() => expect(screen.getByRole('button', { name: /FLOUR/ })).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: '+ CREATE PRODUCT' }))
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'CREATE PRODUCT' })).toBeTruthy(),
    )
    expect(editable.offCalls).toEqual([])
    await waitFor(() =>
      expect(
        (screen.getByLabelText('CATEGORY') as HTMLSelectElement).options.length,
      ).toBeGreaterThan(1),
    )

    fireEvent.change(screen.getByLabelText('NAME'), { target: { value: 'tea' } })
    fireEvent.change(screen.getByLabelText('CATEGORY'), { target: { value: 'c1' } })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE' }))

    await waitFor(() => expect(screen.getByRole('heading', { name: 'TEA' })).toBeTruthy())
    expect(editable.createPosts).toEqual([
      {
        name: 'TEA',
        categoryId: 'c1',
        unit: 'EA',
        storageType: 'AMBIENT',
        totalQty: 0,
        defaultParLevel: 0,
        allergyInfo: null,
        imageUrls: [],
        barcodes: [],
      },
    ])
  })

  it('creates a product from an unknown scan, prefills from Open Food Facts and opens the new detail', async () => {
    const state = makeState(true)
    state.offResponses['9999'] = {
      status: 200,
      body: { code: '9999', status: 'found', draft: OFF_DRAFT, source: 'open-food-facts' },
    }
    installFetch(state)
    render(<WorkerInventoryClient />)
    await waitFor(() => expect(screen.getByRole('button', { name: /FLOUR/ })).toBeTruthy())

    fireEvent.change(screen.getByLabelText('SCAN BARCODE'), { target: { value: '9999' } })
    fireEvent.click(screen.getByRole('button', { name: 'LOOK UP' }))
    await waitFor(() => expect(screen.getByText('NOT FOUND')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'CREATE PRODUCT' }))
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'CREATE PRODUCT' })).toBeTruthy(),
    )
    expect(state.offCalls).toEqual(['9999'])
    await waitFor(() =>
      expect(
        screen.getByText('PREFILLED FROM OPEN FOOD FACTS — CHECK EVERY FIELD'),
      ).toBeTruthy(),
    )
    expect((screen.getByLabelText('BARCODE') as HTMLInputElement).value).toBe('9999')
    expect((screen.getByLabelText('NAME') as HTMLInputElement).value).toBe('NUTELLA')

    await waitFor(() =>
      expect(
        (screen.getByLabelText('CATEGORY') as HTMLSelectElement).options.length,
      ).toBeGreaterThan(1),
    )
    fireEvent.change(screen.getByLabelText('CATEGORY'), { target: { value: 'c1' } })
    fireEvent.change(screen.getByLabelText('ON HAND'), { target: { value: '3' } })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE' }))

    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'FERRERO NUTELLA' })).toBeTruthy(),
    )
    expect(state.createPosts).toEqual([
      {
        name: 'FERRERO NUTELLA',
        categoryId: 'c1',
        unit: 'EA',
        storageType: 'AMBIENT',
        totalQty: 3,
        defaultParLevel: 0,
        allergyInfo: 'MILK, NUTS',
        imageUrls: ['https://images.openfoodfacts.org/front.jpg'],
        barcodes: [{ code: '9999', label: null }],
      },
    ])
    expect(screen.getByText('ON HAND 3 EA')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '← BACK TO LIST' }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /FERRERO NUTELLA/ })).toBeTruthy(),
    )
    expect(screen.getByText('ON HAND 3 EA')).toBeTruthy()
  })

  it('keeps the scanned code on a blank create form when the lookup is unavailable', async () => {
    const state = makeState(true)
    state.offResponses['9999'] = {
      status: 200,
      body: { code: '9999', status: 'unavailable', draft: null },
    }
    installFetch(state)
    render(<WorkerInventoryClient />)
    await waitFor(() => expect(screen.getByRole('button', { name: /FLOUR/ })).toBeTruthy())

    fireEvent.change(screen.getByLabelText('SCAN BARCODE'), { target: { value: '9999' } })
    fireEvent.click(screen.getByRole('button', { name: 'LOOK UP' }))
    await waitFor(() => expect(screen.getByText('NOT FOUND')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'CREATE PRODUCT' }))

    await waitFor(() =>
      expect(screen.getByText('LOOKUP UNAVAILABLE — ENTER DETAILS')).toBeTruthy(),
    )
    expect((screen.getByLabelText('BARCODE') as HTMLInputElement).value).toBe('9999')
    expect((screen.getByLabelText('NAME') as HTMLInputElement).value).toBe('')
    expect((screen.getByRole('button', { name: 'SAVE' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('opens the existing product when the create lookup reports a duplicate barcode', async () => {
    const state = makeState(true)
    state.offResponses['9999'] = {
      status: 409,
      body: {
        error: 'BARCODE IN USE',
        code: 'BARCODE_IN_USE',
        item: { id: 'i1', name: 'FLOUR' },
      },
    }
    installFetch(state)
    render(<WorkerInventoryClient />)
    await waitFor(() => expect(screen.getByRole('button', { name: /FLOUR/ })).toBeTruthy())

    fireEvent.change(screen.getByLabelText('SCAN BARCODE'), { target: { value: '9999' } })
    fireEvent.click(screen.getByRole('button', { name: 'LOOK UP' }))
    await waitFor(() => expect(screen.getByText('NOT FOUND')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'CREATE PRODUCT' }))

    await waitFor(() => expect(screen.getByText('ALREADY LINKED TO FLOUR')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'OPEN PRODUCT' }))
    await waitFor(() => expect(screen.getByText('STORAGE LOCATIONS')).toBeTruthy())
    expect(screen.getByText('ON HAND 7.5 KG')).toBeTruthy()
    expect(state.createPosts).toEqual([])
  })
})
