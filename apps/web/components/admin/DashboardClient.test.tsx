import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { DashboardClient } from '@/components/admin/DashboardClient'
import { DASHBOARD_WIDGETS, parseDashboardLayout } from '@/lib/dashboard-widgets'

const STATS = {
  totalTasksToday: 0,
  completedTasksToday: 0,
  completionPercent: 0,
  overdueCount: 0,
  recentActivity: [],
  venueStats: [],
}

const OVERDUE = { days: 7, totalMissed: 0, items: [] }

const SUMMARY_NOT_CONFIGURED = {
  state: 'NOT_CONFIGURED',
  error: 'SWIFT POS NOT CONNECTED — SET THE SWIFTDOSNET URL IN SETTINGS → SWIFT POS',
}

// Show ONLY the requested widget so the other blocks (which need a full
// dashboard payload) never render.

function mockFetch(extra: Record<string, unknown>, order: string[] = ['ATTENTION']) {
  const hidden = DASHBOARD_WIDGETS.filter((w) => !order.includes(w.id)).map((w) => w.id)
  return vi.fn((url: string) => {
    const u = String(url)
    const json = (d: unknown) => Promise.resolve({ ok: true, json: () => Promise.resolve(d) })
    if (u.includes('/api/admin/dashboard/layout')) return json({ order, hidden })
    if (u.includes('/api/admin/dashboard/widgets')) return json(extra)
    if (u.includes('/api/admin/swiftpos/sales/summary')) return json(SUMMARY_NOT_CONFIGURED)
    if (u.includes('/api/admin/overdue')) return json(OVERDUE)
    if (u.includes('/api/admin/dashboard')) return json(STATS)
    return json(null)
  }) as unknown as typeof fetch
}

describe('DashboardClient — ATTENTION widget', () => {
  beforeEach(() => { globalThis.fetch = mockFetch({}) })
  afterEach(() => { vi.restoreAllMocks() })

  it('shows a red SWIFT POS row when the last check failed or is stale', async () => {
    globalThis.fetch = mockFetch({
      swiftPosHealth: { ok: false, stale: true, message: 'LAST CHECK WAS 40H AGO' },
    })

    render(<DashboardClient role="ADMIN" />)

    await waitFor(() => expect(screen.getByText('ATTENTION NEEDED')).toBeTruthy())
    expect(screen.getByText('SWIFT POS LINK — LAST CHECK WAS 40H AGO')).toBeTruthy()
  })

  it('shows the failure message from the cached snapshot', async () => {
    globalThis.fetch = mockFetch({
      swiftPosHealth: { ok: false, stale: false, message: 'NOT CONNECTED — connection refused' },
    })

    render(<DashboardClient role="ADMIN" />)

    await waitFor(() =>
      expect(screen.getByText('SWIFT POS LINK — NOT CONNECTED — connection refused')).toBeTruthy(),
    )
  })

  it('shows today/tomorrow deck verdicts in ATTENTION — BAD wins the tone', async () => {
    globalThis.fetch = mockFetch({
      weather: {
        stale: false,
        today: { date: '2026-12-03', verdict: 'BAD', conditionLabel: 'CLOUDY', tempMaxC: 21, windSpeedMaxKph: 38, windDirection: 'SW' },
        tomorrow: { date: '2026-12-04', verdict: 'GOOD', conditionLabel: 'CLEAR', tempMaxC: 24, windSpeedMaxKph: 12, windDirection: 'NE' },
      },
    })

    render(<DashboardClient role="ADMIN" />)

    await waitFor(() => expect(screen.getByText('ATTENTION NEEDED')).toBeTruthy())
    expect(screen.getByText(/DECK TODAY BAD — CLOUDY · 21°C · SW 38 KM\/H/)).toBeTruthy()
    expect(screen.getByText(/DECK TOMORROW GOOD — CLEAR · 24°C · NE 12 KM\/H/)).toBeTruthy()
  })

  it('keeps GOOD deck days quiet in the ALL CLEAR panel', async () => {
    globalThis.fetch = mockFetch({
      weather: {
        stale: false,
        today: { date: '2026-12-03', verdict: 'GOOD', conditionLabel: 'CLEAR', tempMaxC: 24, windSpeedMaxKph: 12, windDirection: 'NE' },
        tomorrow: null,
      },
    })

    render(<DashboardClient role="ADMIN" />)

    await waitFor(() => expect(screen.getByText('ALL CLEAR — EVERYTHING ON TRACK')).toBeTruthy())
    expect(screen.getByText(/DECK TODAY GOOD — CLEAR/)).toBeTruthy()
  })

  it('stays ALL CLEAR when SwiftPOS is healthy or not configured', async () => {
    globalThis.fetch = mockFetch({
      parkingHealth: null,
      swiftPosHealth: null,
    })

    render(<DashboardClient role="ADMIN" />)

    await waitFor(() => expect(screen.getByText('ALL CLEAR — EVERYTHING ON TRACK')).toBeTruthy())
    expect(screen.queryByText(/SWIFT POS LINK/)).toBeNull()
  })

  it('shows a red SWIFT POS SALES line for a FAILED morning pull (#123)', async () => {
    globalThis.fetch = mockFetch({
      swiftPosSalesHealth: {
        tone: 'DANGER',
        message: 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN',
        tradingDay: '2026-12-15',
        lastRunStatus: 'FAILED',
        lastRunAt: '2026-12-15T17:05:00.000Z',
        lastError: 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN',
      },
    })

    render(<DashboardClient role="ADMIN" />)

    await waitFor(() => expect(screen.getByText('ATTENTION NEEDED')).toBeTruthy())
    const line = screen.getByText('SWIFT POS SALES — AUTH FAILED — CHECK THE SWIFTPOS TOKEN')
    expect(line.className).toContain('text-danger')
  })

  it('shows an amber SWIFT POS SALES line for PARTIAL/TRUNCATED or a missing day', async () => {
    globalThis.fetch = mockFetch({
      swiftPosSalesHealth: {
        tone: 'WARN',
        message: 'SALES PULL PARTIAL — TRADING DAY 2026-12-15',
        tradingDay: '2026-12-15',
        lastRunStatus: 'PARTIAL',
        lastRunAt: '2026-12-15T17:05:00.000Z',
        lastError: null,
      },
    })

    render(<DashboardClient role="ADMIN" />)

    await waitFor(() => expect(screen.getByText('ATTENTION NEEDED')).toBeTruthy())
    const line = screen.getByText('SWIFT POS SALES — SALES PULL PARTIAL — TRADING DAY 2026-12-15')
    expect(line.className).toContain('text-warning')
    expect(line.className).not.toContain('text-danger')
  })

  it('suppresses the sales line while the SWIFT POS LINK warning already explains it', async () => {
    globalThis.fetch = mockFetch({
      swiftPosHealth: { ok: false, stale: false, message: 'NOT CONNECTED — connection refused' },
      swiftPosSalesHealth: {
        tone: 'DANGER',
        message: 'COULD NOT REACH SWIFTDOSNET: connection refused',
        tradingDay: '2026-12-15',
        lastRunStatus: 'FAILED',
        lastRunAt: '2026-12-15T17:05:00.000Z',
        lastError: 'COULD NOT REACH SWIFTDOSNET: connection refused',
      },
    })

    render(<DashboardClient role="ADMIN" />)

    await waitFor(() =>
      expect(screen.getByText('SWIFT POS LINK — NOT CONNECTED — connection refused')).toBeTruthy(),
    )
    expect(screen.queryByText(/SWIFT POS SALES —/)).toBeNull()
  })

  it('stays ALL CLEAR when the sales pull health field is quiet/absent', async () => {
    globalThis.fetch = mockFetch({ swiftPosSalesHealth: null })

    render(<DashboardClient role="ADMIN" />)

    await waitFor(() => expect(screen.getByText('ALL CLEAR — EVERYTHING ON TRACK')).toBeTruthy())
    expect(screen.queryByText(/SWIFT POS SALES/)).toBeNull()
  })

  it('shows BACKUP FAILED with the sanitised error', async () => {
    globalThis.fetch = mockFetch({
      backupHealth: {
        enabled: true,
        lastRunAt: '2026-12-09T02:00:00.000Z',
        lastStatus: 'FAILED',
        lastError: 'ENOSPC: no space left on device',
        stale: false,
        daysSince: 0,
      },
    })

    render(<DashboardClient role="ADMIN" />)

    await waitFor(() => expect(screen.getByText('ATTENTION NEEDED')).toBeTruthy())
    expect(screen.getByText('BACKUP FAILED — ENOSPC: no space left on device')).toBeTruthy()
  })

  it('warns when the last backup is stale', async () => {
    globalThis.fetch = mockFetch({
      backupHealth: {
        enabled: true,
        lastRunAt: '2026-12-07T02:00:00.000Z',
        lastStatus: 'OK',
        lastError: null,
        stale: true,
        daysSince: 2,
      },
    })

    render(<DashboardClient role="ADMIN" />)

    await waitFor(() => expect(screen.getByText('ATTENTION NEEDED')).toBeTruthy())
    expect(screen.getByText('LAST BACKUP 2 DAYS AGO')).toBeTruthy()
  })

  it('does not warn when backups are healthy or the field is absent (manager)', async () => {
    globalThis.fetch = mockFetch({
      backupHealth: {
        enabled: true,
        lastRunAt: '2026-12-09T02:00:00.000Z',
        lastStatus: 'OK',
        lastError: null,
        stale: false,
        daysSince: 0,
      },
    })

    render(<DashboardClient role="ADMIN" />)

    await waitFor(() => expect(screen.getByText('ALL CLEAR — EVERYTHING ON TRACK')).toBeTruthy())
    expect(screen.queryByText(/BACKUP FAILED/)).toBeNull()
    expect(screen.queryByText(/LAST BACKUP/)).toBeNull()
  })

  it('hides a stale failure on a disabled schedule', async () => {
    globalThis.fetch = mockFetch({
      backupHealth: {
        enabled: false,
        lastRunAt: new Date(Date.now() - 40 * 3_600_000).toISOString(),
        lastStatus: 'FAILED',
        lastError: 'ENOSPC: no space left on device',
        stale: false,
        daysSince: 1,
      },
    })

    render(<DashboardClient role="ADMIN" />)

    await waitFor(() => expect(screen.getByText('ALL CLEAR — EVERYTHING ON TRACK')).toBeTruthy())
    expect(screen.queryByText(/BACKUP FAILED/)).toBeNull()
  })

  it('still shows a recent failure on a disabled schedule', async () => {
    globalThis.fetch = mockFetch({
      backupHealth: {
        enabled: false,
        lastRunAt: new Date(Date.now() - 60 * 60_000).toISOString(),
        lastStatus: 'FAILED',
        lastError: 'ENOSPC: no space left on device',
        stale: false,
        daysSince: 0,
      },
    })

    render(<DashboardClient role="ADMIN" />)

    await waitFor(() => expect(screen.getByText('ATTENTION NEEDED')).toBeTruthy())
    expect(screen.getByText('BACKUP FAILED — ENOSPC: no space left on device')).toBeTruthy()
  })

  it('surfaces a RUNNING row stuck past the reclaim window', async () => {
    globalThis.fetch = mockFetch({
      backupHealth: {
        enabled: true,
        lastRunAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
        lastStatus: 'RUNNING',
        lastError: null,
        stale: true,
        daysSince: 0,
      },
    })

    render(<DashboardClient role="ADMIN" />)

    await waitFor(() => expect(screen.getByText('ATTENTION NEEDED')).toBeTruthy())
    expect(screen.getByText('BACKUP DID NOT FINISH — CHECK SETTINGS')).toBeTruthy()
  })
})

describe('DashboardClient — room clashes (#306)', () => {
  afterEach(() => { vi.restoreAllMocks() })

  const WIDGET = {
    count: 1,
    unacknowledged: 1,
    truncated: false,
    items: [
      {
        id: 'c1',
        roomName: 'RESTAURANT',
        ivvy: {
          title: 'SMITH WEDDING',
          startsAt: '2026-12-12 18:00',
          endsAt: '2026-12-12 23:00',
          allDay: false,
          areaName: 'RESTAURANT',
          href: '/admin/calendar?month=2026-12&day=2026-12-12',
        },
        local: {
          kind: 'BOOKING',
          title: 'JONES',
          startsAt: '2026-12-12 19:00',
          endsAt: '2026-12-12 21:00',
          allDay: false,
          areaName: 'MAIN DINING',
          venueName: 'VENUE ONE',
          canOpen: true,
          href: '/admin/ops?tab=bookings&date=2026-12-12',
        },
        detectedAt: '2026-12-01T00:00:00.000Z',
        acknowledgedAt: null,
      },
    ],
  }

  it('marks ATTENTION as not ALL CLEAR and shows the clash line', async () => {
    globalThis.fetch = mockFetch({ roomClashes: WIDGET })
    render(<DashboardClient role="ADMIN" />)

    await waitFor(() => expect(screen.getByText('ATTENTION NEEDED')).toBeTruthy())
    expect(screen.getByText('1 ROOM CLASH — IVVY VS LOCAL')).toBeTruthy()
    expect(screen.queryByText('ALL CLEAR — EVERYTHING ON TRACK')).toBeNull()
  })

  it('renders the full-width ROOM_CLASHES widget', async () => {
    globalThis.fetch = mockFetch({ roomClashes: WIDGET }, ['ROOM_CLASHES'])
    render(<DashboardClient role="ADMIN" />)

    expect(
      await screen.findByText('⚠ ROOM CLASHES BETWEEN IVVY AND LOCAL BOOKINGS'),
    ).toBeTruthy()
    expect(screen.getByText(/IVVY SMITH WEDDING/)).toBeTruthy()
  })
})

