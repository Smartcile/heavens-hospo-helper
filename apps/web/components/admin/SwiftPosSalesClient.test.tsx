import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { SwiftPosSalesClient } from '@/components/admin/SwiftPosSalesClient'
import { pushToast } from '@/components/ui/Toast'
import { formatDateDMY, localDayKey } from '@/lib/date-nav'
import type { SalesCompositionRollup } from '@/lib/swiftpos-composition'

vi.mock('@/components/ui/Toast', () => ({ pushToast: vi.fn() }))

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
    options: {
      locations: [
        { id: '1', name: 'MAIN BAR' },
        { id: '2', name: 'UPSTAIRS' },
      ],
      terminals: [{ id: '5', name: 'TILL 5' }],
    },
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
  report?: unknown
  reportOk?: boolean
  reportStatus?: number
  venues?: unknown
  venueSave?: unknown
  venueSaveOk?: boolean
  putResponses?: unknown[]
  postResponses?: unknown[]
  runs?: unknown
  runsPost?: unknown
  runsPostOk?: boolean
  runsPostStatus?: number
  masterGroups?: unknown
  masterGroupsOk?: boolean
  masterGroupsStatus?: number
} = {}) {
  return vi.fn((url: string, init?: RequestInit) => {
    const u = String(url)
    if (u.startsWith('/api/admin/swiftpos/master-groups')) {
      return healthResponse(
        options.masterGroups ?? {
          venueId: 'v1',
          state: 'NOT_CONFIGURED',
          groups: [],
          error: 'SWIFT POS NOT CONNECTED',
        },
        options.masterGroupsOk ?? true,
        options.masterGroupsStatus ?? 200,
      )
    }
    if (u.startsWith('/api/admin/swiftpos/health')) {
      if (init?.method === 'POST') {
        const next = options.postResponses?.length ? options.postResponses.shift() : undefined
        return healthResponse(
          next ?? options.post ?? null,
          options.postOk ?? true,
          options.postStatus ?? 200,
        )
      }
      return healthResponse(options.health ?? null, options.healthOk ?? true, options.healthStatus ?? 200)
    }
    if (u.startsWith('/api/admin/swiftpos/sales/runs')) {
      if (init?.method === 'POST') {
        return healthResponse(
          options.runsPost ?? null,
          options.runsPostOk ?? true,
          options.runsPostStatus ?? 200,
        )
      }
      return healthResponse(options.runs ?? null)
    }
    if (u.startsWith('/api/admin/swiftpos/sales')) {
      return healthResponse(options.report ?? REPORT, options.reportOk ?? true, options.reportStatus ?? 200)
    }
    if (u.startsWith('/api/admin/swiftpos/promotions')) {
      return healthResponse(
        {
          venueId: 'v1',
          venueName: 'DEMO',
          canEdit: true,
          connected: true,
          sourceError: null,
          counts: { PROMOTION: 0, HAPPY_HOUR: 0, DISCOUNT: 0, MIX_MATCH: 0, COMBO: 0, PRICE_LEVEL: 0 },
          definitions: [],
          syncState: null,
        },
        true,
        200,
      )
    }
    if (u.startsWith('/api/admin/venues')) {
      if (init?.method === 'PUT') {
        const next = options.putResponses?.length ? options.putResponses.shift() : undefined
        return healthResponse(
          next ??
            options.venueSave ?? {
              id: 'v1',
              authConfigured: false,
              authHint: null,
            },
          options.venueSaveOk ?? true,
          options.venueSaveOk === false ? 422 : 200,
        )
      }
      return healthResponse(
        options.venues ?? [{ id: 'v1', name: 'DEMO', swiftPosBaseUrl: 'http://swift:5080' }],
      )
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

  it('shows BUILD, the timeclock path diagnostic and token counts when present (#435)', async () => {
    useFetch({
      health: {
        baseUrl: 'http://swift:5080',
        snapshot: snapshot('OK', {
          identity: {
            status: 'OK',
            service: 'SwiftDOSNet',
            apiVersion: '1',
            authMode: 'token',
            build: 'V2.2.1',
            loginRequired: true,
            apiTokensConfigured: true,
            readTokens: 1,
            adminTokens: 2,
            message: 'SWIFTDOSNET — API 1 — AUTH TOKEN — BUILD V2.2.1',
            canProceed: true,
          },
          timeclockPath: { path: '/api/timeclock', pathDecision: 'PASS' },
        }),
      },
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('● CONNECTED')).toBeTruthy())
    expect(screen.getByText('● CONNECTED').className).toContain('text-success')
    expect(screen.getByText('OK — API 1 — AUTH TOKEN — BUILD V2.2.1')).toBeTruthy()
    expect(screen.getByText('PATH /api/timeclock: PASS')).toBeTruthy()
    expect(screen.getByText('TOKENS: READ 1 / ADMIN 2')).toBeTruthy()
  })

  it('keeps a legacy snapshot without the new keys unchanged (no BUILD/tokens, diagnostics unavailable)', async () => {
    useFetch({ health: { baseUrl: 'http://swift:5080', snapshot: snapshot('OK') } })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('● CONNECTED')).toBeTruthy())
    expect(screen.getByText('OK — API 1 — AUTH NONE')).toBeTruthy()
    expect(screen.getByText('DIAGNOSTICS NOT AVAILABLE')).toBeTruthy()
    expect(screen.queryByText(/OK — API 1 — AUTH NONE — BUILD/)).toBeNull()
    expect(screen.queryByText(/TOKENS:/)).toBeNull()
  })

  it('does not change the health tone when the timeclock path diagnostic is SCOPE_DENIED (#435)', async () => {
    useFetch({
      health: {
        baseUrl: 'http://swift:5080',
        snapshot: snapshot('OK', {
          timeclockPath: { path: '/api/timeclock', pathDecision: 'SCOPE_DENIED' },
        }),
      },
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('● CONNECTED')).toBeTruthy())
    expect(screen.getByText('● CONNECTED').className).toContain('text-success')
    expect(screen.getByText('PATH /api/timeclock: SCOPE_DENIED')).toBeTruthy()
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

  it('shows ATTENTION (amber) when the identity is OK but the health verdict is degraded', async () => {
    useFetch({
      health: {
        snapshot: snapshot('OK', {
          health: {
            source: 'HEALTH',
            available: true,
            lastSyncAt: '2026-11-10T04:00:00Z',
            ok: false,
            degraded: true,
            unreadable: false,
            message: 'HEALTH: ATTENTION — SWIFTPOS STALE — WAREHOUSE SYNCED 20 DAYS AGO',
          },
        }),
      },
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('● ATTENTION')).toBeTruthy())
    const verdict = screen.getByText('● ATTENTION')
    expect(verdict.className).toContain('text-warning')
    expect(verdict.className).not.toContain('text-success')
    expect(screen.queryByText('● CONNECTED')).toBeNull()
    expect(
      screen.getByText('HEALTH: ATTENTION — SWIFTPOS STALE — WAREHOUSE SYNCED 20 DAYS AGO'),
    ).toBeTruthy()
  })

  it('shows DATA UNAVAILABLE (red) when the identity is OK but every source is unreadable', async () => {
    useFetch({
      health: {
        snapshot: snapshot('OK', {
          health: {
            source: 'HEALTH',
            available: true,
            lastSyncAt: null,
            ok: false,
            degraded: true,
            unreadable: true,
            message: 'HEALTH: UNAVAILABLE — WAREHOUSE UNREADABLE',
          },
        }),
      },
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('● DATA UNAVAILABLE')).toBeTruthy())
    expect(screen.getByText('● DATA UNAVAILABLE').className).toContain('text-danger')
    expect(screen.queryByText('● NOT CONNECTED')).toBeNull()
    expect(screen.getByText('HEALTH: UNAVAILABLE — WAREHOUSE UNREADABLE')).toBeTruthy()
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

  it('sends the selected locations and terminals as repeated query params', async () => {
    const fetchMock = useFetch({ health: { snapshot: snapshot('OK') } })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('MAIN BAR (1)')).toBeTruthy())
    fireEvent.click(screen.getByText('MAIN BAR (1)'))
    fireEvent.click(screen.getByText('UPSTAIRS (2)'))
    fireEvent.click(screen.getByText('TILL 5 (5)'))

    // Two locations × one terminal = two calls, shown before running.
    await waitFor(() => expect(screen.getByText(/2 CALLS/)).toBeTruthy())
    fireEvent.click(screen.getByText('↻ RUN — PULL + DRAWDOWN'))

    await waitFor(() => expect(screen.getByText('UNMATCHED SALES (1)')).toBeTruthy())

    const call = fetchMock.mock.calls.find(([url]) =>
      String(url).startsWith('/api/admin/swiftpos/sales?'),
    )
    expect(call).toBeTruthy()
    const url = new URL(String(call?.[0]), 'http://localhost')
    expect(url.searchParams.getAll('location')).toEqual(['1', '2'])
    expect(url.searchParams.getAll('terminal')).toEqual(['5'])
  })

  it('clears the filter back to all locations and terminals', async () => {
    useFetch({ health: { snapshot: snapshot('OK') } })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('MAIN BAR (1)')).toBeTruthy())
    fireEvent.click(screen.getByText('MAIN BAR (1)'))
    await waitFor(() => expect(screen.getByText('CLEAR FILTERS')).toBeTruthy())

    fireEvent.click(screen.getByText('CLEAR FILTERS'))
    await waitFor(() => expect(screen.queryByText('CLEAR FILTERS')).toBeNull())
  })

  it('renders per-location rows and a partial banner, never a complete total', async () => {
    const failed = {
      label: 'UPSTAIRS — ALL TERMINALS',
      locationId: 2,
      locationName: 'UPSTAIRS',
      terminalId: null,
      terminalName: null,
      ok: false,
      error: 'SwiftDOSnet returned 503 — SQL is down',
      truncated: false,
      totalQty: 0,
      matchedQty: 0,
      matchedCount: 0,
      unmatchedCount: 0,
      rows: 0,
    }
    useFetch({
      health: { snapshot: snapshot('OK') },
      report: {
        ...REPORT,
        calls: 2,
        durationMs: 1200,
        partial: true,
        truncated: false,
        complete: false,
        filter: { locations: [1, 2], terminals: [] },
        groups: [
          {
            label: 'MAIN BAR — ALL TERMINALS',
            locationId: 1,
            locationName: 'MAIN BAR',
            terminalId: null,
            terminalName: null,
            ok: true,
            error: null,
            truncated: false,
            totalQty: 20,
            matchedQty: 15,
            matchedCount: 1,
            unmatchedCount: 1,
            rows: 2,
          },
          failed,
        ],
        failures: [failed],
      },
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByDisplayValue('http://swift:5080')).toBeTruthy())
    fireEvent.click(screen.getByText('↻ RUN — PULL + DRAWDOWN'))

    await waitFor(() =>
      expect(screen.getByText(/PARTIAL — 1 OF 2 CALLS RETURNED DATA/)).toBeTruthy(),
    )
    expect(screen.getByText('BY LOCATION / TERMINAL (2)')).toBeTruthy()
    expect(screen.getByText('MAIN BAR — ALL TERMINALS')).toBeTruthy()
    expect(screen.getByText('UPSTAIRS — ALL TERMINALS')).toBeTruthy()
    expect(screen.getByText('SwiftDOSnet returned 503 — SQL is down')).toBeTruthy()
    expect(screen.getByText('FAILED')).toBeTruthy()
    expect(screen.getByText('NO')).toBeTruthy() // COMPLETE: NO
  })

  it('surfaces a truncated report without calling it complete', async () => {
    useFetch({
      health: { snapshot: snapshot('OK') },
      report: {
        ...REPORT,
        calls: 1,
        durationMs: 400,
        partial: false,
        truncated: true,
        complete: false,
        groups: [
          {
            label: 'MAIN BAR — ALL TERMINALS',
            locationId: 1,
            locationName: 'MAIN BAR',
            terminalId: null,
            terminalName: null,
            ok: true,
            error: null,
            truncated: true,
            totalQty: 20,
            matchedQty: 15,
            matchedCount: 1,
            unmatchedCount: 1,
            rows: 1000,
          },
        ],
        failures: [],
      },
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByDisplayValue('http://swift:5080')).toBeTruthy())
    fireEvent.click(screen.getByText('↻ RUN — PULL + DRAWDOWN'))

    await waitFor(() =>
      expect(screen.getByText(/TRUNCATED — THE POS RETURNED ITS 1,000-ROW LIMIT/)).toBeTruthy(),
    )
    expect(screen.getByText('NO')).toBeTruthy() // COMPLETE: NO
  })

  it('warns before running when the selected range is wider than 31 days', async () => {
    useFetch({ health: { snapshot: snapshot('OK') } })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('MAIN BAR (1)')).toBeTruthy())
    const dates = Array.from(
      document.querySelectorAll<HTMLInputElement>('input[type="date"]'),
    ).filter((input) => !input.getAttribute('aria-label')?.startsWith('BACKFILL'))
    expect(dates).toHaveLength(2)
    fireEvent.change(dates[0], { target: { value: '2026-10-01' } })
    fireEvent.change(dates[1], { target: { value: '2026-12-31' } })

    await waitFor(() => expect(screen.getByText(/WIDE RANGE — 92 DAYS/)).toBeTruthy())
  })

  it('keeps the health strip mounted above the section tabs when switching away from SALES', async () => {
    useFetch({ health: { snapshot: snapshot('OK') } })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('● CONNECTED')).toBeTruthy())
    fireEvent.click(screen.getByText('STAFF SYNC'))

    // The strip lives above the tabs, so it survives the section switch.
    await waitFor(() => expect(screen.queryByText('↻ RUN — PULL + DRAWDOWN')).toBeNull())
    expect(screen.getByText('● CONNECTED')).toBeTruthy()
  })

  it('says the filter list is not loaded for a pre-PR-3 snapshot without options', async () => {
    const legacy = { ...snapshot('OK') } as Record<string, unknown>
    delete legacy.options
    useFetch({ health: { snapshot: legacy } })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() =>
      expect(screen.getByText(/LIST NOT LOADED — RUN TEST CONNECTION/)).toBeTruthy(),
    )
    expect(screen.queryByText('MAIN BAR (1)')).toBeNull()
  })

  it('never renders a 0 (or non-numeric) location as a chip the route would reject', async () => {
    useFetch({
      health: {
        snapshot: snapshot('OK', {
          options: {
            locations: [
              { id: '0', name: 'ZERO' },
              { id: 'MAIN', name: 'NOT A NUMBER' },
              { id: '1', name: 'MAIN BAR' },
            ],
            terminals: [],
          },
        }),
      },
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('MAIN BAR (1)')).toBeTruthy())
    expect(screen.queryByText('ZERO (0)')).toBeNull()
    expect(screen.queryByText('NOT A NUMBER (MAIN)')).toBeNull()
  })

  it('blocks an over-16 selection when the vendor takes one location per call', async () => {
    const many = {
      locations: [1, 2, 3, 4, 5].map((n) => ({ id: String(n), name: `LOC ${n}` })),
      terminals: [1, 2, 3, 4].map((n) => ({ id: String(n), name: `TILL ${n}` })),
    }
    useFetch({ health: { snapshot: snapshot('OK', { options: many }) } })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('LOC 1 (1)')).toBeTruthy())
    for (const n of [1, 2, 3, 4, 5]) fireEvent.click(screen.getByText(`LOC ${n} (${n})`))
    for (const n of [1, 2, 3, 4]) fireEvent.click(screen.getByText(`TILL ${n} (${n})`))

    // 5 × 4 = 20 calls — over the cap, so RUN is disabled and the reason shows.
    await waitFor(() => expect(screen.getByText(/20 CALLS/)).toBeTruthy())
    expect(screen.getByText(/TOO MANY LOCATION\/TERMINAL COMBINATIONS \(20\)/)).toBeTruthy()
    expect((screen.getByText('↻ RUN — PULL + DRAWDOWN') as HTMLButtonElement).disabled).toBe(true)
  })

  it('plans one call per terminal when the repeatable-location bypass is on', async () => {
    const many = {
      locations: [1, 2, 3, 4, 5].map((n) => ({ id: String(n), name: `LOC ${n}` })),
      terminals: [1, 2, 3, 4].map((n) => ({ id: String(n), name: `TILL ${n}` })),
    }
    const fetchMock = useFetch({ health: { snapshot: snapshot('OK', { options: many }) } })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" repeatableLocation />)

    await waitFor(() => expect(screen.getByText('LOC 1 (1)')).toBeTruthy())
    for (const n of [1, 2, 3, 4, 5]) fireEvent.click(screen.getByText(`LOC ${n} (${n})`))
    for (const n of [1, 2, 3, 4]) fireEvent.click(screen.getByText(`TILL ${n} (${n})`))

    // One call per terminal (4), not the cartesian product (20), so RUN stays live.
    await waitFor(() => expect(screen.getByText(/4 CALLS/)).toBeTruthy())
    expect(screen.queryByText(/TOO MANY LOCATION\/TERMINAL COMBINATIONS/)).toBeNull()
    const runButton = screen.getByText('↻ RUN — PULL + DRAWDOWN') as HTMLButtonElement
    expect(runButton.disabled).toBe(false)

    fireEvent.click(runButton)
    await waitFor(() => expect(screen.getByText('UNMATCHED SALES (1)')).toBeTruthy())

    // The client sends the raw selection; the server collapses it into 4 calls.
    const call = fetchMock.mock.calls.find(([url]) =>
      String(url).startsWith('/api/admin/swiftpos/sales?'),
    )
    const url = new URL(String(call?.[0]), 'http://localhost')
    expect(url.searchParams.getAll('location')).toEqual(['1', '2', '3', '4', '5'])
    expect(url.searchParams.getAll('terminal')).toEqual(['1', '2', '3', '4'])
  })

  it('shows the saved token hint and never renders the token', async () => {
    useFetch({
      venues: [
        {
          id: 'v1',
          name: 'DEMO',
          swiftPosBaseUrl: 'http://swift:5080',
          swiftPosAuthMode: 'TOKEN',
          authConfigured: true,
          authHint: '****1234',
        },
      ],
      health: { authConfigured: true, authHint: '****1234', snapshot: snapshot('OK') },
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('****1234')).toBeTruthy())
    expect(screen.getByRole('button', { name: 'CLEAR TOKEN' })).toBeTruthy()
    // The write-only input is empty — the token never comes back from the API.
    expect((screen.getByPlaceholderText('LEAVE BLANK TO KEEP THE SAVED TOKEN') as HTMLInputElement).value).toBe('')
  })

  it('sends a new token and clears the write-only field after saving', async () => {
    const fetchMock = useFetch()

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByDisplayValue('http://swift:5080')).toBeTruthy())

    fireEvent.change(screen.getByDisplayValue('NONE'), { target: { value: 'TOKEN' } })
    fireEvent.change(screen.getByPlaceholderText('sdos_…'), {
      target: { value: 'sdos_BrandNewToken' },
    })
    fireEvent.click(screen.getByText('SAVE AUTH'))

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            String(url).startsWith('/api/admin/venues') &&
            (init as RequestInit | undefined)?.method === 'PUT',
        ),
      ).toBe(true),
    )
    const put = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url).startsWith('/api/admin/venues') &&
        (init as RequestInit | undefined)?.method === 'PUT',
    )
    expect(JSON.parse(String((put?.[1] as RequestInit).body))).toEqual({
      swiftPosAuthMode: 'TOKEN',
      swiftPosAuthToken: 'sdos_BrandNewToken',
    })
    // TEST CONNECTION runs after the save so a bad token is visible immediately.
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) =>
          String(url).startsWith('/api/admin/swiftpos/health') &&
          (init as RequestInit | undefined)?.method === 'POST',
      ),
    ).toBe(true)
    await waitFor(() =>
      expect((screen.getByPlaceholderText('sdos_…') as HTMLInputElement).value).toBe(''),
    )
  })

  it('keeps the stored token when the field is left blank (no token in the PUT body)', async () => {
    const fetchMock = useFetch()

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByDisplayValue('http://swift:5080')).toBeTruthy())

    fireEvent.click(screen.getByText('SAVE AUTH'))

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            String(url).startsWith('/api/admin/venues') &&
            (init as RequestInit | undefined)?.method === 'PUT',
        ),
      ).toBe(true),
    )
    const put = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url).startsWith('/api/admin/venues') &&
        (init as RequestInit | undefined)?.method === 'PUT',
    )
    expect(JSON.parse(String((put?.[1] as RequestInit).body))).toEqual({
      swiftPosAuthMode: 'NONE',
    })
  })

  it('clears the stored token only with the explicit clear action', async () => {    const fetchMock = useFetch({
      venues: [
        {
          id: 'v1',
          name: 'DEMO',
          swiftPosBaseUrl: 'http://swift:5080',
          swiftPosAuthMode: 'TOKEN',
          authConfigured: true,
          authHint: '****1234',
        },
      ],
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'CLEAR TOKEN' })).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'CLEAR TOKEN' }))

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            String(url).startsWith('/api/admin/venues') &&
            (init as RequestInit | undefined)?.method === 'PUT',
        ),
      ).toBe(true),
    )
    const put = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url).startsWith('/api/admin/venues') &&
        (init as RequestInit | undefined)?.method === 'PUT',
    )
    expect(JSON.parse(String((put?.[1] as RequestInit).body))).toEqual({
      clearSwiftPosAuthToken: true,
    })
    await waitFor(() => expect(screen.queryByRole('button', { name: 'CLEAR TOKEN' })).toBeNull())
  })

  it('links the Tailscale onboarding + API-only filter SOP section under the base-URL hint', async () => {
    useFetch()

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByDisplayValue('http://swift:5080')).toBeTruthy())

    const link = screen.getByText(
      'TAILSCALE ONBOARDING + API-ONLY FILTER - SEE SOP-SWIFTPOS.MD SECTION 8',
    ) as HTMLAnchorElement
    expect(link.tagName).toBe('A')
    expect(link.getAttribute('href')).toBe(
      'https://github.com/Smartcile/heavens-hospo-helper/blob/develop/SOP-SWIFTPOS.md',
    )
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toBe('noreferrer')
  })

  it('under ALL VENUES shows SELECT A VENUE and disables the write actions', async () => {
    const fetchMock = useFetch({ health: { snapshot: snapshot('OK') } })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" defaultVenueId="" />)

    await waitFor(() => expect(screen.getByText('SELECT A VENUE IN THE LEFT PANEL')).toBeTruthy())

    expect((screen.getByText('SAVE URL') as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByText('SAVE AUTH') as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByText('SAVE REFRESH') as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByText('↻ RUN — PULL + DRAWDOWN') as HTMLButtonElement).disabled).toBe(true)
    expect((document.querySelector('input[type="number"]') as HTMLInputElement).disabled).toBe(true)
    // No health request and no strip: health can never describe a different
    // venue from the disabled controls.
    expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith('/api/admin/swiftpos/health'))).toBe(false)
    expect(screen.queryByText('TEST CONNECTION')).toBeNull()
  })

  it('shows LAST UPDATED with age, the masked hint and the hhh-a → hhh-b runbook — never the token', async () => {
    const updatedAt = new Date(Date.now() - 5 * 86_400_000).toISOString()
    useFetch({
      venues: [
        {
          id: 'v1',
          name: 'DEMO',
          swiftPosBaseUrl: 'http://swift:5080',
          swiftPosAuthMode: 'TOKEN',
          authConfigured: true,
          authHint: '****1234',
          tokenUpdatedAt: updatedAt,
        },
      ],
      health: {
        authConfigured: true,
        authHint: '****1234',
        tokenUpdatedAt: updatedAt,
        snapshot: snapshot('OK'),
      },
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('Token rotation')).toBeTruthy())
    const day = formatDateDMY(localDayKey(new Date(updatedAt)))
    expect(screen.getByText(`${day} (5 DAYS AGO)`)).toBeTruthy()
    expect(screen.getByText(/MASKED HINT: \*\*\*\*1234/)).toBeTruthy()
    // Numbered runbook: hhh-b created first, saved, verify green, remove hhh-a.
    expect(screen.getAllByText(/hhh-b/).length).toBeGreaterThan(0)
    expect(screen.getByText(/CREATE/)).toBeTruthy()
    expect(screen.getByText(/ON THE VENDOR SIDE/)).toBeTruthy()
    expect(screen.getByText(/NEVER REMOVE THE OLD/)).toBeTruthy()
    expect(screen.queryByText(/ROTATION REMINDER/)).toBeNull()
  })

  it('shows UNKNOWN LAST UPDATED for a legacy token with no timestamp', async () => {
    useFetch({
      venues: [
        {
          id: 'v1',
          name: 'DEMO',
          swiftPosBaseUrl: 'http://swift:5080',
          swiftPosAuthMode: 'TOKEN',
          authConfigured: true,
          authHint: '****1234',
        },
      ],
      health: { authConfigured: true, authHint: '****1234', tokenUpdatedAt: null, snapshot: snapshot('OK') },
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() =>
      expect(screen.getByText('UNKNOWN — RE-SAVE THE TOKEN TO START TRACKING')).toBeTruthy(),
    )
  })

  it('shows an amber reminder when the token is older than 90 days', async () => {
    const old = new Date(Date.now() - 120 * 86_400_000).toISOString()
    useFetch({
      venues: [
        {
          id: 'v1',
          name: 'DEMO',
          swiftPosBaseUrl: 'http://swift:5080',
          swiftPosAuthMode: 'TOKEN',
          authConfigured: true,
          authHint: '****1234',
          tokenUpdatedAt: old,
        },
      ],
      health: {
        authConfigured: true,
        authHint: '****1234',
        tokenUpdatedAt: old,
        snapshot: snapshot('OK'),
      },
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText(/ROTATION REMINDER/)).toBeTruthy())
    const reminder = screen.getByText(/ROTATION REMINDER/)
    expect(reminder.className).toContain('text-warning')
    expect(reminder.textContent).toContain('120 DAYS OLD')
    expect(reminder.textContent).toContain('OLDER THAN 90 DAYS')
  })

  it('reads LAST UPDATED from the health response when the venue list has no stamp', async () => {
    const stamp = new Date(Date.now() - 10 * 86_400_000).toISOString()
    useFetch({
      venues: [
        {
          id: 'v1',
          name: 'DEMO',
          swiftPosBaseUrl: 'http://swift:5080',
          swiftPosAuthMode: 'TOKEN',
          authConfigured: true,
          authHint: '****1234',
        },
      ],
      health: { authConfigured: true, authHint: '****1234', tokenUpdatedAt: stamp, snapshot: snapshot('OK') },
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText(/\(10 DAYS AGO\)/)).toBeTruthy())
  })

  it('updates LAST UPDATED after SAVE AUTH without reload and nulls it on CLEAR TOKEN', async () => {
    const old = new Date(Date.now() - 150 * 86_400_000).toISOString()
    const fresh = new Date(Date.now() - 1 * 86_400_000).toISOString()
    const newToken = 'sdos_FreshRotatedToken5678'
    useFetch({
      venues: [
        {
          id: 'v1',
          name: 'DEMO',
          swiftPosBaseUrl: 'http://swift:5080',
          swiftPosAuthMode: 'TOKEN',
          authConfigured: true,
          authHint: '****1234',
          tokenUpdatedAt: old,
        },
      ],
      health: {
        authConfigured: true,
        authHint: '****1234',
        tokenUpdatedAt: old,
        snapshot: snapshot('OK'),
      },
      putResponses: [
        {
          id: 'v1',
          authConfigured: true,
          authHint: '****5678',
          tokenUpdatedAt: fresh,
        },
        {
          id: 'v1',
          authConfigured: false,
          authHint: null,
          tokenUpdatedAt: null,
        },
      ],
      postResponses: [
        {
          ok: true,
          authConfigured: true,
          authHint: '****5678',
          tokenUpdatedAt: fresh,
          snapshot: snapshot('OK'),
        },
        {
          ok: true,
          authConfigured: false,
          authHint: null,
          tokenUpdatedAt: null,
          snapshot: snapshot('OK'),
        },
      ],
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText(/ROTATION REMINDER/)).toBeTruthy())

    fireEvent.change(screen.getByPlaceholderText('LEAVE BLANK TO KEEP THE SAVED TOKEN'), {
      target: { value: newToken },
    })
    fireEvent.click(screen.getByText('SAVE AUTH'))

    await waitFor(() => expect(screen.getByText(/MASKED HINT: \*\*\*\*5678/)).toBeTruthy())
    // The health POST after save returned the new stamp, replacing the stale one.
    await waitFor(() => expect(screen.queryByText(/ROTATION REMINDER/)).toBeNull())
    const day = formatDateDMY(localDayKey(new Date(fresh)))
    await waitFor(() => expect(screen.getByText(`${day} (1 DAY AGO)`)).toBeTruthy())
    expect(document.body.textContent).not.toContain(newToken)

    fireEvent.click(screen.getByRole('button', { name: 'CLEAR TOKEN' }))
    await waitFor(() => expect(screen.getByText('NO TOKEN STORED')).toBeTruthy())
    expect(screen.queryByText(new RegExp(day))).toBeNull()
  })

  it('loads and saves the DOCKET REFRESH (S) setting and rejects invalid input client-side', async () => {
    vi.mocked(pushToast).mockClear()
    const fetchMock = useFetch({
      venues: [
        {
          id: 'v1',
          name: 'DEMO',
          swiftPosBaseUrl: 'http://swift:5080',
          swiftPosDocketRefreshSeconds: 15,
        },
      ],
      putResponses: [
        { id: 'v1', swiftPosDocketRefreshSeconds: 30 },
      ],
      health: { snapshot: snapshot('OK') },
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() =>
      expect(document.querySelector('input[type="number"]')).toBeTruthy(),
    )
    const input = document.querySelector('input[type="number"]') as HTMLInputElement
    await waitFor(() => expect(input.value).toBe('15'))

    // Invalid value: client-side rejection, no PUT.
    fireEvent.change(input, { target: { value: '4' } })
    fireEvent.click(screen.getByText('SAVE REFRESH'))
    await waitFor(() => expect(vi.mocked(pushToast)).toHaveBeenCalled())
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) =>
          String(url).startsWith('/api/admin/venues') &&
          (init as RequestInit | undefined)?.method === 'PUT',
      ),
    ).toBe(false)

    fireEvent.change(input, { target: { value: '30' } })
    fireEvent.click(screen.getByText('SAVE REFRESH'))
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            String(url).startsWith('/api/admin/venues') &&
            (init as RequestInit | undefined)?.method === 'PUT' &&
            String((init as RequestInit).body).includes('"swiftPosDocketRefreshSeconds":30'),
        ),
      ).toBe(true),
    )
    await waitFor(() => expect(input.value).toBe('30'))
  })

  it('loads and saves the TRADING DAY start + SALES PULL time (HH:mm) via the venue PUT', async () => {
    const fetchMock = useFetch({
      venues: [
        {
          id: 'v1',
          name: 'DEMO',
          swiftPosBaseUrl: 'http://swift:5080',
          swiftPosTradingDayStart: '05:30',
          swiftPosSalesPullTime: '07:00',
        },
      ],
      putResponses: [{ id: 'v1', swiftPosTradingDayStart: '04:30', swiftPosSalesPullTime: '07:15' }],
      health: { snapshot: snapshot('OK') },
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByDisplayValue('http://swift:5080')).toBeTruthy())
    const timeInputs = Array.from(
      document.querySelectorAll<HTMLInputElement>('input[type="time"]'),
    )
    expect(timeInputs).toHaveLength(2)
    await waitFor(() => expect(timeInputs[0].value).toBe('05:30'))
    expect(timeInputs[1].value).toBe('07:00')

    fireEvent.change(timeInputs[0], { target: { value: '04:30' } })
    fireEvent.change(timeInputs[1], { target: { value: '07:15' } })
    fireEvent.click(screen.getByText('SAVE TRADING DAY'))

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            String(url).startsWith('/api/admin/venues') &&
            (init as RequestInit | undefined)?.method === 'PUT' &&
            String((init as RequestInit).body).includes('"swiftPosTradingDayStart":"04:30"') &&
            String((init as RequestInit).body).includes('"swiftPosSalesPullTime":"07:15"'),
        ),
      ).toBe(true),
    )
    await waitFor(() => expect(timeInputs[0].value).toBe('04:30'))
  })

  it('renders the LAST PULL strip for a failed run and RETRY runs the manual retry', async () => {
    const failedRun = {
      id: 'r1',
      tradingDay: '2026-12-15',
      status: 'FAILED',
      attempts: 1,
      startedAt: '2026-12-15T17:05:00.000Z',
      finishedAt: '2026-12-15T17:05:02.000Z',
      durationMs: 1200,
      calls: 2,
      complete: false,
      partial: false,
      truncated: false,
      warnings: [],
      error: 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN',
      triggeredBy: 'CRON',
      triggeredById: null,
    }
    const retriedRun = {
      ...failedRun,
      status: 'COMPLETE',
      complete: true,
      error: null,
      attempts: 2,
      triggeredBy: 'MANUAL',
      report: REPORT,
    }
    const fetchMock = useFetch({
      health: { snapshot: snapshot('OK') },
      runs: {
        venueId: 'v1',
        tradingDayStart: '06:00',
        salesPullTime: '06:05',
        lastCompletedTradingDay: '2026-12-15',
        lastRun: failedRun,
        lastCompletedRun: failedRun,
        runs: [failedRun],
      },
      runsPost: {
        venueId: 'v1',
        tradingDayStart: '06:00',
        salesPullTime: '06:05',
        lastCompletedTradingDay: '2026-12-15',
        lastRun: retriedRun,
        lastCompletedRun: retriedRun,
        runs: [retriedRun],
      },
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() =>
      expect(
        screen.getByText('SALES PULL FAILED — AUTH FAILED — CHECK THE SWIFTPOS TOKEN'),
      ).toBeTruthy(),
    )
    expect(screen.getByText(/● FAILED/)).toBeTruthy()
    expect(screen.getByText('TRADING DAY 2026-12-15')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'RETRY LAST TRADING DAY' }))

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            String(url).startsWith('/api/admin/swiftpos/sales/runs') &&
            (init as RequestInit | undefined)?.method === 'POST',
        ),
      ).toBe(true),
    )
    await waitFor(() => expect(screen.getByText(/AS PULLED/)).toBeTruthy())
    expect(screen.getByText('ASAHI TAP')).toBeTruthy()
  })

  it('renders the stored morning report on open with an AS PULLED badge', async () => {
    const storedRun = {
      id: 'r1',
      tradingDay: '2026-12-15',
      status: 'COMPLETE',
      attempts: 1,
      startedAt: '2026-12-15T17:05:00.000Z',
      finishedAt: '2026-12-15T17:05:01.000Z',
      durationMs: 800,
      calls: 1,
      complete: true,
      partial: false,
      truncated: false,
      warnings: [],
      error: null,
      triggeredBy: 'CRON',
      triggeredById: null,
      report: { ...REPORT, from: '2026-12-15', to: '2026-12-15' },
    }
    useFetch({
      health: { snapshot: snapshot('OK') },
      runs: {
        venueId: 'v1',
        tradingDayStart: '06:00',
        salesPullTime: '06:05',
        lastCompletedTradingDay: '2026-12-15',
        lastRun: { ...storedRun, report: undefined },
        lastCompletedRun: storedRun,
        runs: [{ ...storedRun, report: null }],
      },
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText(/AS PULLED/)).toBeTruthy())
    expect(screen.getByText('ASAHI TAP')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'RETRY LAST TRADING DAY' })).toBeNull()
  })

  it('labels blank dates as the current trading day and shows the trading-day caption', async () => {
    useFetch({
      health: { snapshot: snapshot('OK') },
      report: {
        ...REPORT,
        tradingDay: {
          date: '2026-12-15',
          start: '06:00',
          label: 'TRADING DAY 2026-12-15 · 06:00–06:00',
          defaulted: true,
        },
      },
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByDisplayValue('http://swift:5080')).toBeTruthy())
    expect(screen.getByText('BLANK DATES = CURRENT TRADING DAY')).toBeTruthy()

    fireEvent.click(screen.getByText('↻ RUN — PULL + DRAWDOWN'))

    await waitFor(() =>
      expect(screen.getByText('TRADING DAY 2026-12-15 · 06:00–06:00')).toBeTruthy(),
    )
  })

  it('shows DUE AT before the pull time and labels the latest gap run', async () => {
    const priorRun = {
      id: 'r1',
      tradingDay: '2026-12-14',
      status: 'COMPLETE',
      attempts: 1,
      startedAt: '2026-12-14T17:05:00.000Z',
      finishedAt: '2026-12-14T17:05:01.000Z',
      durationMs: 900,
      calls: 1,
      complete: true,
      partial: false,
      truncated: false,
      warnings: [],
      error: null,
      triggeredBy: 'CRON',
      triggeredById: null,
    }
    useFetch({
      health: { snapshot: snapshot('OK') },
      runs: {
        venueId: 'v1',
        tradingDayStart: '06:00',
        salesPullTime: '06:05',
        lastCompletedTradingDay: '2026-12-15',
        pullDue: false,
        lastRun: priorRun,
        lastCompletedRun: null,
        runs: [priorRun],
      },
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() =>
      expect(screen.getByText(/NO SALES PULL FOR TRADING DAY 2026-12-15 YET/)).toBeTruthy(),
    )
    expect(document.body.textContent).toContain('DUE AT 06:05')
    expect(document.body.textContent).toContain(
      'LATEST RUN: TRADING DAY 2026-12-14 — COMPLETE',
    )
    expect(screen.getByRole('button', { name: 'RETRY LAST TRADING DAY' })).toBeTruthy()
  })

  it('shows the expected last completed run in the strip even when a newer gap run exists', async () => {
    const completedRun = {
      id: 'r2',
      tradingDay: '2026-12-15',
      status: 'COMPLETE',
      attempts: 1,
      startedAt: '2026-12-15T17:05:00.000Z',
      finishedAt: '2026-12-15T17:05:01.000Z',
      durationMs: 800,
      calls: 1,
      complete: true,
      partial: false,
      truncated: false,
      warnings: [],
      error: null,
      triggeredBy: 'CRON',
      triggeredById: null,
      report: null,
    }
    const gapFailed = {
      ...completedRun,
      id: 'r3',
      tradingDay: '2026-12-14',
      status: 'FAILED',
      complete: false,
      error: 'GAP FAILURE',
    }
    useFetch({
      health: { snapshot: snapshot('OK') },
      runs: {
        venueId: 'v1',
        tradingDayStart: '06:00',
        salesPullTime: '06:05',
        lastCompletedTradingDay: '2026-12-15',
        pullDue: true,
        lastRun: gapFailed,
        lastCompletedRun: completedRun,
        runs: [gapFailed, completedRun],
      },
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText(/● COMPLETE/)).toBeTruthy())
    expect(screen.getByText('TRADING DAY 2026-12-15')).toBeTruthy()
    expect(screen.queryByText(/SALES PULL FAILED/)).toBeNull()
    expect(document.body.textContent).toContain(
      'LATEST RUN: TRADING DAY 2026-12-14 — FAILED',
    )
  })

  it('opens the COVERS tab with the cached lookup options and hides SALES', async () => {
    useFetch({ health: { snapshot: snapshot('OK') } })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('● CONNECTED')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'COVERS' }))

    await waitFor(() => expect(screen.getByText('↻ RUN COVERS')).toBeTruthy())
    expect(screen.queryByText('↻ RUN — PULL + DRAWDOWN')).toBeNull()
    expect(screen.getByText('MAIN BAR (1)')).toBeTruthy()
    expect(screen.getByText('TILL 5 (5)')).toBeTruthy()
  })

  it('hides the COVERS panel under ALL VENUES', async () => {
    useFetch({ health: { snapshot: snapshot('OK') } })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" defaultVenueId="" />)
    await waitFor(() => expect(screen.getByText('SELECT A VENUE IN THE LEFT PANEL')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'COVERS' }))
    await waitFor(() => expect(screen.queryByText('↻ RUN COVERS')).toBeNull())
  })

  it('loads and saves SALES REFRESH (MIN) with a 1-60 validation (#315)', async () => {
    const fetchMock = useFetch({
      venues: [
        {
          id: 'v1',
          name: 'DEMO',
          swiftPosBaseUrl: 'http://swift:5080',
          swiftPosSalesRefreshMinutes: 15,
        },
      ],
      putResponses: [{ id: 'v1', swiftPosSalesRefreshMinutes: 10 }],
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByDisplayValue('15')).toBeTruthy())
    expect(screen.getByText('SALES REFRESH (MIN)')).toBeTruthy()

    const input = screen.getByText('SALES REFRESH (MIN)').nextElementSibling as HTMLInputElement
    fireEvent.change(input, { target: { value: '10' } })
    fireEvent.click(screen.getByText('SAVE SALES REFRESH'))

    await waitFor(() => expect(pushToast).toHaveBeenCalledWith('SALES REFRESH SAVED', 'success'))
    const put = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url).startsWith('/api/admin/venues') &&
        (init as RequestInit | undefined)?.method === 'PUT',
    )
    expect(JSON.parse(String((put?.[1] as RequestInit).body))).toEqual({
      swiftPosSalesRefreshMinutes: 10,
    })
  })

  it('rejects an out-of-range SALES REFRESH value before any PUT', async () => {
    const fetchMock = useFetch()

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('SALES REFRESH (MIN)')).toBeTruthy())
    const input = screen.getByText('SALES REFRESH (MIN)').nextElementSibling as HTMLInputElement
    expect(input.value).toBe('5')

    fireEvent.change(input, { target: { value: '61' } })
    fireEvent.click(screen.getByText('SAVE SALES REFRESH'))

    await waitFor(() =>
      expect(pushToast).toHaveBeenCalledWith(expect.stringContaining('1 TO 60 MINUTES'), 'error'),
    )
    const putCalls = fetchMock.mock.calls.filter(
      ([url, init]) =>
        String(url).startsWith('/api/admin/venues') &&
        (init as RequestInit | undefined)?.method === 'PUT',
    )
    expect(putCalls).toHaveLength(0)
  })

  it('disables SALES REFRESH under ALL VENUES', async () => {
    useFetch()
    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" defaultVenueId="" />)
    await waitFor(() => expect(screen.getByText('SELECT A VENUE IN THE LEFT PANEL')).toBeTruthy())
    const input = screen.getByText('SALES REFRESH (MIN)').nextElementSibling as HTMLInputElement
    expect(input.disabled).toBe(true)
    expect((screen.getByText('SAVE SALES REFRESH') as HTMLButtonElement).disabled).toBe(true)
  })

  it('loads and saves the venue configured SwiftPos locations (#443)', async () => {
    const fetchMock = useFetch({
      health: { snapshot: snapshot('OK') },
      venues: [
        {
          id: 'v1',
          name: 'DEMO',
          swiftPosBaseUrl: 'http://swift:5080',
          swiftPosLocationIds: ['1'],
        },
      ],
      putResponses: [{ id: 'v1', swiftPosLocationIds: ['1', '2'] }],
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('VENUE LOCATIONS')).toBeTruthy())
    // Saved selection starts configured; clicking the venue chip adds id 2.
    fireEvent.click(screen.getByText('UPSTAIRS'))
    fireEvent.click(screen.getByText('SAVE VENUE LOCATIONS'))

    await waitFor(() => {
      const put = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url) === '/api/admin/venues/v1' && init?.method === 'PUT',
      )
      expect(put).toBeTruthy()
      expect(JSON.parse(String(put?.[1]?.body))).toEqual({
        swiftPosLocationIds: ['1', '2'],
      })
    })
    await waitFor(() => expect(screen.getByText('2 CONFIGURED')).toBeTruthy())
  })

  it('loads and saves the master-group → venue location attribution map (#482)', async () => {
    const fetchMock = useFetch({
      health: { snapshot: snapshot('OK') },
      venues: [
        {
          id: 'v1',
          name: 'DEMO',
          swiftPosBaseUrl: 'http://swift:5080',
          swiftPosLocationIds: ['1', '2'],
          swiftPosMasterGroupLocationMap: { '1': ['10'] },
        },
      ],
      masterGroups: {
        venueId: 'v1',
        state: 'OK',
        groups: [
          { key: '10', name: 'Food' },
          { key: '11', name: 'Coffee' },
        ],
        truncated: false,
      },
      putResponses: [
        { id: 'v1', swiftPosMasterGroupLocationMap: { '1': ['10'], '2': ['11'] } },
      ],
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('MASTER GROUP ATTRIBUTION')).toBeTruthy())
    // Saved chip on location 1 (MAIN BAR).
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'REMOVE Food FROM LOCATION 1' }),
      ).toBeTruthy(),
    )
    // Location 2 (UPSTAIRS) offers the unmapped Coffee group; add it and save.
    const picker = screen.getByLabelText('ADD MASTER GROUP FOR LOCATION 2') as HTMLSelectElement
    fireEvent.change(picker, { target: { value: '11' } })
    expect(
      screen.getByRole('button', { name: 'REMOVE Coffee FROM LOCATION 2' }),
    ).toBeTruthy()
    fireEvent.click(screen.getByText('SAVE MASTER GROUP ATTRIBUTION'))

    await waitFor(() => {
      const put = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url) === '/api/admin/venues/v1' &&
          (init as RequestInit | undefined)?.method === 'PUT',
      )
      expect(put).toBeTruthy()
      expect(JSON.parse(String((put?.[1] as RequestInit).body))).toEqual({
        swiftPosMasterGroupLocationMap: { '1': ['10'], '2': ['11'] },
      })
    })
    await waitFor(() =>
      expect(pushToast).toHaveBeenCalledWith('MASTER GROUP ATTRIBUTION SAVED', 'success'),
    )
  })

  it('keeps unknown saved master groups and renders them as UNKNOWN MASTER GROUP (#482)', async () => {
    useFetch({
      health: { snapshot: snapshot('OK') },
      venues: [
        {
          id: 'v1',
          name: 'DEMO',
          swiftPosBaseUrl: 'http://swift:5080',
          swiftPosLocationIds: ['1'],
          swiftPosMasterGroupLocationMap: { '1': ['777'] },
        },
      ],
      masterGroups: {
        venueId: 'v1',
        state: 'OK',
        groups: [{ key: '10', name: 'Food' }],
      },
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'REMOVE UNKNOWN MASTER GROUP FROM LOCATION 1' }),
      ).toBeTruthy(),
    )
    expect(screen.getByText('UNKNOWN MASTER GROUPS STAY SAVED UNTIL REMOVED.')).toBeTruthy()
  })

  it('shows a soft unavailable note when the master-group list cannot be read (#482)', async () => {
    useFetch({
      health: { snapshot: snapshot('OK') },
      venues: [
        {
          id: 'v1',
          name: 'DEMO',
          swiftPosBaseUrl: 'http://swift:5080',
          swiftPosLocationIds: ['1'],
          swiftPosMasterGroupLocationMap: { '1': ['10'] },
        },
      ],
      masterGroups: {
        venueId: 'v1',
        state: 'NOT_CONFIGURED',
        groups: [],
        error: 'SWIFT POS NOT CONNECTED — SET THE SWIFTDOSNET URL IN SETTINGS → SWIFT POS',
      },
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() =>
      expect(screen.getByText(/MASTER GROUPS UNAVAILABLE —.*SWIFT POS NOT CONNECTED/)).toBeTruthy(),
    )
    expect(screen.getByText('MASTER GROUP ATTRIBUTION')).toBeTruthy()
  })

  it('falls back to the numeric lookup locations for the attribution rows (#482)', async () => {
    useFetch({
      health: { snapshot: snapshot('OK') },
      venues: [{ id: 'v1', name: 'DEMO', swiftPosBaseUrl: 'http://swift:5080' }],
      masterGroups: {
        venueId: 'v1',
        state: 'OK',
        groups: [{ key: '10', name: 'Food' }],
      },
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() =>
      expect(screen.getByLabelText('ADD MASTER GROUP FOR LOCATION 1')).toBeTruthy(),
    )
    expect(screen.getByLabelText('ADD MASTER GROUP FOR LOCATION 2')).toBeTruthy()
  })

  it('shows the SHARED FROM banner with synced editable settings and no source token state (#423)', async () => {
    const fetchMock = useFetch({
      venues: [
        {
          id: 'v1',
          name: 'RECEIVER',
          swiftPosBaseUrl: 'http://swift-source:5080',
          swiftPosAuthMode: 'NONE',
          authConfigured: false,
          authHint: null,
          swiftPosTradingDayStart: '07:00',
          swiftPosSalesPullTime: '07:15',
          swiftPosSalesRefreshMinutes: 10,
          swiftPosDocketRefreshSeconds: 15,
          sharedSwiftPosVenueId: 'SRC',
          sharedSwiftPosVenueName: 'SOURCE VENUE',
          swiftPosShared: true,
        },
      ],
      health: {
        venueId: 'v1',
        venueName: 'RECEIVER',
        baseUrl: 'http://swift-source:5080',
        authConfigured: false,
        authHint: null,
        shared: true,
        sharedFrom: 'SOURCE VENUE',
        snapshot: null,
      },
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)
    expect(await screen.findByText(/SHARED FROM SOURCE VENUE — CHANGES APPLY TO ALL SHARED VENUES/)).toBeTruthy()
    await waitFor(() => expect(screen.getByDisplayValue('http://swift-source:5080')).toBeTruthy())

    // Decision (#423): edits are allowed from a receiver and synchronise to the shared source.
    fireEvent.change(screen.getByDisplayValue('http://swift-source:5080'), {
      target: { value: 'http://swift-source-new:5080' },
    })
    fireEvent.click(screen.getByText('SAVE URL'))
    await waitFor(() => {
      const put = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url).startsWith('/api/admin/venues/v1') &&
          (init as RequestInit | undefined)?.method === 'PUT',
      )
      expect(put).toBeTruthy()
      expect(JSON.parse(String((put![1] as RequestInit).body))).toEqual({
        swiftPosBaseUrl: 'http://swift-source-new:5080',
      })
    })
  })
})

