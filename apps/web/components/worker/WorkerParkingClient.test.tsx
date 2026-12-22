import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { WorkerParkingClient } from './WorkerParkingClient'

const fetchMock = vi.fn()

function jsonResponse(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response)
}

const BASE_DATA = {
  enabled: true,
  config: { carparkId: 19, carparkName: 'The Landing Carpark', durationMinutes: 90 },
  health: { ok: true, stale: false, message: 'FORM READY' },
  timezone: 'Pacific/Auckland',
  registrations: [],
}

const REGISTRATION = {
  id: 'r1',
  licensePlate: 'QUZ69',
  status: 'CONFIRMED',
  startsAt: '2026-11-12T09:47:56.000Z',
  expiresAt: '2026-11-12T11:17:56.000Z',
  durationMinutes: 90,
  confirmationRef: '12345',
  createdAt: '2026-11-12T09:47:56.000Z',
  staff: null,
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('WorkerParkingClient', () => {
  it('shows the disabled state when the venue has not enabled parking', async () => {
    fetchMock.mockImplementation(() => jsonResponse({ enabled: false }))
    render(<WorkerParkingClient />)
    expect(await screen.findByText(/NOT ENABLED FOR THIS VENUE/i)).toBeInTheDocument()
  })

  it('shows a small shared-from note when the venue shares FTP (#424)', async () => {
    fetchMock.mockImplementation(() =>
      jsonResponse({
        ...BASE_DATA,
        sharedFrom: { venueId: 'SRC', venueName: 'SOURCE VENUE' },
      }),
    )
    render(<WorkerParkingClient />)
    expect(await screen.findByText('SHARED FROM SOURCE VENUE')).toBeInTheDocument()
  })

  it('shows a service warning when the health check has failed', async () => {
    fetchMock.mockImplementation(() =>
      jsonResponse({ ...BASE_DATA, health: { ok: false, stale: false, message: 'HTTP 502' } }),
    )
    render(<WorkerParkingClient />)
    expect(await screen.findByText('SERVICE WARNING')).toBeInTheDocument()
    expect(screen.getByText('HTTP 502')).toBeInTheDocument()
  })

  it('posts an uppercase plate and shows the confirmed result', async () => {
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return jsonResponse({
          result: { status: 'CONFIRMED', message: 'PARKING REGISTERED' },
          registration: REGISTRATION,
          extendUrl: 'https://scan2pay.nz/Parking/SelectTime?LicensePlate=QUZ69',
          timezone: 'Pacific/Auckland',
        })
      }
      return jsonResponse(BASE_DATA)
    })

    render(<WorkerParkingClient />)
    const plate = await screen.findByLabelText(/NUMBER PLATE/i)
    fireEvent.change(plate, { target: { value: 'quz69' } })
    fireEvent.click(screen.getByRole('button', { name: /REGISTER 90 MINUTES/i }))

    expect(await screen.findByText('PARKING REGISTERED')).toBeInTheDocument()
    expect(screen.getByText('QUZ69')).toBeInTheDocument()
    expect(screen.getByText(/UNTIL 00:17/)).toBeInTheDocument()
    expect(screen.getByText(/REF 12345/)).toBeInTheDocument()

    const postCall = fetchMock.mock.calls.find((call) => (call[1] as RequestInit)?.method === 'POST')
    expect(postCall).toBeTruthy()
    const body = JSON.parse(String((postCall?.[1] as RequestInit).body))
    expect(body.licensePlate).toBe('QUZ69')
    expect(body.arrivedAt).toBeTruthy()
  })

  it('shows the pay and extend links up front once a plate is entered, without submitting', async () => {
    fetchMock.mockImplementation(() => jsonResponse(BASE_DATA))

    render(<WorkerParkingClient />)
    const plate = await screen.findByLabelText(/NUMBER PLATE/i)
    expect(screen.queryByRole('link', { name: /PAY FOR TIME USED/i })).toBeNull()
    expect(screen.getByText(/ALREADY PARKED TODAY\? PAY OR EXTEND ON SCAN2PAY/i)).toBeInTheDocument()

    fireEvent.change(plate, { target: { value: 'abc123' } })

    const expected =
      'https://scan2pay.nz/Parking/SelectTime?CarparkId=19&CarparkName=The+Landing+Carpark&LicensePlate=ABC123'
    const pay = screen.getByRole('link', { name: /PAY FOR TIME USED/i })
    const extend = screen.getByRole('link', { name: /EXTEND MY SESSION/i })
    expect(pay).toHaveAttribute('href', expected)
    expect(extend).toHaveAttribute('href', expected)
    expect(screen.getByText(/ON SCAN2PAY CHOOSE EXTEND PREVIOUS/)).toBeInTheDocument()
    expect(screen.getByText(/SET PAID UNTIL TO NOW/)).toBeInTheDocument()
    expect(
      fetchMock.mock.calls.some((call) => (call[1] as RequestInit | undefined)?.method === 'POST'),
    ).toBe(false)
  })

  it('shows both actions when the duplicate session has expired', async () => {
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return jsonResponse(
          {
            error: 'THIS PLATE IS ALREADY REGISTERED TODAY',
            registration: REGISTRATION,
            extendUrl: 'https://scan2pay.nz/Parking/SelectTime?LicensePlate=QUZ69',
            existingKind: 'EXPIRED',
            existingExpiry: '13/12/2026 5:29:00 pm',
            timezone: 'Pacific/Auckland',
          },
          409,
        )
      }
      return jsonResponse(BASE_DATA)
    })

    render(<WorkerParkingClient />)
    fireEvent.change(await screen.findByLabelText(/NUMBER PLATE/i), { target: { value: 'QUZ69' } })
    fireEvent.click(screen.getByRole('button', { name: /REGISTER 90 MINUTES/i }))

    expect(await screen.findByText('ALREADY REGISTERED TODAY')).toBeInTheDocument()
    expect(
      screen.getByText(
        'ON SCAN2PAY CHOOSE EXTEND PREVIOUS — NEW SESSION STARTS A NEW VISIT — IT DOES NOT PAY FOR TIME ALREADY USED.',
      ),
    ).toBeInTheDocument()
    expect(screen.getByText(/IT RAN UNTIL 13-12-2026 17:29/)).toBeInTheDocument()
    expect(screen.queryByText(/UNTIL 00:17/)).toBeNull()
    const pay = screen.getByRole('link', { name: /PAY FOR TIME USED/i })
    const extend = screen.getByRole('link', { name: /EXTEND MY SESSION/i })
    expect(pay).toHaveAttribute('href', 'https://scan2pay.nz/Parking/SelectTime?LicensePlate=QUZ69')
    expect(extend).toHaveAttribute('href', 'https://scan2pay.nz/Parking/SelectTime?LicensePlate=QUZ69')
    expect(screen.getByText(/SET PAID UNTIL TO NOW/)).toBeInTheDocument()
    expect(screen.queryByText(/EXTEND ON SCAN2PAY/i)).toBeNull()
  })

  it('shows the single extend link with the vendor free-until time for a live session', async () => {
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return jsonResponse(
          {
            error: 'THIS PLATE IS ALREADY REGISTERED TODAY',
            registration: REGISTRATION,
            extendUrl: 'https://scan2pay.nz/Parking/SelectTime?LicensePlate=QUZ69',
            existingKind: 'LIVE',
            // The vendor was extended after our row was written, so its expiry
            // (not REGISTRATION.expiresAt) is the one to show.
            existingExpiry: '13/12/2026 1:38:01 pm',
            timezone: 'Pacific/Auckland',
          },
          409,
        )
      }
      return jsonResponse(BASE_DATA)
    })

    render(<WorkerParkingClient />)
    fireEvent.change(await screen.findByLabelText(/NUMBER PLATE/i), { target: { value: 'QUZ69' } })
    fireEvent.click(screen.getByRole('button', { name: /REGISTER 90 MINUTES/i }))

    expect(await screen.findByText('ALREADY REGISTERED TODAY')).toBeInTheDocument()
    expect(screen.getByText(/FREE UNTIL 13-12-2026 13:38/)).toBeInTheDocument()
    expect(screen.queryByText(/FREE UNTIL 00:17/)).toBeNull()
    // The stored window is stale after a vendor extension; it must not print
    // beside the vendor-accurate time.
    expect(screen.queryByText(/UNTIL 00:17/)).toBeNull()
    expect(screen.getByText(/REF 12345/)).toBeInTheDocument()
    const extend = screen.getByRole('link', { name: /EXTEND ON SCAN2PAY/i })
    expect(extend).toHaveAttribute('href', 'https://scan2pay.nz/Parking/SelectTime?LicensePlate=QUZ69')
    expect(screen.queryByText(/PAY FOR TIME USED/i)).toBeNull()
  })

  it('falls back to the stored window when the vendor expiry is missing', async () => {
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return jsonResponse(
          {
            error: 'THIS PLATE IS ALREADY REGISTERED TODAY',
            registration: REGISTRATION,
            extendUrl: 'https://scan2pay.nz/Parking/SelectTime?LicensePlate=QUZ69',
            existingKind: 'LIVE',
            timezone: 'Pacific/Auckland',
          },
          409,
        )
      }
      return jsonResponse(BASE_DATA)
    })

    render(<WorkerParkingClient />)
    fireEvent.change(await screen.findByLabelText(/NUMBER PLATE/i), { target: { value: 'QUZ69' } })
    fireEvent.click(screen.getByRole('button', { name: /REGISTER 90 MINUTES/i }))

    expect(await screen.findByText('ALREADY REGISTERED TODAY')).toBeInTheDocument()
    expect(screen.getByText(/FREE UNTIL 00:17/)).toBeInTheDocument()
  })

  it('shows the two actions when the vendor reports ALREADY_ACTIVE for a kiosk-only plate', async () => {
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return jsonResponse(
          {
            error: 'THIS PLATE IS ALREADY REGISTERED TODAY',
            alreadyActive: true,
            registration: {
              ...REGISTRATION,
              status: 'ALREADY_ACTIVE',
            },
            extendUrl: 'https://scan2pay.nz/Parking/SelectTime?LicensePlate=KIOSK1',
            existingKind: 'EXPIRED',
            existingExpiry: '13/12/2026 5:29:00 pm',
            timezone: 'Pacific/Auckland',
          },
          409,
        )
      }
      return jsonResponse(BASE_DATA)
    })

    render(<WorkerParkingClient />)
    fireEvent.change(await screen.findByLabelText(/NUMBER PLATE/i), { target: { value: 'KIOSK1' } })
    fireEvent.click(screen.getByRole('button', { name: /REGISTER 90 MINUTES/i }))

    expect(await screen.findByText('ALREADY REGISTERED TODAY')).toBeInTheDocument()
    expect(screen.queryByText('PARKING REGISTERED')).toBeNull()
    expect(screen.queryByText(/UNTIL 00:17/)).toBeNull()
    expect(screen.getByText(/IT RAN UNTIL 13-12-2026 17:29/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /PAY FOR TIME USED/i })).toHaveAttribute(
      'href',
      'https://scan2pay.nz/Parking/SelectTime?LicensePlate=KIOSK1',
    )
    expect(screen.getByRole('link', { name: /EXTEND MY SESSION/i })).toHaveAttribute(
      'href',
      'https://scan2pay.nz/Parking/SelectTime?LicensePlate=KIOSK1',
    )
  })

  it('does not print the computed window when a vendor-already live session has no vendor expiry', async () => {
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return jsonResponse(
          {
            error: 'THIS PLATE IS ALREADY REGISTERED TODAY',
            alreadyActive: true,
            registration: { ...REGISTRATION, status: 'ALREADY_ACTIVE' },
            extendUrl: 'https://scan2pay.nz/Parking/SelectTime?LicensePlate=KIOSK1',
            existingKind: 'LIVE',
            existingExpiry: null,
            timezone: 'Pacific/Auckland',
          },
          409,
        )
      }
      return jsonResponse(BASE_DATA)
    })

    render(<WorkerParkingClient />)
    fireEvent.change(await screen.findByLabelText(/NUMBER PLATE/i), { target: { value: 'KIOSK1' } })
    fireEvent.click(screen.getByRole('button', { name: /REGISTER 90 MINUTES/i }))

    expect(await screen.findByText('ALREADY REGISTERED TODAY')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /EXTEND ON SCAN2PAY/i })).toBeInTheDocument()
    expect(screen.queryByText(/UNTIL 00:17/)).toBeNull()
    expect(screen.queryByText(/FREE UNTIL/)).toBeNull()
    expect(screen.queryByText(/PAY FOR TIME USED/i)).toBeNull()
  })

  it('gives every registration row a static pay/extend action with the EXTEND PREVIOUS warning', async () => {
    fetchMock.mockImplementation(() =>
      jsonResponse({ ...BASE_DATA, registrations: [REGISTRATION] }),
    )

    render(<WorkerParkingClient />)

    const action = await screen.findByRole('link', { name: /PAY \/ EXTEND ON SCAN2PAY/i })
    expect(action).toHaveAttribute(
      'href',
      'https://scan2pay.nz/Parking/SelectTime?CarparkId=19&CarparkName=The+Landing+Carpark&LicensePlate=QUZ69',
    )
    expect(screen.getByText(/ON SCAN2PAY CHOOSE EXTEND PREVIOUS/)).toBeInTheDocument()
    expect(
      fetchMock.mock.calls.some((call) => (call[1] as RequestInit | undefined)?.method === 'POST'),
    ).toBe(false)
  })

  it('does not print a stored window for an ALREADY_ACTIVE registration row', async () => {
    fetchMock.mockImplementation(() =>
      jsonResponse({
        ...BASE_DATA,
        registrations: [{ ...REGISTRATION, status: 'ALREADY_ACTIVE' }],
      }),
    )

    render(<WorkerParkingClient />)

    expect(await screen.findByText('QUZ69')).toBeInTheDocument()
    expect(screen.getByText(/EXISTING SESSION TODAY/)).toBeInTheDocument()
    expect(screen.queryByText(/UNTIL 00:17/)).toBeNull()
    expect(screen.getByRole('link', { name: /PAY \/ EXTEND ON SCAN2PAY/i })).toHaveAttribute(
      'href',
      'https://scan2pay.nz/Parking/SelectTime?CarparkId=19&CarparkName=The+Landing+Carpark&LicensePlate=QUZ69',
    )
  })

  it('keeps a single extend link after a fresh registration', async () => {
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return jsonResponse({
          result: { status: 'CONFIRMED', message: 'PARKING REGISTERED' },
          registration: REGISTRATION,
          extendUrl: 'https://scan2pay.nz/Parking/SelectTime?LicensePlate=QUZ69',
          existingKind: null,
          timezone: 'Pacific/Auckland',
        })
      }
      return jsonResponse(BASE_DATA)
    })

    render(<WorkerParkingClient />)
    fireEvent.change(await screen.findByLabelText(/NUMBER PLATE/i), { target: { value: 'QUZ69' } })
    fireEvent.click(screen.getByRole('button', { name: /REGISTER 90 MINUTES/i }))

    expect(await screen.findByText('PARKING REGISTERED')).toBeInTheDocument()
    expect(screen.getByText(/EXTEND ON SCAN2PAY/i)).toBeInTheDocument()
    expect(screen.queryByText(/PAY FOR TIME USED/i)).toBeNull()
    expect(screen.queryByText(/FREE UNTIL/)).toBeNull()
  })

  it('adjusts the arrival time with the quick buttons', async () => {
    fetchMock.mockImplementation(() => jsonResponse(BASE_DATA))
    render(<WorkerParkingClient />)

    const input = (await screen.findByLabelText(/ARRIVAL TIME/i)) as HTMLInputElement
    const before = new Date(input.value).getTime()

    fireEvent.click(screen.getByRole('button', { name: '-15' }))
    await waitFor(() => {
      const after = new Date((screen.getByLabelText(/ARRIVAL TIME/i) as HTMLInputElement).value).getTime()
      expect(before - after).toBe(15 * 60 * 1000)
    })
  })

  it('shows an inline error when the API rejects the registration', async () => {
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return jsonResponse({ error: 'ARRIVAL TIME IS IN THE FUTURE' }, 422)
      }
      return jsonResponse(BASE_DATA)
    })

    render(<WorkerParkingClient />)
    fireEvent.change(await screen.findByLabelText(/NUMBER PLATE/i), { target: { value: 'QUZ69' } })
    fireEvent.click(screen.getByRole('button', { name: /REGISTER 90 MINUTES/i }))

    expect(await screen.findByText('ARRIVAL TIME IS IN THE FUTURE')).toBeInTheDocument()
  })
})
