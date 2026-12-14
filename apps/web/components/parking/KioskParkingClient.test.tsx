import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { KioskParkingClient, type KioskParkingConfig } from './KioskParkingClient'

const fetchMock = vi.fn()

function jsonResponse(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response)
}

const CONFIG: KioskParkingConfig = {
  venueId: 'v1',
  requireCode: false,
  venueName: 'THE VENUE',
  guestEnabled: true,
  carparkName: 'THE LANDING CARPARK',
  durationMinutes: 90,
  timezone: 'Pacific/Auckland',
  resetSeconds: 60,
  fourHourTypes: [],
}

const FOUR_CONFIG: KioskParkingConfig = {
  ...CONFIG,
  guestEnabled: false,
  fourHourTypes: [
    {
      id: 'type-1',
      name: 'RAYC',
      windowLabel: '4 HOURS',
      durationMinutes: 240,
      health: { ok: true, stale: false, message: 'OK' },
    },
  ],
}

const BOTH_CONFIG: KioskParkingConfig = {
  ...FOUR_CONFIG,
  guestEnabled: true,
}

const PIN_TYPE = {
  ...FOUR_CONFIG.fourHourTypes[0],
  id: 'type-pin',
  name: 'EVENT DAY',
  credentialMode: 'PIN' as const,
  openToday: true,
  usage: { used: 3, limit: 5, remaining: 2, full: false, nextFreeAt: null },
}

const PIN_CONFIG: KioskParkingConfig = {
  ...FOUR_CONFIG,
  fourHourTypes: [PIN_TYPE],
}

const PIN_TILE_CONFIG: KioskParkingConfig = {
  ...FOUR_CONFIG,
  fourHourTypes: [PIN_TYPE, FOUR_CONFIG.fourHourTypes[0]],
}

const FULL_PIN_CONFIG: KioskParkingConfig = {
  ...FOUR_CONFIG,
  fourHourTypes: [
    {
      ...PIN_TYPE,
      usage: {
        used: 5,
        limit: 5,
        remaining: 0,
        full: true,
        nextFreeAt: '2026-11-29T01:00:00.000Z',
      },
    },
    FOUR_CONFIG.fourHourTypes[0],
  ],
}

const SUCCESS = {
  status: 'CONFIRMED',
  ok: true,
  message: 'PARKING REGISTERED',
  plate: 'QUZ69',
  endTime: '00:17',
  expiresAt: '2026-11-12T11:17:56.000Z',
  existingExpiry: null,
  alreadyActive: false,
  qrDataUrl: 'data:image/png;base64,QR',
  linkUrl: 'https://scan2pay.nz/Parking/SelectTime?LicensePlate=QUZ69',
  carparkName: 'THE LANDING CARPARK',
  durationMinutes: 90,
  timezone: 'Pacific/Auckland',
}

const CREDENTIAL = {
  kind: 'MEMBER',
  type: {
    id: 'type-1',
    name: 'RAYC',
    windowLabel: '4 HOURS',
    durationMinutes: 240,
    plateRemovalRequiresPin: false,
  },
  member: {
    id: 'member-1',
    firstName: 'TEST',
    lastName: 'MEMBER',
    plateSavingEnabled: true,
    plates: [{ id: 'plate-1', plate: 'ABC123', isDefault: true }],
  },
  token: 'credential-token',
}

const CREDENTIAL_TWO = {
  ...CREDENTIAL,
  member: {
    ...CREDENTIAL.member,
    plates: [
      { id: 'plate-1', plate: 'ABC123', isDefault: true },
      { id: 'plate-2', plate: 'XYZ789', isDefault: false },
    ],
  },
}

const CREDENTIAL_NO_SAVE = {
  ...CREDENTIAL,
  member: {
    ...CREDENTIAL.member,
    plateSavingEnabled: false,
    plates: [],
  },
}

const CREDENTIAL_EVENT_PIN = {
  kind: 'EVENT_PIN',
  type: {
    id: 'type-1',
    name: 'EVENT DAY',
    windowLabel: '6 HOURS',
    durationMinutes: 360,
    plateRemovalRequiresPin: false,
  },
  member: null,
  token: 'event-token',
}

