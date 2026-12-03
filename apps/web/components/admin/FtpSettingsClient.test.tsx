import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { FtpSettingsClient } from './FtpSettingsClient'

const fetchMock = vi.fn()

function jsonResponse(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response)
}

const FTP = {
  settings: {
    contactEmail: 'carpark@venue.nz',
    kioskEnabled: true,
    kioskRequireCode: false,
    kioskCodeHint: '45',
    kioskAutoResetSeconds: 60,
    fourHourName: '4 HOUR CAR PARK',
    fourHourEnabled: false,
    fourHourEntryUrl: null,
    fourHourDurationMinutes: 240,
    staffParkingEnabled: true,
    staffCarparkName: 'STAFF CARPARK',
    staffCarparkNotes: null,
  },
  parking: { enabled: true, carparkName: 'THE LANDING', durationMinutes: 90 },
  kioskUrl: 'https://venue.nz/park',
}

function install(venues: { id: string; name: string }[] = [{ id: 'v1', name: 'THE VENUE' }]) {
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const u = String(url)
    if (u === '/api/admin/venues') return jsonResponse(venues)
    if (u.startsWith('/api/admin/parking/ftp/kiosk-code')) {
      if (init?.method === 'POST') return jsonResponse({ code: 'ABCD2345', hint: '45' })
      return jsonResponse({ code: 'RC2026' })
    }
    if (u.startsWith('/api/admin/parking/ftp/types')) {
      return jsonResponse({ types: [], timezone: 'Pacific/Auckland' })
    }
    if (u.startsWith('/api/admin/parking/ftp/test-members')) {
      return jsonResponse({ members: [], types: [], timezone: 'Pacific/Auckland' })
    }
    if (u.startsWith('/api/admin/parking/ftp/claims')) {
      return jsonResponse({ claims: [], total: 0, timezone: 'Pacific/Auckland' })
    }
    if (u.startsWith('/api/admin/parking/ftp')) {
      if (init?.method === 'PUT') return jsonResponse({ settings: FTP.settings, kioskUrl: FTP.kioskUrl })
      return jsonResponse(FTP)
    }
    if (u.startsWith('/api/admin/parking/staff-plates')) {
      return jsonResponse({
        requests: [],
        plates: [],
        counts: { pending: 0, toEnter: 0, active: 0 },
        timezone: 'Pacific/Auckland',
      })
    }
    if (u.startsWith('/api/admin/parking/config')) {
      return jsonResponse({
        config: {
          enabled: true,
          entryUrl: 'https://scan2pay.nz/Parking/Scan?carparkId=19',
          carparkId: 19,
          carparkName: 'THE LANDING',
          durationMinutes: 90,
          healthCheckMode: 'READINESS',
          healthPlate: 'STELLA',
          lastCheckAt: null,
          lastCheckOk: null,
          lastCheckMessage: null,
        },
        health: { ok: true, stale: false, message: 'FORM READY' },
      })
    }
    if (u.startsWith('/api/admin/parking/registrations')) {
      return jsonResponse({ registrations: [], timezone: 'Pacific/Auckland' })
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

describe('FtpSettingsClient', () => {
  it('renders the four parking areas and the kiosk URL', async () => {
    install()
    render(<FtpSettingsClient role="ADMIN" sessionVenueId="v1" />)

    expect(await screen.findByText('FREE THE PARKING (FTP)')).toBeInTheDocument()
    expect(screen.getByText('CUSTOMER KIOSK')).toBeInTheDocument()
    expect(screen.getByText('90 MINUTE CAR PARK')).toBeInTheDocument()
    expect(screen.getByText('4 HOUR CAR PARK')).toBeInTheDocument()
    expect(screen.getAllByText('STAFF CAR PARK').length).toBeGreaterThan(0)
    expect(screen.getByText('https://venue.nz/park')).toBeInTheDocument()
  })

  it('groups the settings sections into two columns', async () => {
    install()
    render(<FtpSettingsClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('FREE THE PARKING (FTP)')

    const left = screen.getByTestId('ftp-column-left')
    expect(within(left).getByText('CUSTOMER KIOSK')).toBeInTheDocument()
    expect(within(left).getByText('CUSTOMER ENTRY (EVENT GUESTS)')).toBeInTheDocument()
    expect(within(left).getByText('90 MINUTE CAR PARK')).toBeInTheDocument()
    expect(within(left).queryByText('4 HOUR CAR PARK')).toBeNull()

    const right = screen.getByTestId('ftp-column-right')
    expect(within(right).getByText('4 HOUR CAR PARK')).toBeInTheDocument()
    expect(within(right).getAllByText('STAFF CAR PARK').length).toBeGreaterThan(0)
    expect(within(right).queryByText('CUSTOMER KIOSK')).toBeNull()

    // The page header and the action bar stay full width, outside both columns.
    expect(within(left).queryByText('FREE THE PARKING (FTP)')).toBeNull()
    expect(within(right).queryByRole('button', { name: 'SAVE FTP SETTINGS' })).toBeNull()
    expect(screen.getByRole('button', { name: 'SAVE FTP SETTINGS' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '↻ RELOAD' })).toBeInTheDocument()
  })

  it('saves the FTP fields', async () => {
    install()
    render(<FtpSettingsClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('FREE THE PARKING (FTP)')

    fireEvent.click(screen.getByRole('button', { name: 'SAVE FTP SETTINGS' }))
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            String(url) === '/api/admin/parking/ftp' &&
            (init as RequestInit)?.method === 'PUT',
        ),
      ).toBe(true),
    )
    const putCall = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url) === '/api/admin/parking/ftp' && (init as RequestInit)?.method === 'PUT',
    )
    const body = JSON.parse(String((putCall?.[1] as RequestInit).body))
    expect(body).toMatchObject({ venueId: 'v1', contactEmail: 'carpark@venue.nz' })
  })

  it('shows a new kiosk code once after a manual save', async () => {
    install()
    render(<FtpSettingsClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('FREE THE PARKING (FTP)')

    fireEvent.change(screen.getByPlaceholderText('ABCD2345'), {
      target: { value: 'RC2026' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE CODE' }))

    expect(await screen.findByText('ABCD2345')).toBeInTheDocument()
    expect(screen.getByText(/KIOSK CODE SAVED — SHOWN ONCE/)).toBeInTheDocument()
    const post = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url).startsWith('/api/admin/parking/ftp/kiosk-code') &&
        (init as RequestInit)?.method === 'POST',
    )
    expect(JSON.parse(String((post?.[1] as RequestInit).body))).toEqual({
      venueId: 'v1',
      code: 'RC2026',
    })
  })

  it('GENERATE fills the input without saving', async () => {
    install()
    render(<FtpSettingsClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('FREE THE PARKING (FTP)')

    fireEvent.click(screen.getByRole('button', { name: 'GENERATE' }))

    const input = screen.getByDisplayValue(/^[A-Z0-9]{8}$/) as HTMLInputElement
    expect(input.value).toMatch(/^[A-Z0-9]{8}$/)
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) =>
          String(url).startsWith('/api/admin/parking/ftp/kiosk-code') &&
          (init as RequestInit)?.method === 'POST',
      ),
    ).toBe(false)
  })

  it('REVEAL shows the stored kiosk code', async () => {
    install()
    render(<FtpSettingsClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('FREE THE PARKING (FTP)')

    fireEvent.click(screen.getByRole('button', { name: 'REVEAL' }))

    expect(await screen.findByText('RC2026')).toBeInTheDocument()
    const get = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url).startsWith('/api/admin/parking/ftp/kiosk-code?venueId=') &&
        !(init as RequestInit | undefined)?.method,
    )
    expect(String(get?.[0])).toContain('venueId=v1')
  })

  it('clears a revealed code when the admin switches venue', async () => {
    install([
      { id: 'v1', name: 'ONE' },
      { id: 'v2', name: 'TWO' },
    ])
    render(<FtpSettingsClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('FREE THE PARKING (FTP)')

    fireEvent.click(screen.getByRole('button', { name: 'REVEAL' }))
    expect(await screen.findByText('RC2026')).toBeInTheDocument()

    const venueSelect = screen
      .getAllByRole('combobox')
      .find((element) =>
        Array.from((element as HTMLSelectElement).options).some(
          (option) => option.textContent === 'TWO',
        ),
      )
    expect(venueSelect).toBeTruthy()
    fireEvent.change(venueSelect as HTMLSelectElement, { target: { value: 'v2' } })

    await waitFor(() => expect(screen.queryByText('RC2026')).toBeNull())
  })

  it('renders the 4 hour parking types panel', async () => {
    install()
    render(<FtpSettingsClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('FREE THE PARKING (FTP)')
    expect(await screen.findByText('PARKING TYPES (0)')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '+ ADD PARKING TYPE' })).toBeInTheDocument()
  })
})
