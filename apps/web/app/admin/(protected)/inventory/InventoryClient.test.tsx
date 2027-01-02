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

describe('InventoryClient — KEGS tab and keg fields (#662)', () => {
  let postBody: any = null
  let updatedBody: any = null

  const BEV_CATEGORY = {
    id: 'c-bev',
    name: 'BEVERAGE',
    isBuiltIn: false,
    venueId: null,
    tab: 'BEVERAGE',
    showDeepFields: true,
    showEquipmentFields: false,
  }
  const KEG_ITEM = {
    id: 'i-keg',
    name: 'ASAHI 50L',
    venueId: 'v1',
    categoryId: 'c-bev',
    unit: 'EA',
    defaultParLevel: 0,
    totalQty: 3,
    placedCount: 0,
    category: { id: 'c-bev', name: 'BEVERAGE', tab: 'BEVERAGE' },
    kegSizeLitres: 50,
    kegBrand: 'ASAHI',
    collectionPartnerId: 'cp1',
  }
  const PARTNER = {
    id: 'cp1',
    name: 'KEGSTAR',
    email: 'collections@kegstar.example',
    phone: null,
    portalUrl: null,
    instructions: 'USE THE APP',
    supplierId: null,
    guideId: null,
    isActive: true,
    supplier: null,
    guide: null,
    pickupGuideUrl: null,
  }
  const TALLY = {
    sizes: [
      {
        litres: 50,
        label: '50L',
        totalQty: 3,
        items: [
          {
            id: 'i-keg',
            name: 'ASAHI 50L',
            brand: 'ASAHI',
            partnerId: 'cp1',
            partnerName: 'KEGSTAR',
            qty: 3,
            unit: 'EA',
          },
        ],
      },
    ],
    grandTotal: 3,
  }
  const PICKUP = {
    id: 'p1',
    partnerId: 'cp1',
    status: 'REQUESTED',
    pickupDate: null,
    reference: null,
    notes: null,
    partner: PARTNER,
    lines: [],
    createdBy: null,
  }

  beforeEach(() => {
    postBody = null
    updatedBody = null
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(global, 'fetch').mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const json = (data: unknown, status = 200) =>
        Promise.resolve({ ok: status < 400, status, json: async () => data } as Response)
      if (url.includes('/api/admin/inventory/categories')) return json([BEV_CATEGORY])
      if (url.includes('/api/admin/inventory/') && method === 'PUT') {
        updatedBody = JSON.parse(String(init?.body))
        return json({})
      }
      if (url.includes('/api/admin/inventory') && method === 'POST') {
        postBody = JSON.parse(String(init?.body))
        return json({}, 201)
      }
      if (url.includes('/api/admin/inventory')) return json([KEG_ITEM])
      if (url.includes('/api/admin/collection-partners')) return json([PARTNER])
      if (url.includes('/api/admin/collection-pickups') && method === 'POST') {
        postBody = JSON.parse(String(init?.body))
        return json({ ...PICKUP, ...postBody }, 201)
      }
      if (url.includes('/api/admin/collection-pickups')) return json([PICKUP])
      if (url.includes('/api/admin/keg-tally')) return json(TALLY)
      if (url.includes('/api/admin/stock/hierarchy')) return json({ sections: [] })
      return json([])
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('renders the KEGS tab panel with tally, pickups and books a pickup', async () => {
    render(<InventoryClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'KEGS' })).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'KEGS' }))
    expect(await screen.findByText('50L — 3 KEGS')).toBeTruthy()
    expect(await screen.findByText('KEGSTAR')).toBeTruthy()
    expect(screen.getByText('GRAND TOTAL — 3 KEGS')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '+ BOOK PICKUP' }))
    fireEvent.change(screen.getByLabelText('PICKUP DATE'), { target: { value: '2026-12-31' } })
    fireEvent.change(screen.getByLabelText('PICKUP ITEM 1'), { target: { value: 'i-keg' } })
    fireEvent.change(screen.getByLabelText('PICKUP QTY 1'), { target: { value: '2' } })
    await waitFor(() =>
      expect((screen.getByLabelText('EMAIL BODY') as HTMLTextAreaElement).value).toContain(
        '2 x 50L ASAHI KEG',
      ),
    )
    expect(screen.getByText('SUBJECT: Akarana Collection')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'COPY SUBJECT' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'COPY BODY' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'SAVE PICKUP' }))
    await waitFor(() => expect(postBody).toBeTruthy())
    expect(postBody).toEqual({
      venueId: 'v1',
      partnerId: 'cp1',
      pickupDate: '2026-12-31',
      reference: null,
      notes: null,
      lines: [{ inventoryItemId: 'i-keg', qty: 2 }],
    })
  })

  it('edits keg size, brand and collection partner from the item modal', async () => {
    render(<InventoryClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'BEVERAGE' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'BEVERAGE' }))
    await waitFor(() => expect(screen.getAllByText(/^ASAHI 50L/).length).toBeGreaterThan(0))

    const nameEl = screen.getAllByText(/^ASAHI 50L/).find((el) => el.textContent?.includes('CUSTOM'))
    const row = nameEl?.closest('div')?.parentElement
    expect(row).toBeTruthy()
    fireEvent.click(within(row as HTMLElement).getByRole('button', { name: 'EDIT' }))

    expect(await screen.findByText('KEG / COLLECTION')).toBeTruthy()
    expect((screen.getByLabelText('KEG SIZE (L)') as HTMLInputElement).value).toBe('50')
    fireEvent.click(screen.getByRole('button', { name: '30L' }))
    expect((screen.getByLabelText('KEG SIZE (L)') as HTMLInputElement).value).toBe('30')
    fireEvent.change(screen.getByLabelText('KEG BRAND'), { target: { value: 'lion' } })

    const partnerPicker = screen.getByLabelText('COLLECTION PARTNER')
    expect((partnerPicker as HTMLInputElement).value).toBe('KEGSTAR')
    fireEvent.focus(partnerPicker)
    fireEvent.change(partnerPicker, { target: { value: 'NONE' } })
    fireEvent.click(screen.getByRole('option', { name: '— NONE —' }))

    fireEvent.click(screen.getByRole('button', { name: 'SAVE' }))
    await waitFor(() => expect(updatedBody).toBeTruthy())
    expect(updatedBody.kegSizeLitres).toBe(30)
    expect(updatedBody.kegBrand).toBe('LION')
    expect(updatedBody.collectionPartnerId).toBeNull()
  })
})