describe('SwiftPosSalesClient — sales by ledger category (#465)', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('renders the SALES BY LEDGER CATEGORY table beside the overall totals', async () => {
    useFetch({
      report: {
        ...REPORT,
        categoryRollups: {
          rows: [
            { ledgerCategory: 'BAIT', qty: 4, gross: 60, net: 52.17, productCount: 1, sharePct: 75 },
            { ledgerCategory: 'UNCATEGORISED', qty: 1, gross: 10, net: 8.7, productCount: 1, sharePct: 12.5 },
            { ledgerCategory: 'UNMATCHED', qty: 2, gross: 10, net: 8.7, productCount: 1, sharePct: 12.5 },
          ],
          totals: { qty: 7, gross: 80, net: 69.57, productCount: 3 },
          complete: true,
        },
      },
    })
    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByDisplayValue('http://swift:5080')).toBeTruthy())
    fireEvent.click(screen.getByText('↻ RUN — PULL + DRAWDOWN'))

    await waitFor(() => expect(screen.getByText('SALES BY LEDGER CATEGORY')).toBeTruthy())
    expect(screen.getByText('BAIT')).toBeTruthy()
    expect(screen.getByText('75.0%')).toBeTruthy()
    expect(screen.getByText('$60.00')).toBeTruthy()
    expect(screen.getByText('UNMATCHED')).toBeTruthy()
    expect(screen.queryByText(/INCOMPLETE/)).toBeNull()
  })

  it('shows a notice when no ledger categories are set', async () => {
    useFetch({
      report: {
        ...REPORT,
        categoryRollups: {
          rows: [
            { ledgerCategory: 'UNCATEGORISED', qty: 15, gross: 168, net: 146, productCount: 1, sharePct: 100 },
          ],
          totals: { qty: 15, gross: 168, net: 146, productCount: 1 },
          complete: true,
        },
      },
    })
    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByDisplayValue('http://swift:5080')).toBeTruthy())
    fireEvent.click(screen.getByText('↻ RUN — PULL + DRAWDOWN'))

    await waitFor(() => expect(screen.getByText('SALES BY LEDGER CATEGORY')).toBeTruthy())
    expect(screen.getByText(/NO LEDGER CATEGORIES SET/)).toBeTruthy()
  })

  it('flags the rollup when the report is partial or truncated', async () => {
    useFetch({
      report: {
        ...REPORT,
        categoryRollups: {
          rows: [
            { ledgerCategory: 'BAIT', qty: 4, gross: 60, net: 52.17, productCount: 1, sharePct: 100 },
          ],
          totals: { qty: 4, gross: 60, net: 52.17, productCount: 1 },
          complete: false,
        },
      },
    })
    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByDisplayValue('http://swift:5080')).toBeTruthy())
    fireEvent.click(screen.getByText('↻ RUN — PULL + DRAWDOWN'))

    await waitFor(() => expect(screen.getByText('SALES BY LEDGER CATEGORY')).toBeTruthy())
    expect(screen.getByText(/INCOMPLETE/)).toBeTruthy()
  })

  it('hides the rollup section for a stored report without categoryRollups', async () => {
    useFetch({ report: REPORT })
    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByDisplayValue('http://swift:5080')).toBeTruthy())
    fireEvent.click(screen.getByText('↻ RUN — PULL + DRAWDOWN'))

    await waitFor(() => expect(screen.getByText('ASAHI TAP')).toBeTruthy())
    expect(screen.queryByText('SALES BY LEDGER CATEGORY')).toBeNull()
  })
})