async function openMemberScreen(
  credential: typeof CREDENTIAL = CREDENTIAL,
  expectMemberScreen = true,
) {
  fetchMock.mockResolvedValueOnce(jsonResponse(credential))
  render(<KioskParkingClient config={FOUR_CONFIG} />)

  await screen.findByText('ENTER YOUR MEMBERSHIP NUMBER')
  for (const digit of ['1', '2', '3', '4']) {
    fireEvent.click(screen.getByRole('button', { name: digit }))
  }
  fireEvent.click(screen.getByRole('button', { name: 'CONTINUE' }))
  if (expectMemberScreen) {
    await screen.findByText(/HELLO TEST/)
  } else {
    await screen.findByText('FIRST TIME — ADD YOUR PLATE')
  }
}

const FOUR_SUCCESS = {
  claimId: 'claim-1',
  status: 'CONFIRMED',
  ok: true,
  message: 'PARKING CONFIRMED',
  plate: 'ABC123',
  typeName: 'RAYC',
  memberName: 'TEST MEMBER',
  validFrom: '15/11/2026 8:00 PM',
  validUntil: '16/11/2026 12:00 AM',
  locations: ['The Landing Carpark'],
  fallbackUrl: null,
  manualToken: null,
}

function typePlate(plate: string) {
  for (const char of plate) {
    fireEvent.click(screen.getByRole('button', { name: char }))
  }
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('KioskParkingClient — 90 minute', () => {
  it('registers a plate and shows the end time and QR code', async () => {
    fetchMock.mockResolvedValue(jsonResponse(SUCCESS))
    render(<KioskParkingClient config={CONFIG} />)

    typePlate('QUZ69')
    fireEvent.click(screen.getByRole('button', { name: /REGISTER 90 MINUTES/i }))

    expect(await screen.findByText('PARKING REGISTERED')).toBeInTheDocument()
    expect(screen.getByText('QUZ69')).toBeInTheDocument()
    expect(screen.getByText('00:17')).toBeInTheDocument()
    expect(
      screen.getByAltText('QR code to open this parking session on your phone'),
    ).toBeInTheDocument()
    expect(screen.getByText('SCAN ME WITH YOUR PHONE CAMERA TO VIEW OR EXTEND')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /PAY FOR TIME USED/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /EXTEND MY SESSION/ })).toBeNull()

    const body = JSON.parse(String(fetchMock.mock.calls[0][1].body))
    expect(body.licensePlate).toBe('QUZ69')
    expect(body.venueId).toBe('v1')
  })

  it('starts again and wipes the plate', async () => {
    fetchMock.mockResolvedValue(jsonResponse(SUCCESS))
    render(<KioskParkingClient config={CONFIG} />)

    typePlate('QUZ69')
    fireEvent.click(screen.getByRole('button', { name: /REGISTER 90 MINUTES/i }))
    await screen.findByText('PARKING REGISTERED')

    fireEvent.click(screen.getByRole('button', { name: 'START AGAIN' }))
    expect(screen.getByText('ENTER YOUR NUMBER PLATE')).toBeInTheDocument()
    expect(screen.queryByText('QUZ69')).toBeNull()
  })

  it('shows the already-registered state with the two choices and no QR yet', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        ...SUCCESS,
        status: 'ALREADY_ACTIVE',
        alreadyActive: true,
        existingKind: 'EXPIRED',
        existingExpiry: '12/11/2026 11:00:00 pm',
      }),
    )
    render(<KioskParkingClient config={CONFIG} />)

    typePlate('QUZ69')
    fireEvent.click(screen.getByRole('button', { name: /REGISTER 90 MINUTES/i }))

    expect(await screen.findByText('ALREADY REGISTERED')).toBeInTheDocument()
    expect(screen.getByText(/SESSION TODAY THAT HAS ENDED/)).toBeInTheDocument()
    expect(screen.getByText(/IT RAN UNTIL 12-11-2026 23:00/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /PAY FOR TIME USED/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /EXTEND MY SESSION/ })).toBeInTheDocument()
    expect(screen.queryByAltText('QR code to open this parking session on your phone')).toBeNull()
  })

  it('walks an expired session through PAY FOR TIME USED and back to the choices', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        ...SUCCESS,
        status: 'ALREADY_ACTIVE',
        alreadyActive: true,
        existingKind: 'EXPIRED',
        existingExpiry: '12/11/2026 11:00:00 pm',
      }),
    )
    render(<KioskParkingClient config={CONFIG} />)

    typePlate('QUZ69')
    fireEvent.click(screen.getByRole('button', { name: /REGISTER 90 MINUTES/i }))
    await screen.findByText('ALREADY REGISTERED')

    fireEvent.click(screen.getByRole('button', { name: /PAY FOR TIME USED/ }))

    expect(
      screen.getByAltText('QR code to open this parking session on your phone'),
    ).toBeInTheDocument()
    expect(screen.getByText(/CHOOSE EXTEND PREVIOUS/)).toBeInTheDocument()
    expect(screen.getByText(/SET PAID UNTIL TO NOW/)).toBeInTheDocument()
    expect(screen.getByText(/NEW SESSION STARTS A NEW PARKING SESSION/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'BACK' }))
    expect(screen.queryByAltText('QR code to open this parking session on your phone')).toBeNull()
    expect(screen.getByRole('button', { name: /PAY FOR TIME USED/ })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /EXTEND MY SESSION/ }))
    expect(screen.getByText(/CHOOSE EXTEND PREVIOUS/)).toBeInTheDocument()
    expect(screen.getByText(/SET PAID UNTIL TO WHEN YOU'LL LEAVE/)).toBeInTheDocument()
  })

  it('offers one EXTEND MY SESSION card while the free session is live', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        ...SUCCESS,
        status: 'ALREADY_ACTIVE',
        alreadyActive: true,
        existingKind: 'LIVE',
        existingExpiry: '12/11/2026 11:00:00 pm',
      }),
    )
    render(<KioskParkingClient config={CONFIG} />)

    typePlate('QUZ69')
    fireEvent.click(screen.getByRole('button', { name: /REGISTER 90 MINUTES/i }))

    expect(await screen.findByText('ALREADY REGISTERED')).toBeInTheDocument()
    expect(screen.getByText(/FREE SESSION RUNS UNTIL 12-11-2026 23:00/)).toBeInTheDocument()
    expect(screen.getByText(/NOTHING TO PAY YET/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /PAY FOR TIME USED/ })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /EXTEND MY SESSION/ }))

    expect(
      screen.getByAltText('QR code to open this parking session on your phone'),
    ).toBeInTheDocument()
    expect(screen.getByText(/ONLY BE CHARGED FOR THE EXTRA TIME/)).toBeInTheDocument()
    expect(screen.queryByText(/NEW SESSION STARTS/)).toBeNull()
  })

  it('defaults to the two choices with neutral wording when the vendor state is unknown', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        ...SUCCESS,
        status: 'ALREADY_ACTIVE',
        alreadyActive: true,
        existingKind: null,
        existingExpiry: '12/11/2026 11:00:00 pm',
      }),
    )
    render(<KioskParkingClient config={CONFIG} />)

    typePlate('QUZ69')
    fireEvent.click(screen.getByRole('button', { name: /REGISTER 90 MINUTES/i }))

    expect(await screen.findByText('ALREADY REGISTERED')).toBeInTheDocument()
    expect(screen.getByText('THIS PLATE ALREADY HAS A SESSION TODAY')).toBeInTheDocument()
    expect(screen.queryByText(/THAT HAS ENDED/)).toBeNull()
    expect(screen.queryByText(/IT RAN UNTIL/)).toBeNull()
    expect(screen.getByRole('button', { name: /PAY FOR TIME USED/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /EXTEND MY SESSION/ })).toBeInTheDocument()
  })

  it('clears the chosen option on START AGAIN', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        ...SUCCESS,
        status: 'ALREADY_ACTIVE',
        alreadyActive: true,
        existingKind: 'EXPIRED',
        existingExpiry: '12/11/2026 11:00:00 pm',
      }),
    )
    render(<KioskParkingClient config={CONFIG} />)

    typePlate('QUZ69')
    fireEvent.click(screen.getByRole('button', { name: /REGISTER 90 MINUTES/i }))
    await screen.findByText('ALREADY REGISTERED')
    fireEvent.click(screen.getByRole('button', { name: /PAY FOR TIME USED/ }))
    expect(screen.getByText(/SET PAID UNTIL TO NOW/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'START AGAIN' }))
    expect(screen.getByText('ENTER YOUR NUMBER PLATE')).toBeInTheDocument()

    typePlate('QUZ69')
    fireEvent.click(screen.getByRole('button', { name: /REGISTER 90 MINUTES/i }))
    await screen.findByText('ALREADY REGISTERED')
    expect(screen.getByRole('button', { name: /PAY FOR TIME USED/ })).toBeInTheDocument()
    expect(screen.queryByAltText('QR code to open this parking session on your phone')).toBeNull()
  })

  it('keeps the reset countdown running on the choice step', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        ...SUCCESS,
        status: 'ALREADY_ACTIVE',
        alreadyActive: true,
        existingKind: 'EXPIRED',
      }),
    )
    render(<KioskParkingClient config={{ ...CONFIG, resetSeconds: 1 }} />)

    typePlate('QUZ69')
    fireEvent.click(screen.getByRole('button', { name: /REGISTER 90 MINUTES/i }))
    await screen.findByText('ALREADY REGISTERED')

    await waitFor(
      () => expect(screen.getByText('ENTER YOUR NUMBER PLATE')).toBeInTheDocument(),
      { timeout: 3000 },
    )
    expect(screen.queryByText('QUZ69')).toBeNull()
  })

  it('clears itself when the visible timer ends', async () => {
    fetchMock.mockResolvedValue(jsonResponse(SUCCESS))
    render(<KioskParkingClient config={{ ...CONFIG, resetSeconds: 1 }} />)

    typePlate('QUZ69')
    fireEvent.click(screen.getByRole('button', { name: /REGISTER 90 MINUTES/i }))
    await screen.findByText('PARKING REGISTERED')

    await waitFor(
      () => expect(screen.getByText('ENTER YOUR NUMBER PLATE')).toBeInTheDocument(),
      { timeout: 3000 },
    )
    expect(screen.queryByText('QUZ69')).toBeNull()
  })
})