describe('InventoryClient — barcodes (#703)', () => {
  const BARCODE_CATEGORY = {
    id: 'c-food',
    name: 'FOOD',
    isBuiltIn: false,
    venueId: null,
    tab: 'FOOD',
    showDeepFields: true,
    showEquipmentFields: false,
  }
  const BARCODE_ITEM = {
    ...FLOUR,
    barcodes: [{ id: 'b1', code: '00123', label: 'EACH' }],
  }
  let savedBody: any = null
  let putStatus = 200

  beforeEach(() => {
    savedBody = null
    putStatus = 200
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(global, 'fetch').mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const json = (data: unknown, status = 200) =>
        Promise.resolve({
          ok: status >= 200 && status < 300,
          status,
          json: async () => data,
        } as Response)
      if (url.includes('/api/admin/inventory/categories')) return json([BARCODE_CATEGORY])
      if (url.includes('/api/admin/stock/hierarchy')) return json({ sections: [] })
      if (url.includes('/api/admin/inventory/') && method === 'PUT') {
        savedBody = JSON.parse(String(init?.body))
        if (putStatus !== 200) return json({ error: 'BARCODE IN USE' }, putStatus)
        return json({})
      }
      if (url.includes('/api/admin/inventory/') && url.endsWith('/logs')) return json([])
      if (url.includes('/api/admin/inventory')) return json([BARCODE_ITEM])
      return json([])
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  async function openBarcodeEdit() {
    render(<InventoryClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'FOOD' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'FOOD' }))
    await waitFor(() => expect(screen.getAllByText(/^FLOUR - 00/).length).toBeGreaterThan(0))
    const nameEl = screen
      .getAllByText(/^FLOUR - 00/)
      .find((el) => el.textContent?.includes('CUSTOM'))
    const row = nameEl?.closest('div')?.parentElement
    expect(row).toBeTruthy()
    fireEvent.click(within(row as HTMLElement).getByRole('button', { name: 'EDIT' }))
    await waitFor(() => expect(screen.getByText('BARCODES')).toBeTruthy())
  }

  it('shows existing barcodes and saves added/removed codes as strings with labels', async () => {
    await openBarcodeEdit()
    expect(screen.getByText('00123')).toBeTruthy()
    expect(screen.getByText('EACH')).toBeTruthy()

    const barcodeInput = screen.getByLabelText('NEW BARCODE') as HTMLInputElement
    expect(barcodeInput.type).toBe('text')
    expect(barcodeInput.getAttribute('inputmode')).toBe('numeric')

    fireEvent.change(barcodeInput, { target: { value: '00456' } })
    fireEvent.change(screen.getByLabelText('BARCODE LABEL'), { target: { value: 'case' } })
    fireEvent.click(screen.getByRole('button', { name: '+ ADD BARCODE' }))
    expect(screen.getByText('00456')).toBeTruthy()
    expect(screen.getByText('CASE')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'REMOVE BARCODE 00123' }))
    expect(screen.queryByText('00123')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'SAVE' }))
    await waitFor(() => expect(savedBody).toBeTruthy())
    expect(savedBody.barcodes).toEqual([{ code: '00456', label: 'CASE' }])
  })

  it('normalises a 12-digit UPC-A and surfaces a 409 barcode conflict', async () => {
    putStatus = 409
    await openBarcodeEdit()
    fireEvent.change(screen.getByLabelText('NEW BARCODE'), {
      target: { value: '036000291452' },
    })
    fireEvent.click(screen.getByRole('button', { name: '+ ADD BARCODE' }))
    expect(screen.getByText('0036000291452')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'SAVE' }))
    await waitFor(() => expect(screen.getByText('BARCODE IN USE')).toBeTruthy())
    expect(savedBody.barcodes).toEqual([
      { code: '00123', label: 'EACH' },
      { code: '0036000291452', label: null },
    ])
  })
})

