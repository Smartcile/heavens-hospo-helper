import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { buildParkingLiveBoard, formatLiveMoment } from '@/lib/parking-live'
import { buildParkingMetrics } from '@/lib/parking-metrics'
import { ParkingMetricsClient } from './ParkingMetricsClient'

const METRICS = buildParkingMetrics({
  timezone: 'Pacific/Auckland',
  kiosk90: [{ createdAt: '2026-11-12T10:00:00Z', status: 'CONFIRMED' }],
  worker90: [],
  claims: [],
  staff: {
    activePlates: 2,
    entered: 1,
    awaitingEntry: 1,
    pending: 0,
    approved: 1,
    rejected: 0,
  },
  members: 3,
  memberPlates: 4,
  health: { ok: 1, failed: 0, lastCheckAt: null, lastCheckOk: true, message: 'OK' },
})

const RANGE = { from: null, to: '2026-11-12T10:00:00.000Z', timezone: 'Pacific/Auckland' }

const NOW = new Date('2026-11-29T10:00:00.000Z')

const LIVE = buildParkingLiveBoard({
  timezone: 'Pacific/Auckland',
  now: NOW,
  types: [
    {
      id: 't1',
      name: 'RAYC',
      credentialMode: 'MEMBER',
      isActive: true,
      showOnKiosk: true,
      durationMinutes: 240,
      slotLimit: 3,
      logPlates: true,
      sortOrder: 0,
    },
    {
      id: 't2',
      name: 'TRUST',
      credentialMode: 'PIN',
      isActive: true,
      showOnKiosk: true,
      durationMinutes: 240,
      slotLimit: null,
      logPlates: false,
      sortOrder: 1,
    },
  ],
  claims: [
    {
      id: 'c1',
      typeId: 't1',
      credentialKind: 'MEMBER',
      licensePlate: 'ABC123',
      status: 'CONFIRMED',
      createdAt: '2026-11-29T08:00:00.000Z',
      validUntil: '14:00',
    },
    {
      id: 'c2',
      typeId: 't1',
      credentialKind: 'GUEST',
      licensePlate: 'XYZ789',
      status: 'MANUAL_CONFIRMED',
      createdAt: '2026-11-29T07:00:00.000Z',
    },
    {
      id: 'c3',
      typeId: 't1',
      credentialKind: 'MEMBER',
      licensePlate: null,
      status: 'SLOT_LIMIT',
      createdAt: '2026-11-29T09:00:00.000Z',
    },
    {
      id: 'c4',
      typeId: 't1',
      credentialKind: 'MEMBER',
      licensePlate: null,
      status: 'EXHAUSTED',
      message: 'NO SLOTS LEFT',
      createdAt: '2026-11-29T09:30:00.000Z',
    },
    {
      id: 'c5',
      typeId: 't2',
      credentialKind: 'EVENT_PIN',
      licensePlate: 'SECRET',
      status: 'CONFIRMED',
      createdAt: '2026-11-29T08:30:00.000Z',
    },
  ],
})

const fetchMock = vi.fn()

function liveCalls(): number {
  return fetchMock.mock.calls.filter(([url]) => String(url) === '/api/admin/parking/live')
    .length
}

async function flush() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