function compositionRollup(over: Partial<SalesCompositionRollup> = {}): SalesCompositionRollup {
  const base: SalesCompositionRollup = {
    groups: [
      {
        parentItemId: 'set',
        parentName: 'SET MENU',
        parentSwiftPosId: 'SET65',
        parentQty: 2,
        parentGross: 130,
        parentNet: 113,
        groups: [
          {
            groupId: 'g1',
            groupName: 'MAIN',
            basis: 'PER_COVER',
            minSelect: 1,
            maxSelect: 1,
            choices: [
              {
                choiceId: 'c1',
                choiceName: 'STEAK',
                targetItemId: 'steak',
                targetName: 'STEAK',
                targetCode: 'SET-STEAK',
                basis: 'PER_COVER',
                componentQty: 1,
                rungQty: 2,
                gross: 0,
                net: 0,
                expectedQty: 2,
                attributedQty: 2,
                standaloneQty: 0,
                standalone: false,
                shared: false,
                ambiguous: false,
              },
            ],
          },
        ],
        caveats: [],
      },
    ],
    unmatchedComponents: [],
    caveats: [],
    complete: true,
  }
  return { ...base, ...over }
}

describe('SwiftPosSalesClient - set menu composition (#461)', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('renders the SET MENU / COMPOSITION section with nested component quantities', async () => {
    useFetch({ report: { ...REPORT, compositionRollups: compositionRollup() } })
    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByDisplayValue('http://swift:5080')).toBeTruthy())
    fireEvent.click(screen.getByText('↻ RUN — PULL + DRAWDOWN'))

    await waitFor(() => expect(screen.getByText('SET MENU / COMPOSITION')).toBeTruthy())
    expect(screen.getByText('SET65')).toBeTruthy()
    expect(screen.getByText('SOLD 2 · $130.00 GROSS · $113.00 NET')).toBeTruthy()
    expect(screen.getByText('SET-STEAK')).toBeTruthy()
    expect(screen.queryByText(/INCOMPLETE/)).toBeNull()
  })

  it('flags incomplete and standalone component sales', async () => {
    const rollup = compositionRollup({ complete: false })
    rollup.groups[0].groups[0].choices[0] = {
      ...rollup.groups[0].groups[0].choices[0],
      rungQty: 4,
      expectedQty: 1,
      attributedQty: 1,
      standaloneQty: 3,
      standalone: true,
    }
    rollup.groups[0].caveats = ['STEAK RUNG 4 VS 1 EXPECTED — 3 SOLD STANDALONE']
    useFetch({ report: { ...REPORT, compositionRollups: rollup } })
    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByDisplayValue('http://swift:5080')).toBeTruthy())
    fireEvent.click(screen.getByText('↻ RUN — PULL + DRAWDOWN'))

    await waitFor(() => expect(screen.getByText('SET MENU / COMPOSITION')).toBeTruthy())
    expect(screen.getByText(/INCOMPLETE/)).toBeTruthy()
    expect(screen.getByText('STEAK RUNG 4 VS 1 EXPECTED — 3 SOLD STANDALONE')).toBeTruthy()
    expect(screen.getByText('3 STANDALONE')).toBeTruthy()
  })

  it('hides the section when there are no composition groups', async () => {
    useFetch({ report: { ...REPORT, compositionRollups: compositionRollup({ groups: [] }) } })
    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByDisplayValue('http://swift:5080')).toBeTruthy())
    fireEvent.click(screen.getByText('↻ RUN — PULL + DRAWDOWN'))

    await waitFor(() => expect(screen.getByText('ASAHI TAP')).toBeTruthy())
    expect(screen.queryByText('SET MENU / COMPOSITION')).toBeNull()
  })
})

