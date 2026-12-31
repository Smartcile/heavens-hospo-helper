import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { EventShareClient } from '@/components/EventShareClient'
import type { PublicEventView } from '@/lib/event-share'

const VIEW: PublicEventView = {
  name: 'SMITH WEDDING',
  eventType: 'WEDDING',
  status: 'CONFIRMED',
  eventDate: '2026-11-14',
  startTime: '16:00',
  endTime: '23:00',
  guestCount: 96,
  diningStyle: 'PLATED',
  venueName: 'AKARANA EATERY',
  contactName: 'JANE SMITH',
  menuName: 'WEDDING MENU',
  setupName: 'WEDDING RECEPTION',
  blocks: [
    { id: 'b1', type: 'TIMELINE', label: 'RUN SHEET', fields: [], title: null, config: { rows: [{ time: '18:00', label: 'MAINS' }] } },
    { id: 'b2', type: 'MENU_SELECTION', label: 'MENU SELECTION', fields: [], title: null, config: { items: [{ menuItemId: 'm1', qty: 2 }] } },
  ],
  menuItems: [{ id: 'm1', name: 'ROAST LAMB' }],
  totals: {
    subtotal: 85,
    deposit: 50,
    balance: 35,
    lines: [{ menuItemId: 'm1', name: 'ROAST LAMB', qty: 2, unit: 'EACH', unitPrice: 42.5, total: 85 }],
  },
  approvedAt: null,
  approvedByName: null,
  requests: [],
}

function mockFetch(getOk = true) {
  return vi.fn((url: string) => {
    if (String(url).endsWith('/request')) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ id: 'r1' }) })
    }
    if (!getOk) return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) })
    return Promise.resolve({ ok: true, json: () => Promise.resolve(VIEW) })
  }) as unknown as typeof fetch
}

