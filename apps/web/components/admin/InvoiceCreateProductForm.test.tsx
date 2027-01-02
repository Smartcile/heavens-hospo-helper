import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { InvoiceCreateProductForm } from './InvoiceCreateProductForm'

const CATEGORIES = [
  { id: 'c1', name: 'BEER', tab: 'BEVERAGE', isBuiltIn: true },
  { id: 'c2', name: 'DRY GOODS', tab: 'FOOD', isBuiltIn: true },
]

function json(data: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  } as Response
}

interface Handlers {
  categories?: () => Response | Promise<Response>
  lookup?: (url: URL) => Response | Promise<Response>
  create?: (body: Record<string, unknown>) => Response | Promise<Response>
}

function installFetch(handlers: Handlers = {}) {
  return vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : String(input)
    const method = init?.method ?? 'GET'
    const parsed = new URL(url, 'http://localhost')
    if (url.startsWith('/api/admin/inventory/categories')) {
      return handlers.categories ? handlers.categories() : json(CATEGORIES)
    }
    if (url.startsWith('/api/admin/supplier-invoices/open-food-facts')) {
      if (handlers.lookup) return handlers.lookup(parsed)
      return json({ status: 'no_match', draft: null, candidates: [], allergenInfo: '' })
    }
    if (url === '/api/admin/supplier-invoices/import/create-product' && method === 'POST') {
      const body = JSON.parse(String(init?.body ?? '{}'))
      if (handlers.create) return handlers.create(body)
      return json(
        {
          item: {
            id: 'i-new',
            name: body.name,
            categoryId: body.categoryId,
            category: { id: 'c1', name: 'BEER', tab: 'BEVERAGE' },
            unit: body.unit,
            storageType: body.storageType,
            costPrice: body.costPrice,
            allergyInfo: body.allergyInfo,
            supplierId: 's1',
            densityGramsPerMl: null,
            weightPerUnitGrams: null,
            barcodes: [],
          },
          supplierCodeSaved: true,
          aliasSaved: true,
        },
        201,
      )
    }
    return json({ error: 'NOT MOCKED' }, 404)
  })
}

const LINE = {
  description: 'BEER HEINEKEN BOT HEINEKEN 24X330ML',
  supplierSku: '29208',
  unit: 'CTN',
  unitPrice: 45.06,
  qty: 4,
}

async function waitForCategories() {
  await waitFor(() =>
    expect((screen.getByLabelText('CATEGORY') as HTMLSelectElement).options.length).toBeGreaterThan(
      1,
    ),
  )
}

function saveButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: 'SAVE PRODUCT' }) as HTMLButtonElement
}

