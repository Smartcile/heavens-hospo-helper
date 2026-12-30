import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
}))

import { WorkerDeliveriesClient } from '@/components/worker/WorkerDeliveriesClient'

const payload = {
  deliveries: [
    {
      id: 'dl1',
      supplierName: 'BIDFOOD',
      deliveredAt: '2026-08-13T07:30:00Z',
      vehicleTemp: 4.5,
      vehicleVerdict: 'PASS',
      receivedBy: { id: 'st1', firstName: 'ALEX', lastName: 'CHEN' },
      items: [
        { id: 'di1', itemName: 'MILK', storageType: 'CHILLED', qty: 10, unit: 'L', temp: 4.2, verdict: 'PASS', disposition: 'ACCEPTED' },
        { id: 'di2', itemName: 'CHICKEN', storageType: 'FROZEN', qty: 5, unit: 'KG', temp: -12, verdict: 'FAIL', disposition: 'REJECTED' },
      ],
    },
  ],
  catalog: [
    { id: 'i1', name: 'MILK', storageType: 'CHILLED', unit: 'L' },
    { id: 'i2', name: 'CHICKEN', storageType: 'FROZEN', unit: 'KG' },
  ],
  suppliers: [{ id: 's1', name: 'BIDFOOD' }],
  firstName: 'ALEX',
}

function mockRoutes(routes: Record<string, unknown>) {
  return vi.spyOn(global, 'fetch').mockImplementation(async (input) => {
    const url = String(input)
    const hit = Object.entries(routes).find(([key]) => url.includes(key))?.[1]
    return {
      ok: true,
      json: async () => hit ?? [],
    } as Response
  })
}

