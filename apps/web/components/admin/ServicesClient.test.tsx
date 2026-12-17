import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ServicesClient } from './ServicesClient'

function json(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response
}

const SERVICE = {
  id: 'svc1',
  name: 'FRIDAY MENU',
  description: null,
  wooCategoryId: null,
  wooCategoryName: null,
  requiresBooking: false,
  isActive: true,
  bookingIntervalMinutes: 15,
  bookableTimes: null,
  slots: [{ id: 'slot1', dayOfWeek: 5, startTime: '17:00', endTime: '21:00', maxCovers: 20 }],
  exceptions: [],
  menus: [{ id: 'm1', name: 'LUNCH' }],
  tablePlanSetup: null,
  venue: { id: 'v1', name: 'TEST VENUE' },
  _count: { orders: 0 },
}

const VENUE_MENUS = [
  { id: 'm1', name: 'LUNCH' },
  { id: 'm2', name: 'DINNER' },
]

function mockFetch(options: { menus: 'ok' | 'forbidden' }) {
  let savedBody: Record<string, unknown> | null = null
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (init?.method === 'PUT') {
      savedBody = JSON.parse(String(init.body)) as Record<string, unknown>
      return json({ id: 'svc1' })
    }
    if (url.startsWith('/api/admin/services')) return json([SERVICE])
    if (url.startsWith('/api/admin/floorplan-setups')) return json([])
    if (url.startsWith('/api/admin/menus')) {
      if (options.menus === 'forbidden') {
        return { ok: false, status: 403, json: async () => ({ error: 'Forbidden' }) } as unknown as Response
      }
      return json(VENUE_MENUS)
    }
    return { ok: false, status: 404, json: async () => ({}) } as unknown as Response
  })
  vi.stubGlobal('fetch', fetchMock)
  return { fetchMock, savedBody: () => savedBody }
}

describe('ServicesClient attached menus (#471)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('renders venue menus, shows the card menu line, and saves menuIds', async () => {
    const { savedBody } = mockFetch({ menus: 'ok' })
    render(<ServicesClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(await screen.findByText(/1 MENU: LUNCH/)).toBeTruthy()

    fireEvent.click(screen.getByText('FRIDAY MENU').closest('button') as HTMLButtonElement)

    const lunch = await screen.findByRole('checkbox', { name: 'LUNCH' })
    expect((lunch as HTMLInputElement).checked).toBe(true)
    const dinner = screen.getByRole('checkbox', { name: 'DINNER' })
    expect((dinner as HTMLInputElement).checked).toBe(false)

    fireEvent.click(dinner)
    fireEvent.click(screen.getByRole('button', { name: 'SAVE SERVICE' }))

    await waitFor(() => expect(savedBody()).not.toBeNull())
    expect(savedBody()?.name).toBe('FRIDAY MENU')
    expect(savedBody()?.menuIds).toEqual(['m1', 'm2'])
  })

  it('fails soft when the venue menu list is 403 — existing attachments are not wiped', async () => {
    const { savedBody, fetchMock } = mockFetch({ menus: 'forbidden' })
    render(<ServicesClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(await screen.findByText(/1 MENU: LUNCH/)).toBeTruthy()
    fireEvent.click(screen.getByText('FRIDAY MENU').closest('button') as HTMLButtonElement)

    expect((await screen.findByTestId('menus-unavailable')).textContent).toMatch(/LEFT UNCHANGED/i)
    expect(screen.queryByRole('checkbox')).toBeNull()

    // Saving only the listed fields (no menu edits on screen) works.
    fireEvent.click(screen.getByRole('button', { name: 'SAVE SERVICE' }))

    await waitFor(() => expect(savedBody()).not.toBeNull())
    expect(savedBody()).not.toHaveProperty('menuIds')
    const menuFetch = fetchMock.mock.calls.find(([url]) => String(url).startsWith('/api/admin/menus'))
    expect(menuFetch).toBeTruthy()
  })
})