describe('DashboardClient - licence expiries (#341)', () => {
  beforeEach(() => { globalThis.fetch = mockFetch({}) })
  afterEach(() => { vi.restoreAllMocks() })

  it('shows expired + expiring counts in ATTENTION', async () => {
    globalThis.fetch = mockFetch({
      licenceWarnings: {
        expired: 2,
        expiring: 1,
        nearest: { staffName: 'JANE DOE', typeName: 'LCQ', expiresOn: '2026-12-28', daysLeft: 14 },
      },
    })
    render(<DashboardClient role="ADMIN" />)

    await waitFor(() => expect(screen.getByText('ATTENTION NEEDED')).toBeTruthy())
    const line = screen.getByText(/2 LICENCES EXPIRED/)
    expect(line.textContent).toContain('1 EXPIRES IN 14 DAYS')
    expect(line.textContent).toContain('OPEN TEAM')
  })

  it('says TODAY when the nearest expiry is the current day', async () => {
    globalThis.fetch = mockFetch({
      licenceWarnings: {
        expired: 0,
        expiring: 1,
        nearest: { staffName: 'JANE DOE', typeName: 'LCQ', expiresOn: '2026-12-14', daysLeft: 0 },
      },
    })
    render(<DashboardClient role="ADMIN" />)

    await waitFor(() => expect(screen.getByText('ATTENTION NEEDED')).toBeTruthy())
    expect(screen.getByText(/1 EXPIRES TODAY/)).toBeTruthy()
  })

  it('stays quiet when the payload omits licenceWarnings (no grant)', async () => {
    globalThis.fetch = mockFetch({})
    render(<DashboardClient role="ADMIN" />)

    await waitFor(() => expect(screen.getByText('ALL CLEAR — EVERYTHING ON TRACK')).toBeTruthy())
    expect(screen.queryByText(/LICENCES EXPIRED/)).not.toBeInTheDocument()
  })

  it('surfaces unreviewed new worker permissions in ATTENTION (#450)', async () => {
    globalThis.fetch = mockFetch({
      workerPermissionReview: {
        unreviewedKeys: ['worker.kitchen.view', 'worker.tasks.view'],
        unreviewedCount: 2,
      },
    })
    render(<DashboardClient role="ADMIN" />)

    await waitFor(() => expect(screen.getByText('ATTENTION NEEDED')).toBeTruthy())
    expect(screen.getByText(/2 NEW WORKER PERMISSIONS — REVIEW IN TEAM → STAFF/)).toBeTruthy()
  })

  it('stays quiet when every worker permission key is reviewed or the field is omitted (#450)', async () => {
    globalThis.fetch = mockFetch({
      workerPermissionReview: { unreviewedKeys: [], unreviewedCount: 0 },
    })
    render(<DashboardClient role="ADMIN" />)
    await waitFor(() => expect(screen.getByText('ALL CLEAR — EVERYTHING ON TRACK')).toBeTruthy())
    expect(screen.queryByText(/NEW WORKER PERMISSION/)).not.toBeInTheDocument()
  })

  it('shows outstanding duty manager change notices in ATTENTION (#418)', async () => {
    globalThis.fetch = mockFetch({
      managerChangeWarnings: {
        outstandingChanges: 2,
        outstandingRecipients: 3,
        overdueChanges: 1,
        dlcOutstanding: 1,
        policeOutstanding: 2,
        nearestDeadline: '2026-12-14',
      },
    })
    render(<DashboardClient role="ADMIN" />)

    await waitFor(() => expect(screen.getByText('ATTENTION NEEDED')).toBeTruthy())
    const line = screen.getByText(/2 DUTY MANAGER CHANGES NOT YET NOTIFIED/)
    expect(line.textContent).toContain('1 OVERDUE')
    expect(line.textContent).toContain('OPEN TEAM')
    expect(screen.queryByText('ALL CLEAR — EVERYTHING ON TRACK')).toBeNull()
  })

  it('uses the amber tone for outstanding notices that are not overdue yet', async () => {
    globalThis.fetch = mockFetch({
      managerChangeWarnings: {
        outstandingChanges: 1,
        outstandingRecipients: 1,
        overdueChanges: 0,
        dlcOutstanding: 1,
        policeOutstanding: 0,
        nearestDeadline: '2026-12-18',
      },
    })
    render(<DashboardClient role="ADMIN" />)

    await waitFor(() => expect(screen.getByText('ATTENTION NEEDED')).toBeTruthy())
    const line = screen.getByText(/1 DUTY MANAGER CHANGE NOT YET NOTIFIED/)
    expect(line.textContent).not.toContain('OVERDUE')
    expect(line.className).toContain('text-warning')
  })

  it('stays all clear when managerChangeWarnings has zero outstanding', async () => {
    globalThis.fetch = mockFetch({
      managerChangeWarnings: {
        outstandingChanges: 0,
        outstandingRecipients: 0,
        overdueChanges: 0,
        dlcOutstanding: 0,
        policeOutstanding: 0,
        nearestDeadline: null,
      },
    })
    render(<DashboardClient role="ADMIN" />)

    await waitFor(() => expect(screen.getByText('ALL CLEAR — EVERYTHING ON TRACK')).toBeTruthy())
  })
})

describe('DashboardClient — SwiftPOS data health (#373) and live dockets (#372)', () => {
  const DATA_HEALTH = {
    configured: true,
    tone: 'OK',
    identityStatus: 'OK',
    authMode: 'TOKEN',
    authConfigured: true,
    lastCheckAt: '2026-11-12T15:55:00.000Z',
    lastCheckClock: '04:55',
    lastCheckAge: '5 MIN AGO',
    stale: false,
    failed: false,
    neverChecked: false,
    source: 'HEALTH',
    sources: [{ name: 'RAW', state: 'FRESH', expected: true, ageLabel: '4 MIN AGO' }],
    warehouseAge: '4 MIN AGO',
    degraded: false,
    unreadable: false,
    warnings: [],
  }

  const DOCKETS_RESPONSE = {
    venueName: 'TESTURANT',
    minutes: 60,
    from: '2026-12-15 17:10',
    to: '2026-12-15 18:10',
    generatedAt: '2026-12-15T08:05:00Z',
    dockets: [
      {
        transactionId: 77,
        tableNumber: 3,
        tableName: 'Table 3',
        booking: 'JONES',
        covers: 2,
        opened: '2026-12-15 17:50:00',
        lines: [
          {
            detailId: 1,
            addedAt: '2026-12-15 17:51:00',
            inventoryCode: 'FRIES',
            description: 'Fries',
            quantity: 1,
            printGroup: 'FRYER',
          },
        ],
      },
    ],
  }

  function swiftPosFetch(options: {
    order: string[]
    extra: Record<string, unknown>
  }) {
    const hidden = DASHBOARD_WIDGETS.filter((w) => !options.order.includes(w.id)).map((w) => w.id)
    return vi.fn((url: string) => {
      const u = String(url)
      const json = (d: unknown) => Promise.resolve({ ok: true, json: () => Promise.resolve(d) })
      if (u.includes('/api/admin/dashboard/layout')) return json({ order: options.order, hidden })
      if (u.includes('/api/admin/dashboard/widgets')) return json(options.extra)
      if (u.includes('/api/admin/swiftpos/sales/summary')) return json(SUMMARY_NOT_CONFIGURED)
      if (u.includes('/api/admin/swiftpos/dockets')) return json(DOCKETS_RESPONSE)
      if (u.includes('/api/admin/overdue')) return json(OVERDUE)
      if (u.includes('/api/admin/dashboard')) return json(STATS)
      return json(null)
    }) as unknown as typeof fetch
  }

  afterEach(() => { vi.restoreAllMocks() })

  it('renders DATA_HEALTH and LIVE_DOCKETS when SwiftPOS is configured', async () => {
    globalThis.fetch = swiftPosFetch({
      order: ['DATA_HEALTH', 'LIVE_DOCKETS'],
      extra: {
        swiftPosHealth: { ok: true, stale: false, message: 'CONNECTED' },
        dataHealth: DATA_HEALTH,
      },
    })
    render(<DashboardClient role="ADMIN" />)

    expect(await screen.findByText('SWIFTPOS DATA HEALTH')).toBeTruthy()
    expect(await screen.findByText('LIVE KITCHEN DOCKETS')).toBeTruthy()
    expect(await screen.findByText('IDENTITY: OK')).toBeTruthy()
    expect(await screen.findByText(/LAST FETCHED \d{2}:\d{2}/)).toBeTruthy()
    expect(await screen.findByText('JONES')).toBeTruthy()
  })

  it('hides both widgets when no SwiftDOSNet URL is configured, while ATTENTION stays quiet', async () => {
    globalThis.fetch = swiftPosFetch({
      order: ['ATTENTION', 'DATA_HEALTH', 'LIVE_DOCKETS'],
      extra: { swiftPosHealth: null, dataHealth: null },
    })
    render(<DashboardClient role="ADMIN" />)

    await waitFor(() => expect(screen.getByText('ALL CLEAR — EVERYTHING ON TRACK')).toBeTruthy())
    expect(screen.queryByText('SWIFTPOS DATA HEALTH')).toBeNull()
    expect(screen.queryByText('LIVE KITCHEN DOCKETS')).toBeNull()
  })

  it('lists both widgets in CUSTOMIZE when SwiftPOS is configured', async () => {
    globalThis.fetch = swiftPosFetch({
      order: ['ATTENTION'],
      extra: {
        swiftPosHealth: { ok: true, stale: false, message: 'CONNECTED' },
        dataHealth: DATA_HEALTH,
      },
    })
    render(<DashboardClient role="ADMIN" />)
    await waitFor(() => expect(screen.getByText('ALL CLEAR — EVERYTHING ON TRACK')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: /CUSTOMIZE/ }))
    expect(screen.getByRole('button', { name: /SWIFTPOS DATA HEALTH/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /LIVE KITCHEN DOCKETS/ })).toBeTruthy()
  })

  it('omits unconfigured SwiftPOS widgets from the CUSTOMIZE chooser', async () => {
    globalThis.fetch = swiftPosFetch({
      order: ['ATTENTION'],
      extra: { swiftPosHealth: null },
    })
    render(<DashboardClient role="ADMIN" />)
    await waitFor(() => expect(screen.getByText('ALL CLEAR — EVERYTHING ON TRACK')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: /CUSTOMIZE/ }))
    expect(screen.queryByRole('button', { name: /SWIFTPOS DATA HEALTH/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /LIVE KITCHEN DOCKETS/ })).toBeNull()
    expect(screen.getByRole('button', { name: '● ATTENTION NEEDED' })).toBeTruthy()
  })
})

