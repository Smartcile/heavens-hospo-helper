import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { FeedbackConnectorsPanel } from '@/components/admin/FeedbackConnectorsPanel'

function json(data: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => data } as unknown as Response
}

const VENUES = [
  { id: 'v1', name: 'Demo' },
  { id: 'v2', name: 'Other' },
]

function connectorsPayload(overrides: Record<string, unknown> = {}) {
  return {
    venueId: 'v1',
    canEdit: true,
    notice: 'UNOFFICIAL AUTO-IMPORT: THESE SOURCES MAY BREAK OR BE BLOCKED - EXISTING FEEDBACK IS NEVER DELETED.',
    resdiary: {
      csvOnly: true,
      note: 'RESDIARY STAYS CSV-ONLY UNTIL API ACCESS AND THE ANSWER1-ANSWER10 FIELD MAPPING ARE CONFIRMED.',
    },
    connectors: [
      {
        id: 'c1',
        source: 'DISHCULT',
        label: 'DISHCULT',
        description: 'PUBLIC DISHCULT PROFILE',
        url: 'https://dishcult.com/restaurant/akarana/reviews',
        isEnabled: true,
        lastAttemptAt: '2026-12-21T20:00:00.000Z',
        lastSyncAt: '2026-12-20T20:00:00.000Z',
        lastStatus: 'ERROR',
        lastError: 'HTTP 403 - SOURCE REFUSED THE REQUEST',
        lastResult: { fetched: 0, created: 0, skipped: 0, warnings: 0 },
        consecutiveFailures: 2,
        nextAttemptAt: '2026-12-22T02:00:00.000Z',
      },
      {
        id: 'c2',
        source: 'GOOGLE',
        label: 'GOOGLE',
        description: 'GOOGLE MAPS PLACE URL',
        url: 'https://www.google.com/maps/place/Akarana',
        isEnabled: false,
        lastAttemptAt: null,
        lastSyncAt: null,
        lastStatus: null,
        lastError: null,
        lastResult: null,
        consecutiveFailures: 0,
        nextAttemptAt: null,
      },
    ],
    recentRuns: [
      {
        id: 'log1',
        status: 'ERROR',
        message: 'DISHCULT SYNC FAILED - HTTP 403 - SOURCE REFUSED THE REQUEST',
        externalId: 'DISHCULT',
        createdAt: '2026-12-21T20:00:00.000Z',
      },
    ],
    ...overrides,
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  window.history.replaceState({}, '', '/admin/feedback')
})

