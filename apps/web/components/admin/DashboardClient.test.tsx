import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { DashboardClient } from '@/components/admin/DashboardClient'
import { DASHBOARD_WIDGETS } from '@/lib/dashboard-widgets'

const STATS = {
  totalTasksToday: 0,
  completedTasksToday: 0,
  completionPercent: 0,
  overdueCount: 0,
  recentActivity: [],
  venueStats: [],
}

const OVERDUE = { days: 7, totalMissed: 0, items: [] }

// Show ONLY the requested widget so the other blocks (which need a full
// dashboard payload) never render.

function mockFetch(extra: Record<string, unknown>, order: string[] = ['ATTENTION']) {
  const hidden = DASHBOARD_WIDGETS.filter((w) => !order.includes(w.id)).map((w) => w.id)
  return vi.fn((url: string) => {
    const u = String(url)
    const json = (d: unknown) => Promise.resolve({ ok: true, json: () => Promise.resolve(d) })
    if (u.includes('/api/admin/dashboard/layout')) return json({ order, hidden })
    if (u.includes('/api/admin/dashboard/widgets')) return json(extra)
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
})