describe('DashboardClient — refresh coordinator (#374)', () => {
  function setVisibility(value: 'visible' | 'hidden') {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value })
  }

  function coordinatorFetch(options: {
    order?: string[]
    initialExtra?: Record<string, unknown>
    failStats?: boolean
  } = {}) {
    const order = options.order ?? ['ATTENTION']
    const hidden = DASHBOARD_WIDGETS.filter((w) => !order.includes(w.id)).map((w) => w.id)
    const state = {
      failStats: Boolean(options.failStats),
      extra: options.initialExtra ?? {},
    }
    const fn = vi.fn((url: string) => {
      const u = String(url)
      const ok = (d: unknown) => Promise.resolve({ ok: true, json: () => Promise.resolve(d) })
      if (u.includes('/api/admin/dashboard/layout')) return ok({ order, hidden })
      if (u.includes('/api/admin/dashboard/widgets')) return ok(state.extra)
      if (u.includes('/api/admin/swiftpos/sales/summary')) return ok(SUMMARY_NOT_CONFIGURED)
      if (u.includes('/api/admin/overdue')) return ok(OVERDUE)
      if (u.endsWith('/api/admin/dashboard')) {
        if (state.failStats) return Promise.reject(new Error('network down'))
        return ok(STATS)
      }
      return ok(null)
    })
    return { fn, state }
  }

  function callsTo(fn: ReturnType<typeof vi.fn>, predicate: (url: string) => boolean): number {
    return fn.mock.calls.filter(([url]) => predicate(String(url))).length
  }

  async function flush() {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
  }

  async function advance(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 15, 9, 5, 0))
    setVisibility('visible')
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    setVisibility('visible')
  })

  it('shows LAST UPDATED HH:mm and refreshes live sources every 60 s without a LOADING flash', async () => {
    const { fn } = coordinatorFetch()
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await flush()

    expect(screen.getByText('LAST UPDATED 09:05')).toBeTruthy()
    expect(screen.getByRole('button', { name: /REFRESH/ })).toBeTruthy()
    expect(screen.getByText('ALL CLEAR — EVERYTHING ON TRACK')).toBeTruthy()
    expect(callsTo(fn, (u) => u.endsWith('/api/admin/dashboard'))).toBe(1)
    expect(callsTo(fn, (u) => u.includes('/api/admin/dashboard/widgets'))).toBe(1)
    expect(callsTo(fn, (u) => u.includes('/api/admin/overdue'))).toBe(1)
    expect(callsTo(fn, (u) => u.includes('/api/admin/dashboard/layout'))).toBe(1)

    await advance(60_000)

    expect(screen.queryByText('LOADING')).toBeNull()
    expect(screen.getByText('LAST UPDATED 09:06')).toBeTruthy()
    expect(callsTo(fn, (u) => u.endsWith('/api/admin/dashboard'))).toBe(2)
    expect(callsTo(fn, (u) => u.includes('/api/admin/dashboard/widgets'))).toBe(2)
    expect(callsTo(fn, (u) => u.includes('/api/admin/overdue'))).toBe(2)
    // Layout stays one-shot even after polling.
    expect(callsTo(fn, (u) => u.includes('/api/admin/dashboard/layout'))).toBe(1)
  })

  it('pauses while the tab is hidden and refreshes on visibility-change/focus', async () => {
    const { fn } = coordinatorFetch({ order: ['ROOM_CLASHES'], initialExtra: { roomClashes: null } })
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await flush()
    expect(callsTo(fn, (u) => u.endsWith('/api/admin/dashboard'))).toBe(1)

    setVisibility('hidden')
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    await advance(180_000)
    expect(callsTo(fn, (u) => u.endsWith('/api/admin/dashboard'))).toBe(1)

    setVisibility('visible')
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(callsTo(fn, (u) => u.endsWith('/api/admin/dashboard'))).toBe(2)

    setVisibility('hidden')
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    await advance(120_000)
    setVisibility('visible')
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(callsTo(fn, (u) => u.endsWith('/api/admin/dashboard'))).toBe(3)
  })

  it('manual REFRESH forces every live source but never re-fetches the layout', async () => {
    const { fn } = coordinatorFetch()
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await flush()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /REFRESH/ }))
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(callsTo(fn, (u) => u.endsWith('/api/admin/dashboard'))).toBe(2)
    expect(callsTo(fn, (u) => u.includes('/api/admin/dashboard/widgets'))).toBe(2)
    expect(callsTo(fn, (u) => u.includes('/api/admin/overdue'))).toBe(2)
    expect(callsTo(fn, (u) => u.includes('/api/admin/dashboard/layout'))).toBe(1)
    expect(screen.queryByText('LOADING')).toBeNull()
  })

  it('keeps last good data on a transient error with a subtle warning and no LOADING flash', async () => {
    const { fn, state } = coordinatorFetch()
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await flush()
    expect(screen.getByText('ALL CLEAR — EVERYTHING ON TRACK')).toBeTruthy()
    expect(screen.getByText('LAST UPDATED 09:05')).toBeTruthy()

    state.failStats = true
    await advance(60_000)

    expect(screen.getByText('ALL CLEAR — EVERYTHING ON TRACK')).toBeTruthy()
    expect(screen.getByText('REFRESH FAILED — SHOWING 09:05 DATA')).toBeTruthy()
    expect(screen.queryByText('LOADING')).toBeNull()
    expect(screen.getByText('LAST UPDATED 09:05')).toBeTruthy()

    state.failStats = false
    await advance(60_000)
    expect(screen.queryByText(/REFRESH FAILED/)).toBeNull()
    expect(screen.getByText('LAST UPDATED 09:07')).toBeTruthy()
  })

  it('one failed source does not blank the dashboard (unavailable widget + other data rendered)', async () => {
    const { fn } = coordinatorFetch({
      order: ['SUMMARY', 'ROOM_CLASHES'],
      failStats: true,
      initialExtra: {
        roomClashes: {
          count: 0,
          unacknowledged: 0,
          truncated: false,
          items: [],
        },
      },
    })
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await flush()

    expect(screen.queryByText('LOADING')).toBeNull()
    expect(screen.getByText('DASHBOARD')).toBeTruthy()
    // Stats-dependent widget degrades to a placeholder instead of returning null.
    expect(screen.getByText('DATA UNAVAILABLE — PRESS REFRESH TO RETRY.')).toBeTruthy()
    // The other live source still renders its widget.
    expect(screen.getByText('NO ROOM CLASHES — IVVY AND LOCAL BOOKINGS AGREE')).toBeTruthy()
    expect(screen.getByText(/REFRESH FAILED/)).toBeTruthy()
  })

  it('aborts in-flight requests and clears timers on unmount', async () => {
    const liveSignals: AbortSignal[] = []
    const pending = new Promise(() => { /* never resolves */ })
    const fn = vi.fn((url: string, init?: { signal?: AbortSignal }) => {
      if (String(url).includes('/api/admin/dashboard/layout')) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ order: ['ATTENTION'], hidden: [] }),
        })
      }
      if (init?.signal) liveSignals.push(init.signal)
      return pending
    })
    globalThis.fetch = fn as unknown as typeof fetch

    const { unmount } = render(<DashboardClient role="ADMIN" />)
    await flush()
    // The dockets and covers sources wait for the widgets payload's SwiftPOS
    // config before fetching, and the widgets request never settles in this
    // test. The live staff (#369), sales summary (#315) and sales pace (#370)
    // sources are non-blocking and launch immediately alongside the three
    // blocking live sources.
    expect(liveSignals).toHaveLength(6)
    expect(liveSignals.every((signal) => !signal.aborted)).toBe(true)

    unmount()
    for (const signal of liveSignals) expect(signal.aborted).toBe(true)
    const callsAtUnmount = fn.mock.calls.length
    await advance(180_000)
    expect(fn.mock.calls.length).toBe(callsAtUnmount)
  })
})

describe('DashboardClient — live dockets source logic (#372)', () => {
  function setVisibility(value: 'visible' | 'hidden') {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value })
  }

  const DOCKETS_FEED = {
    venueName: 'TESTURANT',
    minutes: 60,
    from: '2026-12-15 08:05',
    to: '2026-12-15 09:05',
    generatedAt: '2026-12-15T09:05:00Z',
    dockets: [],
  }

  async function flush() {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
  }

  async function advance(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  }

  function docketsFetch(options: {
    extra: Record<string, unknown>
    dockets: Array<{ status: number; body: unknown }>
  }) {
    const order = ['ATTENTION']
    const hidden = DASHBOARD_WIDGETS.filter((w) => !order.includes(w.id)).map((w) => w.id)
    let index = 0
    const fn = vi.fn((url: string) => {
      const u = String(url)
      const respond = (status: number, body: unknown) =>
        Promise.resolve({
          ok: status >= 200 && status < 300,
          status,
          json: () => Promise.resolve(body),
        })
      if (u.includes('/api/admin/dashboard/layout')) return respond(200, { order, hidden })
      if (u.includes('/api/admin/dashboard/widgets')) return respond(200, options.extra)
      if (u.includes('/api/admin/swiftpos/sales/summary')) {
        return respond(200, SUMMARY_NOT_CONFIGURED)
      }
      if (u.includes('/api/admin/swiftpos/dockets')) {
        const next = options.dockets[Math.min(index, options.dockets.length - 1)]
        index += 1
        return respond(next?.status ?? 500, next?.body ?? { error: 'UNEXPECTED DOCKETS CALL' })
      }
      if (u.includes('/api/admin/overdue')) return respond(200, OVERDUE)
      if (u.endsWith('/api/admin/dashboard')) return respond(200, STATS)
      return respond(200, null)
    })
    const docketsUrls = () =>
      fn.mock.calls.map(([url]) => String(url)).filter((u) => u.includes('/api/admin/swiftpos/dockets'))
    return { fn, docketsUrls }
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 15, 9, 5, 0))
    setVisibility('visible')
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    setVisibility('visible')
  })

  const CONFIGURED_EXTRA = {
    swiftPosHealth: { ok: true, stale: false, message: 'CONNECTED' },
  }

  it('polls without refresh=1 and sends refresh=1 only on manual REFRESH', async () => {
    const { fn, docketsUrls } = docketsFetch({
      extra: CONFIGURED_EXTRA,
      dockets: [
        { status: 200, body: DOCKETS_FEED },
        { status: 200, body: DOCKETS_FEED },
        { status: 200, body: DOCKETS_FEED },
      ],
    })
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await flush()
    expect(docketsUrls()).toHaveLength(1)
    expect(docketsUrls()[0]).toBe('/api/admin/swiftpos/dockets?minutes=60')

    await advance(60_000)
    expect(docketsUrls()).toHaveLength(2)
    expect(docketsUrls()[1]).toBe('/api/admin/swiftpos/dockets?minutes=60')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /REFRESH/ }))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(docketsUrls()).toHaveLength(3)
    expect(docketsUrls()[2]).toBe('/api/admin/swiftpos/dockets?minutes=60&refresh=1')
  })

  it('pauses dockets polling after authFailed until a forced refresh succeeds', async () => {
    const { fn, docketsUrls } = docketsFetch({
      extra: CONFIGURED_EXTRA,
      dockets: [
        { status: 200, body: DOCKETS_FEED },
        { status: 502, body: { error: 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN', authFailed: true } },
        { status: 200, body: DOCKETS_FEED },
        { status: 200, body: DOCKETS_FEED },
      ],
    })
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await flush()
    expect(docketsUrls()).toHaveLength(1)

    await advance(60_000)
    expect(docketsUrls()).toHaveLength(2)
    expect(docketsUrls()[1]).not.toContain('refresh=1')

    // Paused: further ticks do not fetch dockets, while blocking sources keep
    // refreshing on their normal cadence.
    await advance(60_000)
    await advance(60_000)
    expect(docketsUrls()).toHaveLength(2)
    expect(
      fn.mock.calls.filter(([url]) => String(url).endsWith('/api/admin/dashboard')).length,
    ).toBeGreaterThanOrEqual(3)

    // Manual REFRESH forces through with refresh=1 and resumes polling.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /REFRESH/ }))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(docketsUrls()).toHaveLength(3)
    expect(docketsUrls()[2]).toBe('/api/admin/swiftpos/dockets?minutes=60&refresh=1')

    await advance(60_000)
    expect(docketsUrls()).toHaveLength(4)
    expect(docketsUrls()[3]).toBe('/api/admin/swiftpos/dockets?minutes=60')
  })

  it('skips dockets polling entirely when SwiftPOS is unconfigured', async () => {
    const { fn, docketsUrls } = docketsFetch({
      extra: { swiftPosHealth: null },
      dockets: [
        { status: 400, body: { error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE' } },
      ],
    })
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await flush()
    await advance(120_000)

    expect(docketsUrls()).toHaveLength(0)
    expect(screen.getByText('ALL CLEAR — EVERYTHING ON TRACK')).toBeTruthy()
  })

  it('a hung dockets fetch does not hold initial paint or stretch blocking ticks', async () => {
    const order = ['ATTENTION']
    const hidden = DASHBOARD_WIDGETS.filter((w) => !order.includes(w.id)).map((w) => w.id)
    const docketsUrls: string[] = []
    let docketsCalls = 0
    const fn = vi.fn((url: string) => {
      const u = String(url)
      const respond = (status: number, body: unknown) =>
        Promise.resolve({
          ok: status >= 200 && status < 300,
          status,
          json: () => Promise.resolve(body),
        })
      if (u.includes('/api/admin/dashboard/layout')) return respond(200, { order, hidden })
      if (u.includes('/api/admin/dashboard/widgets')) return respond(200, CONFIGURED_EXTRA)
      if (u.includes('/api/admin/swiftpos/sales/summary')) {
        return respond(200, SUMMARY_NOT_CONFIGURED)
      }
      if (u.includes('/api/admin/swiftpos/dockets')) {
        docketsCalls += 1
        docketsUrls.push(u)
        return new Promise(() => { /* vendor host blackholed — never settles */ })
      }
      if (u.includes('/api/admin/overdue')) return respond(200, OVERDUE)
      if (u.endsWith('/api/admin/dashboard')) return respond(200, STATS)
      return respond(200, null)
    })
    globalThis.fetch = fn as unknown as typeof fetch

    const { unmount } = render(<DashboardClient role="ADMIN" />)
    await flush()

    // Blocking sources resolved → dashboard painted despite the hung dockets fetch.
    expect(screen.queryByText('LOADING')).toBeNull()
    expect(screen.getByText('ALL CLEAR — EVERYTHING ON TRACK')).toBeTruthy()
    expect(docketsCalls).toBe(1)

    // Blocking sources still refresh on their 60 s cadence; the hung request is
    // shared (not re-fired) and never stretches the tick.
    await advance(60_000)
    expect(docketsCalls).toBe(1)
    expect(
      fn.mock.calls.filter(([url]) => String(url).endsWith('/api/admin/dashboard')).length,
    ).toBe(2)
    expect(docketsUrls).toHaveLength(1)
    unmount()
  })
})

describe('DashboardClient — live staff widget source (#369)', () => {
  function setVisibility(value: 'visible' | 'hidden') {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value })
  }

  const LIVE_STAFF_VIEW = {
    venueId: 'v1',
    venueName: 'TEST VENUE',
    date: '2026-12-15',
    timezone: 'UTC',
    generatedAt: '2026-12-15T10:00:00.000Z',
    fetchedAt: null,
    posStatus: 'NOT_CONNECTED',
    access: { clocks: true, roster: true, wages: false, pos: false, staff: false },
    clockedIn: [
      {
        id: 'c1',
        staffId: 's1',
        name: 'JANE DOE',
        role: 'BARISTA',
        clockInAt: '2026-12-15T08:00:00.000Z',
        clockInLocal: '08:00',
        elapsedHours: 2,
        paidHours: 2,
        flags: [],
      },
    ],
    roster: [],
    totals: { actualHours: 2 },
    sales: null,
  }

  function liveStaffFetch(layoutOrder: string[]) {
    const canonical = layoutOrder.map((id) => (id === 'LIVE_FLOOR' ? 'LIVE_STAFF' : id))
    const hidden = DASHBOARD_WIDGETS.filter((w) => !canonical.includes(w.id)).map((w) => w.id)
    const liveStaffUrls: string[] = []
    const fn = vi.fn((url: string) => {
      const u = String(url)
      const respond = (body: unknown) =>
        Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve(body),
        })
      if (u.includes('/api/admin/dashboard/layout')) {
        return respond({ order: layoutOrder, hidden })
      }
      if (u.includes('/api/admin/dashboard/live-staff')) {
        liveStaffUrls.push(u)
        return respond(LIVE_STAFF_VIEW)
      }
      if (u.includes('/api/admin/dashboard/widgets')) return respond({ swiftPosHealth: null })
      if (u.includes('/api/admin/swiftpos/sales/summary')) {
        return respond(SUMMARY_NOT_CONFIGURED)
      }
      if (u.includes('/api/admin/overdue')) return respond(OVERDUE)
      if (u.endsWith('/api/admin/dashboard')) return respond(STATS)
      return respond(null)
    })
    return { fn, liveStaffUrls }
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 15, 9, 5, 0))
    setVisibility('visible')
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    setVisibility('visible')
  })

  it('renders LIVE_STAFF through the coordinator and maps a legacy LIVE_FLOOR layout id', async () => {
    const { fn, liveStaffUrls } = liveStaffFetch(['LIVE_FLOOR'])
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(screen.getByText('LIVE STAFF')).toBeTruthy()
    expect(screen.getByText('BARISTA · IN 08:00')).toBeTruthy()
    expect(liveStaffUrls).toEqual(['/api/admin/dashboard/live-staff'])
  })

  it('polls at the coordinator cadence, pauses hidden, and forces refresh=1 on manual REFRESH', async () => {
    const { fn, liveStaffUrls } = liveStaffFetch(['LIVE_STAFF'])
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(liveStaffUrls).toHaveLength(1)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(liveStaffUrls).toHaveLength(2)
    expect(liveStaffUrls[1]).toBe('/api/admin/dashboard/live-staff')

    setVisibility('hidden')
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(180_000)
    })
    expect(liveStaffUrls).toHaveLength(2)

    setVisibility('visible')
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(liveStaffUrls).toHaveLength(3)

    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: /REFRESH/ })[0])
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(liveStaffUrls).toHaveLength(4)
    expect(liveStaffUrls[3]).toBe('/api/admin/dashboard/live-staff?refresh=1')
  })

  it('lists LIVE STAFF (not LIVE FLOOR) in CUSTOMIZE', async () => {
    const { fn } = liveStaffFetch(['ATTENTION'])
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    fireEvent.click(screen.getByRole('button', { name: /CUSTOMIZE/ }))
    expect(screen.getByRole('button', { name: /LIVE STAFF/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /LIVE FLOOR/ })).toBeNull()
  })
})