describe('KioskParkingClient — silent staff exit', () => {
  it('exits after a five second hold and ignores a short tap', () => {
    const original = window.location
    const realHref = window.location.href
    // Same origin as the jsdom document so the kiosk's history guard can run.
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { href: realHref },
    })
    try {
      vi.useFakeTimers()
      render(<KioskParkingClient config={CONFIG} />)

      const button = screen.getByRole('button', {
        name: 'SPEAK WITH STAFF IF YOU NEED HELP',
      })
      fireEvent.pointerDown(button)
      fireEvent.pointerUp(button)
      act(() => {
        vi.advanceTimersByTime(5_000)
      })
      expect(window.location.href).toBe(realHref)

      fireEvent.pointerDown(button)
      act(() => {
        vi.advanceTimersByTime(5_000)
      })
      expect(window.location.href).toBe('/')
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: original })
    }
  })
})

describe('KioskParkingClient — 4 hour', () => {
  it('takes a membership number, selects a saved plate and confirms', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(CREDENTIAL))
      .mockResolvedValueOnce(jsonResponse(FOUR_SUCCESS))
    render(<KioskParkingClient config={FOUR_CONFIG} />)

    await screen.findByText('ENTER YOUR MEMBERSHIP NUMBER')
    for (const digit of ['1', '2', '3', '4']) {
      fireEvent.click(screen.getByRole('button', { name: digit }))
    }
    fireEvent.click(screen.getByRole('button', { name: 'CONTINUE' }))

    expect(await screen.findByText(/HELLO TEST/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /ABC123/ }))
    fireEvent.click(screen.getByRole('button', { name: 'CONFIRM PARKING' }))

    expect(await screen.findByText('PARKING CONFIRMED')).toBeInTheDocument()
    expect(screen.getByText('ABC123')).toBeInTheDocument()
    expect(screen.getByText('16/11/2026 12:00 AM')).toBeInTheDocument()
    expect(screen.getByText(/The Landing Carpark/)).toBeInTheDocument()

    const credentialBody = JSON.parse(String(fetchMock.mock.calls[0][1].body))
    expect(credentialBody).toMatchObject({
      venueId: 'v1',
      typeId: 'type-1',
      credential: '1234',
      mode: 'MEMBER',
    })
    const claimBody = JSON.parse(String(fetchMock.mock.calls[1][1].body))
    expect(claimBody).toEqual({ token: 'credential-token', plate: 'ABC123' })
  })

  it('shows the vendor-page fallback when the automatic start is blocked', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(CREDENTIAL))
      .mockResolvedValueOnce(
        jsonResponse({
          claimId: 'claim-2',
          status: 'CAPTCHA_BLOCKED',
          ok: false,
          message: 'THE PARKING SITE BLOCKED THE AUTOMATIC START',
          plate: 'ABC123',
          typeName: 'RAYC',
          validFrom: null,
          validUntil: null,
          locations: [],
          fallbackUrl: 'https://vpermit.com.au/tld/ClaimableEvents/Claim?code=12345',
          manualToken: 'manual-token',
        }),
      )
    render(<KioskParkingClient config={FOUR_CONFIG} />)

    await screen.findByText('ENTER YOUR MEMBERSHIP NUMBER')
    for (const digit of ['1', '2', '3', '4']) {
      fireEvent.click(screen.getByRole('button', { name: digit }))
    }
    fireEvent.click(screen.getByRole('button', { name: 'CONTINUE' }))
    await screen.findByText(/HELLO TEST/)
    fireEvent.click(screen.getByRole('button', { name: /ABC123/ }))
    fireEvent.click(screen.getByRole('button', { name: 'CONFIRM PARKING' }))

    expect(await screen.findByText('COULD NOT START')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'OPEN PARKING PAGE' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'TRY AGAIN' })).toBeInTheDocument()
  })

  it('shows the membership number in member mode', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(CREDENTIAL))
    render(<KioskParkingClient config={FOUR_CONFIG} />)

    await screen.findByText('ENTER YOUR MEMBERSHIP NUMBER')
    for (const digit of ['1', '2', '3', '4']) {
      fireEvent.click(screen.getByRole('button', { name: digit }))
    }

    expect(screen.getByTestId('credential-display')).toHaveTextContent('1234')
  })

  it('hides the admin PIN behind five staff-button taps', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(CREDENTIAL))
    render(<KioskParkingClient config={FOUR_CONFIG} />)

    await screen.findByText('ENTER YOUR MEMBERSHIP NUMBER')
    const staffButton = screen.getByRole('button', {
      name: 'SPEAK WITH STAFF IF YOU NEED HELP',
    })
    for (let index = 0; index < 5; index += 1) {
      fireEvent.pointerDown(staffButton)
      fireEvent.pointerUp(staffButton)
    }

    expect(await screen.findByText(/ADMIN MODE/)).toBeInTheDocument()
    expect(screen.getByText('ENTER ADMIN PIN')).toBeInTheDocument()
    expect(screen.getByTestId('credential-display')).toHaveTextContent('PIN HIDDEN')

    for (const digit of ['9', '8', '7', '6']) {
      fireEvent.click(screen.getByRole('button', { name: digit }))
    }
    expect(screen.queryByText('9876')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'CONTINUE' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    const body = JSON.parse(String(fetchMock.mock.calls[0][1].body))
    expect(body.mode).toBe('ADMIN')
  })

  it('removes a saved plate after an inline confirmation and updates the list', async () => {
    await openMemberScreen(CREDENTIAL_TWO)
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        ok: true,
        plates: [{ id: 'plate-2', plate: 'XYZ789', isDefault: true }],
      }),
    )

    fireEvent.click(screen.getAllByRole('button', { name: 'REMOVE' })[0])
    expect(screen.getByText('REMOVE ABC123?')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'YES, REMOVE' }))

    await waitFor(() => expect(screen.queryByText('ABC123')).toBeNull())
    expect(screen.getByText('XYZ789')).toBeInTheDocument()

    const body = JSON.parse(String(fetchMock.mock.calls[1][1].body))
    expect(body).toEqual({
      token: 'credential-token',
      action: 'REMOVE',
      plateId: 'plate-1',
    })
  })

  it('sets a saved plate as the default through the kiosk route', async () => {
    await openMemberScreen(CREDENTIAL_TWO)
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        ok: true,
        plates: [
          { id: 'plate-2', plate: 'XYZ789', isDefault: true },
          { id: 'plate-1', plate: 'ABC123', isDefault: false },
        ],
      }),
    )

    fireEvent.click(screen.getByRole('button', { name: 'SET DEFAULT' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    const body = JSON.parse(String(fetchMock.mock.calls[1][1].body))
    expect(body).toEqual({
      token: 'credential-token',
      action: 'SET_DEFAULT',
      plateId: 'plate-2',
    })
  })

  it('asks for the type admin PIN before removing a plate when required', async () => {
    await openMemberScreen({
      ...CREDENTIAL_TWO,
      type: { ...CREDENTIAL_TWO.type, plateRemovalRequiresPin: true },
    })

    fireEvent.click(screen.getAllByRole('button', { name: 'REMOVE' })[0])
    fireEvent.click(screen.getByRole('button', { name: 'YES, REMOVE' }))

    expect(screen.getByText(/ADMIN PIN REQUIRED TO REMOVE ABC123/)).toBeInTheDocument()
    for (const digit of ['9', '8', '7', '6']) {
      fireEvent.click(screen.getByRole('button', { name: digit }))
    }
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true, plates: [] }))
    fireEvent.click(screen.getByRole('button', { name: 'REMOVE PLATE' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    const body = JSON.parse(String(fetchMock.mock.calls[1][1].body))
    expect(body).toEqual({
      token: 'credential-token',
      action: 'REMOVE',
      plateId: 'plate-1',
      adminPin: '9876',
    })
  })

  it('skips the member screen and warns when plate saving is off', async () => {
    await openMemberScreen(CREDENTIAL_NO_SAVE, false)

    expect(screen.queryByText(/HELLO TEST/)).toBeNull()
    expect(screen.getByText('FIRST TIME — ADD YOUR PLATE')).toBeInTheDocument()
    expect(screen.getByText(/PLATES ARE NOT SAVED/)).toBeInTheDocument()
  })

  it('returns to the 90 minute page from START AGAIN', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(CREDENTIAL))
    render(<KioskParkingClient config={BOTH_CONFIG} />)

    fireEvent.click(screen.getByRole('button', { name: '4 HOUR' }))
    await screen.findByText('ENTER YOUR MEMBERSHIP NUMBER')
    for (const digit of ['1', '2', '3', '4']) {
      fireEvent.click(screen.getByRole('button', { name: digit }))
    }
    fireEvent.click(screen.getByRole('button', { name: 'CONTINUE' }))
    await screen.findByText(/HELLO TEST/)

    fireEvent.click(screen.getByRole('button', { name: 'START AGAIN' }))
    expect(
      await screen.findByRole('button', { name: /REGISTER 90 MINUTES/i }),
    ).toBeInTheDocument()
    expect(screen.getByText('ENTER YOUR NUMBER PLATE')).toBeInTheDocument()
  })
})

