import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { SupplierInvoicesClient } from './SupplierInvoicesClient'

const ROW = {
  id: 'inv1',
  number: 'INV-1',
  invoiceDate: '2026-11-01T00:00:00.000Z',
  status: 'MATCHED',
  total: 28.75,
  supplier: { id: 's1', name: 'ACME FOODS' },
  lineCount: 1,
}

const DETAIL = {
  ...ROW,
  subtotal: 25,
  gst: 3.75,
  currency: 'NZD',
  notes: null,
  fileUrl: null,
  purchaseOrderId: null,
  purchaseOrder: null,
  deliveries: [{ id: 'd1', deliveredAt: '2026-11-02T00:00:00.000Z', items: [] }],
  lines: [
    {
      id: 'l1',
      description: 'APPLES',
      supplierSku: 'SKU1',
      qty: 2,
      unitPrice: 10,
      lineTotal: 20,
      matchStatus: 'MATCHED',
      inventoryItemId: 'i1',
      purchaseOrderLineId: null,
      deliveryItemId: null,
      uomId: null,
    },
    {
      id: 'l2',
      description: 'FLOUR',
      supplierSku: null,
      qty: 1,
      unitPrice: 5,
      lineTotal: 5,
      matchStatus: 'MATCHED',
      inventoryItemId: 'i1',
      purchaseOrderLineId: null,
      deliveryItemId: null,
      uomId: null,
    },
  ],
  canEdit: false,
  canDelete: false,
}

let detailPayload: Record<string, unknown>
let listGets = 0
let detailGets = 0
let puts: Record<string, unknown>[] = []
let deletes: string[] = []
let deleteError: { status: number; body: unknown } | null = null

function json(data: unknown, status = 200) {
  return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(data) })
}

function mockFetch() {
  return vi.fn((url: string, init?: RequestInit) => {
    const href = String(url)
    if (href.startsWith('/api/admin/supplier-invoices/inv1')) {
      const method = init?.method ?? 'GET'
      if (method === 'PUT') {
        puts.push(JSON.parse(String(init?.body)))
        return json({ id: 'inv1' })
      }
      if (method === 'DELETE') {
        deletes.push(href)
        if (deleteError) return json(deleteError.body, deleteError.status)
        return json({ success: true })
      }
      detailGets += 1
      return json(detailPayload)
    }
    if (href.startsWith('/api/admin/supplier-invoices?')) {
      listGets += 1
      return json([ROW])
    }
    if (href.startsWith('/api/admin/suppliers')) {
      return json([{ id: 's1', name: 'ACME FOODS' }])
    }
    if (href.startsWith('/api/admin/inventory')) {
      return json([{ id: 'i1', name: 'APPLES', unit: 'KG' }])
    }
    if (href.startsWith('/api/admin/uoms')) {
      return json([
        {
          id: 'u-litre',
          name: 'LITRE',
          baseUnit: 'mL',
          conversionRatio: 1000,
          kind: 'VOLUME',
        },
      ])
    }
    if (href.startsWith('/api/admin/price-movements')) {
      return json({ movements: [], count: 0 })
    }
    if (href.startsWith('/api/admin/purchase-orders')) {
      return json([])
    }
    return json(null)
  }) as unknown as typeof fetch
}

async function openInvoice() {
  fireEvent.click(await screen.findByText('INV-1'))
  await waitFor(() => expect(detailGets).toBeGreaterThanOrEqual(1))
  await waitFor(() => expect(screen.queryByText('SELECT AN INVOICE TO REVIEW THE MATCH.')).toBeNull())
}

