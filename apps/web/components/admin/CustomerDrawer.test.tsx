import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { CustomerDrawer } from './CustomerDrawer'

const celebrationMocks = vi.hoisted(() => ({ calls: [] as Record<string, unknown>[] }))
const reviewRequestMocks = vi.hoisted(() => ({ calls: [] as Record<string, unknown>[] }))

vi.mock('@/components/admin/CelebrationCardModal', () => ({
  CelebrationCardModal: (props: Record<string, unknown>) => {
    celebrationMocks.calls.push(props)
    return null
  },
}))

vi.mock('@/components/admin/ReviewRequestModal', () => ({
  ReviewRequestModal: (props: Record<string, unknown>) => {
    reviewRequestMocks.calls.push(props)
    return null
  },
}))

const detail = {
  customer: {
    id: 'c1',
    venueId: 'v1',
    name: 'SUE LANE',
    email: 'sue@example.com',
    phone: '021 555 1234',
    notes: null,
    hidden: false,
    counts: { bookings: 1, orders: 1, events: 1, memberships: 1 },
    lastActivity: null,
    membershipNames: [],
    deletedAt: null,
    emailKey: 'sue@example.com',
    phoneKey: '0215551234',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  counts: { bookings: 1, orders: 1, events: 1, memberships: 1 },
  canEdit: true,
  canCelebrate: true,
  canRequestReview: true,
  timeline: {
    bookings: [
      {
        id: 'b1',
        date: '2026-08-14',
        startTime: '19:30',
        endTime: '21:00',
        partySize: 2,
        status: 'CONFIRMED',
        source: 'PHONE',
        notes: null,
      },
    ],
    orders: [
      {
        id: 'o1',
        ref: 'M-0001',
        source: 'MANUAL',
        serviceDate: '2026-08-15',
        serviceTime: '18:00',
        opStatus: 'CONFIRMED',
        status: 'PROCESSING',
        totalAmount: 42,
        partySize: 2,
        fulfillmentType: 'DINE_IN',
      },
    ],
    events: [
      {
        id: 'e1',
        name: 'BIRTHDAY',
        eventDate: '2026-09-01',
        startTime: '18:00',
        endTime: '22:00',
        status: 'DRAFT',
        guestCount: 20,
      },
    ],
    memberships: [
      {
        id: 'm1',
        membershipNumber: '444',
        firstName: 'Sue',
        lastName: 'Lane',
        groupName: 'RAYC',
        isActive: true,
        source: 'MANUAL',
      },
    ],
  },
}

const mergeCandidate = {
  id: 'c2',
  venueId: 'v1',
  name: 'S LANE',
  email: null,
  phone: '021 555 1234',
  hidden: false,
  counts: { bookings: 0, orders: 0, events: 0, memberships: 0 },
  membershipNames: [],
  lastActivity: null,
}

function response(data: unknown, ok = true, status = ok ? 200 : 400) {
  return { ok, status, json: async () => data } as Response
}

let mockDetail: typeof detail = detail
let failUrlFragment: string | null = null

function installFetch() {
  return vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (failUrlFragment && url.includes(failUrlFragment)) {
      throw new Error('NETWORK DOWN')
    }
    const method = init?.method ?? 'GET'
    if (url === '/api/admin/customers/c1' && method === 'GET') return response(mockDetail)
    if (url === '/api/admin/customers/c1' && method === 'PUT') return response({ customer: mockDetail.customer })
    if (url === '/api/admin/customers/c1' && method === 'DELETE') return response({ ok: true })
    if (url === '/api/admin/customers/c1/restore') return response({ customer: mockDetail.customer })
    if (url === '/api/admin/customers/c1/links') return response({ ok: true })
    if (url === '/api/admin/customers/merge') return response({ ok: true })
    if (url.startsWith('/api/admin/customers?venueId=')) return response({ customers: [mergeCandidate] })
    if (url.startsWith('/api/admin/customers?search=')) return response({ customers: [] })
    if (url.startsWith('/api/admin/bookings?search=')) {
      return response([
        { id: 'bk-1', date: '2026-08-14T00:00:00.000Z', startTime: '19:30', endTime: '21:00', partySize: 2, status: 'CONFIRMED' },
      ])
    }
    return response({})
  })
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  celebrationMocks.calls.length = 0
  reviewRequestMocks.calls.length = 0
  mockDetail = detail
  failUrlFragment = null
  installFetch()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('CustomerDrawer', () => {
  it('renders nothing when closed', () => {
    render(<CustomerDrawer isOpen={false} onClose={() => {}} customerId="c1" />)
    expect(screen.queryByText('CUSTOMER DETAILS')).toBeNull()
  })

  it('loads the customer detail and renders the unified timeline', async () => {
    render(<CustomerDrawer isOpen onClose={() => {}} customerId="c1" />)

    expect(await screen.findByText('SUE LANE')).toBeTruthy()
    expect(screen.getByText('sue@example.com')).toBeTruthy()
    expect(screen.getByText('1 BOOKINGS · 1 ORDERS · 1 EVENTS · 1 MEMBERSHIPS')).toBeTruthy()
    expect(screen.getByText(/2026-08-14 · 19:30–21:00/)).toBeTruthy()
    expect(screen.getByText(/M-0001 · 2026-08-15 18:00/)).toBeTruthy()
    expect(screen.getByText(/BIRTHDAY · 2026-09-01/)).toBeTruthy()
    expect(screen.getByText(/RAYC · 444/)).toBeTruthy()
  })

  it('merges the current customer into a chosen target after confirmation', async () => {
    const onChanged = vi.fn()
    const onClose = vi.fn()
    render(<CustomerDrawer isOpen onClose={onClose} customerId="c1" onChanged={onChanged} />)
    await screen.findByText('SUE LANE')

    fireEvent.click(screen.getByText('MERGE INTO…'))
    const select = await screen.findByLabelText('MERGE INTO CUSTOMER')
    fireEvent.change(select, { target: { value: 'c2' } })
    fireEvent.click(screen.getByText('NEXT'))

    expect(await screen.findByText(/MERGE SUE LANE INTO S LANE\?/)).toBeTruthy()
    expect(screen.getByText(/THIS MOVES 1 BOOKINGS, 1 ORDERS, 1 EVENTS AND 1 MEMBERSHIPS/)).toBeTruthy()
    fireEvent.click(screen.getByText('CONFIRM MERGE'))

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/admin/customers/merge',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ winnerId: 'c2', loserId: 'c1' }),
        }),
      )
    })
    expect(onChanged).toHaveBeenCalled()
    expect(onClose).toHaveBeenCalled()
  })

  it('unlinks a booking from the timeline', async () => {
    render(<CustomerDrawer isOpen onClose={() => {}} customerId="c1" />)
    await screen.findByText('SUE LANE')

    fireEvent.click(screen.getByLabelText('UNLINK BOOKING 2026-08-14'))
    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/admin/customers/c1/links',
        expect.objectContaining({
          method: 'PATCH',
          body: JSON.stringify({ kind: 'BOOKING', recordId: 'b1' }),
        }),
      )
    })
  })

  it('edits the contact details', async () => {
    render(<CustomerDrawer isOpen onClose={() => {}} customerId="c1" />)
    await screen.findByText('SUE LANE')

    fireEvent.click(screen.getByText('EDIT'))
    fireEvent.change(screen.getByPlaceholderText('EMAIL'), { target: { value: 'new@example.com' } })
    fireEvent.click(screen.getByText('SAVE'))

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/admin/customers/c1',
        expect.objectContaining({
          method: 'PUT',
          body: expect.stringContaining('"email":"new@example.com"'),
        }),
      )
    })
  })

  it('hides the customer after confirmation', async () => {
    const onChanged = vi.fn()
    const onClose = vi.fn()
    render(<CustomerDrawer isOpen onClose={onClose} customerId="c1" onChanged={onChanged} />)
    await screen.findByText('SUE LANE')

    fireEvent.click(screen.getByText('HIDE'))
    expect(screen.getByText(/HIDE SUE LANE\?/)).toBeTruthy()
    fireEvent.click(screen.getByText('CONFIRM HIDE'))

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/admin/customers/c1',
        expect.objectContaining({ method: 'DELETE' }),
      )
    })
    expect(onChanged).toHaveBeenCalled()
    expect(onClose).toHaveBeenCalled()
  })

  it('restores a hidden customer', async () => {
    mockDetail = { ...detail, customer: { ...detail.customer, hidden: true } }
    const onChanged = vi.fn()
    render(<CustomerDrawer isOpen onClose={() => {}} customerId="c1" onChanged={onChanged} />)
    await screen.findByText('SUE LANE')
    expect(screen.getByText('HIDDEN')).toBeTruthy()

    fireEvent.click(screen.getByText('RESTORE'))
    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/admin/customers/c1/restore',
        expect.objectContaining({ method: 'POST' }),
      )
    })
    expect(onChanged).toHaveBeenCalled()
  })

  it('shows an inline error instead of an unhandled rejection when an action fetch fails', async () => {
    render(<CustomerDrawer isOpen onClose={() => {}} customerId="c1" />)
    await screen.findByText('SUE LANE')
    failUrlFragment = '/links'

    fireEvent.click(screen.getByLabelText('UNLINK BOOKING 2026-08-14'))
    expect(await screen.findByText('COULD NOT UNLINK RECORD')).toBeTruthy()
  })

  it('shows an inline error when the merge lookup fetch fails', async () => {
    render(<CustomerDrawer isOpen onClose={() => {}} customerId="c1" />)
    await screen.findByText('SUE LANE')
    failUrlFragment = '/api/admin/customers?venueId='

    fireEvent.click(screen.getByText('MERGE INTO…'))
    expect(await screen.findByText('COULD NOT LOAD CUSTOMERS')).toBeTruthy()
  })

  it('opens the celebration card modal for the customer', async () => {
    render(<CustomerDrawer isOpen onClose={() => {}} customerId="c1" />)
    await screen.findByText('SUE LANE')

    fireEvent.click(screen.getByRole('button', { name: 'CELEBRATION CARD' }))
    await waitFor(() => {
      const open = celebrationMocks.calls.find((c) => c.isOpen === true)
      expect(open).toBeTruthy()
      expect(open?.subject).toMatchObject({
        type: 'CUSTOMER',
        id: 'c1',
        venueId: 'v1',
        name: 'SUE LANE',
        email: 'sue@example.com',
      })
    })
  })

  it('shows CELEBRATION CARD for a view-only manager with gift-card view (no edit grant)', async () => {
    mockDetail = { ...detail, canEdit: false, canCelebrate: true }
    render(<CustomerDrawer isOpen onClose={() => {}} customerId="c1" />)
    await screen.findByText('SUE LANE')

    expect(screen.queryByRole('button', { name: 'EDIT' })).toBeNull()
    const celebrate = screen.getByRole('button', { name: 'CELEBRATION CARD' })
    fireEvent.click(celebrate)
    await waitFor(() => {
      expect(celebrationMocks.calls.some((c) => c.isOpen === true)).toBe(true)
    })
  })

  it('hides CELEBRATION CARD when performance.giftcards.view is absent', async () => {
    mockDetail = { ...detail, canEdit: true, canCelebrate: false }
    render(<CustomerDrawer isOpen onClose={() => {}} customerId="c1" />)
    await screen.findByText('SUE LANE')

    expect(screen.getByRole('button', { name: 'EDIT' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'CELEBRATION CARD' })).toBeNull()
  })

  it('opens the review request modal for the customer', async () => {
    render(<CustomerDrawer isOpen onClose={() => {}} customerId="c1" />)
    await screen.findByText('SUE LANE')

    fireEvent.click(screen.getByRole('button', { name: 'REVIEW REQUEST' }))
    await waitFor(() => {
      const open = reviewRequestMocks.calls.find((call) => call.isOpen === true)
      expect(open).toBeTruthy()
      expect(open?.subject).toMatchObject({
        venueId: 'v1',
        customerId: 'c1',
        name: 'SUE LANE',
        email: 'sue@example.com',
        phone: '021 555 1234',
      })
    })
  })

  it('hides REVIEW REQUEST without the feedback.requests.manage grant', async () => {
    mockDetail = { ...detail, canRequestReview: false }
    render(<CustomerDrawer isOpen onClose={() => {}} customerId="c1" />)
    await screen.findByText('SUE LANE')
    expect(screen.queryByRole('button', { name: 'REVIEW REQUEST' })).toBeNull()
  })

  it('falls back to the contact search for an unlinked booking', async () => {
    render(<CustomerDrawer isOpen onClose={() => {}} name="SUE LANE" phone="021 555 1234" venueId="v1" />)

    expect(await screen.findByText('NO CUSTOMER RECORD — LINK THIS CONTACT FROM CUSTOMERS.')).toBeTruthy()
    expect(screen.getByText('SUE LANE')).toBeTruthy()
    expect(screen.getByText(/19:30–21:00/)).toBeTruthy()
    expect(global.fetch).toHaveBeenCalledWith('/api/admin/customers?search=021+555+1234&venueId=v1')
    expect(global.fetch).toHaveBeenCalledWith('/api/admin/bookings?search=021+555+1234&venueId=v1')
  })
})
