import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { SwiftPosSalesClient } from '@/components/admin/SwiftPosSalesClient'

vi.mock('@/components/ui/Toast', () => ({ pushToast: vi.fn() }))
vi.mock('@/lib/active-venue', () => ({ getActiveVenueId: () => 'v1' }))

const REPORT = {
  from: '2026-10-06',
  to: '2026-10-06',
  products: 3,
  mapped: 2,
  totalQty: 20,
  matchedQty: 15,
  matched: [
    { inventoryCode: 'TAP ASAHI', label: 'Asahi', qty: 12, gross: 168, net: 146, itemId: 'm1', itemName: 'ASAHI TAP', serveSummary: '400ML · KEG-ASAHI' },
  ],
  unmatched: [{ inventoryCode: 'MYSTERY', label: 'Mystery', qty: 5, gross: 40, net: 35 }],
  consumption: {
    matchedQty: 15,
    totalQty: 20,
    drawdown: [{ inventoryItemId: 'i1', name: 'KEG-ASAHI', qty: 4800, unit: 'BASE', currentQty: 3000, variance: -1800 }],
    errors: ['SOMETHING — NO SERVES'],
  },
}

type IdentityStatus = 'OK' | 'MISSING' | 'MISMATCH' | 'AUTH_REQUIRED' | 'UNREACHABLE'

function snapshot(status: IdentityStatus, overrides: Record<string, unknown> = {}) {
  const ok = status === 'OK' || status === 'MISSING'
  return {
    checkedAt: new Date(Date.now() - 4 * 60 * 1000).toISOString(),
    ok,
    baseUrl: 'http://swift:5080',
    message:
      status === 'OK'
        ? 'CONNECTED — SWIFTDOSNET — API 1 — AUTH NONE — 3 LOCATIONS — 12 TERMINALS — 63 CLERKS'
        : status === 'MISSING'
          ? 'CONNECTED — IDENTITY UNVERIFIED — SWIFTDOSNET BUILD HAS NO /api/version — 3 LOCATIONS — 12 TERMINALS — 63 CLERKS'
          : 'NOT CONNECTED — NOT A SWIFTDOSNET ENDPOINT',
    latencyMs: 120,
    identity: { status, service: status === 'OK' ? 'SwiftDOSNet' : null, apiVersion: status === 'OK' ? '1' : null, authMode: 'none', message: status, canProceed: ok },
    counts: { locations: 3, terminals: 12, clerks: 63 },
    health: { source: 'NONE', available: false, lastSyncAt: null, message: 'HEALTH: NOT AVAILABLE' },
    ...overrides,
  }
}

function healthResponse(body: unknown, ok = true, status = 200) {
  return Promise.resolve({ ok, status, json: () => Promise.resolve(body) })
}

function mockFetch(options: {
  health?: unknown
  post?: unknown
  postOk?: boolean
  postStatus?: number
  healthOk?: boolean
  healthStatus?: number
} = {}) {
  return vi.fn((url: string, init?: RequestInit) => {
    const u = String(url)
    if (u.startsWith('/api/admin/swiftpos/health')) {
      if (init?.method === 'POST') {
        return healthResponse(options.post ?? null, options.postOk ?? true, options.postStatus ?? 200)
      }
      return healthResponse(options.health ?? null, options.healthOk ?? true, options.healthStatus ?? 200)
    }
    if (u.startsWith('/api/admin/swiftpos/sales')) return healthResponse(REPORT)
    if (u.startsWith('/api/admin/venues')) {
      return healthResponse([{ id: 'v1', name: 'DEMO', swiftPosBaseUrl: 'http://swift:5080' }])
    }
    return healthResponse(null)
  })
}

function useFetch(options: Parameters<typeof mockFetch>[0] = {}) {
  const fetchMock = mockFetch(options)
  globalThis.fetch = fetchMock as unknown as typeof fetch
  return fetchMock
}

