import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent, act, within } from '@testing-library/react'
import { KitchenDocketsClient } from '@/components/admin/KitchenDocketsClient'
import { getActiveVenueId } from '@/lib/active-venue'
import type { DocketFreshness } from '@/lib/swiftpos-dockets'

vi.mock('@/lib/active-venue', () => ({ getActiveVenueId: vi.fn(() => 'v1') }))

function setVisibility(value: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value })
}

const LIVE_FRESHNESS: DocketFreshness = {
  level: 'LIVE',
  vendorState: 'fresh',
  checkedAt: '2026-10-27T05:00:00.000Z',
  lastSuccessAt: '2026-10-27T04:56:00.000Z',
  message: 'SYNCED 4 MIN AGO',
}

const PAYLOAD = {
  venueName: 'DEMO',
  minutes: 60,
  from: '2026-10-27 17:00',
  to: '2026-10-27 18:00',
  generatedAt: '2026-10-27T05:00:00.000Z',
  fetchedAt: '2026-10-27T05:00:00.000Z',
  refreshSeconds: 5,
  freshness: LIVE_FRESHNESS,
  cached: false,
  dockets: [
    {
      transactionId: 9001,
      tableNumber: 12,
      tableName: 'Table 12',
      booking: 'SMITH',
      covers: 4,
      clerk: '7 (Jane)',
      terminal: 'BAR',
      opened: '2026-10-27 18:03:12',
      lines: [
        { detailId: 1, addedAt: '2026-10-27 18:04:00', inventoryCode: 'STEAK', description: 'STEAK', quantity: 2, value: 60, seat: 2, clerk: 7, printGroup: 'GRILL', pluText: '', system: false, instruction: false },
        { detailId: 2, addedAt: '2026-10-27 18:04:00', inventoryCode: '', description: 'NO SAUCE', quantity: 0, value: 0, seat: null, clerk: 7, printGroup: 'GRILL', pluText: '', system: false, instruction: true },
      ],
      hiddenReversals: 1,
    },
    {
      transactionId: 9002,
      tableNumber: 3,
      tableName: 'Table 3',
      booking: '',
      covers: 2,
      clerk: '4',
      terminal: 'FOH',
      opened: '2026-10-27 17:45:00',
      lines: [
        { detailId: 3, addedAt: '2026-10-27 17:46:00', inventoryCode: 'LAGER', description: 'LAGER', quantity: 1, value: 9, seat: null, clerk: 4, printGroup: 'BAR', pluText: '', system: false, instruction: false },
      ],
    },
  ],
}

let calls = 0
let requestedUrls: string[] = []

function mockFetch(payload: unknown = PAYLOAD) {
  return vi.fn((url: string) => {
    if (String(url).startsWith('/api/admin/swiftpos/dockets')) {
      calls++
      requestedUrls.push(String(url))
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(payload) })
    }
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(null) })
  }) as unknown as typeof fetch
}

function expectedClock(iso: string): string {
  const d = new Date(iso)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
}

