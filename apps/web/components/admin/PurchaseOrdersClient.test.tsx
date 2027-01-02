import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { PurchaseOrdersClient } from './PurchaseOrdersClient'

const SUPPLIERS = [{ id: 's1', name: 'ACME FOODS' }]
let supplierRows: Record<string, unknown>[] = SUPPLIERS
const ITEMS = [{ id: 'i1', name: 'FLOUR', unit: 'KG', costPrice: 5 }]

const ORDER = {
  id: 'po1',
  number: 'PO-1',
  status: 'SENT',
  expectedAt: null,
  total: 10,
  supplier: { id: 's1', name: 'ACME FOODS' },
  lineCount: 1,
}

const DETAIL = {
  ...ORDER,
  subtotal: 10,
  gst: 1.5,
  notes: null,
  orderedAt: null,
  lines: [
    {
      id: 'l1',
      description: 'FLOUR',
      qty: 5,
      unitPrice: 2,
      lineTotal: 10,
      receivedQty: 0,
      inventoryItemId: 'i1',
    },
  ],
  deliveries: [],
  invoices: [],
}

function json(data: unknown, status = 200) {
  return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(data) })
}

let orders: unknown[] = []
let saves: Record<string, unknown>[] = []
let receipts: Record<string, unknown>[] = []
let detailPayload: unknown = DETAIL

function mockFetch() {
  return vi.fn((url: string, init?: RequestInit) => {
    const href = String(url)
    if (href.startsWith('/api/admin/purchase-orders/po1/receive')) {
      receipts.push(JSON.parse(String(init?.body)))
      return json({ purchaseOrder: { ...DETAIL, status: 'PARTIALLY_RECEIVED' }, delivery: { id: 'd1' }, priceMovements: [] })
    }
    if (href.startsWith('/api/admin/purchase-orders/po1')) {
      return json(detailPayload)
    }
    if (href.startsWith('/api/admin/purchase-orders')) {
      if (init?.method === 'POST') {
        saves.push(JSON.parse(String(init.body)))
        return json(ORDER, 201)
      }
      return json(orders)
    }
    if (href.startsWith('/api/admin/suppliers')) return json(supplierRows)
    if (href.startsWith('/api/admin/inventory')) return json(ITEMS)
    if (href.startsWith('/api/admin/price-movements')) return json({ movements: [], count: 0 })
    return json(null)
  }) as unknown as typeof fetch
}

async function pick(label: string, query: string, optionName: string) {
  const input = screen.getByLabelText(label)
  fireEvent.focus(input)
  if (query) fireEvent.change(input, { target: { value: query } })
  fireEvent.click(await screen.findByRole('option', { name: optionName }))
  expect((input as HTMLInputElement).value).toBe(optionName)
}

