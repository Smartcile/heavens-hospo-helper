import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { BookingClient } from './BookingClient'

const deletedBooking = {
  id: 'bk-del-1',
  date: '2026-08-14',
  startTime: '19:30',
  endTime: '21:00',
  partySize: 2,
  contactName: 'SUE LANE',
  contactPhone: null,
  contactEmail: null,
  source: 'WOOCOMMERCE',
  status: 'CONFIRMED',
  notes: null,
  deletedAt: '2026-08-10T08:00:00.000Z',
  tables: [{ id: 'bt1', setupItem: { id: 'tbl-24', assignedNumber: '24', label: null } }],
  service: { id: 'svc1', name: 'DINNER' },
  orders: [],
}

describe('BookingClient room picker', () => {
  const activeBooking = {
    ...deletedBooking,
    id: 'bk-1',
    deletedAt: null,
    areaId: null,
  }

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const res = (data: unknown) => ({ ok: true, json: async () => data }) as Response
      if (url === '/api/admin/venues') return res([{ id: 'v1', name: 'TEST VENUE' }])
      if (url.startsWith('/api/admin/areas')) return res({ areas: [{ id: 'shared-room', name: 'SHARED ROOM' }] })
      if (url.startsWith('/api/admin/services')) return res([])
      if (url.includes('deleted=1')) return res([])
      if (url.startsWith('/api/admin/booking-tables')) return res({ tables: [], bookings: [] })
      if (url.startsWith('/api/admin/bookings?date=')) return res([activeBooking])
      if (url.startsWith('/api/admin/bookings/bk-1') && init?.method === 'PUT') return res(activeBooking)
      return res({})
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('seeds the selected date from the ?date= deep link (#306)', async () => {
    window.history.pushState({}, '', '/admin/ops?tab=bookings&date=2026-12-12')
    try {
      render(<BookingClient role="ADMIN" sessionVenueId="v1" sub="diary" />)
      await waitFor(() =>
        expect(
          vi
            .mocked(global.fetch)
            .mock.calls.some(([input]) => String(input).includes('date=2026-12-12')),
        ).toBe(true),
      )
    } finally {
      window.history.pushState({}, '', '/')
    }
  })

  it('lists shared rooms and sends the selected room when saving an edit', async () => {
    render(<BookingClient role="ADMIN" sessionVenueId="v1" sub="diary" />)

    fireEvent.click(await screen.findByText('SUE LANE'))
    const room = await screen.findByLabelText('Room')
    expect(screen.getByText('SHARED ROOM')).toBeTruthy()

    fireEvent.change(room, { target: { value: 'shared-room' } })
    fireEvent.click(screen.getByText('SAVE'))

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/admin/bookings/bk-1',
        expect.objectContaining({
          method: 'PUT',
          body: expect.stringContaining('"areaId":"shared-room"'),
        }),
      )
    })
  })
})

describe('BookingClient room occupancy (#305)', () => {
  const activeBooking = {
    ...deletedBooking,
    id: 'bk-1',
    deletedAt: null,
    areaId: null,
  }

  const BLOCK_BODY = {
    error: 'ROOM BLOCKED — SHARED ROOM',
    code: 'ROOM_BLOCKED',
    canOverride: true,
    blockers: [
      {
        source: 'IVVY',
        id: 'ce1',
        roomId: 'shared-room',
        roomName: 'SHARED ROOM',
        title: 'SMITH WEDDING',
        startsAt: '2026-08-14 18:00',
        endsAt: '2026-08-14 23:00',
        allDay: false,
        href: '/admin/calendar',
      },
    ],
  }

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let puts = 0
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const res = (data: unknown, ok = true, status = 200) =>
        ({ ok, status, json: async () => data }) as Response
      if (url === '/api/admin/venues') return res([{ id: 'v1', name: 'TEST VENUE' }])
      if (url.startsWith('/api/admin/areas')) return res({ areas: [{ id: 'shared-room', name: 'SHARED ROOM' }] })
      if (url.startsWith('/api/admin/services')) return res([])
      if (url.includes('deleted=1')) return res([])
      if (url.startsWith('/api/admin/booking-tables')) return res({ tables: [], bookings: [] })
      if (url.startsWith('/api/admin/bookings?date=')) return res([activeBooking])
      if (url.startsWith('/api/admin/bookings/bk-1') && init?.method === 'PUT') {
        puts += 1
        // First attempt is blocked; the override retry succeeds.
        return puts === 1 ? res(BLOCK_BODY, false, 409) : res(activeBooking)
      }
      return res({})
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('keeps the modal open on 409 and retries with the override reason', async () => {
    render(<BookingClient role="ADMIN" sessionVenueId="v1" sub="diary" />)

    fireEvent.click(await screen.findByText('SUE LANE'))
    fireEvent.change(await screen.findByLabelText('Room'), { target: { value: 'shared-room' } })
    fireEvent.click(screen.getByText('SAVE'))

    expect(await screen.findByText('ROOM BLOCKED — SHARED ROOM')).toBeTruthy()
    expect(screen.getByText(/SMITH WEDDING/)).toBeTruthy()
    // The edit modal is still open behind the panel.
    expect(screen.getByText('SAVE')).toBeTruthy()

    fireEvent.change(screen.getByLabelText(/REASON \(REQUIRED, MIN 10 CHARACTERS\)/), {
      target: { value: 'APPROVED BY THE OWNER' },
    })
    fireEvent.click(screen.getByText('OVERRIDE AND SAVE'))

    await waitFor(() => {
      const calls = (global.fetch as ReturnType<typeof vi.fn>).mock.calls.filter(
        ([url, init]) => String(url) === '/api/admin/bookings/bk-1' && (init as RequestInit)?.method === 'PUT',
      )
      expect(calls).toHaveLength(2)
      expect(String((calls[1][1] as RequestInit).body)).toContain('"occupancyOverrideReason":"APPROVED BY THE OWNER"')
    })
  })
})

