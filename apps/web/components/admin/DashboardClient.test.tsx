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

// Show ONLY the ATTENTION widget so the other blocks (which need a full
// dashboard payload) never render.
const HIDDEN = DASHBOARD_WIDGETS.filter((w) => w.id !== 'ATTENTION').map((w) => w.id)

function mockFetch(extra: Record<string, unknown>) {
  return vi.fn((url: string) => {
    const u = String(url)
    const json = (d: unknown) => Promise.resolve({ ok: true, json: () => Promise.resolve(d) })
    if (u.includes('/api/admin/dashboard/layout')) return json({ order: ['ATTENTION'], hidden: HIDDEN })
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

  it('stays ALL CLEAR when SwiftPOS is healthy or not configured', async () => {
    globalThis.fetch = mockFetch({
      parkingHealth: null,
      swiftPosHealth: null,
    })

    render(<DashboardClient role="ADMIN" />)

    await waitFor(() => expect(screen.getByText('ALL CLEAR — EVERYTHING ON TRACK')).toBeTruthy())
    expect(screen.queryByText(/SWIFT POS LINK/)).toBeNull()
  })
})
