import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('@/components/worker/BarcodeScanner', () => ({
  BarcodeScanner: ({ onDetected }: { onDetected: (code: string) => void }) => (
    <button type="button" onClick={() => onDetected('3017620422003')}>
      MOCK SCANNER
    </button>
  ),
}))

import { WorkerInventoryCreateForm } from './WorkerInventoryCreateForm'

const CATEGORIES = [
  { id: 'c1', name: 'DRY GOODS', tab: 'FOOD', isBuiltIn: true },
  { id: 'c2', name: 'VENUE SPECIALS', tab: null, isBuiltIn: false },
]

const DRAFT = {
  name: 'Nutella',
  brand: 'Ferrero',
  quantity: '400 g',
  imageUrl: 'https://images.openfoodfacts.org/front.jpg',
  ingredients: 'Sugar, palm oil',
  allergens: ['MILK', 'NUTS'],
  categories: ['Spreads', 'Sweet spreads'],
}

function json(data: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  } as Response
}

interface Handlers {
  categories?: () => Response | Promise<Response>
  lookup?: (code: string) => Response | Promise<Response>
  create?: (body: Record<string, unknown>) => Response | Promise<Response>
}

function installFetch(handlers: Handlers = {}) {
  const fetchMock = vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : String(input)
    const method = init?.method ?? 'GET'
    if (url === '/api/worker/inventory/categories') {
      return handlers.categories ? handlers.categories() : json({ categories: CATEGORIES })
    }
    if (url.startsWith('/api/worker/inventory/open-food-facts')) {
      const code = new URL(url, 'http://localhost').searchParams.get('code') ?? ''
      if (handlers.lookup) return handlers.lookup(code)
      return json({ code, status: 'no_match', draft: null })
    }
    if (url === '/api/worker/inventory' && method === 'POST') {
      const body = JSON.parse(String(init?.body ?? '{}'))
      if (handlers.create) return handlers.create(body)
      return json({ item: { id: 'i-new' } }, 201)
    }
    return json({ error: 'NOT MOCKED' }, 404)
  })
  return fetchMock
}

async function waitForCategories() {
  await waitFor(() =>
    expect((screen.getByLabelText('CATEGORY') as HTMLSelectElement).options.length).toBeGreaterThan(
      1,
    ),
  )
}

function saveButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: 'SAVE' }) as HTMLButtonElement
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('WorkerInventoryCreateForm (#704)', () => {
  it('supports manual entry, keeps SAVE disabled until name + category, and posts the expected body', async () => {
    const onCreated = vi.fn()
    const fetchMock = installFetch()
    render(
      <WorkerInventoryCreateForm
        onCreated={onCreated}
        onOpenExisting={vi.fn()}
        onCancel={vi.fn()}
      />,
    )
    await waitForCategories()

    expect(saveButton().disabled).toBe(true)

    fireEvent.change(screen.getByLabelText('NAME'), { target: { value: '  flour ' } })
    expect(saveButton().disabled).toBe(true)

    fireEvent.change(screen.getByLabelText('BRAND'), { target: { value: 'pams' } })
    fireEvent.change(screen.getByLabelText('CATEGORY'), { target: { value: 'c2' } })
    expect(saveButton().disabled).toBe(false)

    fireEvent.change(screen.getByLabelText('UNIT'), { target: { value: ' g ' } })
    fireEvent.change(screen.getByLabelText('STORAGE TYPE'), { target: { value: 'CHILLED' } })
    fireEvent.change(screen.getByLabelText('ON HAND'), { target: { value: '4' } })
    fireEvent.change(screen.getByLabelText('PAR LEVEL'), { target: { value: '2' } })
    fireEvent.change(screen.getByLabelText('ALLERGY INFO'), { target: { value: ' gluten ' } })
    fireEvent.click(saveButton())

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('i-new'))
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/worker/inventory',
      expect.objectContaining({ method: 'POST' }),
    )
    const postCall = fetchMock.mock.calls.find(
      ([url, init]) => url === '/api/worker/inventory' && init?.method === 'POST',
    )
    expect(JSON.parse(String(postCall?.[1]?.body))).toEqual({
      name: 'PAMS FLOUR',
      categoryId: 'c2',
      unit: 'G',
      storageType: 'CHILLED',
      totalQty: 4,
      defaultParLevel: 2,
      allergyInfo: 'gluten',
      imageUrls: [],
      barcodes: [],
    })
  })

  it('auto-looks up the scanned code, prefills OFF fields, shows read-only hints and saves the remote image', async () => {
    const onCreated = vi.fn()
    const fetchMock = installFetch({
      lookup: (code) => json({ code, status: 'found', draft: DRAFT, source: 'open-food-facts' }),
    })
    render(
      <WorkerInventoryCreateForm
        initialBarcode="036000291452"
        onCreated={onCreated}
        onOpenExisting={vi.fn()}
        onCancel={vi.fn()}
      />,
    )
    await waitForCategories()

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/worker/inventory/open-food-facts?code=0036000291452',
    )
    await waitFor(() =>
      expect(screen.getByText('PREFILLED FROM OPEN FOOD FACTS — CHECK EVERY FIELD')).toBeTruthy(),
    )
    expect(screen.getByText('DATA FROM OPEN FOOD FACTS')).toBeTruthy()
    expect((screen.getByLabelText('BARCODE') as HTMLInputElement).value).toBe('0036000291452')
    expect((screen.getByLabelText('NAME') as HTMLInputElement).value).toBe('NUTELLA')
    expect((screen.getByLabelText('BRAND') as HTMLInputElement).value).toBe('FERRERO')
    expect((screen.getByLabelText('ALLERGY INFO') as HTMLInputElement).value).toBe('MILK, NUTS')
    expect(screen.getByText('QUANTITY: 400 g')).toBeTruthy()
    expect(screen.getByText('INGREDIENTS: Sugar, palm oil')).toBeTruthy()
    expect(screen.getByText('CATEGORIES: Spreads, Sweet spreads')).toBeTruthy()
    const image = screen.getByAltText('PRODUCT IMAGE') as HTMLImageElement
    expect(image.src).toBe('https://images.openfoodfacts.org/front.jpg')
    expect(screen.getByRole('checkbox', { name: 'KEEP IMAGE' })).toBeTruthy()
    expect(screen.getByText('OPEN FOOD FACTS HINTS — NOT SAVED')).toBeTruthy()

    // Every prefilled field stays editable before saving.
    fireEvent.change(screen.getByLabelText('NAME'), { target: { value: 'nutella spread' } })
    fireEvent.change(screen.getByLabelText('CATEGORY'), { target: { value: 'c1' } })
    expect(saveButton().disabled).toBe(false)
    fireEvent.click(saveButton())

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('i-new'))
    const postCall = fetchMock.mock.calls.find(
      ([url, init]) => url === '/api/worker/inventory' && init?.method === 'POST',
    )
    expect(JSON.parse(String(postCall?.[1]?.body))).toEqual({
      name: 'FERRERO NUTELLA SPREAD',
      categoryId: 'c1',
      unit: 'EA',
      storageType: 'AMBIENT',
      totalQty: 0,
      defaultParLevel: 0,
      allergyInfo: 'MILK, NUTS',
      imageUrls: ['https://images.openfoodfacts.org/front.jpg'],
      barcodes: [{ code: '0036000291452', label: null }],
    })
  })

  it('drops the OFF image when KEEP IMAGE is turned off', async () => {
    const onCreated = vi.fn()
    const fetchMock = installFetch({
      lookup: (code) => json({ code, status: 'found', draft: DRAFT, source: 'open-food-facts' }),
    })
    render(
      <WorkerInventoryCreateForm
        initialBarcode="3017620422003"
        onCreated={onCreated}
        onOpenExisting={vi.fn()}
        onCancel={vi.fn()}
      />,
    )
    await waitForCategories()
    await waitFor(() => expect(screen.getByAltText('PRODUCT IMAGE')).toBeTruthy())

    fireEvent.click(screen.getByRole('checkbox', { name: 'KEEP IMAGE' }))
    fireEvent.change(screen.getByLabelText('CATEGORY'), { target: { value: 'c1' } })
    fireEvent.click(saveButton())

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('i-new'))
    const postCall = fetchMock.mock.calls.find(
      ([url, init]) => url === '/api/worker/inventory' && init?.method === 'POST',
    )
    expect(JSON.parse(String(postCall?.[1]?.body)).imageUrls).toEqual([])
  })

  it('falls back to a blank form with the scanned code pre-linked on no_match', async () => {
    const onCreated = vi.fn()
    const fetchMock = installFetch({
      lookup: (code) => json({ code, status: 'no_match', draft: null }),
    })
    render(
      <WorkerInventoryCreateForm
        initialBarcode="9999"
        onCreated={onCreated}
        onOpenExisting={vi.fn()}
        onCancel={vi.fn()}
      />,
    )
    await waitForCategories()
    await waitFor(() => expect(screen.getByText('NO MATCH — ENTER DETAILS')).toBeTruthy())
    expect((screen.getByLabelText('BARCODE') as HTMLInputElement).value).toBe('9999')
    expect((screen.getByLabelText('NAME') as HTMLInputElement).value).toBe('')
    expect(saveButton().disabled).toBe(true)

    fireEvent.change(screen.getByLabelText('NAME'), { target: { value: 'Mystery' } })
    fireEvent.change(screen.getByLabelText('CATEGORY'), { target: { value: 'c1' } })
    fireEvent.click(saveButton())

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('i-new'))
    const postCall = fetchMock.mock.calls.find(
      ([url, init]) => url === '/api/worker/inventory' && init?.method === 'POST',
    )
    expect(JSON.parse(String(postCall?.[1]?.body))).toMatchObject({
      name: 'MYSTERY',
      barcodes: [{ code: '9999', label: null }],
    })
  })

  it('falls back to a blank form with the scanned code pre-linked when the lookup is unavailable', async () => {
    const onCreated = vi.fn()
    const fetchMock = installFetch({
      lookup: (code) => json({ code, status: 'unavailable', draft: null }),
    })
    render(
      <WorkerInventoryCreateForm
        initialBarcode="3017620422003"
        onCreated={onCreated}
        onOpenExisting={vi.fn()}
        onCancel={vi.fn()}
      />,
    )
    await waitForCategories()
    await waitFor(() => expect(screen.getByText('LOOKUP UNAVAILABLE — ENTER DETAILS')).toBeTruthy())
    expect((screen.getByLabelText('BARCODE') as HTMLInputElement).value).toBe('3017620422003')
    expect((screen.getByLabelText('NAME') as HTMLInputElement).value).toBe('')

    fireEvent.change(screen.getByLabelText('NAME'), { target: { value: 'Cola' } })
    fireEvent.change(screen.getByLabelText('CATEGORY'), { target: { value: 'c1' } })
    fireEvent.click(saveButton())
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('i-new'))
    const postCall = fetchMock.mock.calls.find(
      ([url, init]) => url === '/api/worker/inventory' && init?.method === 'POST',
    )
    expect(JSON.parse(String(postCall?.[1]?.body)).barcodes).toEqual([
      { code: '3017620422003', label: null },
    ])
  })

  it('shows ALREADY LINKED TO + OPEN PRODUCT when the lookup finds a live duplicate barcode', async () => {
    const onOpenExisting = vi.fn()
    installFetch({
      lookup: (code) =>
        json(
          { error: 'BARCODE IN USE', code: 'BARCODE_IN_USE', item: { id: 'i9', name: 'COLA' } },
          409,
        ),
    })
    render(
      <WorkerInventoryCreateForm
        onCreated={vi.fn()}
        onOpenExisting={onOpenExisting}
        onCancel={vi.fn()}
      />,
    )
    await waitForCategories()

    fireEvent.change(screen.getByLabelText('NAME'), { target: { value: 'Cola' } })
    fireEvent.change(screen.getByLabelText('CATEGORY'), { target: { value: 'c1' } })
    fireEvent.change(screen.getByLabelText('BARCODE'), { target: { value: '036000291452' } })
    fireEvent.click(screen.getByRole('button', { name: 'LOOK UP' }))

    await waitFor(() => expect(screen.getByText('ALREADY LINKED TO COLA')).toBeTruthy())
    // A duplicate cannot be saved.
    expect(saveButton().disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'OPEN PRODUCT' }))
    expect(onOpenExisting).toHaveBeenCalledWith('i9')
  })

  it('shows ALREADY LINKED TO + OPEN PRODUCT when SAVE hits a barcode conflict', async () => {
    const onCreated = vi.fn()
    const onOpenExisting = vi.fn()
    installFetch({
      create: (body) =>
        json(
          {
            error: 'BARCODE IN USE',
            code: 'BARCODE_IN_USE',
            conflicts: [
              { code: String((body.barcodes as { code: string }[])[0].code), itemId: 'i7', itemName: 'PEPSI' },
            ],
          },
          409,
        ),
    })
    render(
      <WorkerInventoryCreateForm
        onCreated={onCreated}
        onOpenExisting={onOpenExisting}
        onCancel={vi.fn()}
      />,
    )
    await waitForCategories()

    fireEvent.change(screen.getByLabelText('NAME'), { target: { value: 'Pepsi' } })
    fireEvent.change(screen.getByLabelText('CATEGORY'), { target: { value: 'c1' } })
    fireEvent.change(screen.getByLabelText('BARCODE'), { target: { value: '00123' } })
    fireEvent.click(saveButton())

    await waitFor(() => expect(screen.getByText('ALREADY LINKED TO PEPSI')).toBeTruthy())
    expect(onCreated).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'OPEN PRODUCT' }))
    expect(onOpenExisting).toHaveBeenCalledWith('i7')
  })

  it('camera scan runs the lookup and invalid barcodes never hit the lookup route', async () => {
    const fetchMock = installFetch({
      lookup: (code) => json({ code, status: 'found', draft: DRAFT, source: 'open-food-facts' }),
    })
    render(
      <WorkerInventoryCreateForm
        onCreated={vi.fn()}
        onOpenExisting={vi.fn()}
        onCancel={vi.fn()}
      />,
    )
    await waitForCategories()

    // Invalid (too long) barcode → inline error, no network lookup, no save.
    fireEvent.change(screen.getByLabelText('NAME'), { target: { value: 'COLA' } })
    fireEvent.change(screen.getByLabelText('CATEGORY'), { target: { value: 'c1' } })
    fireEvent.change(screen.getByLabelText('BARCODE'), { target: { value: 'X'.repeat(65) } })
    fireEvent.click(screen.getByRole('button', { name: 'LOOK UP' }))
    await waitFor(() =>
      expect(screen.getByText('BARCODE TOO LONG (MAX 64 CHARACTERS)')).toBeTruthy(),
    )
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining('/api/worker/inventory/open-food-facts'),
    )
    fireEvent.click(saveButton())
    await waitFor(() =>
      expect(screen.getByText('BARCODE TOO LONG (MAX 64 CHARACTERS)')).toBeTruthy(),
    )

    // Camera scan emits a normalised GTIN and triggers the lookup.
    fireEvent.click(screen.getByRole('button', { name: 'SCAN WITH CAMERA' }))
    fireEvent.click(screen.getByRole('button', { name: 'MOCK SCANNER' }))
    await waitFor(() =>
      expect(screen.getByText('PREFILLED FROM OPEN FOOD FACTS — CHECK EVERY FIELD')).toBeTruthy(),
    )
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/worker/inventory/open-food-facts?code=3017620422003',
    )
    expect((screen.getByLabelText('BARCODE') as HTMLInputElement).value).toBe('3017620422003')
  })

  it('shows an inline error when categories fail to load', async () => {
    installFetch({ categories: () => json({ error: 'BOOM' }, 500) })
    render(
      <WorkerInventoryCreateForm
        onCreated={vi.fn()}
        onOpenExisting={vi.fn()}
        onCancel={vi.fn()}
      />,
    )
    await waitFor(() => expect(screen.getByText('COULD NOT LOAD CATEGORIES.')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('NAME'), { target: { value: 'FLOUR' } })
    expect(saveButton().disabled).toBe(true)
  })

  it('rejects a non-integer on-hand quantity and surfaces API save errors', async () => {
    installFetch({
      create: () => json({ error: 'SOMETHING WENT WRONG' }, 500),
    })
    render(
      <WorkerInventoryCreateForm
        onCreated={vi.fn()}
        onOpenExisting={vi.fn()}
        onCancel={vi.fn()}
      />,
    )
    await waitForCategories()
    fireEvent.change(screen.getByLabelText('NAME'), { target: { value: 'FLOUR' } })
    fireEvent.change(screen.getByLabelText('CATEGORY'), { target: { value: 'c1' } })
    fireEvent.change(screen.getByLabelText('ON HAND'), { target: { value: '1.5' } })
    fireEvent.click(saveButton())
    await waitFor(() =>
      expect(screen.getByText('ON HAND MUST BE A NON-NEGATIVE WHOLE NUMBER.')).toBeTruthy(),
    )

    fireEvent.change(screen.getByLabelText('ON HAND'), { target: { value: '2' } })
    fireEvent.click(saveButton())
    await waitFor(() => expect(screen.getByText('SOMETHING WENT WRONG')).toBeTruthy())
  })
})