describe('KitchenDocketsClient', () => {
  beforeEach(() => {
    calls = 0
    requestedUrls = []
    setVisibility('visible')
    vi.mocked(getActiveVenueId).mockReturnValue('v1')
    globalThis.fetch = mockFetch()
  })
  afterEach(() => {
    vi.useRealTimers()
    setVisibility('visible')
    vi.restoreAllMocks()
  })

  it('asks for a venue instead of polling when none is selected', () => {
    vi.mocked(getActiveVenueId).mockReturnValue('')
    globalThis.fetch = vi.fn() as unknown as typeof fetch

    render(<KitchenDocketsClient role="ADMIN" sessionVenueId="" />)
    expect(screen.getByText('SELECT A VENUE.')).toBeTruthy()
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('renders open dockets with their lines and nested instructions', async () => {
    render(<KitchenDocketsClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('SMITH')).toBeTruthy())
    expect(screen.getByText('STEAK')).toBeTruthy()
    expect(screen.getByText('NO SAUCE')).toBeTruthy()
    expect(screen.getByText('LAGER')).toBeTruthy()
    expect(screen.getByText('2×')).toBeTruthy()
    expect(screen.getByText(/4 COVERS/)).toBeTruthy()
    // A dropped reversal is reported, never rendered as an ordered item.
    expect(screen.getByText('1 REVERSAL HIDDEN')).toBeTruthy()
    expect(screen.queryByText('-1×')).toBeNull()
    // A fresh tabletracking source is shown as LIVE with no warning strip.
    expect(screen.getByText('● LIVE')).toBeTruthy()
    expect(screen.getByText('SYNCED 4 MIN AGO')).toBeTruthy()
    expect(screen.queryByText(/NOT CONFIRMED LIVE/)).toBeNull()
    expect(screen.getByText(/LIVE OPEN SALES FROM SWIFTDOSNET/)).toBeTruthy()
  })

  it('re-fetches on manual refresh with the cache-bypass flag', async () => {
    render(<KitchenDocketsClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(calls).toBe(1))
    expect(new URL(requestedUrls[0], 'http://localhost').searchParams.get('refresh')).toBeNull()

    fireEvent.click(screen.getByText('↻ REFRESH'))
    await waitFor(() => expect(calls).toBe(2))
    expect(new URL(requestedUrls[1], 'http://localhost').searchParams.get('refresh')).toBe('1')
  })

  it('shows the not-connected error', async () => {
    globalThis.fetch = vi.fn(() => Promise.resolve({
      ok: false,
      status: 400,
      json: () => Promise.resolve({ error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE' }),
    })) as unknown as typeof fetch

    render(<KitchenDocketsClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText(/SWIFTPOS NOT CONNECTED/)).toBeTruthy())
  })

  it('shows the SwiftDOSnet 502 message', async () => {
    globalThis.fetch = vi.fn(() => Promise.resolve({
      ok: false,
      status: 502,
      json: () => Promise.resolve({ error: 'COULD NOT REACH SWIFTDOSNET: SwiftDOSnet returned 500 — Kitchen dockets are unavailable' }),
    })) as unknown as typeof fetch

    render(<KitchenDocketsClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText(/Kitchen dockets are unavailable/i)).toBeTruthy())
  })

  it('pauses auto-refresh on an auth failure and resumes after a successful REFRESH', async () => {
    let attempt = 0
    const clearSpy = vi.spyOn(globalThis, 'clearInterval')
    const setSpy = vi.spyOn(globalThis, 'setInterval')
    globalThis.fetch = vi.fn(() => {
      attempt++
      if (attempt === 1) {
        return Promise.resolve({
          ok: false,
          status: 502,
          json: () =>
            Promise.resolve({
              error: 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN',
              authFailed: true,
            }),
        })
      }
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(PAYLOAD) })
    }) as unknown as typeof fetch

    render(<KitchenDocketsClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() =>
      expect(screen.getByText('AUTH FAILED — CHECK THE SWIFTPOS TOKEN')).toBeTruthy(),
    )
    expect(screen.getByText(/AUTO-REFRESH PAUSED/)).toBeTruthy()
    expect(attempt).toBe(1)
    // The poll interval is torn down instead of retrying a rotating token.
    await waitFor(() => expect(clearSpy).toHaveBeenCalled())

    const intervalsBefore = setSpy.mock.calls.length
    fireEvent.click(screen.getByText('↻ REFRESH'))
    await waitFor(() => expect(screen.getByText('SMITH')).toBeTruthy())
    expect(attempt).toBe(2)
    expect(screen.queryByText(/AUTO-REFRESH PAUSED/)).toBeNull()
    // A successful manual refresh re-arms the interval.
    await waitFor(() => expect(setSpy.mock.calls.length).toBeGreaterThan(intervalsBefore))
  })

  it('polls every 5 s by default while the tab is visible', async () => {
    vi.useFakeTimers()
    globalThis.fetch = mockFetch()

    render(<KitchenDocketsClient role="ADMIN" sessionVenueId="v1" />)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(calls).toBe(1)
    expect(screen.getByText(/AUTO-REFRESHES EVERY 5 S/)).toBeTruthy()

    await act(async () => { await vi.advanceTimersByTimeAsync(4_999) })
    expect(calls).toBe(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(calls).toBe(2)
  })

  it('uses the payload refreshSeconds to drive the poll interval', async () => {
    vi.useFakeTimers()
    globalThis.fetch = mockFetch({ ...PAYLOAD, refreshSeconds: 10 })

    render(<KitchenDocketsClient role="ADMIN" sessionVenueId="v1" />)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(calls).toBe(1)
    expect(screen.getByText(/AUTO-REFRESHES EVERY 10 S/)).toBeTruthy()

    await act(async () => { await vi.advanceTimersByTimeAsync(9_000) })
    expect(calls).toBe(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    expect(calls).toBe(2)
  })

  it('pauses while the tab is hidden and refreshes on visibility-change/focus', async () => {
    vi.useFakeTimers()
    globalThis.fetch = mockFetch()

    render(<KitchenDocketsClient role="ADMIN" sessionVenueId="v1" />)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(calls).toBe(1)

    setVisibility('hidden')
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
    expect(calls).toBe(1)

    setVisibility('visible')
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(calls).toBe(2)

    setVisibility('hidden')
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    setVisibility('visible')
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(calls).toBe(3)
  })

  it('shows STALE with a fetched-at warning while keeping the dockets visible', async () => {
    globalThis.fetch = mockFetch({
      ...PAYLOAD,
      freshness: {
        level: 'STALE',
        vendorState: 'stale',
        checkedAt: '2026-10-27T05:00:00.000Z',
        lastSuccessAt: null,
        message: 'TABLETRACKING IS STALE — DOCKETS MAY BE THE LAST MIRRORED SNAPSHOT',
      } satisfies DocketFreshness,
    })

    render(<KitchenDocketsClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('● STALE')).toBeTruthy())
    expect(screen.getByText(/NOT CONFIRMED LIVE/)).toBeTruthy()
    expect(
      screen.getByText(new RegExp(`FETCHED ${expectedClock(PAYLOAD.fetchedAt)}`)),
    ).toBeTruthy()
    expect(screen.getByText('SMITH')).toBeTruthy()
    // Non-live freshness uses neutral subtitle wording; the badge carries STALE.
    expect(screen.queryByText(/LIVE OPEN SALES FROM SWIFTDOSNET/)).toBeNull()
    expect(screen.getByText(/AUTO-REFRESHES EVERY 5 S/).textContent).toContain(
      'OPEN SALES FROM SWIFTDOSNET',
    )
  })

  it('shows SNAPSHOT for a disabled tabletracking source', async () => {
    globalThis.fetch = mockFetch({
      ...PAYLOAD,
      freshness: {
        level: 'SNAPSHOT',
        vendorState: 'disabled',
        checkedAt: null,
        lastSuccessAt: null,
        message: 'TABLETRACKING IS DISABLED — MIRROR ONLY',
      } satisfies DocketFreshness,
    })

    render(<KitchenDocketsClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('● SNAPSHOT')).toBeTruthy())
    expect(screen.getByText(/DOCKETS COME FROM THE SYNCED SNAPSHOT/)).toBeTruthy()
    expect(
      screen.getByText(new RegExp(`FETCHED ${expectedClock(PAYLOAD.fetchedAt)}`)),
    ).toBeTruthy()
  })

  it('shows UNKNOWN when the freshness marker is missing', async () => {
    const legacy = { ...PAYLOAD } as Record<string, unknown>
    delete legacy.freshness
    globalThis.fetch = mockFetch(legacy)

    render(<KitchenDocketsClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('● UNKNOWN')).toBeTruthy())
    expect(screen.getByText(/VERIFY ON THE POS/)).toBeTruthy()
    expect(screen.getByText('SMITH')).toBeTruthy()
  })

  it('shows LIVE · SYNCING for a running tabletracking source', async () => {
    globalThis.fetch = mockFetch({
      ...PAYLOAD,
      freshness: {
        level: 'LIVE',
        vendorState: 'running',
        checkedAt: '2026-10-27T05:00:00.000Z',
        lastSuccessAt: null,
        message: 'SYNCING',
      } satisfies DocketFreshness,
    })

    render(<KitchenDocketsClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('● LIVE · SYNCING')).toBeTruthy())
    expect(screen.queryByText(/NOT CONFIRMED LIVE/)).toBeNull()
  })

  it('shows UPDATED from fetchedAt (not the response time or generatedAt)', async () => {
    const fetchedAt = '2026-10-27T06:30:45.000Z'
    globalThis.fetch = mockFetch({
      ...PAYLOAD,
      generatedAt: '2026-10-27T05:00:00.000Z',
      fetchedAt,
    })

    render(<KitchenDocketsClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() =>
      expect(screen.getByText(`UPDATED ${expectedClock(fetchedAt)}`)).toBeTruthy(),
    )
  })
})

