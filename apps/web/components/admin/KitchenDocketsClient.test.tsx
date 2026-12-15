import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react'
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