describe('SwiftPosSalesClient — PENDING SALES excluded table numbers (#558)', () => {
  it('loads saved exclusions, adds a table number and saves the sorted list', async () => {
    const fetchMock = useFetch({
      health: { snapshot: snapshot('OK') },
      venues: [
        {
          id: 'v1',
          name: 'DEMO',
          swiftPosBaseUrl: 'http://swift:5080',
          swiftPosExcludedTableNumbers: ['12'],
        },
      ],
      putResponses: [{ id: 'v1', swiftPosExcludedTableNumbers: ['5', '12'] }],
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() =>
      expect(screen.getByText('PENDING SALES — EXCLUDED TABLE NUMBERS')).toBeTruthy(),
    )
    expect(screen.getByText('1 EXCLUDED')).toBeTruthy()
    expect(
      screen.getByRole('button', { name: 'REMOVE TABLE 12 FROM EXCLUDED' }),
    ).toBeTruthy()

    const input = screen.getByLabelText('EXCLUDED TABLE NUMBER') as HTMLInputElement
    fireEvent.change(input, { target: { value: '5' } })
    fireEvent.click(screen.getByText('ADD'))
    expect(
      screen.getByRole('button', { name: 'REMOVE TABLE 5 FROM EXCLUDED' }),
    ).toBeTruthy()
    expect(input.value).toBe('')

    fireEvent.click(screen.getByText('SAVE EXCLUDED TABLE NUMBERS'))

    await waitFor(() => {
      const put = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url) === '/api/admin/venues/v1' && init?.method === 'PUT',
      )
      expect(put).toBeTruthy()
      expect(JSON.parse(String(put?.[1]?.body))).toEqual({
        swiftPosExcludedTableNumbers: ['5', '12'],
      })
    })
    await waitFor(() =>
      expect(pushToast).toHaveBeenCalledWith('EXCLUDED TABLE NUMBERS SAVED', 'success'),
    )
  })

  it('clears the list and removes a chip', async () => {
    const fetchMock = useFetch({
      health: { snapshot: snapshot('OK') },
      venues: [
        {
          id: 'v1',
          name: 'DEMO',
          swiftPosBaseUrl: 'http://swift:5080',
          swiftPosExcludedTableNumbers: ['12'],
        },
      ],
      putResponses: [{ id: 'v1', swiftPosExcludedTableNumbers: [] }],
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'REMOVE TABLE 12 FROM EXCLUDED' }),
      ).toBeTruthy(),
    )
    fireEvent.click(screen.getByRole('button', { name: 'REMOVE TABLE 12 FROM EXCLUDED' }))
    expect(screen.getByText('NONE EXCLUDED')).toBeTruthy()
    fireEvent.click(screen.getByText('SAVE EXCLUDED TABLE NUMBERS'))

    await waitFor(() => {
      const put = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url) === '/api/admin/venues/v1' && init?.method === 'PUT',
      )
      expect(put).toBeTruthy()
      expect(JSON.parse(String(put?.[1]?.body))).toEqual({
        swiftPosExcludedTableNumbers: [],
      })
    })
  })

  it('rejects invalid table input client-side and shows a 422 save error', async () => {
    const fetchMock = useFetch({
      health: { snapshot: snapshot('OK') },
      venues: [
        {
          id: 'v1',
          name: 'DEMO',
          swiftPosBaseUrl: 'http://swift:5080',
          swiftPosExcludedTableNumbers: ['12'],
        },
      ],
      putResponses: [{ error: 'INVALID EXCLUDED TABLE NUMBER: 0 — USE A POSITIVE WHOLE TABLE NUMBER' }],
      venueSaveOk: false,
    })

    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() =>
      expect(screen.getByText('PENDING SALES — EXCLUDED TABLE NUMBERS')).toBeTruthy(),
    )

    const input = screen.getByLabelText('EXCLUDED TABLE NUMBER') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'abc' } })
    fireEvent.click(screen.getByText('ADD'))
    expect(pushToast).toHaveBeenCalledWith(
      expect.stringContaining('INVALID EXCLUDED TABLE NUMBER'),
      'error',
    )
    expect(screen.queryByRole('button', { name: 'REMOVE TABLE ABC FROM EXCLUDED' })).toBeNull()

    fireEvent.click(screen.getByText('SAVE EXCLUDED TABLE NUMBERS'))
    await waitFor(() =>
      expect(pushToast).toHaveBeenCalledWith(
        'INVALID EXCLUDED TABLE NUMBER: 0 — USE A POSITIVE WHOLE TABLE NUMBER',
        'error',
      ),
    )
    const put = fetchMock.mock.calls.find(
      ([url, init]) => String(url) === '/api/admin/venues/v1' && init?.method === 'PUT',
    )
    expect(put).toBeTruthy()
  })

  it('disables the exclusion editor under ALL VENUES', async () => {
    useFetch({ health: { snapshot: snapshot('OK') } })
    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" defaultVenueId="" />)
    await waitFor(() => expect(screen.getByText('SELECT A VENUE IN THE LEFT PANEL')).toBeTruthy())
    expect(
      (screen.getByText('SAVE EXCLUDED TABLE NUMBERS') as HTMLButtonElement).disabled,
    ).toBe(true)
    expect((screen.getByLabelText('EXCLUDED TABLE NUMBER') as HTMLInputElement).disabled).toBe(
      true,
    )
  })
})

