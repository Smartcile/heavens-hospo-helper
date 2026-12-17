import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))

import { MenusClient } from './MenusClient'

function json(data: unknown): Response {
  return { ok: true, status: 200, json: async () => data } as unknown as Response
}

const MENU_BASE = {
  id: 'm1',
  name: 'LUNCH',
  description: null,
  minPax: null,
  maxPax: null,
  isActive: true,
  wooCategoryId: null,
  groups: [],
  items: [],
}

function mockMenus(menus: unknown[]) {
  vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.startsWith('/api/admin/menus/options')) return json({ products: [], inventory: [] })
    return json(menus)
  })
}

describe('MenusClient — ALL VENUES', () => {
  afterEach(() => vi.restoreAllMocks())

  it('disables IMPORT MENU and + NEW MENU without an active venue', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.startsWith('/api/admin/menus/options')) return json({ products: [], inventory: [] })
      return json([])
    })

    render(<MenusClient role="ADMIN" sessionVenueId="home" defaultVenueId="" />)

    const importButton = await screen.findByRole('button', { name: '⬆ IMPORT MENU' })
    expect((importButton as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '+ NEW MENU' }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('MenusClient serving hours (#470)', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('shows the serving summary and an amber CLOSED NOW · OPENS badge outside hours', async () => {
    // 2026-11-12 is a Thursday; 20:00 UTC in the UTC venue timezone.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-12T20:00:00.000Z'))
    mockMenus([
      {
        ...MENU_BASE,
        id: 'lunch',
        name: 'LUNCH',
        servingWindows: [{ dayOfWeek: 4, fromTime: '11:30', toTime: '14:30' }],
      },
      { ...MENU_BASE, id: 'drinks', name: 'DRINKS' },
    ])

    render(
      <MenusClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" venueTimezone="UTC" />,
    )

    expect(await screen.findByText('SERVING THU 11:30–14:30')).toBeTruthy()
    expect(screen.getByText('CLOSED NOW · OPENS THU 11:30')).toBeTruthy()
    expect(screen.getByText('ALWAYS AVAILABLE')).toBeTruthy()
  })

  it('omits the CLOSED NOW badge while the menu is inside its serving window', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-12T20:00:00.000Z'))
    mockMenus([
      {
        ...MENU_BASE,
        servingWindows: [{ dayOfWeek: 4, fromTime: '19:00', toTime: '22:00' }],
      },
    ])

    render(
      <MenusClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" venueTimezone="UTC" />,
    )

    expect(await screen.findByText('SERVING THU 19:00–22:00')).toBeTruthy()
    expect(screen.queryByText(/CLOSED NOW/)).toBeNull()
  })
})