function setVisible() {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
}

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation((url: string) =>
    Promise.resolve({
      ok: true,
      json: async () =>
        String(url) === '/api/admin/parking/live'
          ? LIVE
          : { metrics: METRICS, range: RANGE },
    } as Response),
  )
  vi.stubGlobal('fetch', fetchMock)
  setVisible()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('ParkingMetricsClient', () => {
  it('renders the report summary and per-system counts by default', async () => {
    render(<ParkingMetricsClient />)
    expect(await screen.findByText(/plate entries/i)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /90 MINUTE/i })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /4 HOUR/i })).toBeInTheDocument()
    expect(screen.getByText('STAFF CARPARK')).toBeInTheDocument()
    expect(screen.getByText('MEMBERS')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/api/admin/parking/metrics?range=30d', {
      cache: 'no-store',
    })
    expect(liveCalls()).toBe(0)
  })

  it('refetches the report when the range changes', async () => {
    render(<ParkingMetricsClient />)
    await screen.findByText(/plate entries/i)
    fireEvent.click(screen.getByRole('button', { name: '7 DAYS' }))
    await waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith('/api/admin/parking/metrics?range=7d', {
        cache: 'no-store',
      }),
    )
  })

  it('switches to the LIVE board with parked cars and today’s limit hits', async () => {
    render(<ParkingMetricsClient />)
    await screen.findByText(/plate entries/i)

    fireEvent.click(screen.getByRole('button', { name: 'LIVE' }))

    expect(await screen.findByRole('heading', { name: 'RAYC' })).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/api/admin/parking/live', { cache: 'no-store' })
    expect(screen.getByText('ABC123')).toBeInTheDocument()
    expect(screen.getByText('XYZ789')).toBeInTheDocument()
    // counts-only type: its stored plate is never rendered
    expect(screen.getByText('PLATE NOT LOGGED')).toBeInTheDocument()
    expect(screen.queryByText('SECRET')).not.toBeInTheDocument()
    expect(screen.getByText(/VPERMIT SAID: NO SLOTS LEFT/)).toBeInTheDocument()
    expect(screen.getByText('COUNTS ONLY')).toBeInTheDocument()
    // the report table is gone once LIVE is showing
    expect(screen.queryByRole('heading', { name: /90 MINUTE/i })).not.toBeInTheDocument()
  })

  it('narrows the live cars by plate and type chip', async () => {
    render(<ParkingMetricsClient />)
    await screen.findByText(/plate entries/i)
    fireEvent.click(screen.getByRole('button', { name: 'LIVE' }))
    await screen.findByRole('heading', { name: 'RAYC' })

    fireEvent.change(screen.getByPlaceholderText('SEARCH PLATE'), { target: { value: 'xyz' } })
    expect(screen.queryByText('ABC123')).not.toBeInTheDocument()
    expect(screen.getByText('XYZ789')).toBeInTheDocument()
    // TRUST has no matching car, so its card is filtered out too.
    expect(screen.queryByRole('heading', { name: 'TRUST' })).not.toBeInTheDocument()

    fireEvent.change(screen.getByPlaceholderText('SEARCH PLATE'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: /^TRUST ·/ }))
    expect(screen.queryByRole('heading', { name: 'RAYC' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'TRUST' })).toBeInTheDocument()
  })

  it('polls the live board every 30 s while visible and refetches on REFRESH', async () => {
    vi.useFakeTimers()
    render(<ParkingMetricsClient />)
    await flush()

    fireEvent.click(screen.getByRole('button', { name: 'LIVE' }))
    await flush()
    expect(liveCalls()).toBe(1)

    await act(async () => {
      vi.advanceTimersByTime(30_000)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(liveCalls()).toBe(2)

    fireEvent.click(screen.getByRole('button', { name: '↻ REFRESH' }))
    await flush()
    expect(liveCalls()).toBe(3)

    // Re-rendering the header proves the poll landed without dropping to an
    // empty state.
    expect(
      screen.getByText(`GENERATED ${formatLiveMoment(LIVE.generatedAt, LIVE.timezone)} · Pacific/Auckland · 30 S POLL WHILE VISIBLE`),
    ).toBeInTheDocument()
  })

  it('shows the shared-from banner for a shared receiver metrics response (#424)', async () => {
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: async () =>
          String(url) === '/api/admin/parking/live'
            ? LIVE
            : {
                metrics: METRICS,
                range: RANGE,
                shared: true,
                canEdit: false,
                sharedFrom: { venueId: 'SRC', venueName: 'SOURCE VENUE' },
              },
      } as Response),
    )
    render(<ParkingMetricsClient />)
    expect(
      await screen.findByText('SHARED FROM SOURCE VENUE - MANAGE FREE THE PARKING IN SOURCE VENUE'),
    ).toBeInTheDocument()
    expect(await screen.findByText('PARKING METRICS')).toBeInTheDocument()
  })

  it('stops polling when the tab is hidden', async () => {
    vi.useFakeTimers()
    render(<ParkingMetricsClient />)
    await flush()
    fireEvent.click(screen.getByRole('button', { name: 'LIVE' }))
    await flush()
    expect(liveCalls()).toBe(1)

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await act(async () => {
      vi.advanceTimersByTime(90_000)
      await Promise.resolve()
    })
    expect(liveCalls()).toBe(1)
    setVisible()
  })
})