describe('SupplierInvoicesClient invoice actions', () => {
  beforeEach(() => {
    detailPayload = { ...DETAIL }
    listGets = 0
    detailGets = 0
    puts = []
    deletes = []
    deleteError = null
    globalThis.fetch = mockFetch()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('hides EDIT and DELETE from view-only users', async () => {
    render(<SupplierInvoicesClient role="MANAGER" sessionVenueId="v1" />)
    await openInvoice()

    expect(screen.queryByText('EDIT')).toBeNull()
    expect(screen.queryByText('DELETE')).toBeNull()
  })

  it('shows EDIT and DELETE when the capability flags allow and opens the edit modal', async () => {
    detailPayload = { ...DETAIL, canEdit: true, canDelete: true }
    render(<SupplierInvoicesClient role="MANAGER" sessionVenueId="v1" />)
    await openInvoice()

    expect(screen.getByText('EDIT')).toBeEnabled()
    expect(screen.getByText('DELETE')).toBeEnabled()

    fireEvent.click(screen.getByText('EDIT'))
    await screen.findByText('EDIT INVOICE INV-1')
    expect((screen.getByLabelText('INVOICE NUMBER') as HTMLInputElement).value).toBe('INV-1')
  })

  it('shows the locked note and a disabled EDIT for a PAID invoice', async () => {
    detailPayload = { ...DETAIL, status: 'PAID', canEdit: true, canDelete: true }
    render(<SupplierInvoicesClient role="MANAGER" sessionVenueId="v1" />)
    await openInvoice()

    expect(screen.getByText('EDIT')).toBeDisabled()
    expect(screen.queryByText('DELETE')).toBeNull()
    expect(screen.getByText('LOCKED: PAID — NO EDITS')).toBeInTheDocument()
  })

  it('confirms DELETE with number/supplier/total, calls the API with venueId and refreshes', async () => {
    detailPayload = { ...DETAIL, canEdit: true, canDelete: true }
    render(<SupplierInvoicesClient role="MANAGER" sessionVenueId="v1" />)
    await openInvoice()
    const listBefore = listGets

    fireEvent.click(screen.getByText('DELETE'))
    await screen.findByRole('heading', { name: 'DELETE INVOICE' })
    expect(screen.getByText('DELETE INV-1 — ACME FOODS · $28.75?')).toBeInTheDocument()
    expect(screen.getByText(/SOFT DELETE/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'DELETE INVOICE' }))
    await waitFor(() => expect(deletes).toHaveLength(1))
    expect(deletes[0]).toContain('/api/admin/supplier-invoices/inv1?')
    expect(deletes[0]).toContain('venueId=v1')
    expect(deletes[0]).not.toContain('confirmApproved')
    await waitFor(() => expect(listGets).toBeGreaterThan(listBefore))
    await screen.findByText('SELECT AN INVOICE TO REVIEW THE MATCH.')
  })

  it('sends confirmApproved=true when deleting an APPROVED invoice and shows failures inline', async () => {
    detailPayload = { ...DETAIL, status: 'APPROVED', canEdit: true, canDelete: true }
    deleteError = { status: 409, body: { error: 'APPROVED INVOICES NEED CONFIRMATION TO DELETE' } }
    render(<SupplierInvoicesClient role="MANAGER" sessionVenueId="v1" />)
    await openInvoice()

    fireEvent.click(screen.getByText('DELETE'))
    await screen.findByRole('heading', { name: 'DELETE INVOICE' })
    expect(screen.getByText(/APPROVED — DELETING IT ALSO REMOVES THE APPROVAL/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'DELETE INVOICE' }))

    await screen.findByText('APPROVED INVOICES NEED CONFIRMATION TO DELETE')
    expect(deletes[0]).toContain('confirmApproved=true')
  })

  it('renders the received-invoice table with header fields, UoM options and the tax toggle', async () => {
    detailPayload = {
      ...DETAIL,
      canEdit: true,
      pricesIncludeTax: false,
      receivedDate: '2026-11-04T00:00:00.000Z',
      purchaseOrderId: 'po1',
      purchaseOrder: {
        id: 'po1',
        number: 'PO-1',
        status: 'SENT',
        orderedAt: '2026-10-30T00:00:00.000Z',
        deliveries: [],
      },
      lines: [
        {
          ...DETAIL.lines[0],
          uomId: 'u-litre',
          uom: {
            id: 'u-litre',
            name: 'LITRE',
            baseUnit: 'mL',
            conversionRatio: 1000,
            kind: 'VOLUME',
          },
          purchaseOrderLine: {
            id: 'pl1',
            qty: 5,
            receivedQty: 4,
            unitPrice: 10,
            description: 'APPLES',
            uomId: 'u-litre',
          },
        },
        DETAIL.lines[1],
      ],
    }
    render(<SupplierInvoicesClient role="MANAGER" sessionVenueId="v1" />)
    await openInvoice()

    expect(screen.getByText('PO-1 · 2026-10-30')).toBeInTheDocument()
    expect(screen.getByText('2026-11-04')).toBeInTheDocument()
    expect(screen.getByText('QTY ORDERED')).toBeInTheDocument()
    expect(screen.getByText('QTY VARIANCE')).toBeInTheDocument()
    expect(screen.getByLabelText('ITEM COSTS INCLUDE TAX')).toBeInTheDocument()
    const unitSelect = screen.getByLabelText('LINE 1 LOCAL UNIT') as HTMLSelectElement
    await waitFor(() =>
      expect(Array.from(unitSelect.options).map((option) => option.value)).toEqual(['', 'u-litre']),
    )
  })

  it('reloads detail and list after a successful edit', async () => {
    detailPayload = { ...DETAIL, canEdit: true }
    render(<SupplierInvoicesClient role="MANAGER" sessionVenueId="v1" />)
    await openInvoice()
    const detailBefore = detailGets
    const listBefore = listGets

    fireEvent.click(screen.getByText('EDIT'))
    await screen.findByText('EDIT INVOICE INV-1')
    fireEvent.change(screen.getByLabelText('NOTES'), { target: { value: 'memo' } })
    fireEvent.click(screen.getByText('REVIEW CHANGES'))
    await screen.findByText('CONFIRM SAVING CHANGES TO INV-1')
    fireEvent.click(screen.getByText('SAVE CHANGES'))

    await waitFor(() => expect(puts).toHaveLength(1))
    expect(puts[0]).toEqual({ venueId: 'v1', notes: 'memo' })
    await waitFor(() => expect(detailGets).toBeGreaterThan(detailBefore))
    await waitFor(() => expect(listGets).toBeGreaterThan(listBefore))
  })
})
