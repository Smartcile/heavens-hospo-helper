import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import {
  ReceivedInvoiceTable,
  type ReceivedInvoiceDetail,
  type ReceivedInvoiceUom,
} from './ReceivedInvoiceTable'

const UOMS: ReceivedInvoiceUom[] = [
  { id: 'u-litre', name: 'LITRE', baseUnit: 'mL', conversionRatio: 1000, kind: 'VOLUME' },
  { id: 'u-each', name: 'EACH', baseUnit: 'ea', conversionRatio: 1, kind: 'COUNT' },
]

function makeDetail(overrides: Partial<ReceivedInvoiceDetail> = {}): ReceivedInvoiceDetail {
  return {
    id: 'inv1',
    number: 'INV-1',
    invoiceDate: '2026-11-01T00:00:00.000Z',
    dueDate: '2026-11-14T00:00:00.000Z',
    currency: 'NZD',
    status: 'MATCHED',
    subtotal: 25,
    gst: 3.75,
    total: 28.75,
    pricesIncludeTax: false,
    receivedDate: '2026-11-04T00:00:00.000Z',
    fileUrl: null,
    purchaseOrderId: 'po1',
    supplier: { id: 's1', name: 'ACME FOODS' },
    purchaseOrder: {
      id: 'po1',
      number: 'PO-1',
      status: 'SENT',
      orderedAt: '2026-10-30T00:00:00.000Z',
      deliveries: [{ id: 'pd1', deliveredAt: '2026-11-04T00:00:00.000Z' }],
    },
    deliveries: [],
    lines: [
      {
        id: 'l1',
        description: 'BEER HEINEKEN 24X330ML',
        supplierSku: 'SKU1',
        qty: 2,
        unitPrice: 10,
        lineTotal: 20,
        matchStatus: 'MATCHED',
        inventoryItemId: 'i1',
        purchaseOrderLineId: 'pl1',
        deliveryItemId: 'di1',
        uomId: 'u-litre',
        uom: UOMS[0],
        inventoryItem: {
          id: 'i1',
          name: 'BEER',
          unit: 'EACH',
          countingUnit: null,
          orderingUnit: null,
          densityGramsPerMl: null,
          weightPerUnitGrams: null,
        },
        purchaseOrderLine: {
          id: 'pl1',
          qty: 5,
          receivedQty: 4,
          unitPrice: 10,
          description: 'BEER HEINEKEN 24X330ML',
          uomId: null,
        },
      },
      {
        id: 'l2',
        description: 'APPLES',
        supplierSku: null,
        qty: 1,
        unitPrice: 5,
        lineTotal: 5,
        matchStatus: 'UNMATCHED',
        inventoryItemId: null,
        purchaseOrderLineId: null,
        deliveryItemId: null,
        uomId: null,
        uom: null,
        inventoryItem: null,
        purchaseOrderLine: null,
      },
    ],
    canEdit: true,
    ...overrides,
  }
}

let puts: Record<string, unknown>[] = []
let putError: { status: number; body: unknown } | null = null

function json(data: unknown, status = 200) {
  return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(data) })
}

function mockFetch() {
  return vi.fn((url: string, init?: RequestInit) => {
    const href = String(url)
    if (href.startsWith('/api/admin/supplier-invoices/inv1')) {
      const body = JSON.parse(String(init?.body ?? '{}'))
      puts.push(body)
      if (putError) return json(putError.body, putError.status)
      return json({ id: 'inv1' })
    }
    return json(null)
  }) as unknown as typeof fetch
}

function renderTable(overrides: Partial<ReceivedInvoiceDetail> = {}, onUpdated = vi.fn()) {
  render(
    <ReceivedInvoiceTable
      detail={makeDetail(overrides)}
      items={[]}
      uoms={UOMS}
      venueId="v1"
      onUpdated={onUpdated}
    />,
  )
  return { onUpdated }
}