function createProductCalls(fetchMock: ReturnType<typeof installFetch>) {
  return fetchMock.mock.calls.filter(
    ([url, init]) =>
      url === '/api/admin/supplier-invoices/import/create-product' && init?.method === 'POST',
  )
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('InvoiceCreateProductForm (#717)', () => {
  it('prefills from the line, auto-selects the suggested category and saves an editable product', async () => {
    const onCreated = vi.fn()
    const fetchMock = installFetch()
    render(
      <InvoiceCreateProductForm
        venueId="v1"
        supplierId="s1"
        supplierName="BIDFOOD"
        line={LINE}
        onCancel={vi.fn()}
        onCreated={onCreated}
      />,
    )
    await waitForCategories()

    expect((screen.getByLabelText('NAME') as HTMLInputElement).value).toBe(
      'BEER HEINEKEN BOT HEINEKEN 24X330ML',
    )
    expect((screen.getByLabelText('UNIT') as HTMLInputElement).value).toBe('EA')
    expect((screen.getByLabelText('STORAGE TYPE') as HTMLSelectElement).value).toBe('AMBIENT')
    expect((screen.getByLabelText('COST PRICE (EX-GST)') as HTMLInputElement).value).toBe('45.06')
    expect((screen.getByLabelText('BARCODE') as HTMLInputElement).value).toBe('')
    await waitFor(() =>
      expect((screen.getByLabelText('CATEGORY') as HTMLSelectElement).value).toBe('c1'),
    )

    // Non-GTIN SKU: the allergen lookup is not called automatically.
    expect(
      fetchMock.mock.calls.some(([url]) =>
        String(url).startsWith('/api/admin/supplier-invoices/open-food-facts'),
      ),
    ).toBe(false)

    fireEvent.change(screen.getByLabelText('NAME'), { target: { value: 'BEER CANS' } })
    fireEvent.change(screen.getByLabelText('BRAND'), { target: { value: 'heineken' } })
    fireEvent.change(screen.getByLabelText('CATEGORY'), { target: { value: 'c2' } })
    fireEvent.change(screen.getByLabelText('UNIT'), { target: { value: ' each ' } })
    fireEvent.change(screen.getByLabelText('COST PRICE (EX-GST)'), { target: { value: '46.5' } })
    fireEvent.change(screen.getByLabelText('ALLERGY INFO'), { target: { value: ' gluten ' } })
    fireEvent.click(saveButton())

    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1))
    const calls = createProductCalls(fetchMock)
    expect(calls).toHaveLength(1)
    expect(JSON.parse(String(calls[0][1]?.body))).toEqual({
      venueId: 'v1',
      supplierId: 's1',
      name: 'HEINEKEN BEER CANS',
      categoryId: 'c2',
      unit: 'EACH',
      storageType: 'AMBIENT',
      costPrice: 46.5,
      allergyInfo: 'gluten',
      barcodes: [],
      supplierSku: '29208',
      description: 'BEER HEINEKEN BOT HEINEKEN 24X330ML',
    })
    expect(onCreated.mock.calls[0][0]).toMatchObject({
      item: { id: 'i-new', name: 'HEINEKEN BEER CANS' },
      supplierCodeSaved: true,
      aliasSaved: true,
    })
  })

  it('auto-looks up a GTIN SKU, prefills editable allergyInfo and labels the lookup data', async () => {
    const onCreated = vi.fn()
    const fetchMock = installFetch({
      lookup: (url) =>
        json({
          code: url.searchParams.get('code'),
          status: 'found',
          draft: { name: 'Cola', brand: 'Coca-Cola', quantity: '330 ml' },
          allergenInfo: 'MILK, SOY, CELERY',
          source: 'open-food-facts',
        }),
    })
    render(
      <InvoiceCreateProductForm
        venueId="v1"
        supplierId="s1"
        line={{
          description: 'COLA 330ML',
          supplierSku: '036000291452',
          unitPrice: 2.5,
        }}
        onCancel={vi.fn()}
        onCreated={onCreated}
      />,
    )
    await waitForCategories()

    // 12-digit UPC-A is normalised to GTIN-13 in the barcode field.
    expect((screen.getByLabelText('BARCODE') as HTMLInputElement).value).toBe('0036000291452')

    await screen.findByText('FOUND ON OPEN FOOD FACTS — CHECK BEFORE SAVING')
    expect((screen.getByLabelText('ALLERGY INFO') as HTMLInputElement).value).toBe(
      'MILK, SOY, CELERY',
    )
    expect(
      screen.getByText('ALLERGY INFO PREFILLED FROM OPEN FOOD FACTS — CHECK AND EDIT BEFORE SAVING'),
    ).toBeDefined()
    expect(screen.getByText(/DATA FROM OPEN FOOD FACTS: Cola · Coca-Cola · 330 ml/)).toBeDefined()

    const lookupCall = fetchMock.mock.calls.find(([url]) =>
      String(url).startsWith('/api/admin/supplier-invoices/open-food-facts'),
    )
    expect(lookupCall).toBeDefined()
    const lookupUrl = new URL(String(lookupCall?.[0]), 'http://localhost')
    expect(lookupUrl.searchParams.get('venueId')).toBe('v1')
    expect(lookupUrl.searchParams.get('code')).toBe('0036000291452')

    // Lookup never saves.
    expect(createProductCalls(fetchMock)).toHaveLength(0)

    await waitFor(() =>
      expect((screen.getByLabelText('CATEGORY') as HTMLSelectElement).options.length).toBeGreaterThan(
        1,
      ),
    )
    fireEvent.change(screen.getByLabelText('CATEGORY'), { target: { value: 'c2' } })
    fireEvent.change(screen.getByLabelText('ALLERGY INFO'), {
      target: { value: 'MILK, SOY, CELERY, MUSTARD' },
    })
    fireEvent.click(saveButton())
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1))

    const body = JSON.parse(String(createProductCalls(fetchMock)[0][1]?.body))
    expect(body).toMatchObject({
      allergyInfo: 'MILK, SOY, CELERY, MUSTARD',
      barcodes: [{ code: '0036000291452', label: null }],
      name: 'COLA 330ML',
    })
  })

  it('name search returns candidates and only prefills allergens after the user picks one', async () => {
    const fetchMock = installFetch({
      lookup: (url) => {
        if (url.searchParams.get('code')) {
          return json({ code: url.searchParams.get('code'), status: 'no_match', draft: null, allergenInfo: '' })
        }
        return json({
          query: 'BEER HEINEKEN BOT HEINEKEN',
          status: 'found',
          candidates: [
            {
              code: '3017620422003',
              name: 'Nutella',
              brand: 'Ferrero',
              quantity: '400 g',
              allergens: ['MILK', 'HAZELNUTS'],
              allergenInfo: 'MILK, HAZELNUT',
            },
            {
              code: '8000500310427',
              name: 'Other Bar',
              brand: null,
              quantity: null,
              allergenInfo: 'SOY',
            },
          ],
          source: 'open-food-facts',
        })
      },
    })
    render(
      <InvoiceCreateProductForm
        venueId="v1"
        supplierId="s1"
        line={LINE}
        onCancel={vi.fn()}
        onCreated={vi.fn()}
      />,
    )
    await waitForCategories()

    fireEvent.change(screen.getByLabelText('BRAND'), { target: { value: 'Ferrero' } })
    fireEvent.click(screen.getByRole('button', { name: 'LOOK UP ALLERGENS' }))

    await screen.findByText('PICK A MATCHING PRODUCT TO PREFILL ALLERGENS')
    // Not auto-applied — the user must pick a candidate.
    expect((screen.getByLabelText('ALLERGY INFO') as HTMLInputElement).value).toBe('')

    const searchCall = fetchMock.mock.calls.find(([url]) => {
      const parsed = new URL(String(url), 'http://localhost')
      return parsed.pathname === '/api/admin/supplier-invoices/open-food-facts' && parsed.searchParams.get('q')
    })
    const searchUrl = new URL(String(searchCall?.[0]), 'http://localhost')
    expect(searchUrl.searchParams.get('q')).toBe(LINE.description)
    expect(searchUrl.searchParams.get('brand')).toBe('Ferrero')
    expect(searchUrl.searchParams.get('code')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /Nutella · Ferrero · 400 g/ }))
    await screen.findByText('FOUND ON OPEN FOOD FACTS — CHECK BEFORE SAVING')
    expect((screen.getByLabelText('ALLERGY INFO') as HTMLInputElement).value).toBe(
      'MILK, HAZELNUT',
    )
    expect(
      screen.getByText('ALLERGY INFO PREFILLED FROM OPEN FOOD FACTS — CHECK AND EDIT BEFORE SAVING'),
    ).toBeDefined()
    expect(screen.queryByText('PICK A MATCHING PRODUCT TO PREFILL ALLERGENS')).toBeNull()
  })

  it('falls back to manual entry on no_match and unavailable lookups', async () => {
    let call = 0
    const fetchMock = installFetch({
      lookup: () => {
        call += 1
        if (call === 1) {
          return json({ query: 'BEER', status: 'no_match', candidates: [] })
        }
        return json({ error: 'boom' }, 503)
      },
    })
    render(
      <InvoiceCreateProductForm
        venueId="v1"
        supplierId="s1"
        line={LINE}
        onCancel={vi.fn()}
        onCreated={vi.fn()}
      />,
    )
    await waitForCategories()

    fireEvent.click(screen.getByRole('button', { name: 'LOOK UP ALLERGENS' }))
    await screen.findByText('NO MATCH — ENTER ALLERGENS')
    expect((screen.getByLabelText('ALLERGY INFO') as HTMLInputElement).value).toBe('')

    fireEvent.click(screen.getByRole('button', { name: 'LOOK UP ALLERGENS' }))
    await screen.findByText('LOOKUP UNAVAILABLE — ENTER ALLERGENS')
    expect(fetchMock).toHaveBeenCalled()
    // Manual entry still works.
    fireEvent.change(screen.getByLabelText('ALLERGY INFO'), { target: { value: 'GLUTEN' } })
    expect((screen.getByLabelText('ALLERGY INFO') as HTMLInputElement).value).toBe('GLUTEN')
  })

  it('shows inline validation, 409 barcode-conflict and 403 errors', async () => {
    let mode: '409' | '403' = '409'
    const fetchMock = installFetch({
      create: () => {
        if (mode === '409') {
          return json(
            {
              error: 'BARCODE IN USE',
              code: 'BARCODE_IN_USE',
              conflicts: [{ code: '3017620422003', itemId: 'i9', itemName: 'Nutella' }],
            },
            409,
          )
        }
        return json({ error: 'Forbidden' }, 403)
      },
    })
    render(
      <InvoiceCreateProductForm
        venueId="v1"
        supplierId="s1"
        line={LINE}
        onCancel={vi.fn()}
        onCreated={vi.fn()}
      />,
    )
    await waitForCategories()
    await waitFor(() =>
      expect((screen.getByLabelText('CATEGORY') as HTMLSelectElement).value).toBe('c1'),
    )

    fireEvent.change(screen.getByLabelText('BARCODE'), { target: { value: 'bad barcode \u00e9' } })
    fireEvent.click(saveButton())
    await screen.findByText('BARCODE MUST BE PRINTABLE ASCII')
    expect(createProductCalls(fetchMock)).toHaveLength(0)

    fireEvent.change(screen.getByLabelText('BARCODE'), { target: { value: '3017620422003' } })
    fireEvent.click(saveButton())
    await screen.findByText('BARCODE IN USE — ALREADY LINKED TO NUTELLA')

    mode = '403'
    fireEvent.click(saveButton())
    await screen.findByText('FORBIDDEN')
  })
})