describe('InventoryClient — merge duplicates (#705)', () => {
  const MERGE_CATEGORY = {
    id: 'c-food',
    name: 'FOOD',
    isBuiltIn: false,
    venueId: null,
    tab: 'FOOD',
    showDeepFields: true,
    showEquipmentFields: false,
  }
  const FLOUR_ITEM = {
    id: 'i-flour',
    name: 'FLOUR - 00',
    venueId: 'v1',
    categoryId: 'c-food',
    unit: 'EA',
    defaultParLevel: 0,
    totalQty: 2,
    placedCount: 0,
    category: { id: 'c-food', name: 'FOOD', tab: 'FOOD' },
  }
  const SUGAR_ITEM = {
    id: 'i-sugar',
    name: 'SUGAR',
    venueId: 'v1',
    categoryId: 'c-food',
    unit: 'EA',
    defaultParLevel: 0,
    totalQty: 1,
    placedCount: 0,
    category: { id: 'c-food', name: 'FOOD', tab: 'FOOD' },
  }
  const PREVIEW = {
    master: { id: 'i-flour', name: 'FLOUR - 00' },
    duplicates: [{ id: 'i-sugar', name: 'SUGAR' }],
    fields: [],
    referenceCounts: { byTable: {}, perDuplicate: { 'i-sugar': {} } },
    conflicts: [],
    warnings: [],
    hardBlocks: [],
    fingerprint: 'fp',
  }
  type PreviewBody = {
    masterId?: string
    duplicateIds?: string[]
    venueId?: string
    choices?: Record<string, { sourceId: string }>
    fingerprint?: string
  }
  let previewBody: PreviewBody | null = null

  beforeEach(() => {
    previewBody = null
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(global, 'fetch').mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const json = (data: unknown, status = 200) =>
        Promise.resolve({ ok: status < 400, status, json: async () => data } as Response)
      if (url.endsWith('/api/admin/inventory/merge/preview') && method === 'POST') {
        previewBody = JSON.parse(String(init?.body)) as PreviewBody
        return json(PREVIEW)
      }
      if (url.includes('/api/admin/inventory/categories')) return json([MERGE_CATEGORY])
      if (url.includes('/api/admin/stock/hierarchy')) return json({ sections: [] })
      if (url.includes('/api/admin/inventory/') && url.endsWith('/logs')) return json([])
      if (url.includes('/api/admin/inventory')) return json([FLOUR_ITEM, SUGAR_ITEM])
      return json([])
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  async function renderFoodTab() {
    render(<InventoryClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'FOOD' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'FOOD' }))
    await waitFor(() => expect(screen.getAllByText(/^FLOUR - 00/).length).toBeGreaterThan(0))
    await waitFor(() => expect(screen.getAllByText(/^SUGAR/).length).toBeGreaterThan(0))
  }

  it('enables MERGE only at 2+ selected rows and opens the wizard with the selected ids', async () => {
    await renderFoodTab()
    const merge0 = screen.getByRole('button', { name: 'MERGE (0)' }) as HTMLButtonElement
    expect(merge0.disabled).toBe(true)

    fireEvent.click(screen.getByLabelText('SELECT FLOUR - 00'))
    const merge1 = screen.getByRole('button', { name: 'MERGE (1)' }) as HTMLButtonElement
    expect(merge1.disabled).toBe(true)

    fireEvent.click(screen.getByLabelText('SELECT SUGAR'))
    const merge2 = screen.getByRole('button', { name: 'MERGE (2)' }) as HTMLButtonElement
    expect(merge2.disabled).toBe(false)

    fireEvent.click(merge2)
    expect(await screen.findByText('STEP 1 — MASTER')).toBeTruthy()
    expect(screen.getAllByText(/^FLOUR - 00/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/^SUGAR/).length).toBeGreaterThan(0)

    fireEvent.click(screen.getByRole('button', { name: 'NEXT: FIELDS' }))
    await screen.findByText('STEP 2 — FIELDS')
    expect(previewBody).toEqual({
      masterId: 'i-flour',
      duplicateIds: ['i-sugar'],
      venueId: 'v1',
    })
  })

  it('opens the wizard from the edit form MERGE WITH… footer with this item as master', async () => {
    await renderFoodTab()
    const nameEl = screen
      .getAllByText(/^FLOUR - 00/)
      .find((el) => el.textContent?.includes('CUSTOM'))
    const row = nameEl?.closest('div')?.parentElement
    expect(row).toBeTruthy()
    fireEvent.click(within(row as HTMLElement).getByRole('button', { name: 'EDIT' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'SAVE' })).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'MERGE WITH…' }))
    expect(await screen.findByText('STEP 1 — MASTER')).toBeTruthy()
    expect((screen.getByLabelText('CHOOSE MASTER FLOUR - 00') as HTMLInputElement).checked).toBe(true)
    expect(screen.getByLabelText('ADD DUPLICATE')).toBeTruthy()
    expect(screen.getByRole('option', { name: 'SUGAR' })).toBeTruthy()
  })
})