describe('WorkerDeliveriesClient', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('lists recent deliveries with PASS/FAIL verdicts', async () => {
    mockRoutes({ deliveries: payload })

    render(<WorkerDeliveriesClient />)

    expect(await screen.findByText('DELIVERIES')).toBeDefined()
    expect(screen.getAllByText('BIDFOOD').length).toBeGreaterThan(0)
    expect(screen.getByText(/1 FAILED/)).toBeDefined()
    expect(screen.getAllByText('PASS').length).toBeGreaterThan(0)
    expect(screen.getAllByText('FAIL').length).toBeGreaterThan(0)
  })

  it('shows published drop-off instructions for the chosen supplier', async () => {
    const withGuide = {
      ...payload,
      suppliers: [
        { id: 's1', name: 'BIDFOOD', dropOffGuide: { id: 'g2', title: 'BIDFOOD DROP-OFF', status: 'PUBLISHED' } },
        { id: 's9', name: 'DRAFT SUPPLIER', dropOffGuide: null },
      ],
    }
    const guide = {
      id: 'g2',
      title: 'BIDFOOD DROP-OFF',
      description: null,
      category: null,
      guideType: 'SUPPLIER_INFO',
      bodyHtml: null,
      isTracked: false,
      steps: [
        { id: 'st1', heading: 'BACK DOOR', content: 'Leave chilled goods in the cool room.', imageUrl: null, imageUrls: [], videoUrl: null, videoPath: null, links: [] },
      ],
      tableRows: [],
    }
    mockRoutes({ 'guides/g2/read': guide, deliveries: withGuide })

    render(<WorkerDeliveriesClient />)

    await screen.findByText('DELIVERIES')
    fireEvent.click(screen.getByText('+ RECEIVE'))

    const combos = screen.getAllByRole('combobox')
    fireEvent.change(combos[0], { target: { value: 's1' } })

    expect(await screen.findByText('DROP-OFF INSTRUCTIONS')).toBeDefined()
    fireEvent.click(screen.getByText(/BIDFOOD DROP-OFF/))

    expect(await screen.findByText('Leave chilled goods in the cool room.')).toBeDefined()
    expect(screen.getByText(/BACK DOOR/)).toBeDefined()
  })

  it('shows the supplier ordering terms summary but never rep details', async () => {
    const withTerms = {
      ...payload,
      suppliers: [
        {
          id: 's1',
          name: 'BIDFOOD',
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
          orderingUrl: 'https://portal.example.com/order',
          orderingNotes: 'ORDER BEFORE 8AM',
          repName: 'SHOULD NOT SHOW',
          dropOffGuide: null,
        },
      ],
    }
    mockRoutes({ deliveries: withTerms })

    render(<WorkerDeliveriesClient />)
    await screen.findByText('DELIVERIES')
    fireEvent.click(screen.getByText('+ RECEIVE'))

    const combos = screen.getAllByRole('combobox')
    fireEvent.change(combos[0], { target: { value: 's1' } })

    expect((await screen.findAllByText('DELIVERS: MON, THU')).length).toBeGreaterThan(0)
    expect(screen.getAllByText('ORDERS: TUE').length).toBeGreaterThan(0)
    expect(screen.getAllByText('MIN SPEND: $150.00').length).toBeGreaterThan(0)
    expect(screen.getAllByText('MIN QTY: 5').length).toBeGreaterThan(0)
    expect(screen.getAllByText('FREIGHT $20.00 · FREE OVER $250.00').length).toBeGreaterThan(0)
    expect(screen.getAllByText('LEAD TIME: 2 DAYS').length).toBeGreaterThan(0)
    expect(screen.getAllByText('DELIVERY WINDOW: 06:00–12:00').length).toBeGreaterThan(0)
    expect(screen.getAllByText('DELIVERY METHOD: COURIER').length).toBeGreaterThan(0)
    expect(screen.getAllByText('ORDER CUT-OFF: TUE 15:00').length).toBeGreaterThan(0)
    expect(screen.getAllByText('ORDER VIA: EMAIL, PORTAL').length).toBeGreaterThan(0)
    expect(screen.getAllByText('ORDERING NOTES: ORDER BEFORE 8AM').length).toBeGreaterThan(0)
    expect(screen.queryByText(/SHOULD NOT SHOW/)).toBeNull()
  })

  it('renders grouped supplier cards and gates contact/rep details on the contacts permission', async () => {
    const withGroups = {
      ...payload,
      canViewSupplierContacts: true,
      suppliers: [
        {
          id: 's1',
          name: 'BIDFOOD',
          deliveryDays: [1, 4],
          orderingDays: [2],
          groups: [
            { id: 'g1', name: 'KITCHEN', sortOrder: 1 },
            { id: 'g2', name: 'BAR', sortOrder: 2 },
          ],
          contact: 'JO',
          phone: '0800 123',
          email: 'orders@bidfood.co.nz',
          repName: 'JANE DOE',
          repRole: 'ACCOUNT MANAGER',
          repPhone: '021 555',
          repEmail: 'jane@bidfood.co.nz',
          dropOffGuide: null,
        },
        { id: 's2', name: 'PLAIN SUPPLIER', groups: [], dropOffGuide: null },
      ],
    }
    mockRoutes({ deliveries: withGroups })
    render(<WorkerDeliveriesClient />)

    expect(await screen.findByText('SUPPLIERS (2)')).toBeDefined()
    expect(screen.getByText('KITCHEN (1)')).toBeDefined()
    expect(screen.getByText('BAR (1)')).toBeDefined()
    expect(screen.getByText('UNGROUPED (1)')).toBeDefined()
    expect(screen.getAllByText('JO').length).toBeGreaterThan(0)
    expect(screen.getAllByText('JANE DOE · ACCOUNT MANAGER').length).toBeGreaterThan(0)
  })

  it('hides contact/rep details on supplier cards without the permission', async () => {
    const withoutContacts = {
      ...payload,
      canViewSupplierContacts: false,
      suppliers: [
        {
          id: 's1',
          name: 'BIDFOOD',
          groups: [{ id: 'g1', name: 'KITCHEN', sortOrder: 1 }],
          contact: 'SHOULD NOT SHOW CONTACT',
          repName: 'SHOULD NOT SHOW REP',
          dropOffGuide: null,
        },
      ],
    }
    mockRoutes({ deliveries: withoutContacts })
    render(<WorkerDeliveriesClient />)

    expect(await screen.findByText('SUPPLIERS (1)')).toBeDefined()
    expect(screen.getByText('KITCHEN (1)')).toBeDefined()
    expect(screen.queryByText(/SHOULD NOT SHOW/)).toBeNull()
  })

  it('hides drop-off instructions for an unpublished guide', async () => {
    const withDraft = {
      ...payload,
      suppliers: [
        { id: 's1', name: 'BIDFOOD', dropOffGuide: { id: 'g3', title: 'DRAFT DROP-OFF', status: 'DRAFT' } },
      ],
    }
    mockRoutes({ deliveries: withDraft })

    render(<WorkerDeliveriesClient />)

    await screen.findByText('DELIVERIES')
    fireEvent.click(screen.getByText('+ RECEIVE'))

    const combos = screen.getAllByRole('combobox')
    fireEvent.change(combos[0], { target: { value: 's1' } })

    expect(screen.queryByText('DROP-OFF INSTRUCTIONS')).toBeNull()
  })

  it('POSTs the receipt with product, temp and verdict fields', async () => {
    const fetchMock = mockRoutes({ deliveries: payload })

    render(<WorkerDeliveriesClient />)

    await screen.findByText('DELIVERIES')
    fireEvent.click(screen.getByText('+ RECEIVE'))

    // Supplier
    const combos = screen.getAllByRole('combobox')
    fireEvent.change(combos[0], { target: { value: 's1' } })

    // Add a product line
    const search = screen.getByPlaceholderText('SEARCH PRODUCTS…') as HTMLInputElement
    fireEvent.change(search, { target: { value: 'CHICKEN' } })
    const hits = await screen.findAllByText('CHICKEN')
    fireEvent.click(hits[hits.length - 1]) // the dropdown result (the list behind the modal also matches)

    // Set its temp (the line inputs are placeholder-driven on mobile)
    const tempInputs = screen.getAllByPlaceholderText('TEMP °C')
    fireEvent.change(tempInputs[tempInputs.length - 1], { target: { value: '-12' } })

    fireEvent.click(screen.getByText('RECORD DELIVERY'))
    await waitFor(() => {
      const post = fetchMock.mock.calls.find((c) => c[0] === '/api/worker/deliveries' && c[1]?.method === 'POST')
      expect(post).toBeDefined()
      const body = JSON.parse(post![1]!.body as string)
      expect(body.supplierId).toBe('s1')
      expect(body.items).toHaveLength(1)
      expect(body.items[0].inventoryItemId).toBe('i2')
      expect(body.items[0].temp).toBe(-12)
      expect(body.items[0].storageType).toBe('FROZEN')
    })
  })

  it('takes camera photos and submits a PENDING quick log with a note', async () => {
    const fetchMock = mockRoutes({ deliveries: payload })

    render(<WorkerDeliveriesClient />)
    await screen.findByText('DELIVERIES')

    fireEvent.click(screen.getByText('📷 QUICK LOG'))

    const input = screen.getByLabelText('DELIVERY PHOTOS') as HTMLInputElement
    expect(input.getAttribute('accept')).toBe('image/*')
    expect(input.getAttribute('capture')).toBe('environment')

    const file = new File(['x'], 'docket.jpg', { type: 'image/jpeg' })
    fireEvent.change(input, { target: { files: [file] } })
    fireEvent.change(screen.getByPlaceholderText('E.G. 3 BOXES, ONE CRUSHED...'), {
      target: { value: 'THREE BOXES' },
    })

    fireEvent.click(screen.getByText('SEND CAPTURE'))

    await waitFor(() => {
      const post = fetchMock.mock.calls.find(
        (c) => String(c[0]) === '/api/worker/delivery-captures' && c[1]?.method === 'POST',
      )
      expect(post).toBeDefined()
      const body = post![1]!.body as FormData
      expect(body.getAll('photos')).toHaveLength(1)
      expect(body.get('note')).toBe('THREE BOXES')
    })
    expect(await screen.findByText('CAPTURE SENT')).toBeDefined()
  })

  it('lists pending captures with private photo thumbnails (never /api/upload)', async () => {
    const withCaptures = {
      ...payload,
      captures: [
        {
          id: 'c1',
          capturedAt: '2026-08-13T07:30:00Z',
          supplierName: 'BIDFOOD',
          supplier: null,
          staff: { id: 'st1', firstName: 'ALEX', lastName: 'CHEN' },
          note: 'THREE BOXES',
          status: 'PENDING',
          photoCount: 2,
        },
      ],
    }
    mockRoutes({ deliveries: withCaptures })

    render(<WorkerDeliveriesClient />)

    expect(await screen.findByText(/PENDING CAPTURES \(1\)/)).toBeDefined()
    const thumbs = screen.getAllByAltText(/Capture photo/)
    expect(thumbs).toHaveLength(2)
    expect(thumbs[0].getAttribute('src')).toBe('/api/worker/delivery-captures/c1/photos/0')
    expect(thumbs[1].getAttribute('src')).toBe('/api/worker/delivery-captures/c1/photos/1')
    expect(thumbs.every((img) => !img.getAttribute('src')?.includes('/api/upload'))).toBe(true)
    expect(screen.getByText('THREE BOXES')).toBeDefined()
  })
})