describe('DashboardClient — SwiftPOS sales-by-location widget source (#315)', () => {
  function setVisibility(value: 'visible' | 'hidden') {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value })
  }

  const SALES_VIEW = {
    venueId: 'v1',
    venueName: 'TEST VENUE',
    date: '2026-12-15',
    timezone: 'UTC',
    tradingDay: {
      date: '2026-12-15',
      start: '06:00',
      label: 'TRADING DAY 2026-12-15 · 06:00–06:00',
    },
    fetchedAt: '2026-12-15T09:05:00.000Z',
    cached: false,
    refreshMinutes: 5,
    rows: [
      {
        key: '1',
        label: 'MAIN BAR',
        gross: 600,
        net: 521.74,
        gst: 78.26,
        receipts: 12,
        qty: 20,
        avg: 50,
      },
      {
        key: '2',
        label: 'UPSTAIRS',
        gross: 400,
        net: 347.83,
        gst: 52.17,
        receipts: 8,
        qty: 10,
        avg: 50,
      },
    ],
    totals: {
      gross: 1000,
      net: 869.57,
      gst: 130.43,
      receipts: 20,
      qty: 30,
      avg: 50,
    },
    locationOptions: [
      { id: '1', name: 'MAIN BAR' },
      { id: '2', name: 'UPSTAIRS' },
    ],
    truncated: false,
    partial: false,
    complete: true,
  }

  function salesFetch(options: {
    order: string[]
    settings?: unknown
    hiddenOverride?: string[]
    summary: () => { status: number; body: unknown }
  }) {
    const hidden =
      options.hiddenOverride ??
      DASHBOARD_WIDGETS.filter((w) => !options.order.includes(w.id)).map((w) => w.id)
    const summaryUrls: string[] = []
    const layoutPuts: unknown[] = []
    const fn = vi.fn((url: string, init?: { method?: string; body?: string }) => {
      const u = String(url)
      const respond = (status: number, body: unknown) =>
        Promise.resolve({
          ok: status >= 200 && status < 300,
          status,
          json: () => Promise.resolve(body),
        })
      if (u.includes('/api/admin/dashboard/layout')) {
        if (init?.method === 'PUT') {
          const parsed = JSON.parse(String(init.body))
          layoutPuts.push(parsed)
          return respond(200, { layout: parsed })
        }
        return respond(200, {
          order: options.order,
          hidden,
          ...(options.settings ? { settings: options.settings } : {}),
        })
      }
      if (u.includes('/api/admin/dashboard/widgets')) {
        return respond(200, {
          swiftPosHealth: null,
          swiftPosLocationOptions: [
            { id: '1', name: 'MAIN BAR' },
            { id: '2', name: 'UPSTAIRS' },
          ],
        })
      }
      if (u.includes('/api/admin/swiftpos/sales/summary')) {
        summaryUrls.push(u)
        const next = options.summary()
        return respond(next.status, next.body)
      }
      if (u.includes('/api/admin/dashboard/live-staff')) return respond(403, {})
      if (u.includes('/api/admin/overdue')) return respond(200, OVERDUE)
      if (u.endsWith('/api/admin/dashboard')) return respond(200, STATS)
      return respond(200, null)
    })
    return { fn, summaryUrls, layoutPuts }
  }

  async function flush() {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
  }

  async function advance(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 15, 9, 5, 0))
    setVisibility('visible')
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    setVisibility('visible')
  })

  it('renders the summary widget, polls on its cadence and forces refresh=1 on manual REFRESH', async () => {
    const { fn, summaryUrls } = salesFetch({
      order: ['SWIFTPOS_SALES'],
      summary: () => ({ status: 200, body: { state: 'OK', ...SALES_VIEW, refreshMinutes: 2 } }),
    })
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await flush()

    expect(screen.getByText('SALES TODAY — BY LOCATION')).toBeTruthy()
    expect(screen.getAllByText('MAIN BAR').length).toBeGreaterThan(0)
    expect(screen.getByText('COMPLETE')).toBeTruthy()
    expect(summaryUrls).toEqual(['/api/admin/swiftpos/sales/summary'])

    // Local sources tick every 60 s, but the summary honours the venue's
    // refreshMinutes (2 min here).
    await advance(60_000)
    expect(summaryUrls).toHaveLength(1)
    await advance(60_000)
    expect(summaryUrls).toHaveLength(2)
    expect(summaryUrls[1]).toBe('/api/admin/swiftpos/sales/summary')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /REFRESH/ }))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(summaryUrls).toHaveLength(3)
    expect(summaryUrls[2]).toBe('/api/admin/swiftpos/sales/summary?refresh=1')
  })

  it('renders the ALL VENUES sales breakdown and honours its refresh cadence (#494)', async () => {
    const { fn, summaryUrls } = salesFetch({
      order: ['SWIFTPOS_SALES'],
      summary: () => ({
        status: 200,
        body: {
          state: 'ALL_VENUES',
          generatedAt: '2026-12-15T09:05:00.000Z',
          refreshMinutes: 3,
          appliedLocations: [],
          venues: [
            {
              state: 'OK',
              sharedFrom: null,
              ...SALES_VIEW,
              refreshMinutes: 3,
            },
          ],
          totals: SALES_VIEW.totals,
          partial: false,
          complete: true,
          truncated: false,
        },
      }),
    })
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await flush()

    expect(screen.getAllByText('SALES TODAY — BY LOCATION').length).toBeGreaterThan(0)
    expect(screen.getByText('COMBINED TOTAL — ALL VENUES')).toBeTruthy()
    expect(screen.getByText('COMPLETE')).toBeTruthy()
    expect(summaryUrls).toEqual(['/api/admin/swiftpos/sales/summary'])

    // ALL VENUES carries its own refreshMinutes (3 min here).
    await advance(120_000)
    expect(summaryUrls).toHaveLength(1)
    await advance(60_000)
    expect(summaryUrls).toHaveLength(2)
  })

  it('hides the widget from the grid and CUSTOMIZE without ops.inventory.view and never fetches it', async () => {
    const { fn, summaryUrls } = salesFetch({
      order: ['ATTENTION', 'SWIFTPOS_SALES'],
      summary: () => ({ status: 200, body: { state: 'OK', ...SALES_VIEW } }),
    })
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" unavailableWidgetIds={['SWIFTPOS_SALES']} />)
    await flush()

    expect(screen.queryByText('SALES TODAY — BY LOCATION')).toBeNull()
    expect(summaryUrls).toHaveLength(0)

    fireEvent.click(screen.getByRole('button', { name: /CUSTOMIZE/ }))
    expect(screen.queryByRole('button', { name: /SALES TODAY — BY LOCATION/ })).toBeNull()
    expect(screen.getByRole('button', { name: '● ATTENTION NEEDED' })).toBeTruthy()
  })

  it('skips polling the summary route while the widget is hidden in CUSTOMIZE', async () => {
    const { fn, summaryUrls } = salesFetch({
      order: ['ATTENTION', 'SWIFTPOS_SALES'],
      hiddenOverride: DASHBOARD_WIDGETS.filter((w) => w.id !== 'ATTENTION').map((w) => w.id),
      summary: () => ({ status: 200, body: { state: 'OK', ...SALES_VIEW } }),
    })
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await flush()
    await flush()
    expect(summaryUrls).toHaveLength(0)
    expect(screen.queryByText('SALES TODAY — BY LOCATION')).toBeNull()

    await advance(300_000)
    expect(summaryUrls).toHaveLength(0)
  })

  it('persists the shared location filter in the layout settings and refreshes with location params', async () => {
    const { fn, layoutPuts, summaryUrls } = salesFetch({
      order: ['SWIFTPOS_SALES'],
      summary: () => ({ status: 200, body: { state: 'OK', ...SALES_VIEW } }),
    })
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await flush()

    // Shared bar renders ALL + venue-configured chips above the grid.
    expect(screen.getByText('SWIFT POS LOCATIONS')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'ALL' })).toBeTruthy()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'UPSTAIRS' }))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(layoutPuts).toHaveLength(1)
    expect(layoutPuts[0]).toMatchObject({
      version: 2,
      desktop: {
        hidden: expect.any(Array),
        items: expect.arrayContaining([
          expect.objectContaining({ id: 'SWIFTPOS_SALES' }),
        ]),
      },
      mobile: {
        hidden: expect.any(Array),
        items: expect.arrayContaining([
          expect.objectContaining({ id: 'SWIFTPOS_SALES', w: 4 }),
        ]),
      },
      settings: { swiftposLocations: { locations: ['2'] } },
    })
    expect(summaryUrls.some((url) => url.includes('location=2'))).toBe(true)
    expect(screen.queryByText(/\$600\.00/)).toBeNull()
    expect(screen.getAllByText(/\$400\.00/).length).toBeGreaterThan(0)
    expect(screen.getAllByText('UPSTAIRS').length).toBeGreaterThan(0)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'ALL' }))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(layoutPuts).toHaveLength(2)
    expect(layoutPuts[1]).toMatchObject({ settings: { swiftposLocations: { locations: [] } } })
  })

  it('keeps the last good summary and shows a warning after a failed refresh', async () => {
    let fail = false
    const { fn, summaryUrls } = salesFetch({
      order: ['SWIFTPOS_SALES'],
      summary: () =>
        fail
          ? { status: 502, body: { state: 'ERROR', error: 'COULD NOT REACH SWIFTDOSNET' } }
          : { status: 200, body: { state: 'OK', ...SALES_VIEW } },
    })
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await flush()
    expect(screen.getAllByText('MAIN BAR').length).toBeGreaterThan(0)

    fail = true
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /REFRESH/ }))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(summaryUrls).toHaveLength(2)
    expect(summaryUrls[1]).toBe('/api/admin/swiftpos/sales/summary?refresh=1')
    expect(screen.getAllByText('MAIN BAR').length).toBeGreaterThan(0)
    expect(screen.getAllByText('REFRESH FAILED — SHOWING 09:05 DATA').length).toBeGreaterThan(0)
    expect(screen.queryByText('LOADING')).toBeNull()
  })
})