describe('ReceivedInvoiceTable', () => {
  beforeEach(() => {
    puts = []
    putError = null
    globalThis.fetch = mockFetch()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('renders the header block, table columns, ordered vs received and the conversion label', () => {
    renderTable({ receivedDate: undefined })

    expect(screen.getByText('ACME FOODS')).toBeInTheDocument()
    expect(screen.getByText('PO-1 · 2026-10-30')).toBeInTheDocument()
    expect(screen.getByText('INV-1')).toBeInTheDocument()
    expect(screen.getByText('2026-11-01')).toBeInTheDocument()
    expect(screen.getByText('2026-11-14')).toBeInTheDocument()
    // Derived from the PO deliveries when the API omitted receivedDate
    // (shown in the header and in the receipts line).
    expect(screen.getAllByText('2026-11-04').length).toBeGreaterThanOrEqual(2)
    expect(screen.getAllByText('$28.75').length).toBeGreaterThanOrEqual(2)

    for (const column of [
      'CODE',
      'DESCRIPTION',
      'BRAND',
      'UNIT',
      'QTY ORDERED',
      'QTY RECEIVED',
      'UNIT COST',
      'TAX',
      'TOTAL COST',
    ]) {
      expect(screen.getByText(column)).toBeInTheDocument()
    }

    expect(screen.getByText('SKU1')).toBeInTheDocument()
    expect(screen.getByText('BEER HEINEKEN 24X330ML')).toBeInTheDocument()
    expect(screen.getByText('APPLES')).toBeInTheDocument()
    expect(screen.getByText('QTY VARIANCE')).toBeInTheDocument()
    expect(screen.getByText('$3.00')).toBeInTheDocument()
    expect(screen.getByText('$23.00')).toBeInTheDocument()
    expect(screen.getByText('$0.75')).toBeInTheDocument()
    expect(screen.getByText('$5.75')).toBeInTheDocument()
    expect(screen.getByText(/PACK \/ VOLUME:/).textContent).toContain('15.84 LITRE')
  })

  it('toggles ITEM COSTS INCLUDE TAX, recomputes the totals and PUTs every live line', async () => {
    const { onUpdated } = renderTable()
    const toggle = screen.getByLabelText('ITEM COSTS INCLUDE TAX') as HTMLInputElement
    expect(toggle.checked).toBe(false)

    fireEvent.click(toggle)

    await waitFor(() => expect(puts).toHaveLength(1))
    expect(screen.getByText('$21.74')).toBeInTheDocument()
    expect(screen.getByText('$3.26')).toBeInTheDocument()
    expect(screen.getByText('$2.61')).toBeInTheDocument()
    expect(screen.getByText('$0.65')).toBeInTheDocument()
    expect(screen.getAllByText('$25.00').length).toBeGreaterThanOrEqual(2)
    expect(onUpdated).toHaveBeenCalled()

    expect(puts[0]).toEqual({
      venueId: 'v1',
      pricesIncludeTax: true,
      lines: [
        {
          id: 'l1',
          inventoryItemId: 'i1',
          supplierSku: 'SKU1',
          description: 'BEER HEINEKEN 24X330ML',
          qty: 2,
          unitPrice: 10,
          matchStatus: 'MATCHED',
          purchaseOrderLineId: 'pl1',
          deliveryItemId: 'di1',
          uomId: 'u-litre',
        },
        {
          id: 'l2',
          inventoryItemId: null,
          supplierSku: null,
          description: 'APPLES',
          qty: 1,
          unitPrice: 5,
          matchStatus: 'UNMATCHED',
          purchaseOrderLineId: null,
          deliveryItemId: null,
          uomId: null,
        },
      ],
    })
  })

  it('edits the local unit, recalculates the conversion target and PUTs all lines', async () => {
    const { onUpdated } = renderTable()
    const select = screen.getByLabelText('LINE 1 LOCAL UNIT') as HTMLSelectElement
    expect(select.value).toBe('u-litre')
    expect(Array.from(select.options).map((option) => option.label)).toEqual([
      'ITEM DEFAULT',
      'LITRE',
      'EACH',
    ])

    fireEvent.change(select, { target: { value: 'u-each' } })

    await waitFor(() => expect(puts).toHaveLength(1))
    expect((screen.getByLabelText('LINE 1 LOCAL UNIT') as HTMLSelectElement).value).toBe('u-each')
    expect(screen.getByText(/PACK \/ VOLUME:/).textContent).toContain('48 EACH')
    expect(onUpdated).toHaveBeenCalled()

    const body = puts[0]
    expect(body.venueId).toBe('v1')
    expect(body.pricesIncludeTax).toBe(false)
    const lines = body.lines as Record<string, unknown>[]
    expect(lines).toHaveLength(2)
    expect(lines[0]).toMatchObject({
      id: 'l1',
      uomId: 'u-each',
      supplierSku: 'SKU1',
      purchaseOrderLineId: 'pl1',
      deliveryItemId: 'di1',
    })
    expect(lines[1]).toMatchObject({ id: 'l2', uomId: null })
  })

  it('hides editable controls from view-only users', () => {
    renderTable({ canEdit: false })

    expect(screen.queryByLabelText('ITEM COSTS INCLUDE TAX')).toBeNull()
    expect(screen.queryByLabelText('LINE 1 LOCAL UNIT')).toBeNull()
    expect(screen.getByText('LITRE')).toBeInTheDocument()
  })

  it('falls back to read-only unit labels when the UoM list is unavailable', () => {
    render(
      <ReceivedInvoiceTable
        detail={makeDetail()}
        items={[]}
        uoms={[]}
        uomsLoaded={false}
        venueId="v1"
      />,
    )

    expect(screen.queryByLabelText('LINE 1 LOCAL UNIT')).toBeNull()
    expect(screen.getByText('LITRE')).toBeInTheDocument()
    // The tax toggle does not depend on the UoM list.
    expect(screen.getByLabelText('ITEM COSTS INCLUDE TAX')).toBeInTheDocument()
  })

  it('disables editable controls for a locked invoice', () => {
    renderTable({ status: 'PAID' })

    expect((screen.getByLabelText('ITEM COSTS INCLUDE TAX') as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByLabelText('LINE 1 LOCAL UNIT') as HTMLSelectElement).disabled).toBe(true)
    expect(screen.queryByText('APPROVED — USE EDIT TO CONFIRM CHANGES')).toBeNull()
  })

  it('disables editable controls on an APPROVED invoice and explains how to confirm changes', () => {
    renderTable({ status: 'APPROVED' })
    const toggle = screen.getByLabelText('ITEM COSTS INCLUDE TAX') as HTMLInputElement
    const select = screen.getByLabelText('LINE 1 LOCAL UNIT') as HTMLSelectElement

    expect(toggle.disabled).toBe(true)
    expect(select.disabled).toBe(true)
    expect(screen.getByText('APPROVED — USE EDIT TO CONFIRM CHANGES')).toBeInTheDocument()

    fireEvent.click(toggle)
    fireEvent.change(select, { target: { value: 'u-each' } })
    expect(toggle.checked).toBe(false)
    expect(select.value).toBe('u-litre')
    expect(puts).toHaveLength(0)
  })

  it('reverts the toggle and shows the API error when the PUT fails', async () => {
    putError = { status: 500, body: { error: 'COULD NOT SAVE THE INVOICE' } }
    renderTable()
    const toggle = screen.getByLabelText('ITEM COSTS INCLUDE TAX') as HTMLInputElement

    fireEvent.click(toggle)

    await screen.findByText('COULD NOT SAVE THE INVOICE')
    expect(toggle.checked).toBe(false)
    expect(screen.getByText('$3.75')).toBeInTheDocument()
    expect(screen.getAllByText('$28.75').length).toBeGreaterThanOrEqual(2)
  })
})
