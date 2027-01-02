import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { InvoiceImportModal } from './InvoiceImportModal'

const SUPPLIERS = [{ id: 's1', name: 'ACME FOODS' }]
const ITEMS = [
  { id: 'i1', name: 'FLOUR' },
  { id: 'i2', name: 'SUGAR' },
]

const PREVIEW = {
  fileUrl: '/api/upload/invoice.pdf',
  template: { id: 't1', name: 'ACME TEMPLATE', version: 2 },
  header: {
    invoiceNumber: 'INV-1',
    invoiceDate: '2026-11-01',
    dueDate: '2026-11-14',
    subtotal: 30,
    gst: 4.5,
    total: 34.5,
  },
  lines: [
    {
      description: 'FLOUR 25KG',
      supplierSku: 'FLOUR25',
      qty: 2,
      unitPrice: 10,
      lineTotal: 20,
      match: { inventoryItemId: 'i1', status: 'MATCHED', reason: 'SKU' },
      poLine: null,
    },
    {
      description: 'MYSTERY THING',
      supplierSku: null,
      qty: 1,
      unitPrice: 10,
      lineTotal: 10,
      match: { status: 'NEW', reason: 'NONE' },
      poLine: null,
    },
  ],
  issues: [],
  purchaseOrderId: null,
}

function json(data: unknown, status = 200) {
  return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(data) })
}

let imports: Record<string, unknown>[] = []
let commits: Record<string, unknown>[] = []
let changeSets: Record<string, unknown>[] = []
let createdProducts: Record<string, unknown>[] = []
let duplicate = false
let previewPayload: unknown = PREVIEW
let importError: { status: number; body: unknown } | null = null
let createProductError: { status: number; body: unknown } | null = null
let offLookupPayload: unknown = {
  status: 'no_match',
  draft: null,
  allergenInfo: '',
  candidates: [],
}

