import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { SupplierPortalClient } from './SupplierPortalClient'
import type { SupplierPortalView } from '@/lib/supplier-portal'

const TOKEN = 'a'.repeat(48)
const GUIDE_TOKEN = 'b'.repeat(48)

const VIEW: SupplierPortalView = {
  venueName: 'AKARANA WATERFRONT',
  supplier: {
    name: 'BIDFOOD',
    contact: 'JO',
    email: 'orders@bidfood.co.nz',
    phone: '0800 123',
    repName: 'JANE DOE',
    repRole: 'ACCOUNT MANAGER',
    repEmail: 'jane@bidfood.co.nz',
    repPhone: '021 555',
  },
  terms: {
    deliveryDays: [1, 4],
    orderingDays: [3],
    minimumDeliverySpend: 150,
    minimumOrderQty: 2.5,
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
    orderingNotes: 'CALL BEFORE 8AM',
  },
  exceptions: [
    {
      date: '2026-12-25',
      kind: 'NO_DELIVERY',
      timeFrom: null,
      timeTo: null,
      replacementDate: null,
    },
  ],
  orders: [],
  deliveries: [],
  guide: {
    title: 'BOAT SHED DELIVERY',
    url: `/g/${GUIDE_TOKEN}`,
    pdfUrl: `/api/public/guides/${GUIDE_TOKEN}/pdf`,
  },
}

function mockFetch(response: { ok: boolean; status: number; data: unknown }) {
  return vi.fn(() =>
    Promise.resolve({
      ok: response.ok,
      status: response.status,
      json: () => Promise.resolve(response.data),
    }),
  ) as unknown as typeof fetch
}

describe('SupplierPortalClient', () => {
  beforeEach(() => {
    globalThis.fetch = mockFetch({ ok: true, status: 200, data: VIEW })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('shows the loading state while fetching', () => {
    globalThis.fetch = vi.fn(() => new Promise(() => {})) as unknown as typeof fetch
    render(<SupplierPortalClient token={TOKEN} />)
    expect(screen.getByText('LOADING')).toBeTruthy()
  })

  it('loads the public portal and renders the shared dashboard', async () => {
    render(<SupplierPortalClient token={TOKEN} />)

    expect(await screen.findByText('BIDFOOD')).toBeTruthy()
    expect(screen.getByText('AKARANA WATERFRONT · SUPPLIER PORTAL')).toBeTruthy()
    expect(screen.getByText('ORDERING & DELIVERY TERMS')).toBeTruthy()
    expect(screen.getByText('SPECIAL DELIVERY DAYS')).toBeTruthy()
    expect(screen.getByText('NO DELIVERY')).toBeTruthy()
    expect(screen.getByText('OPEN DELIVERY GUIDE')).toBeTruthy()
    expect(globalThis.fetch).toHaveBeenCalledWith(`/api/public/suppliers/${TOKEN}`)
  })

  it('shows the LINK NOT AVAILABLE state for an invalid, revoked or inactive link', async () => {
    globalThis.fetch = mockFetch({ ok: false, status: 404, data: { error: 'Not found' } })
    render(<SupplierPortalClient token={TOKEN} />)

    await waitFor(() => expect(screen.getByText('LINK NOT AVAILABLE')).toBeTruthy())
    expect(screen.getByText(/THIS LINK HAS BEEN DISABLED/)).toBeTruthy()
    expect(screen.queryByText('OPEN DELIVERY GUIDE')).toBeNull()
  })

  it('shows the LINK NOT AVAILABLE state when the request fails', async () => {
    globalThis.fetch = vi.fn(() => Promise.reject(new Error('OFFLINE'))) as unknown as typeof fetch
    render(<SupplierPortalClient token={TOKEN} />)

    await waitFor(() => expect(screen.getByText('LINK NOT AVAILABLE')).toBeTruthy())
  })
})