describe('SwiftPosSalesClient — run history + range backfill (#578)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const baseRun = {
    id: 'r1',
    tradingDay: '2026-12-15',
    status: 'COMPLETE',
    attempts: 1,
    startedAt: '2026-12-15T17:05:00.000Z',
    finishedAt: '2026-12-15T17:05:01.000Z',
    durationMs: 800,
    calls: 1,
    complete: true,
    partial: false,
    truncated: false,
    warnings: [],
    error: null,
    triggeredBy: 'CRON',
    triggeredById: null,
  }

  const historyState = (overrides: Record<string, unknown> = {}) => ({
    venueId: 'v1',
    tradingDayStart: '06:00',
    salesPullTime: '06:05',
    lastCompletedTradingDay: '2026-12-15',
    pullDue: true,
    lastRun: baseRun,
    lastCompletedRun: baseRun,
    runs: [
      baseRun,
      {
        ...baseRun,
        id: 'r2',
        tradingDay: '2026-12-14',
        status: 'FAILED',
        error: 'GAP FAILURE',
      },
    ],
    ...overrides,
  })

  it('shows run history, backfill controls and the /admin/sales link', async () => {
    useFetch({
      health: { snapshot: snapshot('OK') },
      runs: historyState(),
    })
    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() =>
      expect(screen.getByText(/run history & range backfill/i)).toBeTruthy(),
    )
    expect(screen.getByRole('button', { name: 'BACKFILL RANGE' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'FILTER RUNS' })).toBeTruthy()
    expect(screen.getByLabelText('BACKFILL FROM')).toBeTruthy()
    expect(screen.getByLabelText('BACKFILL TO')).toBeTruthy()
    expect(screen.getByText('LATEST RUNS (2)')).toBeTruthy()
    expect(screen.getAllByText('2026-12-14').length).toBeGreaterThan(0)
    expect(screen.getAllByText('2026-12-15').length).toBeGreaterThan(0)

    const links = screen.getAllByRole('link', { name: /SALES REPORTS \(\/ADMIN\/SALES\)/ })
    expect(links.length).toBeGreaterThan(0)
    expect(links[0].getAttribute('href')).toBe('/admin/sales')
  })

  it('backfills a range: POSTs from/to, renders the per-day summary and filtered runs', async () => {
    const backfilledRun = {
      ...baseRun,
      id: 'r3',
      tradingDay: '2026-11-30',
      triggeredBy: 'MANUAL',
    }
    const state = historyState({
      lastRun: backfilledRun,
      lastCompletedRun: null,
      runs: [backfilledRun],
    })
    const fetchMock = useFetch({
      health: { snapshot: snapshot('OK') },
      runs: state,
      runsPost: {
        ...state,
        ok: true,
        from: '2026-11-30',
        to: '2026-12-01',
        days: [
          { tradingDay: '2026-11-30', status: 'COMPLETE' },
          {
            tradingDay: '2026-12-01',
            status: 'SKIPPED',
            reason: 'DELETED RUN — NOT BACKFILLED',
          },
        ],
        summary: { total: 2, complete: 1, partial: 0, failed: 0, skipped: 1 },
      },
    })
    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)

    await waitFor(() =>
      expect(screen.getByText(/run history & range backfill/i)).toBeTruthy(),
    )
    fireEvent.change(screen.getByLabelText('BACKFILL FROM'), {
      target: { value: '2026-11-30' },
    })
    fireEvent.change(screen.getByLabelText('BACKFILL TO'), {
      target: { value: '2026-12-01' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'BACKFILL RANGE' }))

    await waitFor(() =>
      expect(screen.getByText(/BACKFILL 2026-11-30 → 2026-12-01: 1 COMPLETE/)).toBeTruthy(),
    )
    expect(screen.getByText('FILTERED 2026-11-30 → 2026-12-01')).toBeTruthy()
    expect(screen.getAllByText('2026-11-30').length).toBeGreaterThan(0)
    expect(screen.getByText(/SKIPPED — DELETED RUN — NOT BACKFILLED/)).toBeTruthy()
    expect(screen.getByText('RUNS IN RANGE (1)')).toBeTruthy()

    const post = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url).startsWith('/api/admin/swiftpos/sales/runs') &&
        (init as RequestInit | undefined)?.method === 'POST',
    )
    expect(post).toBeTruthy()
    expect(String(post![0])).toContain('venueId=v1')
    expect(JSON.parse(String((post![1] as RequestInit).body))).toEqual({
      venueId: 'v1',
      from: '2026-11-30',
      to: '2026-12-01',
    })
    expect(pushToast).toHaveBeenCalledWith('BACKFILL COMPLETE', 'success')

    // The summary header keeps the applied range while the inputs are edited.
    fireEvent.change(screen.getByLabelText('BACKFILL FROM'), {
      target: { value: '2026-12-05' },
    })
    fireEvent.change(screen.getByLabelText('BACKFILL TO'), {
      target: { value: '2026-12-06' },
    })
    expect(screen.getByText(/BACKFILL 2026-11-30 → 2026-12-01: 1 COMPLETE/)).toBeTruthy()
    expect(screen.queryByText(/BACKFILL\s+→/)).toBeNull()

    // Resetting the filter clears the applied summary (never renders an empty range).
    fireEvent.click(screen.getByRole('button', { name: 'CLEAR FILTER' }))
    await waitFor(() => expect(screen.getByText('LATEST RUNS (1)')).toBeTruthy())
    expect(screen.queryByText(/BACKFILL 2026-11-30/)).toBeNull()
    expect(screen.queryByText(/BACKFILL\s+→/)).toBeNull()
  })

  it('rejects a backfill ending on the in-progress or a future trading day client-side (#578)', async () => {
    // runsState.lastCompletedTradingDay is 2026-12-15.
    const fetchMock = useFetch({
      health: { snapshot: snapshot('OK') },
      runs: historyState(),
    })
    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() =>
      expect(screen.getByText(/run history & range backfill/i)).toBeTruthy(),
    )

    fireEvent.change(screen.getByLabelText('BACKFILL FROM'), {
      target: { value: '2026-12-16' },
    })
    fireEvent.change(screen.getByLabelText('BACKFILL TO'), {
      target: { value: '2026-12-16' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'BACKFILL RANGE' }))
    await waitFor(() =>
      expect(screen.getByText('TO MUST NOT BE AFTER 2026-12-15')).toBeTruthy(),
    )

    fireEvent.change(screen.getByLabelText('BACKFILL FROM'), {
      target: { value: '2026-12-17' },
    })
    fireEvent.change(screen.getByLabelText('BACKFILL TO'), {
      target: { value: '2027-01-15' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'BACKFILL RANGE' }))
    await waitFor(() =>
      expect(screen.getByText('TO MUST NOT BE AFTER 2026-12-15')).toBeTruthy(),
    )

    expect(
      fetchMock.mock.calls.some(
        ([url, init]) =>
          String(url).startsWith('/api/admin/swiftpos/sales/runs') &&
          (init as RequestInit | undefined)?.method === 'POST',
      ),
    ).toBe(false)
  })

  it('validates the backfill range client-side before any POST', async () => {
    const fetchMock = useFetch({
      health: { snapshot: snapshot('OK') },
      runs: historyState(),
    })
    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() =>
      expect(screen.getByText(/run history & range backfill/i)).toBeTruthy(),
    )
    fireEvent.change(screen.getByLabelText('BACKFILL FROM'), {
      target: { value: '2026-11-01' },
    })
    fireEvent.change(screen.getByLabelText('BACKFILL TO'), {
      target: { value: '2026-12-02' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'BACKFILL RANGE' }))

    await waitFor(() =>
      expect(
        screen.getByText(/DATE RANGE TOO WIDE — 32 DAYS \(MAX 31\)/),
      ).toBeTruthy(),
    )
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) =>
          String(url).startsWith('/api/admin/swiftpos/sales/runs') &&
          (init as RequestInit | undefined)?.method === 'POST',
      ),
    ).toBe(false)
  })

  it('filters the run history by date range with limit=100 and clears the filter', async () => {
    const fetchMock = useFetch({
      health: { snapshot: snapshot('OK') },
      runs: historyState(),
    })
    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() =>
      expect(screen.getByText(/run history & range backfill/i)).toBeTruthy(),
    )
    fireEvent.change(screen.getByLabelText('BACKFILL FROM'), {
      target: { value: '2026-12-13' },
    })
    fireEvent.change(screen.getByLabelText('BACKFILL TO'), {
      target: { value: '2026-12-15' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'FILTER RUNS' }))

    await waitFor(() =>
      expect(screen.getByText('FILTERED 2026-12-13 → 2026-12-15')).toBeTruthy(),
    )
    const filtered = fetchMock.mock.calls.find(([url]) =>
      String(url).includes('from=2026-12-13'),
    )
    expect(filtered).toBeTruthy()
    const url = new URL(String(filtered![0]), 'http://localhost')
    expect(url.pathname).toBe('/api/admin/swiftpos/sales/runs')
    expect(url.searchParams.get('venueId')).toBe('v1')
    expect(url.searchParams.get('from')).toBe('2026-12-13')
    expect(url.searchParams.get('to')).toBe('2026-12-15')
    expect(url.searchParams.get('limit')).toBe('100')

    fireEvent.click(screen.getByRole('button', { name: 'CLEAR FILTER' }))
    await waitFor(() => expect(screen.getByText('LATEST RUNS (2)')).toBeTruthy())
    expect((screen.getByLabelText('BACKFILL FROM') as HTMLInputElement).value).toBe('')
  })
})