function straightTicket(overrides: Record<string, unknown> = {}) {
  return {
    transactionId: 501,
    transactionKey: '501',
    source: 'STRAIGHT',
    tableNumber: 0,
    tableName: '',
    booking: '',
    covers: 0,
    clerk: 'JANE',
    terminal: 'REG 1',
    opened: '2026-10-27 17:55:00',
    saleCompleted: '2026-10-27 17:58:00',
    receiptNumber: 12,
    lines: [
      {
        detailId: 1,
        lineKey: '1',
        addedAt: '2026-10-27 17:55:00',
        inventoryCode: 'COFFEE',
        description: 'FLAT WHITE',
        quantity: 1,
        value: 6,
        seat: null,
        clerk: 3,
        printGroup: 'DRINKS',
        pluText: '',
        system: false,
        instruction: false,
        status: 'PENDING',
        statusAt: null,
        statusById: null,
        statusByName: null,
      },
    ],
    ...overrides,
  }
}

function straightPayload(overrides: Record<string, unknown> = {}) {
  return {
    ...PAYLOAD,
    straightDockets: [straightTicket()],
    straight: {
      available: true,
      error: null,
      truncated: false,
      clearedBefore: null,
      from: '2026-10-27 17:00',
      to: '2026-10-27 18:00',
    },
    dietary: { COFFEE: ['MILK'] },
    canUpdate: true,
    ...overrides,
  }
}