describe('EventShareClient', () => {
  beforeEach(() => { globalThis.fetch = mockFetch() })
  afterEach(() => { vi.restoreAllMocks() })

  it('renders the event, its blocks and the pricing summary', async () => {
    render(<EventShareClient token="tok" />)
    await waitFor(() => expect(screen.getByText('SMITH WEDDING')).toBeTruthy())
    expect(screen.getByText('AKARANA EATERY')).toBeTruthy()
    // The menu block resolves the item id to its name (it also appears in the
    // order summary, so allow more than one match).
    expect(screen.getAllByText(/ROAST LAMB/).length).toBeGreaterThan(0)
    expect(screen.getByText('$35.00')).toBeTruthy()
  })

  it('shows the unavailable state for a dead link', async () => {
    globalThis.fetch = mockFetch(false)
    render(<EventShareClient token="tok" />)
    await waitFor(() => expect(screen.getByText('LINK NOT AVAILABLE')).toBeTruthy())
  })

  it('renders the unit, yield and grouped subtotals for a platter line', async () => {
    const platterView: PublicEventView = {
      ...VIEW,
      blocks: [],
      menuItems: [{ id: 'pl1', name: 'ANTIPASTO' }],
      totals: {
        subtotal: 195,
        deposit: 0,
        balance: 195,
        byUnit: { EACH: 0, PER_PERSON: 0, PER_PLATTER: 195 },
        lines: [
          {
            menuItemId: 'pl1',
            name: 'ANTIPASTO',
            qty: 3,
            unit: 'PER_PLATTER',
            unitPrice: 65,
            total: 195,
            servesMin: 4,
            servesMax: 6,
          },
        ],
      },
    }
    globalThis.fetch = vi.fn(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve(platterView) }),
    ) as unknown as typeof fetch

    render(<EventShareClient token="tok" />)
    await waitFor(() => expect(screen.getByText('SMITH WEDDING')).toBeTruthy())
    expect(screen.getByText(/3 PLATTERS · SERVES 4-6/)).toBeTruthy()
    expect(screen.getByText('PER PLATTER')).toBeTruthy()
  })

  it('uses the guest count for a PER_PERSON block item and resolves a package name', async () => {
    const view: PublicEventView = {
      ...VIEW,
      guestCount: 96,
      menuItems: [
        { id: 'm1', name: 'SET MENU' },
        { id: 'pkg1', name: 'WEDDING PACKAGE' },
      ],
      blocks: [
        {
          id: 'b1',
          type: 'MENU_SELECTION',
          label: 'MENU SELECTION',
          fields: [],
          title: null,
          config: {
            items: [
              { menuItemId: 'm1', qty: 1, unit: 'PER_PERSON' },
              { packageId: 'pkg1', qty: 1, unit: 'PER_PERSON' },
            ],
          },
        },
      ],
      totals: {
        subtotal: 9120,
        deposit: 0,
        balance: 9120,
        byUnit: { EACH: 0, PER_PERSON: 9120, PER_PLATTER: 0 },
        lines: [
          {
            menuItemId: 'pkg1',
            packageId: 'pkg1',
            name: 'WEDDING PACKAGE',
            qty: 96,
            unit: 'PER_PERSON',
            unitPrice: 95,
            total: 9120,
          },
        ],
      },
    }
    globalThis.fetch = vi.fn(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve(view) }),
    ) as unknown as typeof fetch

    render(<EventShareClient token="tok" />)
    await waitFor(() => expect(screen.getByText('SMITH WEDDING')).toBeTruthy())

    // The block item follows the guest count too (not "1 PERSON").
    expect(screen.getAllByText(/96 PEOPLE/).length).toBeGreaterThanOrEqual(2)
    expect(screen.queryByText('ITEM')).toBeNull()
    expect(screen.getAllByText(/WEDDING PACKAGE/).length).toBeGreaterThan(0)
  })

  it('lists a PER_PERSON block item as 0 people when the event has 0 guests', async () => {
    const view: PublicEventView = {
      ...VIEW,
      guestCount: 0,
      menuItems: [{ id: 'set', name: 'SET MENU' }],
      blocks: [
        {
          id: 'b1',
          type: 'MENU_SELECTION',
          label: 'MENU SELECTION',
          fields: [],
          title: null,
          config: { items: [{ menuItemId: 'set', qty: 1, unit: 'PER_PERSON' }] },
        },
      ],
      totals: { subtotal: 0, deposit: 0, balance: 0, lines: [] },
    }
    globalThis.fetch = vi.fn(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve(view) }),
    ) as unknown as typeof fetch

    render(<EventShareClient token="tok" />)
    await waitFor(() => expect(screen.getByText('SMITH WEDDING')).toBeTruthy())

    expect(screen.getByText(/0 PEOPLE/)).toBeTruthy()
    expect(screen.queryByText(/1 PERSON/)).toBeNull()
    expect(screen.getAllByText('$0.00').length).toBeGreaterThan(0)
  })

  it('renders the choice picks and their upcharge on the package line', async () => {
    const view: PublicEventView = {
      ...VIEW,
      blocks: [],
      guestCount: 10,
      totals: {
        subtotal: 1030,
        deposit: 0,
        balance: 1030,
        byUnit: { EACH: 0, PER_PERSON: 1030, PER_PLATTER: 0 },
        lines: [
          {
            menuItemId: 'menu1',
            packageId: 'menu1',
            name: 'WEDDING SET MENU',
            qty: 10,
            unit: 'PER_PERSON',
            unitPrice: 103,
            total: 1030,
            choices: [
              { groupId: 'g-main', groupName: 'MAIN', choiceId: 'lamb', choiceName: 'LAMB', priceDelta: 8 },
              {
                groupId: 'g-fries',
                groupName: 'FRIES',
                choiceId: 'no-fries',
                choiceName: 'NO FRIES',
                priceDelta: -2,
              },
            ],
          },
        ],
      },
    }
    globalThis.fetch = vi.fn(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve(view) }),
    ) as unknown as typeof fetch

    render(<EventShareClient token="tok" />)
    await waitFor(() => expect(screen.getByText('SMITH WEDDING')).toBeTruthy())
    expect(screen.getByText(/10 PEOPLE · \$103\.00\/HEAD/)).toBeTruthy()
    expect(screen.getByText('MAIN: LAMB')).toBeTruthy()
    expect(screen.getByText('+$8.00')).toBeTruthy()
    expect(screen.getByText('FRIES: NO FRIES')).toBeTruthy()
    expect(screen.getByText('-$2.00')).toBeTruthy()
  })

  it('refuses to send an empty edit request', async () => {
    render(<EventShareClient token="tok" />)
    await waitFor(() => expect(screen.getByText('SMITH WEDDING')).toBeTruthy())
    fireEvent.click(screen.getByText('SEND REQUEST'))
    expect(screen.getByText('PLEASE DESCRIBE THE CHANGE YOU NEED')).toBeTruthy()
    const calls = (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls
    expect(calls.some((c) => String(c[0]).endsWith('/request'))).toBe(false)
  })

  it('posts an edit request with the message and kind', async () => {
    render(<EventShareClient token="tok" />)
    await waitFor(() => expect(screen.getByText('SMITH WEDDING')).toBeTruthy())

    fireEvent.change(screen.getByPlaceholderText('COULD WE ADD TWO MORE VEGETARIAN MAINS?'), {
      target: { value: 'ADD TWO VEGAN MAINS' },
    })
    fireEvent.click(screen.getByText('SEND REQUEST'))

    await waitFor(() => {
      const calls = (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls
      const post = calls.find((c) => String(c[0]).endsWith('/request'))
      expect(post).toBeTruthy()
      expect(JSON.parse((post![1] as { body: string }).body)).toMatchObject({
        kind: 'EDIT',
        message: 'ADD TWO VEGAN MAINS',
      })
    })
  })
})
