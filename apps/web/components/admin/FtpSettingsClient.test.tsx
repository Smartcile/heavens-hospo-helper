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
    customerEntryEnabled: false,
    customerEntryLabel: 'CUSTOMER ENTRY',
    staffParkingEnabled: true,
    staffCarparkName: 'STAFF CARPARK',
    staffCarparkNotes: null,
  },
  parking: { enabled: true, carparkName: 'THE LANDING', durationMinutes: 90 },
  fourHourReady: true,
  guestEntryReady: false,
  guestEntryBaseSet: true,
  kioskUrl: 'https://venue.nz/park',
  guestEntryUrl: 'https://parking.example.com/guest?venue=v1',
}

const TYPE = {
  id: 't1',
  name: 'RAYC',
  isActive: true,
  showOnKiosk: true,
  claimUrl: 'https://vpermit.com.au/tld/ClaimableEvents/Claim?code=12345',
  credentialMode: 'MEMBER',
  kioskPinSet: false,
  guestEntryEnabled: true,
  guestEntryPinSet: true,
  adminPinEnabled: true,
  adminPinSet: false,
}

function install(
  venues: { id: string; name: string }[] = [{ id: 'v1', name: 'THE VENUE' }],
  overrides: Record<string, unknown> = {},
) {
  const ftp = { ...FTP, ...overrides } as typeof FTP
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const u = String(url)
    if (u === '/api/admin/venues') return jsonResponse(venues)
    if (u.startsWith('/api/admin/parking/ftp/kiosk-code')) {
      if (init?.method === 'POST') return jsonResponse({ code: 'ABCD2345', hint: '45' })
      return jsonResponse({ code: 'RC2026' })
    }
    if (u.startsWith('/api/admin/parking/ftp/types')) {
      return jsonResponse({ types: [TYPE], timezone: 'Pacific/Auckland' })
    }
    if (u.startsWith('/api/admin/parking/ftp/claims')) {
      return jsonResponse({ claims: [], total: 0, timezone: 'Pacific/Auckland' })
    }
    if (u.startsWith('/api/admin/parking/ftp/health')) {
      return jsonResponse({ results: [], health: null })
    }
    if (u.startsWith('/api/admin/parking/ftp')) {
      if (init?.method === 'PUT') return jsonResponse({ settings: ftp.settings, kioskUrl: ftp.kioskUrl })
      return jsonResponse(ftp)
    }
    if (u.startsWith('/api/admin/parking/staff-areas')) {
      return jsonResponse({
        areas: [
          {
            id: 'sa1',
            name: 'BACK LOT',
            notes: null,
            isActive: true,
            sortOrder: 0,
            plateCount: 2,
            pendingCount: 1,
          },
          {
            id: 'sa2',
            name: 'BASEMENT',
            notes: null,
            isActive: false,
            sortOrder: 1,
            plateCount: 0,
            pendingCount: 0,
          },
        ],
      })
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
  it('renders the access summary first, then kiosk, 90-minute, types, guest links, staff plates and health', async () => {
    install()
    render(<FtpSettingsClient role="ADMIN" sessionVenueId="v1" />)

    expect(await screen.findByText('FREE THE PARKING (FTP)')).toBeInTheDocument()
    const sections = screen.getByTestId('ftp-sections')
    expect(
      within(sections)
        .getAllByRole('heading', { level: 2 })
        .map((heading) => heading.textContent),
    ).toEqual([
      'ACCESS SUMMARY',
      'CUSTOMER KIOSK',
      '90 MINUTE CAR PARK',
      '4 HOUR PARKING TYPES',
      'GUEST LINKS (CUSTOMER ENTRY)',
      'STAFF PLATES',
      'HEALTH',
    ])
    // The Scan2Pay block is a sub-heading, so the section keeps one h2.
    expect(
      within(sections).getByRole('heading', { level: 3, name: 'GUEST PARKING' }),
    ).toBeInTheDocument()
    expect(screen.getByText('https://venue.nz/park')).toBeInTheDocument()
    expect(await screen.findByText('PARKING TYPES (1)')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '+ ADD PARKING TYPE' })).toBeInTheDocument()
  })

  it('lists every parking option and credential state without secrets', async () => {
    install()
    render(<FtpSettingsClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('FREE THE PARKING (FTP)')

    const summary = await screen.findByTestId('ftp-access-summary')
    expect(within(summary).getByText('CUSTOMER KIOSK')).toBeInTheDocument()
    expect(within(summary).getByText('90 MINUTE CAR PARK · THE LANDING')).toBeInTheDocument()
    expect(within(summary).getByText('RAYC')).toBeInTheDocument()
    // One row per staff area, not a single venue-wide staff carpark row.
    expect(within(summary).getByText('BACK LOT')).toBeInTheDocument()
    expect(within(summary).getByText('BASEMENT')).toBeInTheDocument()
    expect(within(summary).getAllByText('STAFF')).toHaveLength(2)
    expect(within(summary).getByText('ACTIVE · 2 PLATE(S) · 1 PENDING')).toBeInTheDocument()
    expect(within(summary).getByText('INACTIVE · 0 PLATE(S)')).toBeInTheDocument()
    expect(within(summary).queryByText('STAFF CARPARK')).toBeNull()
    expect(within(summary).getByText(/MEMBER NUMBER/)).toBeInTheDocument()
    expect(within(summary).getByText(/GUEST LINK PIN SET/)).toBeInTheDocument()
    expect(within(summary).getByText(/ADMIN PIN NOT SET/)).toBeInTheDocument()
    expect(within(summary).getByText('KIOSK 4 HOUR · GUEST LINK')).toBeInTheDocument()
    expect(within(summary).getByText(/KIOSK CODE · CODE SET · OPTIONAL/)).toBeInTheDocument()
    // No secret material: only SET / NOT SET.
    expect(within(summary).queryByText('45')).toBeNull()
  })

  it('warns when PARKING_PUBLIC_URL is not set', async () => {
    install([{ id: 'v1', name: 'THE VENUE' }], { guestEntryBaseSet: false })
    render(<FtpSettingsClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('FREE THE PARKING (FTP)')

    expect(await screen.findByText(/PARKING_PUBLIC_URL IS NOT SET/)).toBeInTheDocument()
  })

  it('saves the FTP fields without the legacy four-hour values', async () => {
    install()
    render(<FtpSettingsClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('FREE THE PARKING (FTP)')

    fireEvent.click(await screen.findByRole('button', { name: 'SAVE FTP SETTINGS' }))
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
    expect(body.fourHourName).toBeUndefined()
    expect(body.fourHourEnabled).toBeUndefined()
    expect(body.fourHourEntryUrl).toBeUndefined()
    expect(body.fourHourDurationMinutes).toBeUndefined()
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
    expect(
      screen.getByText(/KIOSK CODE SAVED — AN ADMIN CAN REVEAL IT LATER/),
    ).toBeInTheDocument()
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

  it('hides the code and PIN controls from an unrestricted manager', async () => {
    install()
    render(<FtpSettingsClient role="MANAGER" sessionVenueId="v1" />)
    await screen.findByText('FREE THE PARKING (FTP)')

    expect(screen.getByText('ONLY AN ADMIN CAN CHANGE OR REVEAL THE KIOSK CODE.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'SAVE CODE' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'REVEAL' })).toBeNull()
  })

  it('clears a revealed code when the active venue changes', async () => {
    install([
      { id: 'v1', name: 'ONE' },
      { id: 'v2', name: 'TWO' },
    ])
    const { rerender } = render(<FtpSettingsClient role="ADMIN" sessionVenueId="v1" initialVenueId="v1" />)
    await screen.findByText('FREE THE PARKING (FTP)')

    fireEvent.click(screen.getByRole('button', { name: 'REVEAL' }))
    expect(await screen.findByText('RC2026')).toBeInTheDocument()

    rerender(<FtpSettingsClient role="ADMIN" sessionVenueId="v1" initialVenueId="v2" />)

    await waitFor(() => expect(screen.queryByText('RC2026')).toBeNull())
  })

  it('shows the shared-from banner and disables edits for a shared receiver (#424)', async () => {
    install(undefined, {
      shared: true,
      canEdit: false,
      sharedFrom: { venueId: 'SRC', venueName: 'SOURCE VENUE' },
    })
    render(<FtpSettingsClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('FREE THE PARKING (FTP)')

    expect(
      await screen.findByText('SHARED FROM SOURCE VENUE - MANAGE FREE THE PARKING IN SOURCE VENUE'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'SAVE FTP SETTINGS' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'REVEAL' })).toBeDisabled()
    expect(screen.getByPlaceholderText('ABCD2345')).toBeDisabled()
    expect(screen.getByPlaceholderText('carpark@venue.nz')).toBeDisabled()
    // Child panels also receive the read-only prop.
    const checkboxes = screen.getAllByRole('checkbox')
    expect(checkboxes.some((box) => (box as HTMLInputElement).disabled)).toBe(true)
  })

  it('shows SELECT A VENUE instead of settings under ALL VENUES', async () => {
    install()
    render(<FtpSettingsClient role="ADMIN" sessionVenueId="v1" initialVenueId="" />)

    expect(await screen.findByText('SELECT A VENUE IN THE LEFT PANEL')).toBeInTheDocument()
    expect(screen.queryByTestId('ftp-sections')).toBeNull()
    // No venue-scoped request is made.
    expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith('/api/admin/parking/ftp?'))).toBe(false)
  })
})
