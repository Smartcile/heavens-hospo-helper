import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
}))

import { DeliveriesClient } from '@/components/admin/DeliveriesClient'

const payload = {
  deliveries: [
    {
      id: 'dl1',
      supplierId: 's1',
      supplierName: 'BIDFOOD',
      deliveredAt: '2026-08-13T07:30:00Z',
      vehicleTemp: 4.5,
      vehicleVerdict: 'PASS',
      invoiceRef: 'INV-9',
      notes: null,
      receivedBy: { id: 'st1', firstName: 'ALEX', lastName: 'CHEN' },
      supplier: { id: 's1', name: 'BIDFOOD' },
      items: [
        { id: 'di1', inventoryItemId: 'i1', itemName: 'MILK', storageType: 'CHILLED', qty: 10, unit: 'L', temp: 4.2, verdict: 'PASS', disposition: 'ACCEPTED', note: null },
        { id: 'di2', inventoryItemId: 'i2', itemName: 'CHICKEN', storageType: 'FROZEN', qty: 5, unit: 'KG', temp: -12, verdict: 'FAIL', disposition: 'REJECTED', note: 'THAWED' },
      ],
    },
  ],
  catalog: [
    { id: 'i1', name: 'MILK', storageType: 'CHILLED', unit: 'L' },
    { id: 'i2', name: 'CHICKEN', storageType: 'FROZEN', unit: 'KG' },
  ],
  suppliers: [{ id: 's1', name: 'BIDFOOD' }],
  todayKey: '2026-12-15',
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

describe('DeliveriesClient', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('renders the delivery list with per-line verdicts', async () => {
    mockRoutes({ deliveries: payload })

    render(<DeliveriesClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(await screen.findByText('DELIVERIES')).toBeDefined()
    expect(await screen.findByText('BIDFOOD')).toBeDefined()
    expect(screen.getAllByText('PASS').length).toBeGreaterThan(0)
    expect(screen.getAllByText('FAIL').length).toBeGreaterThan(0)
    expect(screen.getByText(/1 FAILED LINE/)).toBeDefined() // failed-line alert link
    expect(screen.getByText('REJECTED')).toBeDefined()
    expect(screen.getByText('THAWED')).toBeDefined()
  })

  it('POSTs a new delivery with verdicts computed for each line', async () => {
    const fetchMock = mockRoutes({ deliveries: payload })

    render(<DeliveriesClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findByText('DELIVERIES')
    expect(await screen.findByText('BIDFOOD')).toBeDefined()
    fireEvent.click(screen.getByText('+ NEW DELIVERY'))

    // Supplier + vehicle temp
    const supplierSelect = screen.getAllByRole('combobox')[0]
    fireEvent.change(supplierSelect, { target: { value: 's1' } })
    const vehicle = screen.getByLabelText('VEHICLE TEMP (°C)') as HTMLInputElement
    fireEvent.change(vehicle, { target: { value: '4' } })

    // Add a product line
    const search = screen.getByPlaceholderText('SEARCH INVENTORY…') as HTMLInputElement
    fireEvent.change(search, { target: { value: 'MILK' } })
    const milkButtons = await screen.findAllByText('MILK')
    fireEvent.click(milkButtons[milkButtons.length - 1]) // the dropdown result (list behind the modal also matches)

    // Fill temp on the new line (the last line block)
    const tempInputs = screen.getAllByLabelText('TEMP °C')
    fireEvent.change(tempInputs[tempInputs.length - 1], { target: { value: '6' } })

    fireEvent.click(screen.getByText('RECORD DELIVERY'))
    await waitFor(() => {
      const post = fetchMock.mock.calls.find((c) => c[0] === '/api/admin/deliveries' && c[1]?.method === 'POST')
      expect(post).toBeDefined()
      const body = JSON.parse(post![1]!.body as string)
      expect(body.supplierId).toBe('s1')
      expect(body.vehicleTemp).toBe(4)
      expect(body.items).toHaveLength(1)
      expect(body.items[0].inventoryItemId).toBe('i1')
      expect(body.items[0].temp).toBe(6)
    })
  })

  const capture = {
    id: 'c1',
    capturedAt: '2026-08-13T07:30:00',
    supplierId: 's1',
    supplierName: 'BIDFOOD',
    supplier: { id: 's1', name: 'BIDFOOD' },
    staff: { id: 'st1', firstName: 'ALEX', lastName: 'CHEN' },
    note: 'THREE BOXES',
    status: 'PENDING',
    photoCount: 2,
  }

  it('shows a separate PENDING CAPTURES strip with private thumbnails', async () => {
    mockRoutes({ deliveries: { ...payload, captures: [capture] } })

    render(<DeliveriesClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(await screen.findByText(/PENDING CAPTURES \(1\)/)).toBeDefined()
    const thumbs = screen.getAllByAltText(/Capture photo/)
    expect(thumbs).toHaveLength(2)
    expect(thumbs[0].getAttribute('src')).toBe('/api/admin/delivery-captures/c1/photos/0')
    expect(thumbs.every((img) => !img.getAttribute('src')?.includes('/api/upload'))).toBe(true)
    expect(screen.getByText('THREE BOXES')).toBeDefined()
  })

  it('completes a capture through the normal form with fromCaptureId + prefilled supplier/date', async () => {
    const fetchMock = mockRoutes({ deliveries: { ...payload, captures: [capture] } })

    render(<DeliveriesClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findByText(/PENDING CAPTURES \(1\)/)
    fireEvent.click(screen.getByText('COMPLETE'))

    expect(await screen.findByText('COMPLETE CAPTURE')).toBeDefined()
    expect(screen.getByText(/CAPTURED PHOTOS/)).toBeDefined()
    const dateInput = screen.getByLabelText('DELIVERED ON') as HTMLInputElement
    expect(dateInput.value).toBe('2026-08-13')

    const search = screen.getByPlaceholderText('SEARCH INVENTORY…') as HTMLInputElement
    fireEvent.change(search, { target: { value: 'MILK' } })
    const milkButtons = await screen.findAllByText('MILK')
    fireEvent.click(milkButtons[milkButtons.length - 1])

    fireEvent.click(screen.getByText('RECORD DELIVERY'))
    await waitFor(() => {
      const post = fetchMock.mock.calls.find((c) => c[0] === '/api/admin/deliveries' && c[1]?.method === 'POST')
      expect(post).toBeDefined()
      const body = JSON.parse(post![1]!.body as string)
      expect(body.fromCaptureId).toBe('c1')
      expect(body.venueId).toBe('v1')
      expect(body.supplierId).toBe('s1')
      expect(body.deliveredAt).toBe('2026-08-13')
    })
  })

  it('dismisses a capture with a reason', async () => {
    const fetchMock = mockRoutes({ 'delivery-captures': {}, deliveries: { ...payload, captures: [capture] } })
    vi.spyOn(window, 'prompt').mockReturnValue('DUPLICATE LOG')

    render(<DeliveriesClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findByText(/PENDING CAPTURES \(1\)/)
    fireEvent.click(screen.getByText('DISMISS'))

    await waitFor(() => {
      const patch = fetchMock.mock.calls.find(
        (c) => String(c[0]) === '/api/admin/delivery-captures/c1' && c[1]?.method === 'PATCH',
      )
      expect(patch).toBeDefined()
      const body = JSON.parse(patch![1]!.body as string)
      expect(body).toEqual({ action: 'DISMISS', reason: 'DUPLICATE LOG', venueId: 'v1' })
    })
  })

  it('shows completed delivery evidence through the private photo route', async () => {
    mockRoutes({
      deliveries: {
        ...payload,
        deliveries: [{ ...payload.deliveries[0], photoCount: 1 }],
      },
    })

    render(<DeliveriesClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    const img = await screen.findByAltText('Delivery photo 1')
    expect(img.getAttribute('src')).toBe('/api/admin/deliveries/dl1/photos/0')
    expect(img.getAttribute('src')).not.toContain('/api/upload')
  })

  it('adds a manual delivery note through the DELIVERY_NOTE record form', async () => {
    const fetchMock = mockRoutes({ deliveries: payload })

    render(<DeliveriesClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await screen.findByText('BIDFOOD')

    fireEvent.click(screen.getByText('MANUAL NOTE'))
    expect(await screen.findByText('ADD RECORD')).toBeDefined()
    expect(screen.getByText('TRUSTED SUPPLIER DELIVERY NOTE')).toBeDefined()

    fireEvent.change(screen.getByLabelText('SUPPLIER'), { target: { value: 'BIDFOOD' } })
    fireEvent.change(screen.getByLabelText('TYPE OF FOOD'), { target: { value: 'MILK' } })
    fireEvent.change(screen.getByLabelText('STORAGE TYPE'), { target: { value: 'CHILLED' } })
    fireEvent.change(screen.getByLabelText('TEMPERATURE (IF APPLICABLE)'), { target: { value: '4' } })
    fireEvent.click(screen.getByText('SAVE RECORD'))

    await waitFor(() => {
      const post = fetchMock.mock.calls.find(
        (c) => String(c[0]) === '/api/admin/food-safety/records' && c[1]?.method === 'POST',
      )
      expect(post).toBeDefined()
      const body = JSON.parse(post![1]!.body as string)
      expect(body.type).toBe('DELIVERY_NOTE')
      expect(body.venueId).toBe('v1')
      expect(body.recordDate).toBe('2026-12-15')
      expect(body.data).toMatchObject({
        supplierName: 'BIDFOOD',
        foodType: 'MILK',
        storageType: 'CHILLED',
        temperatureC: 4,
      })
    })
  })
})