describe('FeedbackConnectorsPanel (SOURCES)', () => {
  it('renders the three source cards, ResDiary note, notice, status/error and recent runs', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(json(connectorsPayload()))

    render(<FeedbackConnectorsPanel venueId="v1" venues={VENUES} role="ADMIN" />)

    const dishcult = await screen.findByTestId('feedback-connector-DISHCULT')
    expect(screen.getByTestId('feedback-connectors-notice').textContent).toContain('UNOFFICIAL AUTO-IMPORT')
    expect(screen.getByTestId('feedback-connector-GOOGLE')).toBeTruthy()
    expect(screen.getByTestId('feedback-connector-TRIPADVISOR')).toBeTruthy()
    expect(screen.getByTestId('feedback-connector-resdiary').textContent).toContain('RESDIARY')

    expect((within(dishcult).getByLabelText('DISHCULT URL') as HTMLInputElement).value).toBe(
      'https://dishcult.com/restaurant/akarana/reviews',
    )
    expect(within(dishcult).getByText(/HTTP 403 - SOURCE REFUSED THE REQUEST/)).toBeTruthy()
    expect(within(dishcult).getByText(/CONSECUTIVE FAILURES: 2/)).toBeTruthy()
    expect(within(dishcult).getByText(/NEXT RETRY:/)).toBeTruthy()
    expect(within(dishcult).getByText(/LAST SYNC:/).textContent).toContain('ERROR')
    expect(within(dishcult).getByText(/FETCHED 0 · NEW 0 · SKIPPED 0 · WARNINGS 0/)).toBeTruthy()
    expect(within(dishcult).getByRole('button', { name: 'SYNC NOW' })).toBeTruthy()

    const google = screen.getByTestId('feedback-connector-GOOGLE')
    expect((within(google).getByLabelText('ENABLE GOOGLE') as HTMLInputElement).checked).toBe(false)
    expect(within(google).getByText('DISABLED')).toBeTruthy()

    const runs = screen.getByTestId('feedback-connector-runs')
    expect(within(runs).getByText(/DISHCULT SYNC FAILED - HTTP 403/)).toBeTruthy()
  })

  it('saves a URL/toggle via PUT and shows the saved connector', async () => {
    const fetchMock = vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url.startsWith('/api/admin/feedback/connectors?') && method === 'GET') {
        return json(connectorsPayload())
      }
      if (url === '/api/admin/feedback/connectors' && method === 'PUT') {
        return json({
          venueId: 'v1',
          connector: {
            id: 'c2',
            source: 'GOOGLE',
            label: 'GOOGLE',
            description: 'GOOGLE MAPS PLACE URL',
            url: 'https://www.google.co.nz/maps/place/Akarana',
            isEnabled: true,
            lastAttemptAt: null,
            lastSyncAt: null,
            lastStatus: null,
            lastError: null,
            lastResult: null,
            consecutiveFailures: 0,
            nextAttemptAt: null,
          },
        })
      }
      return json({}, 404)
    })

    render(<FeedbackConnectorsPanel venueId="v1" venues={VENUES} role="ADMIN" />)
    const google = await screen.findByTestId('feedback-connector-GOOGLE')

    fireEvent.change(within(google).getByLabelText('GOOGLE URL'), {
      target: { value: 'https://www.google.co.nz/maps/place/Akarana' },
    })
    fireEvent.click(within(google).getByLabelText('ENABLE GOOGLE'))
    fireEvent.click(within(google).getByRole('button', { name: 'SAVE' }))

    expect(await screen.findByTestId('feedback-connector-message-GOOGLE')).toBeTruthy()
    const putCall = fetchMock.mock.calls.find(
      (call) => String(call[0]) === '/api/admin/feedback/connectors' && (call[1] as RequestInit)?.method === 'PUT',
    )
    expect(putCall).toBeTruthy()
    expect(JSON.parse(String((putCall![1] as RequestInit).body))).toEqual({
      venueId: 'v1',
      source: 'GOOGLE',
      url: 'https://www.google.co.nz/maps/place/Akarana',
      isEnabled: true,
    })
    await waitFor(() => {
      expect((within(screen.getByTestId('feedback-connector-GOOGLE')).getByLabelText('ENABLE GOOGLE') as HTMLInputElement).checked).toBe(true)
    })
    expect(within(screen.getByTestId('feedback-connector-GOOGLE')).getByText('ENABLED')).toBeTruthy()
  })

  it('shows a card error when SAVE is rejected for a disallowed URL', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.startsWith('/api/admin/feedback/connectors?') && (init?.method ?? 'GET') === 'GET') {
        return json(connectorsPayload())
      }
      return json({ error: 'SOURCE URL HOST "evil.example" IS NOT ALLOWED FOR DISHCULT' }, 400)
    })

    render(<FeedbackConnectorsPanel venueId="v1" venues={VENUES} role="ADMIN" />)
    const dishcult = await screen.findByTestId('feedback-connector-DISHCULT')
    fireEvent.change(within(dishcult).getByLabelText('DISHCULT URL'), {
      target: { value: 'https://evil.example/x' },
    })
    fireEvent.click(within(dishcult).getByRole('button', { name: 'SAVE' }))

    const cardError = await screen.findByTestId('feedback-connector-card-error-DISHCULT')
    expect(cardError.textContent).toContain('NOT ALLOWED')
  })

  it('runs SYNC NOW, shows an upstream SYNC NOW failure, and reloads the connector runs', async () => {
    let getCalls = 0
    const fetchMock = vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url.startsWith('/api/admin/feedback/connectors?') && method === 'GET') {
        getCalls += 1
        return json(connectorsPayload())
      }
      if (url === '/api/admin/feedback/connectors/c1/sync' && method === 'POST') {
        return json({
          connectorId: 'c1',
          venueId: 'v1',
          source: 'DISHCULT',
          status: 'ERROR',
          errorCode: 'BLOCKED',
          error: 'BLOCKED - SOURCE RETURNED A BOT OR CONSENT PAGE',
          fetched: 0,
          created: 0,
          skipped: 0,
          warnings: 0,
        })
      }
      return json({}, 404)
    })

    render(<FeedbackConnectorsPanel venueId="v1" venues={VENUES} role="ADMIN" />)
    const dishcult = await screen.findByTestId('feedback-connector-DISHCULT')
    fireEvent.click(within(dishcult).getByRole('button', { name: 'SYNC NOW' }))

    const cardError = await screen.findByTestId('feedback-connector-card-error-DISHCULT')
    expect(cardError.textContent).toContain('BLOCKED - SOURCE RETURNED A BOT OR CONSENT PAGE')
    await waitFor(() => expect(getCalls).toBeGreaterThanOrEqual(2))
    const postCall = fetchMock.mock.calls.find((call) => String(call[0]) === '/api/admin/feedback/connectors/c1/sync')
    expect(postCall).toBeTruthy()
    expect(JSON.parse(String((postCall![1] as RequestInit).body))).toEqual({ venueId: 'v1' })
  })

  it('shows a SYNC NOW counts success message', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url.startsWith('/api/admin/feedback/connectors?') && method === 'GET') {
        return json(connectorsPayload())
      }
      if (url === '/api/admin/feedback/connectors/c1/sync' && method === 'POST') {
        return json({
          connectorId: 'c1',
          status: 'SUCCESS',
          fetched: 3,
          created: 2,
          skipped: 1,
          warnings: 0,
        })
      }
      return json({}, 404)
    })

    render(<FeedbackConnectorsPanel venueId="v1" venues={VENUES} role="ADMIN" />)
    const dishcult = await screen.findByTestId('feedback-connector-DISHCULT')
    fireEvent.click(within(dishcult).getByRole('button', { name: 'SYNC NOW' }))
    const message = await screen.findByTestId('feedback-connector-message-DISHCULT')
    expect(message.textContent).toContain('FETCHED 3 · NEW 2 · SKIPPED 1 · WARNINGS 0')
  })

  it('reloads for a different venue when an ADMIN changes the venue selector', async () => {
    const fetchMock = vi.spyOn(global, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.includes('venueId=v2')) {
        return json(connectorsPayload({ venueId: 'v2', connectors: [] }))
      }
      return json(connectorsPayload())
    })

    render(<FeedbackConnectorsPanel venueId="v1" venues={VENUES} role="ADMIN" />)
    await screen.findByTestId('feedback-connector-DISHCULT')
    fireEvent.change(screen.getByLabelText('SOURCES VENUE'), { target: { value: 'v2' } })
    await waitFor(() => {
      const urls = fetchMock.mock.calls.map((call) => String(call[0]))
      expect(urls.some((url) => url.includes('/api/admin/feedback/connectors?venueId=v2'))).toBe(true)
    })
    const dishcult = screen.getByTestId('feedback-connector-DISHCULT')
    expect((within(dishcult).getByLabelText('DISHCULT URL') as HTMLInputElement).value).toBe('')
  })

  it('clears the previous venue cards when the new venue load fails', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.includes('venueId=v2')) return json({ error: 'FORBIDDEN' }, 403)
      return json(connectorsPayload())
    })

    render(<FeedbackConnectorsPanel venueId="v1" venues={VENUES} role="ADMIN" />)
    const initial = await screen.findByTestId('feedback-connector-DISHCULT')
    expect((within(initial).getByLabelText('DISHCULT URL') as HTMLInputElement).value).toBe(
      'https://dishcult.com/restaurant/akarana/reviews',
    )
    expect((within(initial).getByRole('button', { name: 'SYNC NOW' }) as HTMLButtonElement).disabled).toBe(false)

    fireEvent.change(screen.getByLabelText('SOURCES VENUE'), { target: { value: 'v2' } })

    expect((await screen.findByRole('alert')).textContent).toContain('FORBIDDEN')
    const cleared = screen.getByTestId('feedback-connector-DISHCULT')
    expect((within(cleared).getByLabelText('DISHCULT URL') as HTMLInputElement).value).toBe('')
    expect((within(cleared).getByRole('button', { name: 'SYNC NOW' }) as HTMLButtonElement).disabled).toBe(true)
    expect(within(cleared).queryByText('LAST ERROR: HTTP 403 - SOURCE REFUSED THE REQUEST')).toBeNull()
  })
})