describe('BookingClient table picker (#318)', () => {
  const tableRow = {
    id: 'tbl-1',
    assignedNumber: '1',
    label: null,
    profile: { id: 'prof-1', name: 'SMALL', capacity: 2, colour: null },
    section: null,
    setupId: 's1',
    setupName: 'MAIN',
  }

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      const res = (data: unknown) => ({ ok: true, json: async () => data }) as Response
      if (url === '/api/admin/venues') return res([{ id: 'v1', name: 'TEST VENUE' }])
      if (url.startsWith('/api/admin/areas')) return res({ areas: [] })
      if (url.startsWith('/api/admin/services')) return res([])
      if (url.includes('deleted=1')) return res([])
      if (url.startsWith('/api/admin/booking-tables')) return res({ tables: [tableRow], bookings: [] })
      if (url.startsWith('/api/admin/bookings?date=')) return res([])
      return res({})
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('hides the table picker until a room / setup is chosen', async () => {
    render(<BookingClient role="ADMIN" sessionVenueId="v1" sub="diary" />)

    const newBooking = await screen.findByRole('button', { name: '+ NEW BOOKING' })
    await waitFor(() => expect((newBooking as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(newBooking)

    // The only setup is selected by default, so its tables are pickable (the
    // create modal auto-seats on open, hence either placeholder).
    expect(await screen.findByPlaceholderText(/ADD TABLE|SELECT TABLE/)).toBeTruthy()

    // Choosing NO AUTO-SEAT clears the selection and removes the picker — a
    // table id can never be submitted without its layout.
    fireEvent.change(await screen.findByDisplayValue('MAIN'), { target: { value: '' } })

    await waitFor(() => expect(screen.queryByPlaceholderText(/ADD TABLE|SELECT TABLE/)).toBeNull())
    expect(
      screen.getByText(/CHOOSE A ROOM \/ SETUP TO SELECT TABLES/),
    ).toBeTruthy()
  })
})

describe('BookingClient deleted bookings', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      const res = (data: unknown) => ({ ok: true, json: async () => data }) as Response
      if (url === '/api/admin/venues') return res([{ id: 'v1', name: 'TEST VENUE' }])
      if (url.startsWith('/api/admin/services')) return res([])
      if (url.includes('deleted=1')) return res([deletedBooking])
      if (url.startsWith('/api/admin/booking-tables')) return res({ tables: [], bookings: [] })
      if (url.startsWith('/api/admin/bookings?date=')) return res([])
      if (url.includes('/restore')) return res({ id: 'bk-del-1' })
      return res({})
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('lists deleted bookings when the DELETED fine tab is active and recovers one via the modal', async () => {
    render(<BookingClient role="ADMIN" sessionVenueId="" defaultVenueId="v1" sub="deleted" />)

    expect(await screen.findByText('SUE LANE')).toBeTruthy()
    expect(await screen.findByText('19:30–21:00')).toBeTruthy()

    fireEvent.click(await screen.findByRole('button', { name: 'RECOVER' }))

    // The modal shows the old seating and the restore action.
    expect(screen.getByRole('button', { name: 'RECOVER BOOKING' })).toBeTruthy()
    expect(screen.getByText('OLD TABLES')).toBeTruthy()
    // "24" appears twice: the OLD TABLES readout and the reseat chip.
    expect(screen.getAllByText('24').length).toBeGreaterThan(0)

    fireEvent.click(await screen.findByRole('button', { name: 'RECOVER BOOKING' }))

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/admin/bookings/bk-del-1/restore',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ tableIds: ['tbl-24'] }),
        }),
      )
    })
  })

  it('shows the empty state when no bookings are deleted', async () => {
    vi.mocked(global.fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      const res = (data: unknown) => ({ ok: true, json: async () => data }) as Response
      if (url === '/api/admin/venues') return res([{ id: 'v1', name: 'TEST VENUE' }])
      if (url.startsWith('/api/admin/services')) return res([])
      if (url.includes('deleted=1')) return res([])
      if (url.startsWith('/api/admin/booking-tables')) return res({ tables: [], bookings: [] })
      if (url.startsWith('/api/admin/bookings?date=')) return res([])
      return res({})
    })

    render(<BookingClient role="ADMIN" sessionVenueId="" defaultVenueId="v1" sub="deleted" />)
    expect(await screen.findByText('NO DELETED BOOKINGS')).toBeTruthy()
  })
})

