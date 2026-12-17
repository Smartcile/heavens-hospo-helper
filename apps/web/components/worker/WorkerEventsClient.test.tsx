import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { WorkerEventsClient } from './WorkerEventsClient'

const EVENT = {
  id: 'e1',
  name: 'SMITH WEDDING',
  eventType: 'WEDDING',
  status: 'CONFIRMED',
  eventDate: '2026-12-12T00:00:00.000Z',
  startTime: '18:00',
  endTime: '22:00',
  guestCount: 80,
  diningStyle: 'PLATED',
  contactName: 'SMITH',
  contactEmail: null,
  contactPhone: null,
  menuId: null,
  serviceId: null,
  setupId: null,
  depositAmount: null,
  paymentStatus: 'UNPAID',
  notes: null,
  blocks: [],
}

const BLOCK = {
  error: 'ROOM BLOCKED — ROOM A',
  code: 'ROOM_BLOCKED',
  canOverride: false,
  blockers: [
    {
      source: 'BOOKING',
      id: 'b1',
      roomId: 'a1',
      roomName: 'ROOM A',
      title: 'JONES',
      startsAt: '2026-12-12 19:00',
      endsAt: '2026-12-12 21:00',
      allDay: false,
      href: '/admin/ops?tab=bookings',
    },
  ],
}

beforeEach(() => {
  vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url === '/api/worker/events' && (init?.method ?? 'GET') === 'GET') {
      return { ok: true, json: async () => [EVENT] } as Response
    }
    if (url === '/api/worker/events/refs') {
      return {
        ok: true,
        json: async () => ({ menus: [], menuItems: [], services: [], setups: [], blockDefs: [] }),
      } as Response
    }
    if (url === '/api/worker/events/e1' && init?.method === 'PUT') {
      return { ok: false, status: 409, json: async () => BLOCK } as Response
    }
    return { ok: true, json: async () => ({}) } as Response
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('WorkerEventsClient room occupancy (#305)', () => {
  it('shows the blocker list with no override control and keeps the draft open', async () => {
    render(<WorkerEventsClient />)

    fireEvent.click(await screen.findByText('EVENTS'))
    fireEvent.click(await screen.findByText('SMITH WEDDING'))
    fireEvent.click(await screen.findByText('SAVE'))

    expect(await screen.findByText('ROOM BLOCKED — ROOM A')).toBeTruthy()
    expect(screen.getByText(/JONES/)).toBeTruthy()
    expect(screen.queryByText('OVERRIDE AND SAVE')).toBeNull()
    expect(screen.queryByLabelText(/REASON/)).toBeNull()
    // The phone editor is still behind the panel.
    expect(screen.getByText('SAVE')).toBeTruthy()

    const calls = (global.fetch as ReturnType<typeof vi.fn>).mock.calls
    expect(calls.some(([url]) => String(url).endsWith('/blocks'))).toBe(false)
  })

  it('clears the blocker panel with CANCEL', async () => {
    render(<WorkerEventsClient />)

    fireEvent.click(await screen.findByText('EVENTS'))
    fireEvent.click(await screen.findByText('SMITH WEDDING'))
    fireEvent.click(await screen.findByText('SAVE'))
    expect(await screen.findByText('ROOM BLOCKED — ROOM A')).toBeTruthy()

    fireEvent.click(screen.getByText('CANCEL'))
    await waitFor(() => expect(screen.queryByText('ROOM BLOCKED — ROOM A')).toBeNull())
  })
})

describe('WorkerEventsClient equipment / packing list (#463)', () => {
  it('renders the derived packing rows from the order refs', async () => {
    vi.restoreAllMocks()
    const packingEvent = {
      ...EVENT,
      guestCount: 20,
      blocks: [
        {
          id: 'm',
          type: 'MENU_SELECTION',
          title: null,
          config: { items: [{ menuItemId: 'set', qty: 1, unit: 'PER_PERSON' }] },
          sortOrder: 0,
        },
        { id: 'p', type: 'PACKING_LIST', title: null, config: {}, sortOrder: 1 },
      ],
    }
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/worker/events') {
        return { ok: true, json: async () => [packingEvent] } as Response
      }
      if (url === '/api/worker/events/refs') {
        return {
          ok: true,
          json: async () => ({
            menus: [],
            menuItems: [
              {
                id: 'set',
                name: 'SET MENU',
                price: 95,
                pricingMode: 'PER_PERSON',
                equipment: [
                  {
                    inventoryItemId: 'i-napkin',
                    name: 'NAPKIN',
                    unit: 'EA',
                    qty: 1,
                    note: null,
                    qtyBasis: 'PER_UNIT',
                  },
                ],
              },
            ],
            services: [],
            setups: [],
            blockDefs: [],
            venueTimezone: 'UTC',
          }),
        } as Response
      }
      return { ok: true, json: async () => ({}) } as Response
    })

    render(<WorkerEventsClient />)
    fireEvent.click(await screen.findByText('EVENTS'))
    fireEvent.click(await screen.findByText('SMITH WEDDING'))
    fireEvent.click(screen.getByRole('button', { name: '▸ EQUIPMENT / PACKING' }))

    expect(await screen.findByText('NAPKIN')).toBeTruthy()
    expect(screen.getByText('× 20')).toBeTruthy()
  })
})

describe('WorkerEventsClient menu serving warning (#470)', () => {
  it('warns when the bound menu is outside its serving hours without blocking the editor', async () => {
    vi.restoreAllMocks()
    const servingEvent = { ...EVENT, menuId: 'm1' }
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/worker/events') {
        return { ok: true, json: async () => [servingEvent] } as Response
      }
      if (url === '/api/worker/events/refs') {
        return {
          ok: true,
          json: async () => ({
            menus: [
              {
                id: 'm1',
                name: 'DINNER',
                servingWindows: [{ dayOfWeek: 1, fromTime: '11:30', toTime: '14:30' }],
                groups: [],
                items: [],
              },
            ],
            menuItems: [],
            services: [],
            setups: [],
            blockDefs: [],
            venueTimezone: 'UTC',
          }),
        } as Response
      }
      return { ok: true, json: async () => ({}) } as Response
    })

    render(<WorkerEventsClient />)
    fireEvent.click(await screen.findByText('EVENTS'))
    fireEvent.click(await screen.findByText('SMITH WEDDING'))

    expect(await screen.findByText('SERVING MON 11:30–14:30')).toBeTruthy()
    // 2026-12-12 is a Saturday; startTime 18:00 is outside the Monday window.
    expect(screen.getByTestId('menu-serving-warning').textContent).toBe(
      'DINNER IS NOT SERVED AT 18:00 (MON 11:30–14:30)',
    )
  })
})
