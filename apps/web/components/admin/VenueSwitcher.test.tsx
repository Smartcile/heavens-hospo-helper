import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { VenueSwitcher } from './VenueSwitcher'
import { ALL_VENUES } from '@/lib/active-venue'

const VENUES = [
  { id: 'v1', name: 'ONE' },
  { id: 'v2', name: 'TWO' },
]

function mockFetch(scope: { mode: 'ALL' | 'VENUE'; venueId: string | null; venueName: string | null }) {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      if (url === '/api/admin/venues') {
        return Promise.resolve({ ok: true, json: async () => VENUES })
      }
      if (url === '/api/admin/active-venue') {
        return Promise.resolve({ ok: true, json: async () => scope })
      }
      return Promise.resolve({ ok: true, json: async () => ({}) })
    }),
  )
}

beforeEach(() => {
  vi.unstubAllGlobals()
})

describe('VenueSwitcher', () => {
  it('renders the server-resolved ALL scope for an admin (it persists across reloads)', async () => {
    mockFetch({ mode: 'ALL', venueId: null, venueName: null })
    render(
      <VenueSwitcher role="ADMIN" venueId="v1" defaultVenueId="v1" availableVenueIds={['v1', 'v2']} />,
    )

    const select = await screen.findByRole('combobox')
    await waitFor(() => expect(select).toHaveValue(ALL_VENUES))
    expect(screen.getByRole('option', { name: 'ALL VENUES' })).toBeInTheDocument()
  })

  it('renders the selected venue for a manager', async () => {
    mockFetch({ mode: 'VENUE', venueId: 'v2', venueName: 'TWO' })
    render(
      <VenueSwitcher role="MANAGER" venueId="v1" defaultVenueId="v2" availableVenueIds={['v1', 'v2']} />,
    )

    const select = await screen.findByRole('combobox')
    await waitFor(() => expect(select).toHaveValue('v2'))
    expect(screen.queryByRole('option', { name: 'ALL VENUES' })).toBeNull()
  })

  it('shows the venue name for a single-venue user', async () => {
    mockFetch({ mode: 'VENUE', venueId: 'v1', venueName: 'ONE' })
    render(
      <VenueSwitcher role="MANAGER" venueId="v1" defaultVenueId="v1" availableVenueIds={['v1']} />,
    )

    expect(await screen.findByText(/ONE/)).toBeInTheDocument()
  })
})