function mockGetAndPatch(
  payload: unknown,
  patchResponse: (body: Record<string, unknown>) => Promise<Response> | Response,
  onPatch?: (body: Record<string, unknown>) => void,
) {
  return vi.fn((url: string, init?: RequestInit) => {
    if (String(url).startsWith('/api/admin/swiftpos/dockets/status')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      onPatch?.(body)
      return Promise.resolve(patchResponse(body))
    }
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(payload) } as Response)
  }) as unknown as typeof fetch
}

describe('KitchenDocketsClient KVS (#396)', () => {
  beforeEach(() => {
    calls = 0
    requestedUrls = []
    setVisibility('visible')
    vi.mocked(getActiveVenueId).mockReturnValue('v1')
  })
  afterEach(() => {
    vi.useRealTimers()
    setVisibility('visible')
    vi.restoreAllMocks()
  })

  it('renders open-table and COUNTER / TAKEAWAY tickets with dietary badges and no instruction buttons', async () => {
    globalThis.fetch = mockFetch(straightPayload())

    render(<KitchenDocketsClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('COUNTER / TAKEAWAY')).toBeTruthy())
    expect(screen.getByText('SMITH')).toBeTruthy()
    expect(screen.getByText('FLAT WHITE')).toBeTruthy()
    expect(screen.getByText(/RECEIPT 12/)).toBeTruthy()
    expect(screen.getByText('MILK')).toBeTruthy()
    // Every dish line has the three KVS buttons; the instruction line does not.
    expect(screen.getAllByRole('button', { name: 'COOK' })).toHaveLength(3)
    expect(screen.getAllByRole('button', { name: 'READY' })).toHaveLength(3)
    expect(screen.getAllByRole('button', { name: 'SERVED' })).toHaveLength(3)
  })

  it('writes COOK optimistically with the exact payload and shows who/when/waiting age', async () => {
    let patchBody: Record<string, unknown> | null = null
    globalThis.fetch = mockGetAndPatch(
      straightPayload(),
      () => ({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            source: 'STRAIGHT',
            transactionId: '501',
            lineKey: '1',
            status: 'COOKING',
            statusAt: '2026-10-27T05:00:00.000Z',
            byName: 'JANE',
          }),
      } as unknown as Response),
      (body) => {
        patchBody = body
      },
    )

    render(<KitchenDocketsClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('FLAT WHITE')).toBeTruthy())
    const group = screen.getByRole('group', { name: 'STATUS FLAT WHITE' })
    fireEvent.click(within(group).getByRole('button', { name: 'COOK' }))

    await waitFor(() => expect(screen.getByText('BY JANE')).toBeTruthy())
    expect(patchBody).toEqual({
      venueId: 'v1',
      source: 'STRAIGHT',
      transactionId: '501',
      lineKey: '1',
      status: 'COOKING',
    })
    expect(within(group).getByRole('button', { name: 'COOK' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText(/WAITING \d+M/)).toBeTruthy()
  })

  it('shows an optimistic press, then rolls back and reports an error when the PATCH fails', async () => {
    let resolvePatch!: (value: Response) => void
    const pending = new Promise<Response>((resolve) => {
      resolvePatch = resolve
    })
    globalThis.fetch = mockGetAndPatch(straightPayload(), () => pending)

    render(<KitchenDocketsClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('FLAT WHITE')).toBeTruthy())
    const group = screen.getByRole('group', { name: 'STATUS FLAT WHITE' })
    const readyButton = within(group).getByRole('button', { name: 'READY' })
    fireEvent.click(readyButton)
    await waitFor(() => expect(readyButton.getAttribute('aria-pressed')).toBe('true'))

    await act(async () => {
      resolvePatch({
        ok: false,
        status: 500,
        json: () => Promise.resolve({ error: 'SAVE FAILED' }),
      } as Response)
      await pending
    })

    await waitFor(() => expect(screen.getByText('SAVE FAILED')).toBeTruthy())
    expect(readyButton.getAttribute('aria-pressed')).toBe('false')
    expect(screen.queryByText(/^BY /)).toBeNull()
  })

  it('keeps a straight ticket visible while the final SERVED PATCH is in flight, then hides it from ALL once confirmed', async () => {
    let resolvePatch!: (value: Response) => void
    const pending = new Promise<Response>((resolve) => {
      resolvePatch = resolve
    })
    const ticket = straightTicket({
      lines: [
        {
          detailId: 1,
          lineKey: '1',
          addedAt: '2026-10-27 17:55:00',
          inventoryCode: 'COFFEE',
          description: 'FLAT WHITE',
          quantity: 1,
          value: 6,
          seat: null,
          clerk: 3,
          printGroup: 'DRINKS',
          pluText: '',
          system: false,
          instruction: false,
          status: 'SERVED',
          statusAt: '2026-10-27T05:00:00.000Z',
          statusById: null,
          statusByName: null,
        },
        {
          detailId: 2,
          lineKey: '2',
          addedAt: '2026-10-27 17:56:00',
          inventoryCode: 'TEA',
          description: 'TEA',
          quantity: 1,
          value: 5,
          seat: null,
          clerk: 3,
          printGroup: 'DRINKS',
          pluText: '',
          system: false,
          instruction: false,
          status: 'PENDING',
          statusAt: null,
          statusById: null,
          statusByName: null,
        },
      ],
    })
    globalThis.fetch = mockGetAndPatch(
      straightPayload({ straightDockets: [ticket] }),
      () => pending,
    )

    render(<KitchenDocketsClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('TEA')).toBeTruthy())
    const group = screen.getByRole('group', { name: 'STATUS TEA' })
    fireEvent.click(within(group).getByRole('button', { name: 'SERVED' }))

    // Optimistic SERVED is shown, but the ticket must not vanish before the
    // PATCH confirms.
    await waitFor(() =>
      expect(within(group).getByRole('button', { name: 'SERVED' }).getAttribute('aria-pressed')).toBe('true'),
    )
    expect(screen.getByText('COUNTER / TAKEAWAY')).toBeTruthy()
    expect(screen.getByText('TEA')).toBeTruthy()

    await act(async () => {
      resolvePatch({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            source: 'STRAIGHT',
            transactionId: '501',
            lineKey: '2',
            status: 'SERVED',
            statusAt: '2026-10-27T05:05:00.000Z',
            byName: 'JANE',
          }),
      } as Response)
      await pending
    })

    await waitFor(() => expect(screen.queryByText('COUNTER / TAKEAWAY')).toBeNull())
    expect(screen.getByText('SMITH')).toBeTruthy()
  })

  it('keeps a straight ticket visible and rolls back when the final SERVED PATCH fails', async () => {
    const ticket = straightTicket()
    globalThis.fetch = mockGetAndPatch(straightPayload({ straightDockets: [ticket] }), () => ({
      ok: false,
      status: 500,
      json: () => Promise.resolve({ error: 'SAVE FAILED' }),
    } as unknown as Response))

    render(<KitchenDocketsClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('FLAT WHITE')).toBeTruthy())
    const group = screen.getByRole('group', { name: 'STATUS FLAT WHITE' })
    fireEvent.click(within(group).getByRole('button', { name: 'SERVED' }))

    await waitFor(() => expect(screen.getByText('SAVE FAILED')).toBeTruthy())
    expect(screen.getByText('COUNTER / TAKEAWAY')).toBeTruthy()
    expect(screen.getByText('FLAT WHITE')).toBeTruthy()
    expect(within(group).getByRole('button', { name: 'SERVED' }).getAttribute('aria-pressed')).toBe('false')
  })

  it('shows a completed straight ticket under DONE and undoes it back to OPEN when SERVED is tapped again', async () => {
    const completed = straightTicket({
      lines: [
        {
          detailId: 1,
          lineKey: '1',
          addedAt: '2026-10-27 17:55:00',
          inventoryCode: 'COFFEE',
          description: 'FLAT WHITE',
          quantity: 1,
          value: 6,
          seat: null,
          clerk: 3,
          printGroup: 'DRINKS',
          pluText: '',
          system: false,
          instruction: false,
          status: 'SERVED',
          statusAt: '2026-10-27T05:00:00.000Z',
          statusById: null,
          statusByName: null,
        },
      ],
    })
    let patchBody: Record<string, unknown> | null = null
    globalThis.fetch = mockGetAndPatch(
      straightPayload({ straightDockets: [completed] }),
      () => ({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            source: 'STRAIGHT',
            transactionId: '501',
            lineKey: '1',
            status: 'PENDING',
            statusAt: null,
            byName: null,
          }),
      } as unknown as Response),
      (body) => {
        patchBody = body
      },
    )

    render(<KitchenDocketsClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('SMITH')).toBeTruthy())
    // Completed straight tickets are hidden from ALL (and OPEN).
    expect(screen.queryByText('COUNTER / TAKEAWAY')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'DONE' }))
    expect(screen.getByText('COUNTER / TAKEAWAY')).toBeTruthy()
    const group = screen.getByRole('group', { name: 'STATUS FLAT WHITE' })
    const servedButton = within(group).getByRole('button', { name: 'SERVED' })
    expect(servedButton.getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(servedButton)
    await waitFor(() => expect(patchBody).not.toBeNull())
    expect(patchBody).toEqual({
      venueId: 'v1',
      source: 'STRAIGHT',
      transactionId: '501',
      lineKey: '1',
      status: 'PENDING',
    })

    // Once the undo is confirmed the ticket leaves DONE and returns to OPEN.
    await waitFor(() => expect(screen.queryByText('FLAT WHITE')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'OPEN' }))
    expect(screen.getByText('COUNTER / TAKEAWAY')).toBeTruthy()
    expect(screen.getByText('FLAT WHITE')).toBeTruthy()
  })

  it('merges open and straight tickets oldest-first by their wall-clock anchor', async () => {
    globalThis.fetch = mockFetch(straightPayload())

    render(<KitchenDocketsClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('COUNTER / TAKEAWAY')).toBeTruthy())

    // Table 3 (17:45) < COUNTER / TAKEAWAY (17:55) < SMITH (18:03).
    const table3 = screen.getByText('Table 3')
    const straight = screen.getByText('COUNTER / TAKEAWAY')
    const smith = screen.getByText('SMITH')
    expect(
      table3.compareDocumentPosition(straight) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(
      straight.compareDocumentPosition(smith) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('filters tickets by station and by ALL / OPEN / DONE', async () => {
    const doneOpen = {
      transactionId: 9003,
      tableNumber: 5,
      tableName: 'Table 5',
      booking: 'DONE GUEST',
      covers: 2,
      clerk: '4',
      terminal: 'FOH',
      opened: '2026-10-27 17:30:00',
      source: 'OPEN_TABLE',
      lines: [
        {
          detailId: 9,
          lineKey: '9',
          addedAt: '2026-10-27 17:31:00',
          inventoryCode: 'STEAK',
          description: 'STEAK',
          quantity: 1,
          value: 30,
          seat: null,
          clerk: 4,
          printGroup: 'GRILL',
          pluText: '',
          system: false,
          instruction: false,
          status: 'SERVED',
          statusAt: '2026-10-27T04:00:00.000Z',
          statusById: null,
          statusByName: null,
        },
      ],
    }
    const payload = straightPayload({
      dockets: [...PAYLOAD.dockets, doneOpen],
    })
    globalThis.fetch = mockFetch(payload)

    render(<KitchenDocketsClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('DONE GUEST')).toBeTruthy())

    // Station filter keeps only tickets with a line in that station.
    fireEvent.change(screen.getByLabelText('STATION'), { target: { value: 'GRILL' } })
    expect(screen.getByText('SMITH')).toBeTruthy()
    expect(screen.getByText('DONE GUEST')).toBeTruthy()
    expect(screen.queryByText('COUNTER / TAKEAWAY')).toBeNull()
    expect(screen.queryByText('LAGER')).toBeNull()
    fireEvent.change(screen.getByLabelText('STATION'), { target: { value: '__ALL__' } })

    // DONE shows only fully SERVED tickets; OPEN hides them.
    fireEvent.click(screen.getByRole('button', { name: 'DONE' }))
    expect(screen.getByText('DONE GUEST')).toBeTruthy()
    expect(screen.queryByText('SMITH')).toBeNull()
    expect(screen.queryByText('COUNTER / TAKEAWAY')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'OPEN' }))
    expect(screen.getByText('SMITH')).toBeTruthy()
    expect(screen.getByText('COUNTER / TAKEAWAY')).toBeTruthy()
    expect(screen.queryByText('DONE GUEST')).toBeNull()
  })

  it('shows STRAIGHT SALES UNAVAILABLE and still renders the open dockets', async () => {
    globalThis.fetch = mockFetch(
      straightPayload({
        straightDockets: [],
        straight: {
          available: false,
          error: 'paid source exploded',
          truncated: false,
          clearedBefore: null,
          from: null,
          to: null,
        },
      }),
    )

    render(<KitchenDocketsClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('STRAIGHT SALES UNAVAILABLE')).toBeTruthy())
    expect(screen.getByText('paid source exploded')).toBeTruthy()
    expect(screen.getByText('SMITH')).toBeTruthy()
    expect(screen.queryByText(/AUTO-REFRESH PAUSED/)).toBeNull()
  })

  it('labels a truncated straight feed and handles an empty board', async () => {
    globalThis.fetch = mockFetch(
      straightPayload({
        straight: { available: true, error: null, truncated: true, clearedBefore: null, from: null, to: null },
      }),
    )
    const { unmount } = render(<KitchenDocketsClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText(/STRAIGHT SALES TRUNCATED/)).toBeTruthy())
    unmount()

    globalThis.fetch = mockFetch({ ...straightPayload({ straightDockets: [] }), dockets: [] })
    render(<KitchenDocketsClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText(/NO OPEN KITCHEN DOCKETS/)).toBeTruthy())
  })

  it('shows a CLEARED BEFORE notice only when straight.clearedBefore is present', async () => {
    globalThis.fetch = mockFetch(
      straightPayload({
        straight: {
          available: true,
          error: null,
          truncated: false,
          clearedBefore: '2026-10-27 17:00:00',
          from: '2026-10-27 17:00',
          to: '2026-10-27 18:00',
        },
      }),
    )
    const { unmount } = render(<KitchenDocketsClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() =>
      expect(screen.getByText('CLEARED BEFORE 2026-10-27 17:00:00')).toBeTruthy(),
    )
    unmount()

    globalThis.fetch = mockFetch(straightPayload())
    render(<KitchenDocketsClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('COUNTER / TAKEAWAY')).toBeTruthy())
    expect(screen.queryByText(/CLEARED BEFORE/)).toBeNull()
  })

  it('renders status buttons only on dish rows; instruction and system rows stay indented without buttons', async () => {
    const line = (overrides: Record<string, unknown>) => ({
      detailId: 1,
      lineKey: '1',
      addedAt: '2026-10-27 17:55:00',
      inventoryCode: 'COFFEE',
      description: 'FLAT WHITE',
      quantity: 1,
      value: 6,
      seat: null,
      clerk: 3,
      printGroup: 'DRINKS',
      pluText: '',
      system: false,
      instruction: false,
      status: 'PENDING',
      statusAt: null,
      statusById: null,
      statusByName: null,
      ...overrides,
    })
    const ticket = straightTicket({
      lines: [
        line({ detailId: 1, lineKey: '1', description: 'FLAT WHITE' }),
        line({ detailId: 2, lineKey: '2', description: 'OAT MILK', quantity: 0, value: 0, instruction: true }),
        line({ detailId: 3, lineKey: '3', description: 'COMMENTS', inventoryCode: 'ØCOMMENTS', system: true }),
      ],
    })
    globalThis.fetch = mockFetch(
      straightPayload({ dockets: [], straightDockets: [ticket] }),
    )

    render(<KitchenDocketsClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('FLAT WHITE')).toBeTruthy())
    expect(screen.getByText('OAT MILK')).toBeTruthy()
    expect(screen.getByText('COMMENTS')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'COOK' })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: 'READY' })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: 'SERVED' })).toHaveLength(1)
    expect(screen.queryByRole('group', { name: 'STATUS OAT MILK' })).toBeNull()
    expect(screen.queryByRole('group', { name: 'STATUS COMMENTS' })).toBeNull()
  })

  it('hides status buttons when canUpdate is false', async () => {
    globalThis.fetch = mockFetch(straightPayload({ canUpdate: false }))
    render(<KitchenDocketsClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('FLAT WHITE')).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'COOK' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'READY' })).toBeNull()
  })
})