describe('DashboardClient — sales vs budget pace widget source (#370)', () => {
  function setVisibility(value: 'visible' | 'hidden') {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value })
  }

  const PACE_VIEW = {
    venueId: 'v1',
    venueName: 'TEST VENUE',
    date: '2026-12-15',
    timezone: 'UTC',
    tradingDay: {
      date: '2026-12-15',
      start: '06:00',
      label: 'TRADING DAY 2026-12-15 · 06:00–06:00',
    },
    fetchedAt: '2026-12-15T09:05:00.000Z',
    cached: false,
    refreshMinutes: 5,
    rows: [],
    totals: {
      gross: 5000,
      net: 4347.83,
      gst: 652.17,
      receipts: 100,
      qty: 120,
      avg: 50,
    },
    locationOptions: [],
    truncated: false,
    partial: false,
    complete: true,
    pace: {
      hourly: [
        { key: '9', label: '09', gross: 200, net: 173.91, gst: 26.09, receipts: 4, qty: 6, avg: 50 },
        { key: '12', label: '12', gross: 400, net: 347.83, gst: 52.17, receipts: 8, qty: 12, avg: 50 },
      ],
      hourTruncated: false,
      hourPartial: false,
      hourOk: true,
      locationPartial: false,
      currentHour: 12,
      nowClock: '12:00',
      elapsedFraction: 0.5,
      tradingDayStart: '06:00',
      budgetAccess: true,
      budget: { date: '2026-12-15', amount: 8000 },
    },
  }

  function paceFetch(options: {
    order: string[]
    hiddenOverride?: string[]
    summary: () => { status: number; body: unknown }
  }) {
    const hidden =
      options.hiddenOverride ??
      DASHBOARD_WIDGETS.filter((w) => !options.order.includes(w.id)).map((w) => w.id)
    const paceUrls: string[] = []
    const fn = vi.fn((url: string) => {
      const u = String(url)
      const respond = (status: number, body: unknown) =>
        Promise.resolve({
          ok: status >= 200 && status < 300,
          status,
          json: () => Promise.resolve(body),
        })
      if (u.includes('/api/admin/dashboard/layout')) {
        return respond(200, { order: options.order, hidden })
      }
      if (u.includes('/api/admin/dashboard/widgets')) {
        return respond(200, {
          swiftPosHealth: null,
          bookings: { count: 0, next: [] },
          orders: { count: 0, total: 0, next: [] },
          events: [],
          hsAlertsOpen: 0,
          clockedIn: 0,
          training: null,
          parkingHealth: null,
          swiftPosSalesHealth: null,
          backupHealth: null,
          weather: null,
          tips: null,
          licenceWarnings: null,
          roomClashes: null,
          dataHealth: null,
        })
      }
      if (u.includes('/api/admin/swiftpos/sales/summary')) {
        if (u.includes('pace=1')) {
          paceUrls.push(u)
          const next = options.summary()
          return respond(next.status, next.body)
        }
        return respond(200, SUMMARY_NOT_CONFIGURED)
      }
      if (u.includes('/api/admin/dashboard/live-staff')) return respond(403, {})
      if (u.includes('/api/admin/overdue')) return respond(200, OVERDUE)
      if (u.endsWith('/api/admin/dashboard')) return respond(200, STATS)
      return respond(200, null)
    })
    return { fn, paceUrls }
  }

  async function flush() {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
  }

  async function advance(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 15, 9, 5, 0))
    setVisibility('visible')
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    setVisibility('visible')
  })

  it('renders the pace widget, polls on its cadence and forces refresh=1 on manual REFRESH', async () => {
    const { fn, paceUrls } = paceFetch({
      order: ['SALES_PACE'],
      summary: () => ({ status: 200, body: { state: 'OK', ...PACE_VIEW, refreshMinutes: 2 } }),
    })
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await flush()

    expect(screen.getByText('SALES VS BUDGET')).toBeTruthy()
    expect(screen.getAllByText('$5000.00').length).toBeGreaterThan(0)
    expect(screen.getAllByText('$8000.00').length).toBeGreaterThan(0)
    expect(screen.getByText('AHEAD')).toBeTruthy()
    expect(screen.getByText('COMPLETE')).toBeTruthy()
    expect(paceUrls).toEqual(['/api/admin/swiftpos/sales/summary?pace=1'])

    // The pace source honours the venue refreshMinutes (2 min here).
    await advance(60_000)
    expect(paceUrls).toHaveLength(1)
    await advance(60_000)
    expect(paceUrls).toHaveLength(2)
    expect(paceUrls[1]).toBe('/api/admin/swiftpos/sales/summary?pace=1')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /REFRESH/ }))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(paceUrls).toHaveLength(3)
    expect(paceUrls[2]).toBe('/api/admin/swiftpos/sales/summary?pace=1&refresh=1')
  })

  it('hides the pace widget from the grid and CUSTOMIZE without ops.inventory.view and never fetches it', async () => {
    const { fn, paceUrls } = paceFetch({
      order: ['ATTENTION', 'SALES_PACE'],
      summary: () => ({ status: 200, body: { state: 'OK', ...PACE_VIEW } }),
    })
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" unavailableWidgetIds={['SALES_PACE']} />)
    await flush()

    expect(screen.queryByText('SALES VS BUDGET')).toBeNull()
    expect(paceUrls).toHaveLength(0)

    fireEvent.click(screen.getByRole('button', { name: /CUSTOMIZE/ }))
    expect(screen.queryByRole('button', { name: /SALES VS BUDGET/ })).toBeNull()
    expect(screen.getByRole('button', { name: '● ATTENTION NEEDED' })).toBeTruthy()
  })

  it('lists SALES VS BUDGET in CUSTOMIZE when available', async () => {
    const { fn } = paceFetch({
      order: ['ATTENTION'],
      summary: () => ({ status: 200, body: { state: 'OK', ...PACE_VIEW } }),
    })
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await flush()

    fireEvent.click(screen.getByRole('button', { name: /CUSTOMIZE/ }))
    expect(screen.getByRole('button', { name: /SALES VS BUDGET/ })).toBeTruthy()
  })

  it('skips polling the pace route while the widget is hidden in CUSTOMIZE', async () => {
    const { fn, paceUrls } = paceFetch({
      order: ['ATTENTION', 'SALES_PACE'],
      hiddenOverride: DASHBOARD_WIDGETS.filter((w) => w.id !== 'ATTENTION').map((w) => w.id),
      summary: () => ({ status: 200, body: { state: 'OK', ...PACE_VIEW } }),
    })
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await flush()
    await flush()
    expect(paceUrls).toHaveLength(0)
    expect(screen.queryByText('SALES VS BUDGET')).toBeNull()

    await advance(300_000)
    expect(paceUrls).toHaveLength(0)
  })

  it('refreshes a previously hidden pace source when RESET restores the default layout', async () => {
    const hidden = DASHBOARD_WIDGETS.filter((w) => w.id !== 'ATTENTION').map((w) => w.id)
    const { fn, paceUrls } = paceFetch({
      order: ['ATTENTION'],
      hiddenOverride: hidden,
      summary: () => ({ status: 200, body: { state: 'OK', ...PACE_VIEW } }),
    })
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await flush()
    expect(paceUrls).toHaveLength(0)
    expect(screen.queryByText('SALES VS BUDGET')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /CUSTOMIZE/ }))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /RESET/ }))
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(paceUrls).toHaveLength(1)
    expect(paceUrls[0]).toBe('/api/admin/swiftpos/sales/summary?pace=1&refresh=1')
    expect(screen.getByText('SALES VS BUDGET')).toBeTruthy()
    expect(screen.getAllByText('$5000.00').length).toBeGreaterThan(0)
  })

  it('keeps the last good pace data and shows a warning after a failed refresh', async () => {
    let fail = false
    const { fn, paceUrls } = paceFetch({
      order: ['SALES_PACE'],
      summary: () =>
        fail
          ? { status: 502, body: { state: 'ERROR', error: 'COULD NOT REACH SWIFTDOSNET' } }
          : { status: 200, body: { state: 'OK', ...PACE_VIEW } },
    })
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await flush()
    expect(screen.getAllByText('$5000.00').length).toBeGreaterThan(0)

    fail = true
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /REFRESH/ }))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(paceUrls).toHaveLength(2)
    expect(paceUrls[1]).toBe('/api/admin/swiftpos/sales/summary?pace=1&refresh=1')
    expect(screen.getAllByText('$5000.00').length).toBeGreaterThan(0)
    expect(screen.getAllByText('REFRESH FAILED — SHOWING 09:05 DATA').length).toBeGreaterThan(0)
    expect(screen.queryByText('LOADING')).toBeNull()
  })
})