describe('KioskParkingClient — event PIN and slot usage', () => {
  it('shows the event badges and the remaining slots on the tile', async () => {
    render(<KioskParkingClient config={PIN_TILE_CONFIG} />)

    expect(await screen.findByText('EVENT DAY')).toBeInTheDocument()
    expect(screen.getByText('EVENT · PIN')).toBeInTheDocument()
    expect(screen.getByText('OPEN TODAY')).toBeInTheDocument()
    expect(screen.getByText('2 LEFT')).toBeInTheDocument()
  })

  it('asks for the event PIN with visible digits and posts PIN mode', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(CREDENTIAL_EVENT_PIN))
    render(<KioskParkingClient config={PIN_CONFIG} />)

    await screen.findByText('ENTER THE EVENT PIN')
    for (const digit of ['1', '2', '3', '4', '5', '6']) {
      fireEvent.click(screen.getByRole('button', { name: digit }))
    }
    expect(screen.getByTestId('credential-display')).toHaveTextContent('123456')

    fireEvent.click(screen.getByRole('button', { name: 'CONTINUE' }))
    expect(await screen.findByText('ENTER YOUR NUMBER PLATE')).toBeInTheDocument()

    const body = JSON.parse(String(fetchMock.mock.calls[0][1].body))
    expect(body).toMatchObject({
      typeId: 'type-pin',
      credential: '123456',
      mode: 'PIN',
    })
  })

  it('shows a full event tile with the next free time', async () => {
    render(<KioskParkingClient config={FULL_PIN_CONFIG} />)

    expect(await screen.findByText(/FULL · 5\/5/)).toBeInTheDocument()
    expect(screen.getByText(/NEXT 14:00/)).toBeInTheDocument()
  })

  it('shows CARPARK FULL when the soft limit refuses the claim', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(CREDENTIAL))
      .mockResolvedValueOnce(
        jsonResponse({
          claimId: 'refusal-1',
          status: 'SLOT_LIMIT',
          ok: false,
          message: 'THIS PARKING TYPE IS FULL',
          plate: 'ABC123',
          typeName: 'RAYC',
          validFrom: null,
          validUntil: null,
          locations: [],
          fallbackUrl: null,
          manualToken: null,
        }),
      )
    render(<KioskParkingClient config={FOUR_CONFIG} />)

    await screen.findByText('ENTER YOUR MEMBERSHIP NUMBER')
    for (const digit of ['1', '2', '3', '4']) {
      fireEvent.click(screen.getByRole('button', { name: digit }))
    }
    fireEvent.click(screen.getByRole('button', { name: 'CONTINUE' }))
    await screen.findByText(/HELLO TEST/)
    fireEvent.click(screen.getByRole('button', { name: /ABC123/ }))
    fireEvent.click(screen.getByRole('button', { name: 'CONFIRM PARKING' }))

    expect(await screen.findByText('CARPARK FULL')).toBeInTheDocument()
    expect(screen.getByText('THIS PARKING TYPE IS FULL')).toBeInTheDocument()
  })
})
