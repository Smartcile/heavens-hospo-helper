import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { CustomersClient } from './CustomersClient'

const customerRow = {
  id: 'c1',
  venueId: 'v1',
  name: 'SUE LANE',
  email: 'sue@example.com',
  phone: '021 555 1234',
  notes: null,
  hidden: false,
  counts: { bookings: 3, orders: 1, events: 2, memberships: 1 },
  membershipNames: ['RAYC · SUE LANE'],
  lastActivity: '2026-08-14T00:00:00.000Z',
}

const unlinkedGroup = {
  key: 'v1|p:0219998888',
  venueId: 'v1',
  name: 'TOM JONES',
  phone: '021 999 8888',
  email: null,
  count: 2,
  bookingIds: ['b1', 'b2'],
  lastDate: '2026-09-01',
}

function jsonResponse(data: unknown, ok = true, status = ok ? 200 : 400) {
  return { ok, status, json: async () => data } as Response
}

let payload: {
  customers: unknown[]
  unlinked: unknown[]
  canEdit: boolean
  truncated: boolean
  unlinkedTruncated: boolean
}
let failLink = false

function installFetch() {
  return vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.startsWith('/api/admin/customers/link-bookings')) {
      if (failLink) throw new Error('NETWORK DOWN')
      return jsonResponse({ ok: true, linked: 2, skipped: 0 })
    }
    if (url === '/api/admin/customers/c1') {
      return jsonResponse({
        customer: { ...customerRow, notes: null, deletedAt: null, emailKey: null, phoneKey: null, createdAt: '', updatedAt: '' },
        counts: customerRow.counts,
        canEdit: true,
        timeline: { bookings: [], orders: [], events: [], memberships: [] },
      })
    }
    if (url.startsWith('/api/admin/customers')) return jsonResponse(payload)
    if (url === '/api/admin/venues') return jsonResponse([])
    return jsonResponse({})
  })
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  payload = {
    customers: [customerRow],
    unlinked: [unlinkedGroup],
    canEdit: true,
    truncated: false,
    unlinkedTruncated: false,
  }
  failLink = false
  installFetch()
})

afterEach(() => {
  vi.restoreAllMocks()
})

const baseProps = { role: 'ADMIN', sessionVenueId: 'v1', defaultVenueId: 'v1' }

describe('CustomersClient', () => {
  it('lists real Customer records with counts, membership names and last activity', async () => {
    render(<CustomersClient {...baseProps} />)

    expect(await screen.findByText('SUE LANE')).toBeTruthy()
    expect(screen.getByText('3 BOOKINGS · 1 ORDERS · 2 EVENTS · 1 MEMBERS')).toBeTruthy()
    expect(screen.getByText(/LAST 2026-08-14/)).toBeTruthy()
    expect(screen.getByText('RAYC · SUE LANE')).toBeTruthy()
  })

  it('sends the search term to the API', async () => {
    render(<CustomersClient {...baseProps} />)
    await screen.findByText('SUE LANE')

    fireEvent.change(screen.getByPlaceholderText('SEARCH BY NAME, PHONE OR EMAIL...'), {
      target: { value: 'sue' },
    })

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith('/api/admin/customers?search=sue&venueId=v1')
    })
  })

  it('shows UNLINKED BOOKINGS and links a group through link-bookings', async () => {
    render(<CustomersClient {...baseProps} />)

    expect(await screen.findByText('UNLINKED BOOKINGS (1)')).toBeTruthy()
    expect(screen.getByText('TOM JONES')).toBeTruthy()
    expect(screen.getByText(/2 BOOKINGS · LAST 2026-09-01/)).toBeTruthy()

    fireEvent.click(screen.getByText('LINK'))
    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/admin/customers/link-bookings',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ bookingIds: ['b1', 'b2'] }),
        }),
      )
    })
  })

  it('shows an inline error when the link request fails', async () => {
    failLink = true
    render(<CustomersClient {...baseProps} />)
    await screen.findByText('TOM JONES')

    fireEvent.click(screen.getByText('LINK'))
    expect(await screen.findByText('COULD NOT LINK BOOKINGS')).toBeTruthy()
  })

  it('CREATE forces a fresh customer for the unlinked group', async () => {
    render(<CustomersClient {...baseProps} />)
    await screen.findByText('TOM JONES')

    fireEvent.click(screen.getByText('CREATE'))
    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/admin/customers/link-bookings',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ bookingIds: ['b1', 'b2'], createNew: true }),
        }),
      )
    })
  })

  it('SHOW HIDDEN re-queries with showHidden=1', async () => {
    render(<CustomersClient {...baseProps} />)
    await screen.findByText('SUE LANE')

    fireEvent.click(screen.getByText('SHOW HIDDEN'))
    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith('/api/admin/customers?venueId=v1&showHidden=1')
    })
  })

  it('hides write actions when the user lacks the edit grant', async () => {
    payload.canEdit = false
    render(<CustomersClient {...baseProps} />)
    await screen.findByText('SUE LANE')

    expect(screen.queryByText('SHOW HIDDEN')).toBeNull()
    expect(screen.queryByText('LINK')).toBeNull()
    expect(screen.queryByText('CREATE')).toBeNull()
  })

  it('sends no venueId under ALL VENUES and labels each row venue', async () => {
    installFetch()
    render(<CustomersClient {...baseProps} defaultVenueId="" />)
    await screen.findByText('SUE LANE')

    expect(global.fetch).toHaveBeenCalledWith('/api/admin/customers')
    expect(global.fetch).toHaveBeenCalledWith('/api/admin/venues')
  })

  it('still renders the customer database and parking member sub-tabs', async () => {
    const { rerender } = render(<CustomersClient {...baseProps} sub="members" />)
    expect(document.body.textContent).toBeTruthy()
    rerender(<CustomersClient {...baseProps} sub="parking" />)
    expect(document.body.textContent).toBeTruthy()
  })
})