describe('DashboardClient — covers vs bookings widget source (#371)', () => {
  function setVisibility(value: 'visible' | 'hidden') {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value })
  }

  const COVERS_VIEW = {
    venueId: 'v1',
    venueName: 'TEST VENUE',
    date: '2026-12-15',
    timezone: 'UTC',
    tradingDay: {
      date: '2026-12-15',
      start: '06:00',
      label: 'TRADING DAY 2026-12-15 · 06:00–06:00',
    },
    fetchedAt: '2026-12-15T09:05:00.000Z',
    cached: false,
    refreshMinutes: 5,
    bookedPax: 30,
    posCovers: 42,
    adultCovers: 40,
    childCovers: 2,
    receipts: 18,
    gross: 510.5,
    coversPerReceipt: 2.33,
    spendPerCover: 12.15,
    walkIns: 12,
    counterOnly: false,
    partial: false,
    truncated: false,
    complete: true,
  }

  function coversFetch(options: {
    order: string[]
    hiddenOverride?: string[]
    swiftPosConfigured?: boolean
    covers: () => { status: number; body: unknown }
  }) {
    const hidden =
      options.hiddenOverride ??
      DASHBOARD_WIDGETS.filter((w) => !options.order.includes(w.id)).map((w) => w.id)
    const coversUrls: string[] = []
    const fn = vi.fn((url: string) => {
      const u = String(url)
      const respond = (status: number, body: unknown) =>
        Promise.resolve({
          ok: status >= 200 && status < 300,
          status,
          json: () => Promise.resolve(body),
        })
      if (u.includes('/api/admin/dashboard/layout')) {
        return respond(200, { order: options.order, hidden })
      }
      if (u.includes('/api/admin/dashboard/covers')) {
        coversUrls.push(u)
        const next = options.covers()
        return respond(next.status, next.body)
      }
      if (u.includes('/api/admin/dashboard/widgets')) {
        return respond(200, {
          swiftPosHealth:
            options.swiftPosConfigured === false
              ? null
              : { ok: true, stale: false, message: 'CONNECTED' },
          bookings: { count: 0, next: [] },
          orders: { count: 0, total: 0, next: [] },
          events: [],
          hsAlertsOpen: 0,
          clockedIn: 0,
          training: null,
          parkingHealth: null,
          swiftPosSalesHealth: null,
          backupHealth: null,
          weather: null,
          tips: null,
          licenceWarnings: null,
          roomClashes: null,
          dataHealth: null,
        })
      }
      if (u.includes('/api/admin/swiftpos/sales/summary')) return respond(200, SUMMARY_NOT_CONFIGURED)
      if (u.includes('/api/admin/dashboard/live-staff')) return respond(403, {})
      if (u.includes('/api/admin/overdue')) return respond(200, OVERDUE)
      if (u.endsWith('/api/admin/dashboard')) return respond(200, STATS)
      return respond(200, null)
    })
    return { fn, coversUrls }
  }

  async function flush() {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
  }

  async function advance(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 15, 9, 5, 0))
    setVisibility('visible')
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    setVisibility('visible')
  })

  it('renders the covers widget, polls on its cadence and forces refresh=1 on manual REFRESH', async () => {
    const { fn, coversUrls } = coversFetch({
      order: ['COVERS'],
      covers: () => ({ status: 200, body: { state: 'OK', ...COVERS_VIEW, refreshMinutes: 2 } }),
    })
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await flush()

    expect(screen.getByText('COVERS VS BOOKINGS')).toBeTruthy()
    expect(screen.getByText('30')).toBeTruthy()
    expect(screen.getByText('42')).toBeTruthy()
    expect(screen.getByText('+12')).toBeTruthy()
    expect(screen.getByText('$12.15')).toBeTruthy()
    expect(screen.getByText('COMPLETE')).toBeTruthy()
    expect(coversUrls).toEqual(['/api/admin/dashboard/covers'])

    // The covers source honours the venue refreshMinutes (2 min here).
    await advance(60_000)
    expect(coversUrls).toHaveLength(1)
    await advance(60_000)
    expect(coversUrls).toHaveLength(2)
    expect(coversUrls[1]).toBe('/api/admin/dashboard/covers')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /REFRESH/ }))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(coversUrls).toHaveLength(3)
    expect(coversUrls[2]).toBe('/api/admin/dashboard/covers?refresh=1')
  })

  it('hides the covers widget from the grid and CUSTOMIZE without ops.inventory.view and never fetches it', async () => {
    const { fn, coversUrls } = coversFetch({
      order: ['ATTENTION', 'COVERS'],
      covers: () => ({ status: 200, body: { state: 'OK', ...COVERS_VIEW } }),
    })
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" unavailableWidgetIds={['COVERS']} />)
    await flush()

    expect(screen.queryByText('COVERS VS BOOKINGS')).toBeNull()
    expect(coversUrls).toHaveLength(0)

    fireEvent.click(screen.getByRole('button', { name: /CUSTOMIZE/ }))
    expect(screen.queryByRole('button', { name: /COVERS VS BOOKINGS/ })).toBeNull()
    expect(screen.getByRole('button', { name: '● ATTENTION NEEDED' })).toBeTruthy()
  })

  it('lists COVERS VS BOOKINGS in CUSTOMIZE when available', async () => {
    const { fn } = coversFetch({
      order: ['ATTENTION'],
      covers: () => ({ status: 200, body: { state: 'OK', ...COVERS_VIEW } }),
    })
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await flush()

    fireEvent.click(screen.getByRole('button', { name: /CUSTOMIZE/ }))
    expect(screen.getByRole('button', { name: /COVERS VS BOOKINGS/ })).toBeTruthy()
  })

  it('skips polling the covers route while the widget is hidden in CUSTOMIZE', async () => {
    const { fn, coversUrls } = coversFetch({
      order: ['ATTENTION', 'COVERS'],
      hiddenOverride: DASHBOARD_WIDGETS.filter((w) => w.id !== 'ATTENTION').map((w) => w.id),
      covers: () => ({ status: 200, body: { state: 'OK', ...COVERS_VIEW } }),
    })
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await flush()
    await flush()
    expect(coversUrls).toHaveLength(0)
    expect(screen.queryByText('COVERS VS BOOKINGS')).toBeNull()

    await advance(300_000)
    expect(coversUrls).toHaveLength(0)
  })

  it('refreshes a previously hidden covers source when RESET restores the default layout', async () => {
    const hidden = DASHBOARD_WIDGETS.filter((w) => w.id !== 'ATTENTION').map((w) => w.id)
    const { fn, coversUrls } = coversFetch({
      order: ['ATTENTION'],
      hiddenOverride: hidden,
      covers: () => ({ status: 200, body: { state: 'OK', ...COVERS_VIEW } }),
    })
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await flush()
    expect(coversUrls).toHaveLength(0)
    expect(screen.queryByText('COVERS VS BOOKINGS')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /CUSTOMIZE/ }))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /RESET/ }))
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(coversUrls).toHaveLength(1)
    expect(coversUrls[0]).toBe('/api/admin/dashboard/covers?refresh=1')
    expect(screen.getByText('COVERS VS BOOKINGS')).toBeTruthy()
    expect(screen.getByText('+12')).toBeTruthy()
  })

  it('keeps the last good covers data and shows a warning after a failed refresh', async () => {
    let fail = false
    const { fn, coversUrls } = coversFetch({
      order: ['COVERS'],
      covers: () =>
        fail
          ? { status: 502, body: { state: 'ERROR', error: 'COULD NOT REACH SWIFTDOSNET' } }
          : { status: 200, body: { state: 'OK', ...COVERS_VIEW } },
    })
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await flush()
    expect(screen.getByText('+12')).toBeTruthy()

    fail = true
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /REFRESH/ }))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(coversUrls).toHaveLength(2)
    expect(coversUrls[1]).toBe('/api/admin/dashboard/covers?refresh=1')
    expect(screen.getByText('+12')).toBeTruthy()
    expect(screen.getAllByText('REFRESH FAILED — SHOWING 09:05 DATA').length).toBeGreaterThan(0)
    expect(screen.queryByText('LOADING')).toBeNull()
  })

  it('shows the vendor error state when the first covers load fails', async () => {
    const { fn } = coversFetch({
      order: ['COVERS'],
      covers: () => ({ status: 502, body: { state: 'ERROR', error: 'COULD NOT REACH SWIFTDOSNET' } }),
    })
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await flush()

    expect(
      screen.getByText('COULD NOT LOAD COVERS VS BOOKINGS — COULD NOT REACH SWIFTDOSNET')
    ).toBeTruthy()
  })

  it('renders the legacy SELECT A VENUE message for older servers under ALL VENUES', async () => {
    const { fn } = coversFetch({
      order: ['COVERS'],
      covers: () => ({
        status: 200,
        body: {
          state: 'SELECT_VENUE',
          needsVenue: true,
          code: 'VENUE_REQUIRED',
          error: 'SELECT A VENUE IN THE LEFT PANEL',
        },
      }),
    })
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await flush()

    expect(screen.getByText('SELECT A VENUE IN THE LEFT PANEL')).toBeTruthy()
  })

  it('renders the ALL VENUES covers breakdown through the coordinator (#494)', async () => {
    const { fn } = coversFetch({
      order: ['COVERS'],
      covers: () => ({
        status: 200,
        body: {
          state: 'ALL_VENUES',
          generatedAt: '2026-12-15T09:10:00.000Z',
          refreshMinutes: 5,
          appliedLocations: [],
          venues: [
            {
              state: 'OK',
              ...COVERS_VIEW,
              sharedFrom: null,
            },
            {
              state: 'OK',
              ...COVERS_VIEW,
              venueId: 'v2',
              venueName: 'SECOND VENUE',
              fetchedAt: '2026-12-15T09:04:00.000Z',
              sharedFrom: 'TEST VENUE',
            },
            {
              state: 'NO_ACCESS',
              venueId: 'v3',
              venueName: 'THIRD VENUE',
              sharedFrom: null,
              error: 'NO ACCESS',
            },
          ],
          totals: {
            bookedPax: 30,
            posCovers: 42,
            adultCovers: 40,
            childCovers: 2,
            receipts: 18,
            gross: 510.5,
            coversPerReceipt: 2.33,
            spendPerCover: 12.15,
            walkIns: 12,
            counterOnly: false,
          },
          partial: true,
          complete: false,
          truncated: false,
        },
      }),
    })
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await flush()

    expect(screen.getByText('COVERS VS BOOKINGS')).toBeTruthy()
    expect(screen.getAllByText('TEST VENUE').length).toBeGreaterThan(0)
    expect(screen.getAllByText('SECOND VENUE').length).toBeGreaterThan(0)
    expect(screen.getByText('SHARED FROM TEST VENUE')).toBeTruthy()
    expect(screen.getByText('NO ACCESS — THIRD VENUE')).toBeTruthy()
    expect(screen.getByText('PARTIAL TOTAL — 1 VENUE UNAVAILABLE')).toBeTruthy()
  })

  it('hides the covers widget when SwiftPOS is not connected and never fetches the route', async () => {
    const { fn, coversUrls } = coversFetch({
      order: ['ATTENTION', 'COVERS'],
      swiftPosConfigured: false,
      covers: () => ({ status: 200, body: { state: 'OK', ...COVERS_VIEW } }),
    })
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await flush()
    await flush()

    expect(screen.getByText('ALL CLEAR — EVERYTHING ON TRACK')).toBeTruthy()
    expect(screen.queryByText('COVERS VS BOOKINGS')).toBeNull()
    expect(coversUrls).toHaveLength(0)

    await advance(300_000)
    expect(coversUrls).toHaveLength(0)
  })

  it('stops polling the covers route after hiding the widget via CUSTOMIZE', async () => {
    const { fn, coversUrls } = coversFetch({
      order: ['COVERS'],
      covers: () => ({ status: 200, body: { state: 'OK', ...COVERS_VIEW } }),
    })
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await flush()
    expect(coversUrls).toHaveLength(1)
    expect(screen.getByText('BOOKED PAX')).toBeTruthy()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /CUSTOMIZE/ }))
      await vi.advanceTimersByTimeAsync(0)
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '● COVERS VS BOOKINGS' }))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(screen.queryByText('BOOKED PAX')).toBeNull()

    await advance(300_000)
    expect(coversUrls).toHaveLength(1)
  })
})

describe('DashboardClient - shared SwiftPOS location filter (#443)', () => {
  const LOC_OPTIONS = [
    { id: '1', name: 'MAIN BAR' },
    { id: '2', name: 'UPSTAIRS' },
  ]
  const LOC_ORDER = ['SWIFTPOS_SALES', 'SALES_PACE', 'COVERS', 'LIVE_STAFF', 'LIVE_DOCKETS']
  const LOC_SALES_VIEW = {
    venueId: 'v1',
    venueName: 'TEST VENUE',
    date: '2026-12-15',
    timezone: 'UTC',
    tradingDay: { date: '2026-12-15', start: '06:00', label: 'TRADING DAY 2026-12-15' },
    fetchedAt: '2026-12-15T09:05:00.000Z',
    cached: false,
    refreshMinutes: 5,
    rows: [],
    totals: { gross: 0, net: 0, gst: 0, receipts: 0, qty: 0, avg: null },
    locationOptions: LOC_OPTIONS,
    truncated: false,
    partial: false,
    complete: true,
  }
  const LOC_COVERS_VIEW = {
    state: 'OK',
    venueId: 'v1',
    venueName: 'TEST VENUE',
    date: '2026-12-15',
    timezone: 'UTC',
    fetchedAt: '2026-12-15T09:05:00.000Z',
    bookedPax: 0,
    posCovers: 0,
    receipts: 0,
    gross: 0,
  }
  const LOC_LIVE_STAFF_VIEW = {
    venueId: 'v1',
    venueName: 'TEST VENUE',
    date: '2026-12-15',
    timezone: 'UTC',
    generatedAt: '2026-12-15T09:05:00.000Z',
    posStatus: 'OK',
    access: { clocks: true, roster: true, wages: true, pos: true, staff: true },
    clockedIn: [],
    roster: [],
    totals: {},
    sales: null,
  }

  function sharedFilterFetch(initialLocations: string[] = []) {
    const hidden = DASHBOARD_WIDGETS.filter((w) => !LOC_ORDER.includes(w.id)).map((w) => w.id)
    const urls: string[] = []
    const layoutPuts: unknown[] = []
    const fn = vi.fn((url: string, init?: { method?: string; body?: string }) => {
      const u = String(url)
      const json = (d: unknown) =>
        Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(d) })
      if (u.includes('/api/admin/dashboard/layout')) {
        if (init?.method === 'PUT') {
          const parsed = JSON.parse(String(init.body))
          layoutPuts.push(parsed)
          return json({ layout: parsed })
        }
        return json({
          order: LOC_ORDER,
          hidden,
          settings: { swiftposLocations: { locations: initialLocations } },
        })
      }
      urls.push(u)
      if (u.includes('/api/admin/dashboard/widgets')) {
        return json({
          swiftPosHealth: { ok: true, stale: false, message: 'CONNECTED' },
          swiftPosLocationOptions: LOC_OPTIONS,
        })
      }
      if (u.includes('/api/admin/swiftpos/sales/summary')) {
        return json({ state: 'OK', ...LOC_SALES_VIEW })
      }
      if (u.includes('/api/admin/dashboard/covers')) return json(LOC_COVERS_VIEW)
      if (u.includes('/api/admin/dashboard/live-staff')) return json(LOC_LIVE_STAFF_VIEW)
      if (u.includes('/api/admin/swiftpos/dockets')) {
        return json({
          venueName: 'TEST VENUE',
          minutes: 60,
          generatedAt: '2026-12-15T09:05:00.000Z',
          dockets: [],
        })
      }
      if (u.includes('/api/admin/overdue')) return json(OVERDUE)
      if (u.endsWith('/api/admin/dashboard')) return json(STATS)
      return json(null)
    })
    return { fn, urls, layoutPuts }
  }

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('renders the shared bar once and appends location params to every SwiftPOS source on change', async () => {
    const { fn, urls, layoutPuts } = sharedFilterFetch()
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await screen.findByText('SWIFT POS LOCATIONS')
    // Wait for the one-shot layout + hidden gates to settle before changing the
    // filter so every source restarts cleanly.
    await waitFor(() => {
      expect(urls.some((u) => u.includes('/api/admin/dashboard/covers'))).toBe(true)
    })

    const bar = screen.getByText('SWIFT POS LOCATIONS').closest('div') as HTMLElement
    expect(bar).toBeTruthy()
    expect(screen.getAllByText('SWIFT POS LOCATIONS')).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: 'UPSTAIRS' }))

    await waitFor(() => {
      expect(layoutPuts).toHaveLength(1)
    })
    expect(layoutPuts[0]).toMatchObject({
      settings: { swiftposLocations: { locations: ['2'] } },
    })
    const parsedUrls = () => urls.map((u) => new URL(u, 'http://localhost'))
    await waitFor(() => {
      const parsed = parsedUrls()
      const hasLocation = (path: string, extra?: (u: URL) => boolean) =>
        parsed.some(
          (u) =>
            u.pathname === path &&
            u.searchParams.getAll('location').includes('2') &&
            (extra ? extra(u) : true),
        )
      expect(hasLocation('/api/admin/swiftpos/sales/summary', (u) => u.searchParams.get('pace') !== '1')).toBe(true)
      expect(
        hasLocation('/api/admin/swiftpos/sales/summary', (u) => u.searchParams.get('pace') === '1'),
      ).toBe(true)
      expect(hasLocation('/api/admin/dashboard/covers')).toBe(true)
      expect(hasLocation('/api/admin/dashboard/live-staff')).toBe(true)
      expect(hasLocation('/api/admin/swiftpos/dockets')).toBe(true)
    })
  })

  it('loads a saved selection, marks the chip pressed and refetches sources with location params', async () => {
    const { fn, urls } = sharedFilterFetch(['2'])
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await screen.findByText('SWIFT POS LOCATIONS')
    const chip = screen.getByRole('button', { name: 'UPSTAIRS' })
    expect(chip.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: 'ALL' }).getAttribute('aria-pressed')).toBe('false')

    await waitFor(() => {
      const parsed = urls.map((u) => new URL(u, 'http://localhost'))
      expect(
        parsed.some(
          (u) =>
            u.pathname === '/api/admin/dashboard/live-staff' &&
            u.searchParams.getAll('location').includes('2'),
        ),
      ).toBe(true)
      expect(
        parsed.some(
          (u) =>
            u.pathname === '/api/admin/dashboard/covers' &&
            u.searchParams.getAll('location').includes('2'),
        ),
      ).toBe(true)
    })
  })
})

