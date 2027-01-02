import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import {
  SupplierInvoiceEditModal,
  type EditableInvoiceDetail,
} from './SupplierInvoiceEditModal'

const ITEMS = [
  { id: 'i1', name: 'APPLES', unit: 'KG' },
  { id: 'i2', name: 'FLOUR', unit: 'KG' },
]

const DETAIL: EditableInvoiceDetail = {
  id: 'inv1',
  number: 'INV-1',
  invoiceDate: '2026-11-01T00:00:00.000Z',
  dueDate: '2026-11-14T00:00:00.000Z',
  currency: 'NZD',
  notes: 'original note',
  status: 'MATCHED',
  subtotal: 25,
  gst: 3.75,
  total: 28.75,
  purchaseOrderId: 'po1',
  supplier: { id: 's1', name: 'ACME FOODS' },
  purchaseOrder: { id: 'po1', number: 'PO-1', status: 'SENT' },
  deliveries: [
    {
      id: 'd1',
      deliveredAt: '2026-11-02T00:00:00.000Z',
      items: [
        { id: 'di1', itemName: 'APPLES', qty: 2, unit: 'KG', purchaseOrderLineId: 'pl1' },
      ],
    },
  ],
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
      purchaseOrderLineId: 'pl1',
      deliveryItemId: 'di1',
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
}

const PURCHASE_ORDERS = [
  { id: 'po9', number: 'PO-9', status: 'SENT', supplier: { id: 's2', name: 'OTHER CO' } },
  { id: 'po1', number: 'PO-1', status: 'SENT', supplier: { id: 's1', name: 'ACME FOODS' } },
]

let puts: Record<string, unknown>[] = []
let putError: { status: number; body: unknown } | null = null

function json(data: unknown, status = 200) {
  return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(data) })
}

function mockFetch() {
  return vi.fn((url: string, init?: RequestInit) => {
    const href = String(url)
    if (href.startsWith('/api/admin/purchase-orders/po1')) {
      return json({
        id: 'po1',
        lines: [
          { id: 'pl1', description: 'APPLES', qty: 2, unitPrice: 10, inventoryItemId: 'i1' },
        ],
      })
    }
    if (href.startsWith('/api/admin/purchase-orders/po9')) {
      return json({
        id: 'po9',
        lines: [
          { id: 'pl9', description: 'OTHER LINE', qty: 1, unitPrice: 2, inventoryItemId: null },
        ],
      })
    }
    if (href.startsWith('/api/admin/purchase-orders')) {
      return json(PURCHASE_ORDERS)
    }
    if (href.startsWith('/api/admin/supplier-invoices/inv1')) {
      const body = JSON.parse(String(init?.body ?? '{}'))
      puts.push(body)
      if (putError) return json(putError.body, putError.status)
      return json({ id: 'inv1' })
    }
    return json(null)
  }) as unknown as typeof fetch
}

function renderModal({
  detail = DETAIL,
  onSaved = vi.fn(),
  onClose = vi.fn(),
}: {
  detail?: EditableInvoiceDetail
  onSaved?: () => void
  onClose?: () => void
} = {}) {
  render(
    <SupplierInvoiceEditModal
      isOpen
      onClose={onClose}
      detail={detail}
      items={ITEMS}
      venueId="v1"
      onSaved={onSaved}
    />,
  )
  return { onSaved, onClose }
}

