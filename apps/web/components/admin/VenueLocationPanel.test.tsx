import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { VenueLocationPanel } from './VenueLocationPanel'

const fetchMock = vi.fn()

function jsonResponse(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response)
}

const VENUE = {
  id: 'v1',
  name: 'THE DECK',
  address: '12 ESPLANADE',
  timezone: 'Pacific/Auckland',
  latitude: null,
  longitude: null,
  locationLabel: null,
  weatherEnabled: false,
}

const GEOCODE = {
  results: [
    {
      id: 1,
      name: 'DEVONPORT',
      region: 'AUCKLAND',
      country: 'NEW ZEALAND',
      latitude: -36.8276,
      longitude: 174.7953,
      timezone: 'Pacific/Auckland',
      label: 'DEVONPORT · AUCKLAND · NEW ZEALAND',
    },
  ],
}

function install(overrides: { venue?: Record<string, unknown> } = {}) {
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const u = String(url)
    if (u.startsWith('/api/admin/venue/') || (u.startsWith('/api/admin/venues/') && init?.method === 'PUT')) {
      return jsonResponse({ ok: true })
    }
    if (u.startsWith('/api/admin/venues/')) {
      return jsonResponse({ ok: true })
    }
    if (u.startsWith('/api/admin/venues')) {
      return jsonResponse([{ ...VENUE, ...(overrides.venue ?? {}) }])
    }
    if (u.startsWith('/api/admin/weather/geocode')) {
      return jsonResponse(GEOCODE)
    }
    return jsonResponse({})
  })
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('VenueLocationPanel', () => {
  it('loads the venue and explains that weather stays hidden until enabled', async () => {
    install()
    render(<VenueLocationPanel role="ADMIN" venueId="v1" />)
    expect(await screen.findByDisplayValue('12 ESPLANADE')).toBeInTheDocument()
    expect(screen.getByText(/WEATHER AND DECK RULES STAY HIDDEN/)).toBeInTheDocument()
    expect(screen.getByText('VENUE: Pacific/Auckland')).toBeInTheDocument()
  })

  it('geocodes, picks a result and saves coordinates + the toggle', async () => {
    install()
    render(<VenueLocationPanel role="ADMIN" venueId="v1" />)
    await screen.findByDisplayValue('12 ESPLANADE')

    fireEvent.click(screen.getByRole('button', { name: 'GEOCODE' }))
    fireEvent.click(await screen.findByText('DEVONPORT · AUCKLAND · NEW ZEALAND'))

    fireEvent.click(screen.getByLabelText(/WEATHER ENABLED/))
    fireEvent.click(screen.getByRole('button', { name: 'SAVE LOCATION' }))

    await waitFor(() => {
      const put = fetchMock.mock.calls.find(
        ([url, init]) => String(url) === '/api/admin/venues/v1' && (init as RequestInit)?.method === 'PUT',
      )
      expect(put).toBeTruthy()
      const body = JSON.parse(String((put![1] as RequestInit).body))
      expect(body).toMatchObject({
        latitude: -36.8276,
        longitude: 174.7953,
        weatherEnabled: true,
        locationLabel: 'DEVONPORT · AUCKLAND · NEW ZEALAND',
        address: '12 ESPLANADE',
      })
    })
  })

  it('blocks enabling weather with no coordinates', async () => {
    install()
    render(<VenueLocationPanel role="ADMIN" venueId="v1" />)
    await screen.findByDisplayValue('12 ESPLANADE')

    fireEvent.click(screen.getByLabelText(/WEATHER ENABLED/))
    expect(await screen.findByText(/SET LATITUDE AND LONGITUDE BEFORE ENABLING WEATHER/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'SAVE LOCATION' })).toBeDisabled()
  })

  it('shows the shared-from banner with effective coordinates and saves edits through the shared record (#423)', async () => {
    install({
      venue: {
        latitude: -36.827,
        longitude: 174.795,
        locationLabel: 'DEVONPORT · AUCKLAND',
        sharedLocationVenueId: 'v2',
        sharedLocationVenueName: 'SOURCE VENUE',
        locationShared: true,
      },
    })
    render(<VenueLocationPanel role="ADMIN" venueId="v1" />)
    expect(
      await screen.findByText(/LOCATION SHARED FROM SOURCE VENUE — CHANGES APPLY TO ALL SHARED VENUES/),
    ).toBeInTheDocument()
    expect(screen.getByDisplayValue('-36.827')).toBeInTheDocument()
    expect(screen.getByDisplayValue('DEVONPORT · AUCKLAND')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'SAVE LOCATION' }))
    await waitFor(() => {
      const put = fetchMock.mock.calls.find(
        ([url, init]) => String(url) === '/api/admin/venues/v1' && (init as RequestInit)?.method === 'PUT',
      )
      expect(put).toBeTruthy()
      const body = JSON.parse(String((put![1] as RequestInit).body))
      expect(body).toMatchObject({
        latitude: -36.827,
        longitude: 174.795,
        locationLabel: 'DEVONPORT · AUCKLAND',
      })
    })
  })
})