describe('DashboardClient — block grid edit mode (#707)', () => {
  const ALL_IDS = DASHBOARD_WIDGETS.map((w) => w.id)

  function hiddenExcept(visible: string[]): string[] {
    return ALL_IDS.filter((id) => !visible.includes(id))
  }

  function legacyLayout(visible: string[], extraHidden: string[] = []) {
    return {
      order: [...visible, ...ALL_IDS.filter((id) => !visible.includes(id))],
      hidden: [...hiddenExcept(visible), ...extraHidden],
    }
  }

  function v2Layout(visibleDesktop: string[], visibleMobile: string[] = visibleDesktop) {
    return {
      version: 2,
      desktop: {
        items: parseDashboardLayout(null).desktop.items,
        hidden: hiddenExcept(visibleDesktop),
      },
      mobile: {
        items: parseDashboardLayout(null).mobile.items,
        hidden: hiddenExcept(visibleMobile),
      },
      settings: { swiftposLocations: { locations: [] } },
    }
  }

  function pointerEvent(type: string, props: Record<string, unknown>) {
    const e = new Event(type, { bubbles: true, cancelable: true })
    Object.assign(e, props)
    return e
  }

  function gridRect(width: number): DOMRect {
    return {
      left: 0,
      top: 0,
      right: width,
      bottom: 400,
      width,
      height: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect
  }

  function mockGridRects(widths: { desktop?: number; mobile?: number } = { desktop: 1220, mobile: 412 }) {
    return vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const bp = (this as HTMLElement).dataset?.dashboardGrid as 'desktop' | 'mobile' | undefined
      if (bp === 'desktop') return gridRect(widths.desktop ?? 0)
      if (bp === 'mobile') return gridRect(widths.mobile ?? 0)
      return gridRect(0)
    })
  }

  function installMatchMedia(initial: boolean) {
    let matches = initial
    const listeners = new Set<() => void>()
    const mql = {
      get matches() {
        return matches
      },
      media: '(min-width: 1024px)',
      onchange: null,
      addEventListener: (_type: string, cb: () => void) => {
        listeners.add(cb)
      },
      removeEventListener: (_type: string, cb: () => void) => {
        listeners.delete(cb)
      },
      addListener: (cb: () => void) => {
        listeners.add(cb)
      },
      removeListener: (cb: () => void) => {
        listeners.delete(cb)
      },
      dispatchEvent: () => true,
    }
    const original = (window as unknown as { matchMedia?: unknown }).matchMedia
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn(() => mql),
    })
    return {
      set(next: boolean) {
        matches = next
        for (const cb of [...listeners]) cb()
      },
      restore() {
        if (original === undefined) {
          delete (window as unknown as { matchMedia?: unknown }).matchMedia
        } else {
          Object.defineProperty(window, 'matchMedia', {
            configurable: true,
            writable: true,
            value: original,
          })
        }
      },
    }
  }

  function gridFetch(layout: unknown, extra: Record<string, unknown> = {}) {
    const layoutPuts: Array<Record<string, unknown>> = []
    const salesUrls: string[] = []
    let layoutGets = 0
    const fn = vi.fn((url: string, init?: { method?: string; body?: string }) => {
      const u = String(url)
      const json = (d: unknown) =>
        Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(d) })
      if (u.includes('/api/admin/dashboard/layout')) {
        if (init?.method === 'PUT') {
          const parsed = JSON.parse(String(init.body)) as Record<string, unknown>
          layoutPuts.push(parsed)
          return json({ layout: parsed })
        }
        layoutGets += 1
        return json(layout)
      }
      if (u.includes('/api/admin/dashboard/widgets')) {
        return json({
          swiftPosHealth: { ok: true, stale: false, message: 'CONNECTED' },
          bookings: { count: 0, next: [] },
          orders: { count: 0, total: 0, next: [] },
          events: [],
          hsAlertsOpen: 0,
          clockedIn: 0,
          training: null,
          parkingHealth: null,
          swiftPosSalesHealth: null,
          backupHealth: null,
          weather: null,
          tips: null,
          licenceWarnings: null,
          roomClashes: null,
          dataHealth: null,
          swiftPosLocationOptions: [],
          ...extra,
        })
      }
      if (u.includes('/api/admin/swiftpos/sales/summary')) {
        salesUrls.push(u)
        return json(SUMMARY_NOT_CONFIGURED)
      }
      if (u.includes('/api/admin/dashboard/live-staff')) return json(null)
      if (u.includes('/api/admin/overdue')) return json(OVERDUE)
      if (u.endsWith('/api/admin/dashboard')) return json(STATS)
      return json(null)
    })
    return {
      fn,
      layoutPuts,
      salesUrls,
      layoutGets: () => layoutGets,
    }
  }

  function itemsOf(put: Record<string, unknown>, view: 'desktop' | 'mobile') {
    const v = put[view] as { items: Array<{ id: string; x: number; y: number; w: number; h: number }> }
    return v.items
  }

  function itemOf(put: Record<string, unknown>, view: 'desktop' | 'mobile', id: string) {
    return itemsOf(put, view).find((item) => item.id === id)
  }

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('locks the dashboard outside CUSTOMIZE and exposes handles + inert bodies only in edit mode', async () => {
    const { fn } = gridFetch(legacyLayout(['ATTENTION', 'PROGRESS']))
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await waitFor(() =>
      expect(document.querySelector('[data-dashboard-widget="ATTENTION"]')).toBeTruthy(),
    )
    expect(document.querySelector('[data-dashboard-grid="desktop"]')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Move / })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Resize / })).toBeNull()
    expect(document.querySelector('[data-dashboard-block-overlay]')).toBeNull()
    const bodyBefore = document.querySelector(
      '[data-dashboard-widget-body="ATTENTION"]',
    ) as HTMLElement
    expect(bodyBefore.className).not.toContain('pointer-events-none')

    fireEvent.click(screen.getByRole('button', { name: /CUSTOMIZE/ }))
    expect(screen.getByRole('button', { name: 'Move ATTENTION NEEDED' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Resize ATTENTION NEEDED' })).toBeTruthy()
    expect(document.querySelector('[data-dashboard-block-overlay]')).toBeTruthy()
    const bodyEdit = document.querySelector(
      '[data-dashboard-widget-body="ATTENTION"]',
    ) as HTMLElement
    expect(bodyEdit.className).toContain('pointer-events-none')

    fireEvent.click(screen.getByRole('button', { name: /DONE/ }))
    expect(screen.queryByRole('button', { name: /^Move / })).toBeNull()
    expect(document.querySelector('[data-dashboard-block-overlay]')).toBeNull()
  })

  it('drags a block with pointer events and persists the pushed desktop layout', async () => {
    mockGridRects()
    const { fn, layoutPuts } = gridFetch(legacyLayout(['ATTENTION', 'PROGRESS']))
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await waitFor(() =>
      expect(document.querySelector('[data-dashboard-widget="ATTENTION"]')).toBeTruthy(),
    )
    // Initial visible layout: ATTENTION (0,0,6,3), PROGRESS (6,0,6,1).
    expect(
      document.querySelector('[data-dashboard-widget="ATTENTION"]')?.getAttribute('data-grid-rect'),
    ).toBe('0,0,6,3')

    fireEvent.click(screen.getByRole('button', { name: /CUSTOMIZE/ }))
    const grip = screen.getByRole('button', { name: 'Move ATTENTION NEEDED' })
    fireEvent(
      grip,
      pointerEvent('pointerdown', {
        pointerType: 'mouse',
        button: 0,
        pointerId: 1,
        clientX: 10,
        clientY: 10,
      }),
    )
    // 6 columns across: desktop column pitch is (1220 + 16) / 12 = 103px.
    fireEvent(grip, pointerEvent('pointermove', { pointerId: 1, clientX: 10 + 103 * 6, clientY: 10 }))
    const placeholder = document.querySelector('[data-dashboard-placeholder]') as HTMLElement
    expect(placeholder).toBeTruthy()
    // Live preview: ATTENTION moves to x=6 and PROGRESS is pushed below it.
    expect(placeholder.getAttribute('data-grid-rect')).toBe('6,0,6,3')
    expect(
      document.querySelector('[data-dashboard-widget="PROGRESS"]')?.getAttribute('data-grid-rect'),
    ).toBe('6,3,6,1')

    fireEvent(grip, pointerEvent('pointerup', { pointerId: 1 }))
    await waitFor(() => expect(layoutPuts).toHaveLength(1))
    const put = layoutPuts[0]
    expect(put.version).toBe(2)
    expect(itemOf(put, 'desktop', 'ATTENTION')).toMatchObject({ x: 6, y: 0, w: 6, h: 3 })
    expect(itemOf(put, 'desktop', 'PROGRESS')).toMatchObject({ x: 6, y: 3, w: 6, h: 1 })
    // The mobile view is untouched by a desktop drag.
    expect(itemOf(put, 'mobile', 'ATTENTION')).toMatchObject({ x: 0, y: 0, w: 4, h: 3 })
    expect(document.querySelector('[data-dashboard-placeholder]')).toBeNull()
  })

  it('resizes a block with touch pointer events and cancels cleanly on pointercancel', async () => {
    mockGridRects()
    const { fn, layoutPuts } = gridFetch(legacyLayout(['ATTENTION', 'PROGRESS']))
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await waitFor(() =>
      expect(document.querySelector('[data-dashboard-widget="ATTENTION"]')).toBeTruthy(),
    )
    fireEvent.click(screen.getByRole('button', { name: /CUSTOMIZE/ }))

    // A cancelled drag must not save anything or leave a preview behind.
    const grip = screen.getByRole('button', { name: 'Move ATTENTION NEEDED' })
    fireEvent(
      grip,
      pointerEvent('pointerdown', { pointerType: 'touch', pointerId: 7, button: 0, clientX: 10, clientY: 10 }),
    )
    fireEvent(grip, pointerEvent('pointermove', { pointerId: 7, clientX: 10 + 103 * 6, clientY: 10 }))
    expect(document.querySelector('[data-dashboard-placeholder]')).toBeTruthy()
    fireEvent(grip, pointerEvent('pointercancel', { pointerId: 7 }))
    expect(document.querySelector('[data-dashboard-placeholder]')).toBeNull()
    expect(layoutPuts).toHaveLength(0)

    // Losing pointer capture without a pointerup also cancels the interaction.
    const grip2 = screen.getByRole('button', { name: 'Move ATTENTION NEEDED' })
    fireEvent(
      grip2,
      pointerEvent('pointerdown', { pointerType: 'touch', pointerId: 8, button: 0, clientX: 10, clientY: 10 }),
    )
    fireEvent(grip2, pointerEvent('pointermove', { pointerId: 8, clientX: 10 + 103 * 6, clientY: 10 }))
    expect(document.querySelector('[data-dashboard-placeholder]')).toBeTruthy()
    fireEvent(grip2, pointerEvent('lostpointercapture', { pointerId: 8 }))
    expect(document.querySelector('[data-dashboard-placeholder]')).toBeNull()
    expect(layoutPuts).toHaveLength(0)

    const resize = screen.getByRole('button', { name: 'Resize ATTENTION NEEDED' })
    fireEvent(
      resize,
      pointerEvent('pointerdown', {
        pointerType: 'touch',
        pointerId: 2,
        button: 0,
        clientX: 100,
        clientY: 100,
      }),
    )
    // Desktop row pitch is 96 + 16 = 112px; +1 column, +1 row.
    fireEvent(
      resize,
      pointerEvent('pointermove', {
        pointerId: 2,
        clientX: 100 + 103,
        clientY: 100 + 112,
      }),
    )
    fireEvent(resize, pointerEvent('pointerup', { pointerId: 2 }))
    await waitFor(() => expect(layoutPuts).toHaveLength(1))
    const put = layoutPuts[0]
    expect(itemOf(put, 'desktop', 'ATTENTION')).toMatchObject({ x: 0, y: 0, w: 7, h: 4 })
    // The enlarged block pushes PROGRESS below it.
    expect(itemOf(put, 'desktop', 'PROGRESS')).toMatchObject({ y: 4 })
  })

  it('moves and resizes a focused handle with the keyboard', async () => {
    mockGridRects()
    const { fn, layoutPuts } = gridFetch(legacyLayout(['ATTENTION', 'PROGRESS']))
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await waitFor(() =>
      expect(document.querySelector('[data-dashboard-widget="ATTENTION"]')).toBeTruthy(),
    )
    fireEvent.click(screen.getByRole('button', { name: /CUSTOMIZE/ }))

    const grip = screen.getByRole('button', { name: 'Move ATTENTION NEEDED' })
    fireEvent.keyDown(grip, { key: 'ArrowRight' })
    await waitFor(() => expect(layoutPuts).toHaveLength(1))
    expect(itemOf(layoutPuts[0], 'desktop', 'ATTENTION')).toMatchObject({ x: 1, y: 0 })

    const resize = screen.getByRole('button', { name: 'Resize ATTENTION NEEDED' })
    fireEvent.keyDown(resize, { key: 'ArrowRight', shiftKey: true })
    await waitFor(() => expect(layoutPuts).toHaveLength(2))
    expect(itemOf(layoutPuts[1], 'desktop', 'ATTENTION')).toMatchObject({ x: 1, w: 7 })
  })

  it('gives hidden and unavailable widgets no grid space', async () => {
    const { fn } = gridFetch(v2Layout(['ATTENTION', 'PROGRESS']))
    globalThis.fetch = fn as unknown as typeof fetch

    const { rerender } = render(<DashboardClient role="ADMIN" />)
    await waitFor(() =>
      expect(document.querySelector('[data-dashboard-widget="ATTENTION"]')).toBeTruthy(),
    )
    // Default stored ATTENTION sits below SUMMARY; with SUMMARY hidden it is
    // compacted to the top row instead of leaving a gap.
    expect(
      document.querySelector('[data-dashboard-widget="ATTENTION"]')?.getAttribute('data-grid-rect'),
    ).toBe('0,0,6,3')
    expect(
      document.querySelector('[data-dashboard-widget="PROGRESS"]')?.getAttribute('data-grid-rect'),
    ).toBe('6,0,6,1')
    expect(document.querySelector('[data-dashboard-widget="SUMMARY"]')).toBeNull()

    rerender(<DashboardClient role="ADMIN" unavailableWidgetIds={['PROGRESS']} />)
    await waitFor(() =>
      expect(document.querySelector('[data-dashboard-widget="PROGRESS"]')).toBeNull(),
    )
    expect(
      document.querySelector('[data-dashboard-widget="ATTENTION"]')?.getAttribute('data-grid-rect'),
    ).toBe('0,0,6,3')
  })

  it('renders and edits the mobile layout below 1024px with its own hidden set', async () => {
    const media = installMatchMedia(true)
    try {
      const layout = v2Layout(['PROGRESS'], ['ATTENTION', 'PROGRESS'])
      const { fn, layoutPuts, layoutGets } = gridFetch(layout)
      globalThis.fetch = fn as unknown as typeof fetch

      render(<DashboardClient role="ADMIN" />)
      await waitFor(() =>
        expect(document.querySelector('[data-dashboard-widget="PROGRESS"]')).toBeTruthy(),
      )
      expect(document.querySelector('[data-dashboard-grid="desktop"]')).toBeTruthy()
      // Desktop hides ATTENTION; mobile shows it.
      expect(document.querySelector('[data-dashboard-widget="ATTENTION"]')).toBeNull()

      act(() => media.set(false))
      await waitFor(() =>
        expect(document.querySelector('[data-dashboard-grid="mobile"]')).toBeTruthy(),
      )
      expect(document.querySelector('[data-dashboard-widget="ATTENTION"]')).toBeTruthy()
      // Breakpoint swap reuses the one-shot layout request.
      expect(layoutGets()).toBe(1)

      fireEvent.click(screen.getByRole('button', { name: /CUSTOMIZE/ }))
      expect(screen.getByText(/MOBILE LAYOUT/)).toBeTruthy()
      // ATTENTION is visible on mobile, so the chooser shows it as filled.
      const attnChip = screen.getByRole('button', { name: '● ATTENTION NEEDED' })
      fireEvent.click(attnChip)
      await waitFor(() => expect(layoutPuts).toHaveLength(1))
      const put = layoutPuts[0]
      const nextDesktop = put.desktop as { hidden: string[]; items: unknown[] }
      const nextMobile = put.mobile as { hidden: string[]; items: unknown[] }
      expect(nextDesktop).toEqual(layout.desktop)
      expect(nextMobile.hidden).toContain('ATTENTION')
      await waitFor(() =>
        expect(document.querySelector('[data-dashboard-widget="ATTENTION"]')).toBeNull(),
      )
    } finally {
      media.restore()
    }
  })

  it('resizes blocks on mobile without touching the desktop view', async () => {
    const media = installMatchMedia(false)
    try {
      mockGridRects()
      const layout = v2Layout(['ATTENTION', 'PROGRESS'])
      const { fn, layoutPuts } = gridFetch(layout)
      globalThis.fetch = fn as unknown as typeof fetch

      render(<DashboardClient role="ADMIN" />)
      await waitFor(() =>
        expect(document.querySelector('[data-dashboard-widget="ATTENTION"]')).toBeTruthy(),
      )
      await waitFor(() =>
        expect(document.querySelector('[data-dashboard-grid="mobile"]')).toBeTruthy(),
      )
      // Mobile stacks full-width: ATTENTION (0,0,4,3), PROGRESS (0,3,4,1).
      expect(
        document.querySelector('[data-dashboard-widget="PROGRESS"]')?.getAttribute('data-grid-rect'),
      ).toBe('0,3,4,1')

      fireEvent.click(screen.getByRole('button', { name: /CUSTOMIZE/ }))
      const resize = screen.getByRole('button', { name: 'Resize ATTENTION NEEDED' })
      fireEvent(
        resize,
        pointerEvent('pointerdown', {
          pointerType: 'touch',
          pointerId: 3,
          button: 0,
          clientX: 200,
          clientY: 100,
        }),
      )
      // Mobile column pitch is (412 + 12) / 4 = 106px; row pitch is 88 + 12 = 100px.
      fireEvent(
        resize,
        pointerEvent('pointermove', { pointerId: 3, clientX: 200 - 106, clientY: 100 + 100 }),
      )
      fireEvent(resize, pointerEvent('pointerup', { pointerId: 3 }))
      await waitFor(() => expect(layoutPuts).toHaveLength(1))
      const put = layoutPuts[0]
      expect(itemOf(put, 'mobile', 'ATTENTION')).toMatchObject({ x: 0, y: 0, w: 3, h: 4 })
      expect(itemOf(put, 'mobile', 'PROGRESS')).toMatchObject({ y: 4 })
      // Desktop view is exactly as saved before the mobile edit.
      expect(put.desktop).toEqual(layout.desktop)
    } finally {
      media.restore()
    }
  })

  it('refetches a SwiftPOS source that becomes visible when switching to the mobile layout', async () => {
    const media = installMatchMedia(true)
    try {
      const layout = {
        ...v2Layout(['ATTENTION', 'PROGRESS'], ['ATTENTION', 'PROGRESS', 'SWIFTPOS_SALES']),
        desktop: {
          ...v2Layout(['ATTENTION', 'PROGRESS'], ['ATTENTION', 'PROGRESS', 'SWIFTPOS_SALES']).desktop,
          hidden: [...hiddenExcept(['ATTENTION', 'PROGRESS']), 'SWIFTPOS_SALES'],
        },
      }
      const { fn, salesUrls, layoutGets } = gridFetch(layout)
      globalThis.fetch = fn as unknown as typeof fetch

      render(<DashboardClient role="ADMIN" />)
      await waitFor(() =>
        expect(document.querySelector('[data-dashboard-widget="ATTENTION"]')).toBeTruthy(),
      )
      await waitFor(() => expect(layoutGets()).toBe(1))
      // Hidden in the desktop view: the sales source is gated off.
      expect(salesUrls).toHaveLength(0)

      act(() => media.set(false))
      await waitFor(() =>
        expect(document.querySelector('[data-dashboard-grid="mobile"]')).toBeTruthy(),
      )
      // Visible in the mobile view: the source is fetched immediately.
      await waitFor(() => expect(salesUrls.length).toBeGreaterThan(0))
    } finally {
      media.restore()
    }
  })

  it('drags a full-width block downward, reorders it past the block below and keeps DOM order stable', async () => {
    mockGridRects()
    const { fn, layoutPuts } = gridFetch(legacyLayout(['SUMMARY', 'ROOM_CLASHES']))
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await waitFor(() =>
      expect(document.querySelector('[data-dashboard-widget="SUMMARY"]')).toBeTruthy(),
    )
    expect(
      document.querySelector('[data-dashboard-widget="SUMMARY"]')?.getAttribute('data-grid-rect'),
    ).toBe('0,0,12,2')
    expect(
      document
        .querySelector('[data-dashboard-widget="ROOM_CLASHES"]')
        ?.getAttribute('data-grid-rect'),
    ).toBe('0,2,12,2')

    fireEvent.click(screen.getByRole('button', { name: /CUSTOMIZE/ }))
    const grip = screen.getByRole('button', { name: 'Move TASKS SUMMARY' })
    fireEvent(
      grip,
      pointerEvent('pointerdown', {
        pointerType: 'mouse',
        button: 0,
        pointerId: 1,
        clientX: 10,
        clientY: 10,
      }),
    )
    // One desktop row down (row pitch 96 + 16 = 112px): SUMMARY swaps past
    // ROOM_CLASHES instead of snapping back.
    fireEvent(grip, pointerEvent('pointermove', { pointerId: 1, clientX: 10, clientY: 122 }))
    const placeholder = document.querySelector('[data-dashboard-placeholder]') as HTMLElement
    expect(placeholder).toBeTruthy()
    expect(placeholder.getAttribute('data-grid-rect')).toBe('0,2,12,2')
    expect(
      document
        .querySelector('[data-dashboard-widget="ROOM_CLASHES"]')
        ?.getAttribute('data-grid-rect'),
    ).toBe('0,0,12,2')
    // Keyed DOM nodes stay in their original order mid-drag so pointer capture stays attached.
    expect(
      [...document.querySelectorAll('[data-dashboard-widget]')].map((el) =>
        el.getAttribute('data-dashboard-widget'),
      ),
    ).toEqual(['SUMMARY', 'ROOM_CLASHES'])

    // A second pointer cannot drive or end the interaction.
    fireEvent(grip, pointerEvent('pointermove', { pointerId: 99, clientX: 10, clientY: 610 }))
    expect(placeholder.getAttribute('data-grid-rect')).toBe('0,2,12,2')
    fireEvent(grip, pointerEvent('pointerup', { pointerId: 99 }))
    expect(layoutPuts).toHaveLength(0)

    fireEvent(grip, pointerEvent('pointerup', { pointerId: 1 }))
    await waitFor(() => expect(layoutPuts).toHaveLength(1))
    const put = layoutPuts[0]
    expect(itemOf(put, 'desktop', 'ROOM_CLASHES')).toMatchObject({ x: 0, y: 0, w: 12, h: 2 })
    expect(itemOf(put, 'desktop', 'SUMMARY')).toMatchObject({ x: 0, y: 2, w: 12, h: 2 })
  })

  it('RESET restores both views and settings to the default layout', async () => {
    const layout = {
      ...v2Layout(['PROGRESS'], ['PROGRESS']),
      settings: { swiftposLocations: { locations: ['2'] } },
    }
    const { fn, layoutPuts } = gridFetch(layout)
    globalThis.fetch = fn as unknown as typeof fetch

    render(<DashboardClient role="ADMIN" />)
    await waitFor(() =>
      expect(document.querySelector('[data-dashboard-widget="PROGRESS"]')).toBeTruthy(),
    )
    expect(document.querySelector('[data-dashboard-widget="ATTENTION"]')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /CUSTOMIZE/ }))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /RESET/ }))
    })
    await waitFor(() => expect(layoutPuts).toHaveLength(1))
    expect(layoutPuts[0]).toEqual(parseDashboardLayout(null))
    await waitFor(() =>
      expect(document.querySelector('[data-dashboard-widget="ATTENTION"]')).toBeTruthy(),
    )
  })
})