describe('SupplierInvoiceEditModal', () => {
  beforeEach(() => {
    puts = []
    putError = null
    globalThis.fetch = mockFetch()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('prefills the header and lines and recalculates totals live', async () => {
    renderModal()

    expect((screen.getByLabelText('INVOICE NUMBER') as HTMLInputElement).value).toBe('INV-1')
    expect((screen.getByLabelText('INVOICE DATE') as HTMLInputElement).value).toBe('2026-11-01')
    expect((screen.getByLabelText('DUE DATE') as HTMLInputElement).value).toBe('2026-11-14')
    expect((screen.getByLabelText('CURRENCY') as HTMLInputElement).value).toBe('NZD')
    expect((screen.getByLabelText('NOTES') as HTMLTextAreaElement).value).toBe('original note')
    expect((screen.getByLabelText('LINE 1 DESCRIPTION') as HTMLInputElement).value).toBe('APPLES')
    expect((screen.getByLabelText('LINE 1 SKU') as HTMLInputElement).value).toBe('SKU1')
    expect((screen.getByLabelText('LINE 1 QTY') as HTMLInputElement).value).toBe('2')
    expect((screen.getByLabelText('LINE 1 UNIT PRICE') as HTMLInputElement).value).toBe('10')
    expect(screen.getByText('$25.00')).toBeInTheDocument()
    expect(screen.getByText('$3.75')).toBeInTheDocument()
    expect(screen.getByText('$28.75')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('LINE 1 QTY'), { target: { value: '3' } })
    expect(screen.getByText('$35.00')).toBeInTheDocument()
    expect(screen.getByText('$5.25')).toBeInTheDocument()
    expect(screen.getByText('$40.25')).toBeInTheDocument()
    expect(screen.getByText('LINE TOTAL: $30.00')).toBeInTheDocument()
    await waitFor(() =>
      expect((screen.getByLabelText('LINE 1 PO LINE') as HTMLSelectElement).value).toBe('pl1'),
    )
  })

  it('adds a line and sends changed header + existing and new lines on save', async () => {
    const { onSaved, onClose } = renderModal()

    fireEvent.change(screen.getByLabelText('NOTES'), { target: { value: 'updated note' } })
    fireEvent.click(screen.getByText('+ ADD LINE'))
    fireEvent.change(screen.getByLabelText('LINE 3 DESCRIPTION'), { target: { value: 'SUGAR' } })
    fireEvent.change(screen.getByLabelText('LINE 3 QTY'), { target: { value: '2' } })
    fireEvent.change(screen.getByLabelText('LINE 3 UNIT PRICE'), { target: { value: '3' } })

    expect(screen.getByText('$35.65')).toBeInTheDocument()
    fireEvent.click(screen.getByText('REVIEW CHANGES'))

    await screen.findByText('CONFIRM SAVING CHANGES TO INV-1')
    expect(screen.getByText('NOTES CHANGED')).toBeInTheDocument()
    expect(screen.getByText('1 LINE ADDED')).toBeInTheDocument()
    expect(screen.getByText('TOTAL: $28.75 → $35.65')).toBeInTheDocument()

    fireEvent.click(screen.getByText('SAVE CHANGES'))
    await waitFor(() => expect(puts).toHaveLength(1))

    const body = puts[0]
    expect(body.venueId).toBe('v1')
    expect(body.notes).toBe('updated note')
    expect(body.number).toBeUndefined()
    expect(body.status).toBeUndefined()
    expect(body.confirmApprovedEdit).toBeUndefined()
    const lines = body.lines as Record<string, unknown>[]
    expect(lines).toHaveLength(3)
    expect(lines[0]).toMatchObject({ id: 'l1', qty: 2, unitPrice: 10 })
    expect(lines[1]).toMatchObject({ id: 'l2', qty: 1, unitPrice: 5 })
    expect(lines[2]).toMatchObject({
      description: 'SUGAR',
      qty: 2,
      unitPrice: 3,
      inventoryItemId: null,
    })
    expect(lines[2].id).toBeUndefined()
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(onClose).toHaveBeenCalled()
  })

  it('marks a removed line for soft delete, supports undo and excludes it from totals', async () => {
    renderModal()

    fireEvent.click(screen.getByLabelText('REMOVE LINE 2'))
    expect(screen.getByText('LINE 2 · REMOVED')).toBeInTheDocument()
    expect(screen.getByText('$23.00')).toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('UNDO REMOVE LINE 2'))
    expect(screen.getByText('$28.75')).toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('REMOVE LINE 2'))
    fireEvent.click(screen.getByText('REVIEW CHANGES'))
    await screen.findByText('CONFIRM SAVING CHANGES TO INV-1')
    expect(screen.getByText('1 LINE REMOVED')).toBeInTheDocument()
    expect(screen.getByText('TOTAL: $28.75 → $23.00')).toBeInTheDocument()

    fireEvent.click(screen.getByText('SAVE CHANGES'))
    await waitFor(() => expect(puts).toHaveLength(1))
    const lines = puts[0].lines as Record<string, unknown>[]
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ id: 'l1' })
  })

  it('surfaces a 409 error inline, keeps the edits and does not call onSaved', async () => {
    putError = { status: 409, body: { error: 'INVOICE NUMBER ALREADY EXISTS' } }
    const { onSaved } = renderModal()

    fireEvent.change(screen.getByLabelText('INVOICE NUMBER'), { target: { value: 'INV-2' } })
    fireEvent.click(screen.getByText('REVIEW CHANGES'))
    await screen.findByText('CONFIRM SAVING CHANGES TO INV-1')
    fireEvent.click(screen.getByText('SAVE CHANGES'))

    await screen.findByText('INVOICE NUMBER ALREADY EXISTS')
    expect(onSaved).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText('BACK TO EDIT'))
    expect((screen.getByLabelText('INVOICE NUMBER') as HTMLInputElement).value).toBe('INV-2')
  })

  it('requires the reopen confirmation before saving an APPROVED invoice', async () => {
    const { onSaved } = renderModal({ detail: { ...DETAIL, status: 'APPROVED' } })

    fireEvent.change(screen.getByLabelText('NOTES'), { target: { value: 'revised' } })
    fireEvent.click(screen.getByText('REVIEW CHANGES'))
    await screen.findByText('CONFIRM SAVING CHANGES TO INV-1')

    const confirmBox = screen.getByRole('checkbox', {
      name: 'I UNDERSTAND THIS REOPENS THE APPROVAL',
    })
    expect(confirmBox).toBeInTheDocument()
    fireEvent.click(screen.getByText('SAVE CHANGES'))
    await screen.findByText('TICK THE CONFIRMATION TO REOPEN THIS APPROVED INVOICE')
    expect(puts).toHaveLength(0)

    fireEvent.click(confirmBox)
    fireEvent.click(screen.getByText('SAVE CHANGES'))
    await waitFor(() => expect(puts).toHaveLength(1))
    expect(puts[0].confirmApprovedEdit).toBe(true)
    expect(onSaved).toHaveBeenCalled()
  })

  it('limits the status select to allowed transitions and sends a manual status', async () => {
    renderModal()

    const select = screen.getByLabelText('STATUS') as HTMLSelectElement
    expect(Array.from(select.options).map((option) => option.value)).toEqual([
      'MATCHED',
      'APPROVED',
      'CANCELLED',
    ])

    fireEvent.change(select, { target: { value: 'APPROVED' } })
    fireEvent.click(screen.getByText('REVIEW CHANGES'))
    await screen.findByText('CONFIRM SAVING CHANGES TO INV-1')
    expect(screen.getByText('STATUS: MATCHED → APPROVED')).toBeInTheDocument()

    fireEvent.click(screen.getByText('SAVE CHANGES'))
    await waitFor(() => expect(puts).toHaveLength(1))
    expect(puts[0].status).toBe('APPROVED')
    expect(puts[0].lines).toBeUndefined()
    expect(puts[0].confirmApprovedEdit).toBeUndefined()
  })

  it('offers the supplier POs first, loads PO lines and clears stale line links on PO change', async () => {
    renderModal()

    const poSelect = screen.getByLabelText('PURCHASE ORDER') as HTMLSelectElement
    await waitFor(() =>
      expect(Array.from(poSelect.options).map((option) => option.value)).toEqual([
        '',
        'po1',
        'po9',
      ]),
    )

    const line1PoSelect = screen.getByLabelText('LINE 1 PO LINE') as HTMLSelectElement
    await waitFor(() =>
      expect(Array.from(line1PoSelect.options).map((option) => option.value)).toEqual([
        '',
        'pl1',
      ]),
    )
    expect(line1PoSelect.value).toBe('pl1')

    fireEvent.change(poSelect, { target: { value: 'po9' } })
    expect((screen.getByLabelText('LINE 1 PO LINE') as HTMLSelectElement).value).toBe('')

    fireEvent.click(screen.getByText('REVIEW CHANGES'))
    await screen.findByText('CONFIRM SAVING CHANGES TO INV-1')
    expect(screen.getByText('PURCHASE ORDER: PO-1 → PO-9')).toBeInTheDocument()

    fireEvent.click(screen.getByText('SAVE CHANGES'))
    await waitFor(() => expect(puts).toHaveLength(1))
    expect(puts[0].purchaseOrderId).toBe('po9')
    const lines = puts[0].lines as Record<string, unknown>[]
    expect(lines[0].purchaseOrderLineId).toBeNull()
  })

  it('clears a legacy PO-line link when the invoice has no linked purchase order', async () => {
    renderModal({
      detail: {
        ...DETAIL,
        purchaseOrderId: null,
        purchaseOrder: null,
        lines: [{ ...DETAIL.lines[0], purchaseOrderLineId: 'pl-stale' }, DETAIL.lines[1]],
      },
    })

    expect((screen.getByLabelText('LINE 1 PO LINE') as HTMLSelectElement).value).toBe('')
    expect(screen.getByText('1 LINE CHANGED')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('LINE 1 DESCRIPTION'), {
      target: { value: 'GREEN APPLES' },
    })
    fireEvent.click(screen.getByText('REVIEW CHANGES'))
    await screen.findByText('CONFIRM SAVING CHANGES TO INV-1')
    fireEvent.click(screen.getByText('SAVE CHANGES'))

    await waitFor(() => expect(puts).toHaveLength(1))
    const lines = puts[0].lines as Record<string, unknown>[]
    expect(lines[0]).toMatchObject({
      id: 'l1',
      description: 'GREEN APPLES',
      purchaseOrderLineId: null,
    })
  })

  it('routes CANCEL through the dirty-discard confirmation', () => {
    const { onClose } = renderModal()

    fireEvent.change(screen.getByLabelText('NOTES'), { target: { value: 'changed' } })
    fireEvent.click(screen.getByText('CANCEL'))
    expect(screen.getByText('DISCARD CHANGES?')).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText('KEEP EDITING'))
    expect(screen.queryByText('DISCARD CHANGES?')).toBeNull()
    expect((screen.getByLabelText('NOTES') as HTMLTextAreaElement).value).toBe('changed')
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText('CANCEL'))
    fireEvent.click(screen.getByText('DISCARD'))
    expect(onClose).toHaveBeenCalled()
  })

  it('closes immediately on CANCEL when nothing has changed', () => {
    const { onClose } = renderModal()
    fireEvent.click(screen.getByText('CANCEL'))
    expect(screen.queryByText('DISCARD CHANGES?')).toBeNull()
    expect(onClose).toHaveBeenCalled()
  })

  it('blocks review when a line quantity is not > 0 or the unit price is negative', async () => {
    renderModal()

    fireEvent.change(screen.getByLabelText('LINE 1 QTY'), { target: { value: '0' } })
    fireEvent.click(screen.getByText('REVIEW CHANGES'))
    await screen.findByText('EVERY LINE NEEDS A QUANTITY GREATER THAN 0')
    expect(screen.queryByText('CONFIRM SAVING CHANGES TO INV-1')).toBeNull()

    fireEvent.change(screen.getByLabelText('LINE 1 QTY'), { target: { value: '2' } })
    fireEvent.change(screen.getByLabelText('LINE 1 UNIT PRICE'), { target: { value: '-1' } })
    fireEvent.click(screen.getByText('REVIEW CHANGES'))
    await screen.findByText('EVERY LINE NEEDS A UNIT PRICE OF 0 OR MORE')
    expect(screen.queryByText('CONFIRM SAVING CHANGES TO INV-1')).toBeNull()
    expect(puts).toHaveLength(0)
  })

  it('recalculates with tax-inclusive prices when the invoice flag is on', () => {
    renderModal({ detail: { ...DETAIL, pricesIncludeTax: true, subtotal: 21.74, gst: 3.26, total: 25 } })

    expect(screen.getByText('$21.74')).toBeInTheDocument()
    expect(screen.getByText('$3.26')).toBeInTheDocument()
    expect(screen.getAllByText('$25.00').length).toBeGreaterThanOrEqual(1)
    // No false TOTAL change row: stored and live totals agree.
    expect(screen.queryByText(/TOTAL: \$28\.75/)).toBeNull()
  })

  it('prefills receipt lines from the invoice deliveries and submits a receipt link', async () => {
    renderModal()

    expect((screen.getByLabelText('LINE 2 RECEIPT LINE') as HTMLSelectElement).value).toBe('')
    fireEvent.change(screen.getByLabelText('LINE 2 RECEIPT LINE'), { target: { value: 'di1' } })
    fireEvent.click(screen.getByText('REVIEW CHANGES'))
    await screen.findByText('CONFIRM SAVING CHANGES TO INV-1')
    fireEvent.click(screen.getByText('SAVE CHANGES'))

    await waitFor(() => expect(puts).toHaveLength(1))
    const lines = puts[0].lines as Record<string, unknown>[]
    expect(lines[1]).toMatchObject({ id: 'l2', deliveryItemId: 'di1' })
  })
})