describe('SwiftPosSalesClient — gift-card mapping tab (#568 Phase 2)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('opens the GIFT CARDS mapping tab for a venue', async () => {
    useFetch({})
    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByDisplayValue('http://swift:5080')).toBeTruthy())

    fireEvent.click(screen.getByText('GIFT CARDS'))
    expect(await screen.findByText('SWIFT POS GIFT CARD MAPPING')).toBeTruthy()
    expect(screen.getByText('SAVE MAPPING')).toBeTruthy()
  })

  it('shows the read-only notice under ALL VENUES', async () => {
    useFetch({})
    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" defaultVenueId="" />)
    await waitFor(() => expect(screen.getByText('SELECT A VENUE IN THE LEFT PANEL')).toBeTruthy())

    fireEvent.click(screen.getByText('GIFT CARDS'))
    expect(
      await screen.findByText(
        'SELECT A VENUE IN THE LEFT PANEL TO EDIT THE GIFT-CARD MAPPING — ALL VENUES IS READ-ONLY AND WRITES ARE DISABLED.',
      ),
    ).toBeTruthy()
    expect(screen.queryByText('SAVE MAPPING')).toBeNull()
  })
})

describe('SwiftPosSalesClient — promotions tab (#671)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('opens the PROMOTIONS section for a venue', async () => {
    useFetch({})
    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByDisplayValue('http://swift:5080')).toBeTruthy())

    fireEvent.click(screen.getByText('PROMOTIONS'))
    expect(await screen.findByText('SWIFT POS PROMOTIONS & DISCOUNTS')).toBeTruthy()
    expect(screen.getByText('REFRESH')).toBeTruthy()
  })

  it('shows the read-only notice under ALL VENUES', async () => {
    useFetch({})
    render(<SwiftPosSalesClient role="ADMIN" sessionVenueId="v1" defaultVenueId="" />)
    await waitFor(() => expect(screen.getByText('SELECT A VENUE IN THE LEFT PANEL')).toBeTruthy())

    fireEvent.click(screen.getByText('PROMOTIONS'))
    expect(
      await screen.findByText(
        'SELECT A VENUE IN THE LEFT PANEL TO SYNC SWIFT POS PROMOTIONS — ALL VENUES IS READ-ONLY.',
      ),
    ).toBeTruthy()
    expect(screen.queryByText('REFRESH')).toBeNull()
  })
})