describe('PurchaseOrdersClient', () => {
  beforeEach(() => {
    orders = []
    saves = []
    receipts = []
    supplierRows = SUPPLIERS
    detailPayload = DETAIL
    globalThis.fetch = mockFetch()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('posts the supplier, number and lines when a new PO is saved', async () => {
    render(<PurchaseOrdersClient role="MANAGER" sessionVenueId="v1" />)

    fireEvent.click(screen.getByText('+ NEW PO'))
    await pick('PO SUPPLIER', 'ACM', 'ACME FOODS')
    await pick('PO ITEM 1', 'FLO', 'FLOUR · KG')

    fireEvent.change(screen.getByLabelText('PO NUMBER'), { target: { value: 'PO-9' } })
    fireEvent.change(screen.getByLabelText('PO QTY 1'), { target: { value: '2' } })

    fireEvent.click(screen.getByText('SAVE PO'))

    await waitFor(() => expect(saves).toHaveLength(1))
    expect(saves[0]).toMatchObject({
      venueId: 'v1',
      supplierId: 's1',
      number: 'PO-9',
    })
    const lines = saves[0].lines as Record<string, unknown>[]
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({
      inventoryItemId: 'i1',
      description: 'FLOUR',
      qty: 2,
      unitPrice: 5,
    })
  })

  it('posts the received quantity and price for a line', async () => {
    orders = [ORDER]
    render(<PurchaseOrdersClient role="MANAGER" sessionVenueId="v1" />)

    fireEvent.click(await screen.findByText('PO-1'))
    fireEvent.click(await screen.findByText('RECEIVE'))

    const qty = await screen.findByLabelText('RECEIVE QTY 1')
    fireEvent.change(qty, { target: { value: '3' } })
    fireEvent.click(screen.getByText('POST RECEIPT'))

    await waitFor(() => expect(receipts).toHaveLength(1))
    const lines = receipts[0].lines as Record<string, unknown>[]
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ lineId: 'l1', qty: 3, unitPrice: 2 })
  })

  it('shows non-blocking supplier term warnings that update with the draft and still saves', async () => {
    supplierRows = [
      {
        id: 's1',
        name: 'ACME FOODS',
        deliveryDays: [1, 4],
        orderingDays: [2],
        minimumDeliverySpend: 150,
        minimumOrderQty: 5,
        freightCharge: 20,
        freightFreeThreshold: 250,
        leadTimeDays: 2,
        deliveryWindowFrom: '06:00',
        deliveryWindowTo: '12:00',
        deliveryMethod: 'COURIER',
        orderCutoffDay: 2,
        orderCutoffTime: '15:00',
        orderingMethods: ['EMAIL', 'PORTAL'],
      },
    ]
    render(<PurchaseOrdersClient role="MANAGER" sessionVenueId="v1" />)

    fireEvent.click(screen.getByText('+ NEW PO'))
    await pick('PO SUPPLIER', 'ACM', 'ACME FOODS')

    expect(
      await screen.findByText('BELOW MIN DELIVERY SPEND — $150.00 MORE (MIN $150.00)'),
    ).toBeDefined()
    expect(screen.getByText('BELOW MIN ORDER QTY — 4 MORE (MIN 5)')).toBeDefined()
    expect(
      screen.getByText('FREIGHT $20.00 — $250.00 MORE FOR FREE FREIGHT (OVER $250.00)'),
    ).toBeDefined()
    expect(screen.getByText('DELIVERS MON, THU · ORDER BY TUE')).toBeDefined()
    expect(
      screen.getByText(
        'LEAD TIME 2 DAYS · DELIVERY 06:00–12:00 · COURIER · CUT-OFF TUE 15:00 · ORDER VIA EMAIL, PORTAL',
      ),
    ).toBeDefined()

    await pick('PO ITEM 1', 'FLO', 'FLOUR · KG')
    fireEvent.change(screen.getByLabelText('PO QTY 1'), { target: { value: '30' } })

    expect(
      await screen.findByText('FREIGHT $20.00 — $100.00 MORE FOR FREE FREIGHT (OVER $250.00)'),
    ).toBeDefined()
    expect(screen.queryByText(/BELOW MIN DELIVERY SPEND/)).toBeNull()
    expect(screen.queryByText(/BELOW MIN ORDER QTY/)).toBeNull()

    fireEvent.change(screen.getByLabelText('PO QTY 1'), { target: { value: '50' } })
    expect(await screen.findByText('FREE FREIGHT (OVER $250.00)')).toBeDefined()

    fireEvent.change(screen.getByLabelText('PO QTY 1'), { target: { value: '2' } })
    fireEvent.change(screen.getByLabelText('PO NUMBER'), { target: { value: 'PO-9' } })
    expect(screen.getByText(/BELOW MIN DELIVERY SPEND/)).toBeDefined()
    fireEvent.click(screen.getByText('SAVE PO'))

    await waitFor(() => expect(saves).toHaveLength(1))
    expect(saves[0]).toMatchObject({ supplierId: 's1', number: 'PO-9' })
    expect(saves[0]).not.toHaveProperty('freightCharge')
    const lines = saves[0].lines as Record<string, unknown>[]
    expect(lines[0]).toMatchObject({ qty: 2, unitPrice: 5 })
  })

  it('links to manage suppliers beside the new PO supplier picker', async () => {
    render(<PurchaseOrdersClient role="MANAGER" sessionVenueId="v1" />)

    fireEvent.click(screen.getByText('+ NEW PO'))

    const link = screen.getByText('MANAGE SUPPLIERS →')
    expect(link.getAttribute('href')).toBe('/admin/ops?tab=inventory&sub=suppliers')
  })

  it('shows the pack conversion in the receive modal and recomputes as qty changes', async () => {
    orders = [ORDER]
    detailPayload = {
      ...DETAIL,
      lines: [
        {
          id: 'l1',
          description: 'BEER HEINEKEN 24X330ML',
          qty: 5,
          unitPrice: 45.06,
          lineTotal: 225.3,
          receivedQty: 0,
          inventoryItemId: 'i1',
          uom: { id: 'uom-ctn', name: 'CTN' },
          inventoryItem: {
            id: 'i1',
            name: 'BEER HEINEKEN',
            unit: 'LITRE',
            densityGramsPerMl: null,
            weightPerUnitGrams: null,
            countingUnit: null,
            orderingUnit: null,
          },
        },
      ],
    }
    render(<PurchaseOrdersClient role="MANAGER" sessionVenueId="v1" />)

    fireEvent.click(await screen.findByText('PO-1'))
    fireEvent.click(await screen.findByText('RECEIVE'))

    await screen.findByText(/5 CTN × 24X330ML = 120 BOT · 39\.6 L/)
    expect(screen.getByText(/→ 39\.6 LITRE/)).toBeDefined()

    fireEvent.change(screen.getByLabelText('RECEIVE QTY 1'), { target: { value: '4' } })
    await screen.findByText(/4 CTN × 24X330ML = 96 BOT · 31\.68 L/)
    expect(screen.getByText(/→ 31\.68 LITRE/)).toBeDefined()
  })
})
