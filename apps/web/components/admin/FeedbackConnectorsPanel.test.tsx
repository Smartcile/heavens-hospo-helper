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