function googleConnector(overrides: Record<string, unknown> = {}) {
  return {
    id: 'c2',
    source: 'GOOGLE',
    label: 'GOOGLE',
    description: 'GOOGLE BUSINESS PROFILE API V4.9 OR PUBLIC URL FALLBACK',
    url: 'https://www.google.com/maps/place/Akarana',
    isEnabled: true,
    lastAttemptAt: '2026-12-21T20:00:00.000Z',
    lastSyncAt: '2026-12-20T20:00:00.000Z',
    lastStatus: 'SUCCESS',
    lastError: null,
    lastResult: { fetched: 1, created: 1, skipped: 0, warnings: 0 },
    consecutiveFailures: 0,
    nextAttemptAt: null,
    google: {
      apiEnabled: false,
      connected: false,
      accountId: null,
      locationId: null,
      locationName: null,
      syncFromDate: null,
      connectedAt: null,
      status: 'NOT CONNECTED',
      requestDayKey: '2026-12-21',
      requestDayCount: 0,
      requestMonthKey: '2026-12',
      requestMonthCount: 0,
      dailyRequestLimit: 100,
      monthlyRequestLimit: 1000,
    },
    ...overrides,
  }
}

function payloadWithGoogle(
  googleOverrides: Record<string, unknown> = {},
  connectorOverrides: Record<string, unknown> = {},
) {
  const base = connectorsPayload()
  const googleBase = googleConnector()
  const google = { ...googleBase.google, ...googleOverrides }
  return {
    ...base,
    connectors: [
      base.connectors[0],
      { ...googleBase, ...connectorOverrides, google },
    ],
  }
}