describe('SwiftPosSalesClient', () => {
  beforeEach(() => { useFetch() })
  afterEach(() => { vi.restoreAllMocks() })

  it('loads the venue URL and renders the matched/unmatched sales and drawdown', async () => {
    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    // The venue's SwiftDOSnet URL pre-fills the connection field.
    await waitFor(() => expect(screen.getByDisplayValue('http://swift:5080')).toBeTruthy())

    fireEvent.click(screen.getByText('↻ RUN — PULL + DRAWDOWN'))

    await waitFor(() => expect(screen.getByText('ASAHI TAP')).toBeTruthy())
    expect(screen.getByText('MYSTERY')).toBeTruthy() // unmatched mapping gap
    expect(screen.getByText('KEG-ASAHI')).toBeTruthy() // drawdown row
    expect(screen.getByText('-1800')).toBeTruthy() // negative variance
    expect(screen.getByText('SOMETHING — NO SERVES')).toBeTruthy() // expansion problem
  })

  it('renders the cached health strip (identity, lookups, health, last checked, URL)', async () => {
    useFetch({ health: { baseUrl: 'http://swift:5080', snapshot: snapshot('OK') } })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('● CONNECTED')).toBeTruthy())
    expect(screen.getByText('● CONNECTED').className).toContain('text-success')
    expect(screen.getByText('OK — API 1 — AUTH NONE')).toBeTruthy()
    expect(screen.getByText('3 LOCATIONS — 12 TERMINALS — 63 CLERKS')).toBeTruthy()
    expect(screen.getByText('HEALTH: NOT AVAILABLE')).toBeTruthy()
    expect(screen.getByText('4 MIN AGO')).toBeTruthy()
    expect(screen.getByText('http://swift:5080')).toBeTruthy()
    // TEST CONNECTION checks the saved URL, never the unsaved input.
    expect(screen.getByText('SAVE THE URL FIRST')).toBeTruthy()
  })

  it('treats a PR 1 snapshot with no health key as HEALTH: NOT AVAILABLE', async () => {
    const legacy = { ...snapshot('OK') } as Record<string, unknown>
    delete legacy.health
    useFetch({ health: { snapshot: legacy } })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('● CONNECTED')).toBeTruthy())
    expect(screen.getByText('HEALTH: NOT AVAILABLE')).toBeTruthy()
  })

  it('shows amber for a MISSING identity even when the check reports ok', async () => {
    useFetch({ health: { snapshot: snapshot('MISSING') } })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('● IDENTITY UNVERIFIED')).toBeTruthy())
    const verdict = screen.getByText('● IDENTITY UNVERIFIED')
    expect(verdict.className).toContain('text-warning')
    expect(verdict.className).not.toContain('text-success')
    expect(screen.getByText('MISSING — AUTH NONE')).toBeTruthy()
  })

  it('shows red for a MISSING identity when the link itself failed', async () => {
    useFetch({
      health: {
        snapshot: snapshot('MISSING', {
          ok: false,
          message: 'NOT CONNECTED — SwiftDOSnet returned 503',
        }),
      },
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('● NOT CONNECTED')).toBeTruthy())
    expect(screen.getByText('● NOT CONNECTED').className).toContain('text-danger')
  })

  it('shows red for a contract mismatch', async () => {
    useFetch({ health: { snapshot: snapshot('MISMATCH') } })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('● NOT CONNECTED')).toBeTruthy())
    expect(screen.getByText('● NOT CONNECTED').className).toContain('text-danger')
    expect(screen.getByText('NOT CHECKED — IDENTITY BLOCKED')).toBeTruthy()
  })

  it('renders the /api/status fallback label from the snapshot', async () => {
    useFetch({
      health: {
        snapshot: snapshot('OK', {
          health: {
            source: 'STATUS',
            available: true,
            lastSyncAt: null,
            message: 'HEALTH ENDPOINT NOT AVAILABLE — STATUS FALLBACK',
          },
        }),
      },
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() =>
      expect(screen.getByText('HEALTH ENDPOINT NOT AVAILABLE — STATUS FALLBACK')).toBeTruthy(),
    )
  })

  it('treats a missing health grant (403) as neutral, not an outage', async () => {
    useFetch({ health: { error: 'Forbidden' }, healthOk: false, healthStatus: 403 })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('● NO ACCESS TO SWIFT POS HEALTH')).toBeTruthy())
    expect(screen.getByText('● NO ACCESS TO SWIFT POS HEALTH').className).toContain('text-grey-light')
    expect(screen.queryByText('● NOT CONNECTED')).toBeNull()
    expect(screen.queryByText('TEST CONNECTION')).toBeNull()
  })

  it('treats an unconfigured venue (400) as neutral NOT CONFIGURED', async () => {
    useFetch({
      health: { error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE' },
      healthOk: false,
      healthStatus: 400,
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('● NOT CONFIGURED')).toBeTruthy())
    expect(screen.getByText('● NOT CONFIGURED').className).toContain('text-grey-light')
    expect(screen.queryByText('● NOT CONNECTED')).toBeNull()
    expect(screen.queryByText('TEST CONNECTION')).toBeNull()
  })

  it('shows red when TEST CONNECTION receives a 502 with a snapshot', async () => {
    useFetch({
      health: null,
      post: {
        error: 'COULD NOT REACH SWIFTDOSNET: connection refused',
        snapshot: snapshot('OK', {
          ok: false,
          message: 'NOT CONNECTED — COULD NOT REACH SWIFTDOSNET: connection refused',
        }),
      },
      postOk: false,
      postStatus: 502,
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('● NOT CHECKED YET')).toBeTruthy())
    fireEvent.click(screen.getByText('TEST CONNECTION'))

    await waitFor(() => expect(screen.getByText('● NOT CONNECTED')).toBeTruthy())
    expect(screen.getByText('● NOT CONNECTED').className).toContain('text-danger')
  })

  it('TEST CONNECTION forces a POST and shows the refreshed verdict', async () => {
    const fetchMock = mockFetch({
      health: null,
      post: { ok: true, snapshot: snapshot('OK') },
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('● NOT CHECKED YET')).toBeTruthy())
    fireEvent.click(screen.getByText('TEST CONNECTION'))

    await waitFor(() => expect(screen.getByText('● CONNECTED')).toBeTruthy())
    const call = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url).startsWith('/api/admin/swiftpos/health') &&
        (init as RequestInit | undefined)?.method === 'POST',
    )
    expect(call).toBeTruthy()
  })

  it('surfaces the POST failure text', async () => {
    useFetch({
      health: null,
      post: { error: 'COULD NOT REACH SWIFTDOSNET: connection refused' },
      postOk: false,
      postStatus: 502,
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('● NOT CHECKED YET')).toBeTruthy())
    fireEvent.click(screen.getByText('TEST CONNECTION'))

    await waitFor(() =>
      expect(
        screen.getByText('COULD NOT REACH SWIFTDOSNET: connection refused'),
      ).toBeTruthy(),
    )
  })
})