describe('InventoryClient — restore blocked for merged duplicates (#705)', () => {
  const DELETED_ITEM = {
    id: 'i-merged',
    name: 'MERGED DUPLICATE',
    venueId: 'v1',
    categoryId: 'c-food',
    unit: 'EA',
    defaultParLevel: 0,
    totalQty: 0,
    placedCount: 0,
    deletedAt: '2027-01-02T00:00:00.000Z',
    category: { id: 'c-food', name: 'FOOD', tab: 'FOOD' },
  }

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(global, 'fetch').mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const json = (data: unknown, status = 200) =>
        Promise.resolve({ ok: status < 400, status, json: async () => data } as Response)
      if (url.endsWith('/api/admin/inventory/i-merged/restore') && method === 'POST') {
        return json({ error: 'THIS ITEM WAS MERGED INTO ANOTHER ITEM', code: 'ITEM_MERGED' }, 409)
      }
      if (url.includes('/api/admin/inventory?deleted=true')) return json([DELETED_ITEM])
      if (url.includes('/api/admin/stock/hierarchy')) return json({ sections: [] })
      if (url.includes('/api/admin/inventory')) return json([])
      return json([])
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('surfaces the 409 ITEM_MERGED restore error inline instead of silently reloading', async () => {
    render(<InventoryClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'SHOW DELETED' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'SHOW DELETED' }))
    expect(await screen.findByText('MERGED DUPLICATE')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'RESTORE' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('RESTORE BLOCKED — ITEM WAS MERGED INTO ANOTHER ITEM')
  })
})