function mockFetch() {
  return vi.fn((url: string, init?: RequestInit) => {
    const href = String(url)
    if (href.startsWith('/api/admin/supplier-templates')) {
      return json([{ id: 't1', name: 'ACME TEMPLATE', version: 2, status: 'ACTIVE' }])
    }
    if (href.startsWith('/api/admin/inventory/categories')) {
      return json([{ id: 'c1', name: 'MISCELLANEOUS', tab: null, isBuiltIn: true }])
    }
    if (href.startsWith('/api/admin/supplier-invoices/open-food-facts')) {
      return json(offLookupPayload)
    }
    if (href.startsWith('/api/admin/supplier-invoices/import/create-product')) {
      const body = JSON.parse(String(init?.body))
      createdProducts.push(body)
      if (createProductError) return json(createProductError.body, createProductError.status)
      return json(
        {
          item: {
            id: 'i-new',
            name: body.name,
            categoryId: body.categoryId,
            category: { id: 'c1', name: 'MISCELLANEOUS', tab: null },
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
    if (href.startsWith('/api/admin/supplier-invoices/import/commit')) {
      commits.push(JSON.parse(String(init?.body)))
      if (duplicate) return json({ error: 'INVOICE NUMBER ALREADY EXISTS' }, 409)
      return json({ invoice: { id: 'inv1' }, summary: {} }, 201)
    }
    if (href.startsWith('/api/admin/automation/change-sets/from-import')) {
      changeSets.push(JSON.parse(String(init?.body)))
      return json({ changeSet: { id: 'cs1', title: 'MANUAL IMPORT — ACME FOODS INV-1' } }, 201)
    }
    if (href.startsWith('/api/admin/supplier-invoices/import')) {
      imports.push(JSON.parse(String(init?.body)))
      if (importError) return json(importError.body, importError.status)
      return json(previewPayload)
    }
    return json(null)
  }) as unknown as typeof fetch
}

async function goToPreview() {
  fireEvent.change(screen.getByLabelText('SUPPLIER'), { target: { value: 's1' } })
  fireEvent.click(screen.getByText('PASTE TEXT'))
  fireEvent.change(screen.getByLabelText('INVOICE TEXT'), {
    target: { value: 'ACME FOODS INVOICE INV-1' },
  })
  fireEvent.click(screen.getByText('EXTRACT & PREVIEW'))
  await screen.findByText('FLOUR 25KG')
}

async function extractPreview(waitText: string) {
  fireEvent.change(screen.getByLabelText('SUPPLIER'), { target: { value: 's1' } })
  fireEvent.click(screen.getByText('PASTE TEXT'))
  fireEvent.change(screen.getByLabelText('INVOICE TEXT'), {
    target: { value: 'ACME FOODS INVOICE' },
  })
  fireEvent.click(screen.getByText('EXTRACT & PREVIEW'))
  await screen.findByText(waitText)
}

describe('InvoiceImportModal', () => {
  beforeEach(() => {
    imports = []
    commits = []
    changeSets = []
    createdProducts = []
    duplicate = false
    previewPayload = PREVIEW
    importError = null
    createProductError = null
    offLookupPayload = {
      status: 'no_match',
      draft: null,
      allergenInfo: '',
      candidates: [],
    }
    globalThis.fetch = mockFetch()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('extracts a preview and commits every line including an unmatched one', async () => {
    const onDone = vi.fn()

    render(
      <InvoiceImportModal
        isOpen
        onClose={() => {}}
        suppliers={SUPPLIERS}
        inventoryItems={ITEMS}
        role="MANAGER"
        venueId="v1"
        onDone={onDone}
      />,
    )

    await goToPreview()

    expect(imports).toHaveLength(1)
    expect(imports[0].supplierId).toBe('s1')
    expect(imports[0].text).toContain('ACME FOODS')

    expect((screen.getByLabelText('ITEM FOR LINE 1') as HTMLSelectElement).value).toBe('i1')
    expect((screen.getByLabelText('ITEM FOR LINE 2') as HTMLSelectElement).value).toBe('')

    fireEvent.click(screen.getByText('COMMIT INVOICE'))

    await waitFor(() => expect(commits).toHaveLength(1))
    const body = commits[0]
    expect(body.supplierId).toBe('s1')
    expect(body.header).toMatchObject({ invoiceNumber: 'INV-1' })
    expect(body.confirmItemCodes).toBe(true)
    expect(body.confirmAliases).toBe(true)

    const lines = body.lines as Record<string, unknown>[]
    expect(lines).toHaveLength(2)
    expect(lines[0]).toMatchObject({ inventoryItemId: 'i1', qty: 2, unitPrice: 10 })
    expect(lines[1]).toMatchObject({ inventoryItemId: null, description: 'MYSTERY THING' })
    await waitFor(() => expect(onDone).toHaveBeenCalled())
  })

  it('shows a duplicate invoice-number error inline on a 409', async () => {
    duplicate = true

    render(
      <InvoiceImportModal
        isOpen
        onClose={() => {}}
        suppliers={SUPPLIERS}
        inventoryItems={ITEMS}
        role="MANAGER"
        venueId="v1"
        onDone={() => {}}
      />,
    )

    await goToPreview()
    fireEvent.click(screen.getByText('COMMIT INVOICE'))

    await screen.findByText('INVOICE NUMBER ALREADY EXISTS')
    expect(commits).toHaveLength(1)
  })

  it('saves the reviewed preview as a change set without committing the invoice', async () => {
    const onDone = vi.fn()

    render(
      <InvoiceImportModal
        isOpen
        onClose={() => {}}
        suppliers={SUPPLIERS}
        inventoryItems={ITEMS}
        role="MANAGER"
        venueId="v1"
        onDone={onDone}
        canSaveAsChangeSet
      />,
    )

    await goToPreview()
    fireEvent.click(screen.getByText('SAVE AS CHANGE SET'))

    await screen.findByText(/SAVED AS CHANGE SET/)
    expect(changeSets).toHaveLength(1)
    expect(commits).toHaveLength(0)
    expect(onDone).not.toHaveBeenCalled()
    expect(changeSets[0]).toMatchObject({
      supplierId: 's1',
      header: { invoiceNumber: 'INV-1' },
    })
    expect((changeSets[0].lines as Record<string, unknown>[])).toHaveLength(2)
  })

  it('hides the change-set action without the create grant', async () => {
    render(
      <InvoiceImportModal
        isOpen
        onClose={() => {}}
        suppliers={SUPPLIERS}
        inventoryItems={ITEMS}
        role="MANAGER"
        venueId="v1"
        onDone={() => {}}
      />,
    )
    await goToPreview()
    expect(screen.queryByText('SAVE AS CHANGE SET')).toBeNull()
  })

  it('shows the PACK / VOLUME conversion and recomputes it when MATCH TO ITEM changes', async () => {
    previewPayload = {
      ...PREVIEW,
      lines: [
        {
          description: 'BEER HEINEKEN 24X330ML',
          supplierSku: '29208',
          qty: 4,
          unit: 'CTN',
          unitPrice: 45.06,
          lineTotal: 180.24,
          match: {},
          poLine: null,
        },
      ],
      issues: [],
    }
    render(
      <InvoiceImportModal
        isOpen
        onClose={() => {}}
        suppliers={SUPPLIERS}
        inventoryItems={[
          { id: 'iL', name: 'BEER LITRE', unit: 'LITRE' },
          { id: 'iE', name: 'BEER EACH', unit: 'EACH' },
        ]}
        role="MANAGER"
        venueId="v1"
        onDone={() => {}}
      />,
    )

    fireEvent.change(screen.getByLabelText('SUPPLIER'), { target: { value: 's1' } })
    fireEvent.click(screen.getByText('PASTE TEXT'))
    fireEvent.change(screen.getByLabelText('INVOICE TEXT'), {
      target: { value: 'BIDFOOD INVOICE' },
    })
    fireEvent.click(screen.getByText('EXTRACT & PREVIEW'))
    await screen.findByText('BEER HEINEKEN 24X330ML')

    expect(screen.getByText('PACK / VOLUME')).toBeDefined()
    expect(screen.getByText('4 CTN × 24X330ML = 96 BOT · 31.68 L')).toBeDefined()
    expect(screen.queryByText('→ 31.68 LITRE')).toBeNull()

    fireEvent.change(screen.getByLabelText('ITEM FOR LINE 1'), { target: { value: 'iL' } })
    await screen.findByText('→ 31.68 LITRE')

    fireEvent.change(screen.getByLabelText('ITEM FOR LINE 1'), { target: { value: 'iE' } })
    await screen.findByText('→ 96 EACH')
    expect(screen.queryByText('→ 31.68 LITRE')).toBeNull()
  })

  it('shows match reasons and category context, filters the picker and marks a manual re-pick', async () => {
    previewPayload = {
      ...PREVIEW,
      lines: [
        {
          description: 'BEER HEINEKEN 24X330ML',
          supplierSku: '29208',
          qty: 1,
          unit: 'CTN',
          unitPrice: 45.06,
          lineTotal: 45.06,
          match: { inventoryItemId: 'i1', status: 'MATCHED', reason: 'SKU' },
          poLine: null,
        },
        {
          description: 'WINE THING',
          supplierSku: null,
          qty: 1,
          unit: null,
          unitPrice: 12,
          lineTotal: 12,
          match: { status: 'AMBIGUOUS', reason: 'FUZZY' },
          poLine: null,
        },
      ],
      issues: [],
    }
    render(
      <InvoiceImportModal
        isOpen
        onClose={() => {}}
        suppliers={SUPPLIERS}
        inventoryItems={[
          {
            id: 'i1',
            name: 'BEER HEINEKEN',
            unit: 'EACH',
            storageType: 'AMBIENT',
            category: { id: 'c1', name: 'BEER', tab: 'BEVERAGE' },
          },
          {
            id: 'i2',
            name: 'WINE THING',
            unit: 'LITRE',
            storageType: 'CHILLED',
            category: { id: 'c2', name: 'WINE', tab: 'BEVERAGE' },
          },
        ]}
        role="MANAGER"
        venueId="v1"
        onDone={() => {}}
      />,
    )

    await extractPreview('BEER HEINEKEN 24X330ML')

    expect(screen.getByText('MATCHED · SKU')).toBeDefined()
    expect(screen.getByText('AMBIGUOUS — PICK AN ITEM')).toBeDefined()
    expect(screen.getByText('SKU 29208')).toBeDefined()
    expect(screen.getByText('PACK 24 × 330 ML')).toBeDefined()

    const line1 = screen.getByLabelText('ITEM FOR LINE 1') as HTMLSelectElement
    const line1Labels = Array.from(line1.options).map((option) => option.textContent)
    expect(line1Labels).toContain('BEER > BEER HEINEKEN · EACH · AMBIENT')

    const line2 = screen.getByLabelText('ITEM FOR LINE 2') as HTMLSelectElement
    const line2Labels = Array.from(line2.options).map((option) => option.textContent)
    expect(line2Labels).toContain('WINE > WINE THING · LITRE · CHILLED')

    fireEvent.change(screen.getByLabelText('SEARCH PRODUCTS FOR LINE 2'), {
      target: { value: 'wine' },
    })
    const filtered = screen.getByLabelText('ITEM FOR LINE 2') as HTMLSelectElement
    const filteredLabels = Array.from(filtered.options).map((option) => option.textContent)
    expect(filteredLabels).toContain('WINE > WINE THING · LITRE · CHILLED')
    expect(filteredLabels).not.toContain('BEER > BEER HEINEKEN · EACH · AMBIENT')

    fireEvent.change(screen.getByLabelText('SEARCH PRODUCTS FOR LINE 2'), {
      target: { value: '' },
    })
    fireEvent.change(screen.getByLabelText('ITEM FOR LINE 2'), { target: { value: 'i2' } })
    await screen.findByText('MANUAL MATCH')
    expect(screen.getByText('MATCHED · SKU')).toBeDefined()
    expect(screen.queryByText('AMBIGUOUS — PICK AN ITEM')).toBeNull()
  })

  it('creates a product from an unmatched line, links it immediately and commits the new item', async () => {
    const onItemCreated = vi.fn()
    previewPayload = {
      ...PREVIEW,
      header: { invoiceNumber: 'INV-2' },
      lines: [
        {
          description: 'MYSTERY THING',
          supplierSku: '29208',
          qty: 1,
          unit: null,
          unitPrice: 10,
          lineTotal: 10,
          match: { status: 'NEW', reason: 'NONE' },
          poLine: null,
        },
      ],
      issues: [],
    }
    render(
      <InvoiceImportModal
        isOpen
        onClose={() => {}}
        suppliers={SUPPLIERS}
        inventoryItems={[{ id: 'i1', name: 'FLOUR' }]}
        role="MANAGER"
        venueId="v1"
        onDone={() => {}}
        onItemCreated={onItemCreated}
      />,
    )

    await extractPreview('MYSTERY THING')
    expect(screen.getByLabelText('ITEM FOR LINE 1')).toHaveProperty('value', '')

    fireEvent.click(screen.getByRole('button', { name: 'CREATE PRODUCT FOR LINE 1' }))
    await screen.findByText('CREATE PRODUCT FROM INVOICE LINE')
    await waitFor(() =>
      expect((screen.getByLabelText('CATEGORY') as HTMLSelectElement).options.length).toBeGreaterThan(
        1,
      ),
    )
    fireEvent.change(screen.getByLabelText('CATEGORY'), { target: { value: 'c1' } })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE PRODUCT' }))

    await waitFor(() => expect(createdProducts).toHaveLength(1))
    expect(createdProducts[0]).toMatchObject({
      venueId: 'v1',
      supplierId: 's1',
      name: 'MYSTERY THING',
      categoryId: 'c1',
      costPrice: 10,
      supplierSku: '29208',
      description: 'MYSTERY THING',
    })

    await waitFor(() =>
      expect(screen.queryByText('CREATE PRODUCT FROM INVOICE LINE')).toBeNull(),
    )
    expect((screen.getByLabelText('ITEM FOR LINE 1') as HTMLSelectElement).value).toBe('i-new')
    expect(screen.getByText('MANUAL MATCH')).toBeDefined()
    expect(
      screen.getAllByText('MISCELLANEOUS > MYSTERY THING · EA · AMBIENT').length,
    ).toBeGreaterThanOrEqual(1)
    expect(onItemCreated).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'i-new', name: 'MYSTERY THING' }),
    )

    fireEvent.click(screen.getByText('COMMIT INVOICE'))
    await waitFor(() => expect(commits).toHaveLength(1))
    expect((commits[0].lines as Record<string, unknown>[])[0]).toMatchObject({
      inventoryItemId: 'i-new',
      description: 'MYSTERY THING',
      supplierSku: '29208',
    })
  })

  it('shows the server error detail when the PDF cannot be read', async () => {
    importError = {
      status: 422,
      body: {
        error: 'COULD NOT READ THE PDF',
        detail: 'PDF TEXT EXTRACTION FAILED: missing worker',
      },
    }
    render(
      <InvoiceImportModal
        isOpen
        onClose={() => {}}
        suppliers={SUPPLIERS}
        inventoryItems={ITEMS}
        role="MANAGER"
        venueId="v1"
        onDone={() => {}}
      />,
    )

    fireEvent.change(screen.getByLabelText('SUPPLIER'), { target: { value: 's1' } })
    fireEvent.click(screen.getByText('PASTE TEXT'))
    fireEvent.change(screen.getByLabelText('INVOICE TEXT'), { target: { value: 'INVOICE' } })
    fireEvent.click(screen.getByText('EXTRACT & PREVIEW'))

    await screen.findByText(
      'COULD NOT READ THE PDF — PDF TEXT EXTRACTION FAILED: missing worker',
    )
  })
})