const CONNECTED_GOOGLE = {
  apiEnabled: true,
  connected: true,
  accountId: '101',
  locationId: '456',
  locationName: 'Akarana Eatery',
  syncFromDate: '2026-12-05',
  connectedAt: '2026-12-01T00:00:00.000Z',
  status: 'CONNECTED',
  requestDayCount: 4,
  requestMonthCount: 30,
}

describe('FeedbackConnectorsPanel — Google Business Profile API (#617)', () => {
  it('renders the unconnected API section with budget usage, fallback copy and CONNECT GOOGLE link', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(json(payloadWithGoogle()))
    render(<FeedbackConnectorsPanel venueId="v1" venues={VENUES} role="ADMIN" />)
    const google = await screen.findByTestId('feedback-connector-GOOGLE')
    expect(within(google).getByTestId('feedback-google-api-status').textContent).toBe(
      'API: NOT CONNECTED',
    )
    expect(within(google).getByTestId('feedback-google-budget').textContent).toBe(
      'API REQUESTS TODAY 0/100 · THIS MONTH 0/1000',
    )
    const fallbackCopy = within(google).getByText(/PUBLIC URL IS THE FALLBACK/)
    expect(fallbackCopy.textContent).toContain('CSV IMPORT REMAINS RELIABLE')
    const connect = within(google).getByTestId('feedback-google-connect')
    expect(connect.getAttribute('href')).toBe('/api/admin/feedback/google/connect?venueId=v1')
    expect(within(google).queryByRole('button', { name: 'DISCONNECT GOOGLE' })).toBeNull()
  })

  it('renders a connected Google API state with location, usage, toggle and error', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(
      json(
        payloadWithGoogle(CONNECTED_GOOGLE, {
          lastStatus: 'ERROR',
          lastError: 'REQUEST LIMIT REACHED - DAILY GOOGLE API BUDGET (100/100)',
        }),
      ),
    )
    render(<FeedbackConnectorsPanel venueId="v1" venues={VENUES} role="ADMIN" />)
    const google = await screen.findByTestId('feedback-connector-GOOGLE')
    expect(within(google).getByTestId('feedback-google-api-status').textContent).toBe(
      'API: CONNECTED',
    )
    expect(within(google).getByTestId('feedback-google-budget').textContent).toBe(
      'API REQUESTS TODAY 4/100 · THIS MONTH 30/1000',
    )
    expect(within(google).getByTestId('feedback-google-location').textContent).toContain(
      'Akarana Eatery',
    )
    expect(within(google).getByTestId('feedback-connector-last-error-GOOGLE').textContent).toContain(
      'REQUEST LIMIT REACHED',
    )
    expect(
      (within(google).getByLabelText('ENABLE GOOGLE API') as HTMLInputElement).checked,
    ).toBe(true)
    expect(
      (within(google).getByLabelText('GOOGLE SYNC FROM DATE') as HTMLInputElement).value,
    ).toBe('2026-12-05')
    expect(within(google).getByRole('button', { name: 'DISCONNECT GOOGLE' })).toBeTruthy()
    expect(within(google).queryByTestId('feedback-google-connect')).toBeNull()
  })

  it('renders a NEEDS RECONNECT status chip', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(
      json(
        payloadWithGoogle(
          { ...CONNECTED_GOOGLE, status: 'NEEDS RECONNECT' },
          { lastStatus: 'ERROR', lastError: 'NOT AUTHORISED - RECONNECT GOOGLE' },
        ),
      ),
    )
    render(<FeedbackConnectorsPanel venueId="v1" venues={VENUES} role="ADMIN" />)
    const google = await screen.findByTestId('feedback-connector-GOOGLE')
    expect(within(google).getByTestId('feedback-google-api-status').textContent).toBe(
      'API: NEEDS RECONNECT',
    )
    expect(within(google).getByText(/NOT AUTHORISED - RECONNECT GOOGLE/)).toBeTruthy()
  })

  it('loads locations (refreshing usage/status) and saves the explicit mapping/date/API toggle via PUT', async () => {
    let connectorLoads = 0
    const fetchMock = vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url.startsWith('/api/admin/feedback/connectors?') && method === 'GET') {
        connectorLoads += 1
        return json(
          payloadWithGoogle({
            ...CONNECTED_GOOGLE,
            apiEnabled: false,
            syncFromDate: null,
            status: 'DISABLED',
            requestDayCount: connectorLoads === 1 ? 4 : 5,
            requestMonthCount: connectorLoads === 1 ? 30 : 31,
          }),
        )
      }
      if (url === '/api/admin/feedback/google/locations?venueId=v1' && method === 'GET') {
        return json({
          venueId: 'v1',
          accounts: [{ accountId: '101', accountName: 'Akarana Group' }],
          locations: [
            {
              accountId: '101',
              accountName: 'Akarana Group',
              locationId: '456',
              locationName: 'Akarana Eatery',
              address: '1 Queen St',
            },
            {
              accountId: '101',
              accountName: 'Akarana Group',
              locationId: '789',
              locationName: 'Other Spot',
              address: '',
            },
          ],
        })
      }
      if (url === '/api/admin/feedback/google/connection' && method === 'PUT') {
        return json({
          venueId: 'v1',
          connector: googleConnector({
            google: {
              ...googleConnector().google,
              ...CONNECTED_GOOGLE,
              apiEnabled: true,
              locationId: '789',
              locationName: 'Other Spot',
              syncFromDate: '2026-12-01',
              requestDayCount: 6,
              requestMonthCount: 32,
            },
          }),
        })
      }
      return json({}, 404)
    })

    render(<FeedbackConnectorsPanel venueId="v1" venues={VENUES} role="ADMIN" />)
    const google = await screen.findByTestId('feedback-connector-GOOGLE')
    expect(within(google).getByTestId('feedback-google-budget').textContent).toBe(
      'API REQUESTS TODAY 4/100 · THIS MONTH 30/1000',
    )
    fireEvent.click(within(google).getByRole('button', { name: 'LOAD LOCATIONS' }))
    const select = await within(google).findByLabelText('GOOGLE LOCATION')
    await waitFor(() => {
      expect(within(google).getByTestId('feedback-google-budget').textContent).toBe(
        'API REQUESTS TODAY 5/100 · THIS MONTH 31/1000',
      )
    })
    expect(connectorLoads).toBe(2)
    fireEvent.change(select, { target: { value: '101:789' } })
    fireEvent.change(within(google).getByLabelText('GOOGLE SYNC FROM DATE'), {
      target: { value: '2026-12-01' },
    })
    fireEvent.click(within(google).getByLabelText('ENABLE GOOGLE API'))
    fireEvent.click(within(google).getByRole('button', { name: 'SAVE API' }))

    const message = await screen.findByTestId('feedback-connector-message-GOOGLE')
    expect(message.textContent).toContain('API SETTINGS SAVED')
    const putCall = fetchMock.mock.calls.find(
      (call) =>
        String(call[0]) === '/api/admin/feedback/google/connection' &&
        (call[1] as RequestInit)?.method === 'PUT',
    )
    expect(putCall).toBeTruthy()
    expect(JSON.parse(String((putCall![1] as RequestInit).body))).toEqual({
      venueId: 'v1',
      accountId: '101',
      locationId: '789',
      locationName: 'Other Spot',
      syncFromDate: '2026-12-01',
      apiEnabled: true,
    })
    await waitFor(() => {
      expect(
        within(screen.getByTestId('feedback-connector-GOOGLE')).getByTestId(
          'feedback-google-budget',
        ).textContent,
      ).toBe('API REQUESTS TODAY 6/100 · THIS MONTH 32/1000')
    })
  })

  it('disconnects Google via DELETE and drops back to NOT CONNECTED', async () => {
    const fetchMock = vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url.startsWith('/api/admin/feedback/connectors?') && method === 'GET') {
        return json(payloadWithGoogle(CONNECTED_GOOGLE))
      }
      if (url === '/api/admin/feedback/google/connection' && method === 'DELETE') {
        return json({
          venueId: 'v1',
          disconnected: true,
          connector: googleConnector({
            google: {
              ...googleConnector().google,
              status: 'NOT CONNECTED',
              apiEnabled: false,
              connected: false,
            },
          }),
        })
      }
      return json({}, 404)
    })

    render(<FeedbackConnectorsPanel venueId="v1" venues={VENUES} role="ADMIN" />)
    const google = await screen.findByTestId('feedback-connector-GOOGLE')
    fireEvent.click(within(google).getByRole('button', { name: 'DISCONNECT GOOGLE' }))
    const message = await screen.findByTestId('feedback-connector-message-GOOGLE')
    expect(message.textContent).toContain('GOOGLE DISCONNECTED')
    await waitFor(() => {
      const card = screen.getByTestId('feedback-connector-GOOGLE')
      expect(within(card).getByTestId('feedback-google-api-status').textContent).toBe(
        'API: NOT CONNECTED',
      )
      expect(within(card).getByTestId('feedback-google-connect')).toBeTruthy()
    })
    const deleteCall = fetchMock.mock.calls.find(
      (call) =>
        String(call[0]) === '/api/admin/feedback/google/connection' &&
        (call[1] as RequestInit)?.method === 'DELETE',
    )
    expect(deleteCall).toBeTruthy()
    expect(JSON.parse(String((deleteCall![1] as RequestInit).body))).toEqual({ venueId: 'v1' })
  })

  it('shows a REQUEST LIMIT REACHED error from SAVE API', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url.startsWith('/api/admin/feedback/connectors?') && method === 'GET') {
        return json(payloadWithGoogle(CONNECTED_GOOGLE))
      }
      if (url === '/api/admin/feedback/google/connection' && method === 'PUT') {
        return json(
          { error: 'REQUEST LIMIT REACHED - DAILY GOOGLE API BUDGET (100/100)' },
          429,
        )
      }
      return json({}, 404)
    })

    render(<FeedbackConnectorsPanel venueId="v1" venues={VENUES} role="ADMIN" />)
    const google = await screen.findByTestId('feedback-connector-GOOGLE')
    fireEvent.click(within(google).getByRole('button', { name: 'SAVE API' }))
    const error = await screen.findByTestId('feedback-connector-card-error-GOOGLE')
    expect(error.textContent).toContain('REQUEST LIMIT REACHED')
  })

  it('handles OAuth callback return query codes', async () => {
    window.history.replaceState(
      {},
      '',
      '/admin/feedback?tab=sources&google=error&reason=access_denied',
    )
    vi.spyOn(global, 'fetch').mockResolvedValue(json(payloadWithGoogle()))
    render(<FeedbackConnectorsPanel venueId="v1" venues={VENUES} role="ADMIN" />)
    const google = await screen.findByTestId('feedback-connector-GOOGLE')
    await waitFor(() => {
      expect(within(google).getByTestId('feedback-connector-card-error-GOOGLE').textContent).toContain(
        'GOOGLE CONNECTION FAILED - ACCESS DENIED',
      )
    })
  })

  it('shows a connected notice for the OAuth callback return code', async () => {
    window.history.replaceState({}, '', '/admin/feedback?tab=sources&google=connected')
    vi.spyOn(global, 'fetch').mockResolvedValue(json(payloadWithGoogle()))
    render(<FeedbackConnectorsPanel venueId="v1" venues={VENUES} role="ADMIN" />)
    const google = await screen.findByTestId('feedback-connector-GOOGLE')
    await waitFor(() => {
      expect(within(google).getByTestId('feedback-google-notice').textContent).toContain(
        'GOOGLE CONNECTED',
      )
    })
  })

  it('switches to the callback venueId so the SOURCES panel opens on the connected venue', async () => {
    window.history.replaceState(
      {},
      '',
      '/admin/feedback?tab=sources&google=connected&venueId=v2',
    )
    const fetchMock = vi
      .spyOn(global, 'fetch')
      .mockImplementation(async (input) =>
        json(payloadWithGoogle({}, { source: 'GOOGLE' }), 200),
      )
    render(<FeedbackConnectorsPanel venueId="v1" venues={VENUES} role="ADMIN" />)
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some((call) =>
          String(call[0]).includes('/api/admin/feedback/connectors?venueId=v2'),
        ),
      ).toBe(true)
    })
    await waitFor(() => {
      expect((screen.getByLabelText('SOURCES VENUE') as HTMLSelectElement).value).toBe('v2')
      expect(screen.getByTestId('feedback-google-notice').textContent).toContain(
        'GOOGLE CONNECTED',
      )
    })
  })

  it('hints that a configured API still needs ENABLE + SAVE on a disabled source', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(
      json(
        payloadWithGoogle(CONNECTED_GOOGLE, {
          isEnabled: false,
        }),
      ),
    )
    render(<FeedbackConnectorsPanel venueId="v1" venues={VENUES} role="ADMIN" />)
    const google = await screen.findByTestId('feedback-connector-GOOGLE')
    const hint = within(google).getByTestId('feedback-google-enable-hint')
    expect(hint.textContent).toContain('ENABLE + SAVE')
  })
})
