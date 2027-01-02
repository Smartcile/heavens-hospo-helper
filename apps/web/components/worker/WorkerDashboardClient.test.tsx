import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, fireEvent, waitFor, screen, act, within } from '@testing-library/react'

const { replaceMock } = vi.hoisted(() => ({ replaceMock: vi.fn() }))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: replaceMock }),
}))

import { WorkerDashboardClient } from '@/components/worker/WorkerDashboardClient'

function json(data: unknown): Response {
  return { ok: true, status: 200, json: async () => data } as unknown as Response
}

function mockApi() {
  vi.spyOn(global, 'fetch').mockImplementation(async (url: string | URL | Request) => {
    const u = String(url)
    if (u === '/api/worker/tasks') return json({ tasks: [], firstName: 'ALEX' })
    if (u === '/api/worker/notices') return json({ unackedRequired: 0, items: [] })
    if (u === '/api/worker/calendar') return json({ shifts: [], openShiftCount: 0 })
    if (u === '/api/worker/guides') return json({ items: [] })
    if (u === '/api/worker/pathway') return json({ pathway: null })
    if (u === '/api/worker/stocktake') return json([])
    if (u === '/api/worker/timeclock/status') return json({ isClockedIn: false })
    if (u === '/api/worker/events/access') return json({ allowed: false })
    if (u === '/api/worker/giftcards/access') return json({ allowed: false })
    return json({})
  })
}

describe('WorkerDashboardClient chrome', () => {
  beforeEach(() => {
    replaceMock.mockClear()
    mockApi()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('hides the bottom BACK TO DASHBOARD bar while a full-screen view is open', async () => {
    render(<WorkerDashboardClient role="STAFF" />)

    await waitFor(() => expect(screen.getByText('TASKS')).toBeDefined())
    fireEvent.click(screen.getByText('TASKS'))

    await waitFor(() => expect(screen.getByText(/BACK TO DASHBOARD/)).toBeDefined())

    // The embedded page tells the shell a detail view opened.
    act(() => {
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'worker-immersive', immersive: true } }))
    })
    await waitFor(() => expect(screen.queryByText(/BACK TO DASHBOARD/)).toBeNull())

    act(() => {
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'worker-immersive', immersive: false } }))
    })
    await waitFor(() => expect(screen.getByText(/BACK TO DASHBOARD/)).toBeDefined())
  })

  it('keeps browser back inside the worker dashboard (history guard)', async () => {
    const pushState = vi.spyOn(window.history, 'pushState')
    render(<WorkerDashboardClient role="STAFF" />)

    await waitFor(() =>
      expect(pushState).toHaveBeenCalledWith({ workerGuard: true }, '', '/w/dashboard'),
    )

    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'))
    })

    await waitFor(() => expect(replaceMock).toHaveBeenCalledWith('/w/dashboard'))
    // Re-armed after the pop so the next back is caught too.
    await waitFor(() =>
      expect(pushState.mock.calls.filter(([, , url]) => url === '/w/dashboard').length).toBeGreaterThan(1),
    )
  })

  function mockChangingTasks() {
    let taskCalls = 0
    vi.mocked(global.fetch).mockImplementation(async (url: string | URL | Request) => {
      const u = String(url)
      if (u === '/api/worker/tasks') {
        taskCalls++
        const tasks = taskCalls === 1
          ? [
              { id: 't1', isDone: false, isSettled: false },
              { id: 't2', isDone: false, isSettled: false },
            ]
          : [
              { id: 't1', isDone: true, isSettled: true },
              { id: 't2', isDone: true, isSettled: true },
            ]
        return json({ tasks, checklists: [], firstName: 'ALEX' })
      }
      if (u === '/api/worker/notices') return json({ unackedRequired: 0, items: [] })
      if (u === '/api/worker/calendar') return json({ shifts: [], openShiftCount: 0 })
      if (u === '/api/worker/guides') return json({ items: [] })
      if (u === '/api/worker/pathway') return json({ pathway: null })
      if (u === '/api/worker/stocktake') return json([])
      if (u === '/api/worker/timeclock/status') return json({ isClockedIn: false })
      if (u === '/api/worker/events/access') return json({ allowed: false })
      return json({})
    })
    return () => taskCalls
  }

  it('re-fetches the TASKS tile when returning from a tile view', async () => {
    const taskCalls = mockChangingTasks()
    render(<WorkerDashboardClient role="STAFF" />)

    await waitFor(() => expect(screen.getByText(/2 PENDING/)).toBeDefined())
    expect(taskCalls()).toBe(1)

    fireEvent.click(screen.getByText('TASKS'))
    await waitFor(() => expect(screen.getByText(/BACK TO DASHBOARD/)).toBeDefined())
    fireEvent.click(screen.getByText(/BACK TO DASHBOARD/))

    await waitFor(() => expect(screen.getByText(/0 PENDING · 100% DONE/)).toBeDefined())
    expect(taskCalls()).toBeGreaterThanOrEqual(2)
  })

  it('refreshes the TASKS tile on window focus without a manual reload', async () => {
    const taskCalls = mockChangingTasks()
    render(<WorkerDashboardClient role="STAFF" />)

    await waitFor(() => expect(screen.getByText(/2 PENDING/)).toBeDefined())

    act(() => { window.dispatchEvent(new Event('focus')) })

    await waitFor(() => expect(screen.getByText(/0 PENDING · 100% DONE/)).toBeDefined())
    expect(taskCalls()).toBeGreaterThanOrEqual(2)
  })

  it('exposes worker pages that previously had no tile', async () => {
    render(<WorkerDashboardClient role="STAFF" />)
    await waitFor(() => expect(screen.getByText('TASKS')).toBeDefined())
    expect(screen.getByText('KITCHEN')).toBeDefined()
    expect(screen.getByText('DELIVERIES')).toBeDefined()
  })

  it('shows the FOOD SAFETY tile only when the venue enables it and opens /w/food-safety', async () => {
    vi.mocked(global.fetch).mockImplementation(async (url: string | URL | Request) => {
      const u = String(url)
      if (u === '/api/worker/tasks') return json({ tasks: [], firstName: 'ALEX' })
      if (u === '/api/worker/food-safety/access') return json({ enabled: true })
      return json({})
    })

    const { unmount } = render(<WorkerDashboardClient role="STAFF" />)
    await waitFor(() => expect(screen.getByText('FOOD SAFETY')).toBeDefined())
    fireEvent.click(screen.getByText('FOOD SAFETY'))
    await waitFor(() => expect(screen.getByText(/BACK TO DASHBOARD/)).toBeDefined())
    expect(document.querySelector('iframe')?.getAttribute('src')).toBe('/w/food-safety')
    unmount()

    vi.mocked(global.fetch).mockImplementation(async (url: string | URL | Request) => {
      const u = String(url)
      if (u === '/api/worker/tasks') return json({ tasks: [], firstName: 'ALEX' })
      if (u === '/api/worker/food-safety/access') return json({ enabled: false })
      return json({})
    })
    render(<WorkerDashboardClient role="STAFF" />)
    await waitFor(() => expect(screen.getByText('TASKS')).toBeDefined())
    expect(screen.queryByText('FOOD SAFETY')).toBeNull()
  })

  it('shows the INVENTORY tile only when the profile grants worker.inventory.view', async () => {
    vi.mocked(global.fetch).mockImplementation(async (url: string | URL | Request) => {
      const u = String(url)
      if (u === '/api/worker/access') {
        return json({
          allowedKeys: ['worker.tasks.view', 'worker.inventory.view'],
          profileName: 'INVENTORY VIEWER',
          isDefault: false,
          isAdminOverride: false,
        })
      }
      if (u === '/api/worker/tasks') return json({ tasks: [], firstName: 'ALEX' })
      return json({})
    })
    const { unmount } = render(<WorkerDashboardClient />)
    await waitFor(() => expect(screen.getByText('INVENTORY')).toBeDefined())
    fireEvent.click(screen.getByText('INVENTORY'))
    await waitFor(() => expect(screen.getByText(/BACK TO DASHBOARD/)).toBeDefined())
    expect(document.querySelector('iframe')?.getAttribute('src')).toBe('/w/inventory')
    unmount()

    vi.mocked(global.fetch).mockImplementation(async (url: string | URL | Request) => {
      const u = String(url)
      if (u === '/api/worker/access') {
        return json({
          allowedKeys: ['worker.tasks.view'],
          profileName: 'TASKS ONLY',
          isDefault: false,
          isAdminOverride: false,
        })
      }
      if (u === '/api/worker/tasks') return json({ tasks: [], firstName: 'ALEX' })
      return json({})
    })
    render(<WorkerDashboardClient />)
    await waitFor(() => expect(screen.getByText('TASKS')).toBeDefined())
    expect(screen.queryByText('INVENTORY')).toBeNull()
  })

  it('shows the Training Status tile only when the profile grants worker.training-status.view', async () => {
    vi.mocked(global.fetch).mockImplementation(async (url: string | URL | Request) => {
      const u = String(url)
      if (u === '/api/worker/access') {
        return json({
          allowedKeys: ['worker.tasks.view', 'worker.training-status.view'],
          profileName: 'TRAINING MANAGER',
          isDefault: false,
          isAdminOverride: false,
        })
      }
      if (u === '/api/worker/tasks') return json({ tasks: [], firstName: 'ALEX' })
      return json({})
    })
    const { unmount } = render(<WorkerDashboardClient />)
    await waitFor(() => expect(screen.getByText('TASKS')).toBeDefined())
    expect(screen.getByText('TRAINING STATUS')).toBeDefined()
    unmount()

    vi.mocked(global.fetch).mockImplementation(async (url: string | URL | Request) => {
      const u = String(url)
      if (u === '/api/worker/access') {
        return json({
          allowedKeys: ['worker.tasks.view'],
          profileName: 'TASKS ONLY',
          isDefault: false,
          isAdminOverride: false,
        })
      }
      if (u === '/api/worker/tasks') return json({ tasks: [], firstName: 'ALEX' })
      return json({})
    })
    render(<WorkerDashboardClient />)
    await waitFor(() => expect(screen.getByText('TASKS')).toBeDefined())
    expect(screen.queryByText('TRAINING STATUS')).toBeNull()
  })

  it('shows the Gift Cards tile only when the worker may issue cards', async () => {
    vi.mocked(global.fetch).mockImplementation(async (url: string | URL | Request) => {
      const u = String(url)
      if (u === '/api/worker/tasks') return json({ tasks: [], firstName: 'ALEX' })
      if (u === '/api/worker/giftcards/access') return json({ allowed: true })
      return json({})
    })

    render(<WorkerDashboardClient role="STAFF" />)
    await waitFor(() => expect(screen.getByText('GIFT CARDS')).toBeDefined())
  })

  it('still renders when the gift-card access check fails', async () => {
    vi.mocked(global.fetch).mockImplementation(async (url: string | URL | Request) => {
      const u = String(url)
      if (u === '/api/worker/giftcards/access') throw new Error('offline')
      if (u === '/api/worker/tasks') return json({ tasks: [], firstName: 'ALEX' })
      return json({})
    })

    render(<WorkerDashboardClient role="STAFF" />)
    await waitFor(() => expect(screen.getByText('TASKS')).toBeDefined())
    expect(screen.queryByText('GIFT CARDS')).toBeNull()
  })

  it('shows the Guest Parking tile only when the venue has enabled it', async () => {
    vi.mocked(global.fetch).mockImplementation(async (url: string | URL | Request) => {
      const u = String(url)
      if (u === '/api/worker/tasks') return json({ tasks: [], firstName: 'ALEX' })
      if (u === '/api/worker/parking/access')
        return json({ enabled: true, health: { ok: true, stale: false, message: 'OK' } })
      return json({})
    })

    render(<WorkerDashboardClient role="STAFF" />)
    await waitFor(() => expect(screen.getByText('PARKING')).toBeDefined())
    expect(screen.getByText('REGISTER A GUEST PLATE')).toBeDefined()
  })

  it('flags a failed parking health check on the tile', async () => {
    vi.mocked(global.fetch).mockImplementation(async (url: string | URL | Request) => {
      const u = String(url)
      if (u === '/api/worker/tasks') return json({ tasks: [], firstName: 'ALEX' })
      if (u === '/api/worker/parking/access')
        return json({ enabled: true, health: { ok: false, stale: false, message: 'HTTP 502' } })
      return json({})
    })

    render(<WorkerDashboardClient role="STAFF" />)
    await waitFor(() => expect(screen.getByText('PARKING')).toBeDefined())
    expect(screen.getByText(/SERVICE WARNING/)).toBeDefined()
  })

  it('shows the tile for staff plates even when guest parking is off', async () => {
    vi.mocked(global.fetch).mockImplementation(async (url: string | URL | Request) => {
      const u = String(url)
      if (u === '/api/worker/tasks') return json({ tasks: [], firstName: 'ALEX' })
      if (u === '/api/worker/parking/access')
        return json({ enabled: false, staffParkingEnabled: true, health: null })
      return json({})
    })

    render(<WorkerDashboardClient role="STAFF" />)
    await waitFor(() => expect(screen.getByText('PARKING')).toBeDefined())
    expect(screen.getByText('STAFF NUMBER PLATES')).toBeDefined()
  })

  it('shows the Breach Notices tile only when the access check allows it', async () => {
    vi.mocked(global.fetch).mockImplementation(async (url: string | URL | Request) => {
      const u = String(url)
      if (u === '/api/worker/tasks') return json({ tasks: [], firstName: 'ALEX' })
      if (u === '/api/worker/breach-notices/access') return json({ allowed: true })
      return json({})
    })

    const { unmount } = render(<WorkerDashboardClient role="STAFF" />)
    await waitFor(() => expect(screen.getByText('BREACH NOTICES')).toBeDefined())
    unmount()

    vi.mocked(global.fetch).mockImplementation(async (url: string | URL | Request) => {
      const u = String(url)
      if (u === '/api/worker/tasks') return json({ tasks: [], firstName: 'ALEX' })
      if (u === '/api/worker/breach-notices/access') return json({ allowed: false })
      return json({})
    })
    render(<WorkerDashboardClient role="STAFF" />)
    await waitFor(() => expect(screen.getByText('TASKS')).toBeDefined())
    expect(screen.queryByText('BREACH NOTICES')).toBeNull()
  })

  it('shows the Staff Breaches tile only when the access check allows it', async () => {
    vi.mocked(global.fetch).mockImplementation(async (url: string | URL | Request) => {
      const u = String(url)
      if (u === '/api/worker/tasks') return json({ tasks: [], firstName: 'ALEX' })
      if (u === '/api/worker/breaches/access') return json({ allowed: true, canViewAll: true })
      return json({})
    })

    const { unmount } = render(<WorkerDashboardClient role="MANAGER" />)
    await waitFor(() => expect(screen.getByText('STAFF BREACHES')).toBeDefined())
    expect(screen.getByText('CONDUCT REGISTER')).toBeDefined()
    unmount()

    vi.mocked(global.fetch).mockImplementation(async (url: string | URL | Request) => {
      const u = String(url)
      if (u === '/api/worker/tasks') return json({ tasks: [], firstName: 'ALEX' })
      if (u === '/api/worker/breaches/access') return json({ allowed: false, canViewAll: false })
      return json({})
    })
    render(<WorkerDashboardClient role="STAFF" />)
    await waitFor(() => expect(screen.getByText('TASKS')).toBeDefined())
    expect(screen.queryByText('STAFF BREACHES')).toBeNull()
  })

  it('labels the Staff Breaches tile as MY RECORD for a floor staff member with a record', async () => {
    vi.mocked(global.fetch).mockImplementation(async (url: string | URL | Request) => {
      const u = String(url)
      if (u === '/api/worker/tasks') return json({ tasks: [], firstName: 'ALEX' })
      if (u === '/api/worker/breaches/access')
        return json({ allowed: true, canViewAll: false, hasOwnRecord: true })
      return json({})
    })

    render(<WorkerDashboardClient role="STAFF" />)
    await waitFor(() => expect(screen.getByText('STAFF BREACHES')).toBeDefined())
    expect(screen.getByText('BREACHES RECORDED AGAINST YOU')).toBeDefined()
  })

  it('hides the parking tile when both guest and staff parking are off', async () => {    vi.mocked(global.fetch).mockImplementation(async (url: string | URL | Request) => {
      const u = String(url)
      if (u === '/api/worker/tasks') return json({ tasks: [], firstName: 'ALEX' })
      if (u === '/api/worker/parking/access')
        return json({ enabled: false, staffParkingEnabled: false, health: null })
      return json({})
    })

    render(<WorkerDashboardClient role="STAFF" />)
    await waitFor(() => expect(screen.getByText('TASKS')).toBeDefined())
    expect(screen.queryByText('PARKING')).toBeNull()
  })

  it('opens the task live stream and refreshes the TASKS tile on a change', async () => {
    class FakeEventSource {
      static instances: FakeEventSource[] = []
      url: string
      closed = false
      onopen: (() => void) | null = null
      onerror: (() => void) | null = null
      listeners = new Map<string, Set<(event: MessageEvent) => void>>()
      constructor(url: string) {
        this.url = url
        FakeEventSource.instances.push(this)
      }
      addEventListener(type: string, listener: (event: MessageEvent) => void) {
        let set = this.listeners.get(type)
        if (!set) {
          set = new Set()
          this.listeners.set(type, set)
        }
        set.add(listener)
      }
      removeEventListener(type: string, listener: (event: MessageEvent) => void) {
        this.listeners.get(type)?.delete(listener)
      }
      emitChange(data = 'revision') {
        const event = new MessageEvent('change', { data })
        for (const listener of this.listeners.get('change') ?? []) listener(event)
      }
      close() {
        this.closed = true
      }
    }
    ;(globalThis as unknown as { EventSource: unknown }).EventSource =
      FakeEventSource as unknown as typeof EventSource

    const taskCalls = mockChangingTasks()
    const { unmount } = render(<WorkerDashboardClient role="STAFF" />)
    try {
      await waitFor(() => expect(screen.getByText(/2 PENDING/)).toBeDefined())
      const source = FakeEventSource.instances[0]
      expect(source?.url).toBe('/api/worker/tasks/live')

      act(() => source.emitChange('revision'))

      await waitFor(() => expect(screen.getByText(/0 PENDING · 100% DONE/)).toBeDefined())
      expect(taskCalls()).toBeGreaterThanOrEqual(2)
    } finally {
      unmount()
      delete (globalThis as unknown as { EventSource?: unknown }).EventSource
    }
  })

  // #143 — the tile must match the header: DONE only, and lists excluded from
  // progress are in neither figure.
  it('counts DONE only and respects lists excluded from progress', async () => {
    vi.mocked(global.fetch).mockImplementation(async (url: string | URL | Request) => {
      const u = String(url)
      if (u === '/api/worker/tasks') {
        return json({
          tasks: [
            { id: 't1', isDone: true, isSettled: true },
            { id: 't2', isDone: false, isSettled: true }, // NOT_REQUIRED / DID_NOT_COMPLETE
            { id: 't3', isDone: true, isSettled: true }, // side work, excluded
          ],
          checklists: [
            { id: 'c1', openNow: true, taskIds: ['t1', 't2'] },
            { id: 'c2', openNow: true, taskIds: ['t3'], excludeFromProgress: true },
          ],
          firstName: 'ALEX',
        })
      }
      if (u === '/api/worker/notices') return json({ unackedRequired: 0, items: [] })
      if (u === '/api/worker/calendar') return json({ shifts: [], openShiftCount: 0 })
      if (u === '/api/worker/guides') return json({ items: [] })
      if (u === '/api/worker/pathway') return json({ pathway: null })
      if (u === '/api/worker/stocktake') return json([])
      if (u === '/api/worker/timeclock/status') return json({ isClockedIn: false })
      if (u === '/api/worker/events/access') return json({ allowed: false })
      return json({})
    })

    render(<WorkerDashboardClient role="MANAGER" />)
    await waitFor(() => expect(screen.getByText(/1 PENDING · 50% DONE/)).toBeDefined())
  })
})

describe('WorkerDashboardClient tips tile', () => {
  beforeEach(() => {
    replaceMock.mockClear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('shows a status-only TIPS tile to managers and never renders money', async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url)
      if (u === '/api/worker/tasks') return json({ tasks: [], firstName: 'ALEX' })
      if (u === '/api/worker/notices') return json({ unackedRequired: 0, items: [] })
      if (u === '/api/worker/calendar') return json({ shifts: [], openShiftCount: 0 })
      if (u === '/api/worker/guides') return json({ items: [] })
      if (u === '/api/worker/pathway') return json({ pathway: null })
      if (u === '/api/worker/stocktake') return json([])
      if (u === '/api/worker/timeclock/status') return json({ isClockedIn: false })
      if (u === '/api/worker/events/access') return json({ allowed: false })
      if (u === '/api/worker/giftcards/access') return json({ allowed: false })
      if (u === '/api/worker/parking/access') return json({ enabled: false, staffParkingEnabled: false, health: null })
      if (u === '/api/worker/tips?status=1') {
        return json({
          periods: [
            {
              id: 'p1',
              label: 'FEBRUARY 2026',
              poolTotal: 1234.56,
              progress: { total: 2, issuedCount: 1, percent: 50 },
              shares: [{ id: 'r1', amount: 617.28, status: 'ISSUED' }],
            },
          ],
        })
      }
      return json({})
    })
    vi.spyOn(global, 'fetch').mockImplementation(fetchMock as unknown as typeof fetch)

    render(<WorkerDashboardClient role="MANAGER" />)
    await waitFor(() => expect(screen.getByText('TIPS')).toBeDefined())
    expect(screen.getByText(/1\/2 ISSUED/)).toBeDefined()
    expect(document.body.textContent).not.toContain('$')
  })

  it('does not request tips or show the tile when the profile excludes worker.tips.view', async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url)
      if (u === '/api/worker/access') {
        return json({
          allowedKeys: ['worker.tasks.view', 'worker.notices.view', 'worker.calendar.view', 'worker.guides.view', 'worker.stocktake.view', 'worker.timeclock.view'],
          profileName: 'FLOOR ONLY',
          isDefault: false,
          isAdminOverride: false,
        })
      }
      if (u === '/api/worker/tasks') return json({ tasks: [], firstName: 'ALEX' })
      if (u === '/api/worker/notices') return json({ unackedRequired: 0, items: [] })
      if (u === '/api/worker/calendar') return json({ shifts: [], openShiftCount: 0 })
      if (u === '/api/worker/guides') return json({ items: [] })
      if (u === '/api/worker/pathway') return json({ pathway: null })
      if (u === '/api/worker/stocktake') return json([])
      if (u === '/api/worker/timeclock/status') return json({ isClockedIn: false })
      if (u === '/api/worker/events/access') return json({ allowed: false })
      if (u === '/api/worker/giftcards/access') return json({ allowed: false })
      if (u === '/api/worker/parking/access') return json({ enabled: false, staffParkingEnabled: false, health: null })
      return json({})
    })
    vi.spyOn(global, 'fetch').mockImplementation(fetchMock as unknown as typeof fetch)

    render(<WorkerDashboardClient />)
    await waitFor(() => expect(screen.getByText('TASKS')).toBeDefined())
    expect(screen.queryByText('TIPS')).toBeNull()
    expect(fetchMock.mock.calls.some(([u]) => String(u) === '/api/worker/tips?status=1')).toBe(false)
  })

  it('hides the TIPS tile when the status route is forbidden to a restricted manager', async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url)
      if (u === '/api/worker/tasks') return json({ tasks: [], firstName: 'ALEX' })
      if (u === '/api/worker/notices') return json({ unackedRequired: 0, items: [] })
      if (u === '/api/worker/calendar') return json({ shifts: [], openShiftCount: 0 })
      if (u === '/api/worker/guides') return json({ items: [] })
      if (u === '/api/worker/pathway') return json({ pathway: null })
      if (u === '/api/worker/stocktake') return json([])
      if (u === '/api/worker/timeclock/status') return json({ isClockedIn: false })
      if (u === '/api/worker/events/access') return json({ allowed: false })
      if (u === '/api/worker/giftcards/access') return json({ allowed: false })
      if (u === '/api/worker/parking/access') return json({ enabled: false, staffParkingEnabled: false, health: null })
      if (u === '/api/worker/tips?status=1') {
        return { ok: false, status: 403, json: async () => ({ error: 'ACCESS DENIED' }) } as unknown as Response
      }
      return json({})
    })
    vi.spyOn(global, 'fetch').mockImplementation(fetchMock as unknown as typeof fetch)

    render(<WorkerDashboardClient role="MANAGER" />)
    await waitFor(() => expect(screen.getByText('TASKS')).toBeDefined())
    expect(screen.queryByText('TIPS')).toBeNull()
  })
})

describe('WorkerDashboardClient worker profile tiles (#450)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('hides tiles outside the assigned profile and skips their fetches', async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url)
      if (u === '/api/worker/access') {
        return json({
          allowedKeys: ['worker.tasks.view', 'worker.notices.view', 'worker.calendar.view'],
          profileName: 'TASKS ONLY',
          isDefault: false,
          isAdminOverride: false,
          firstName: 'ALEX',
        })
      }
      if (u === '/api/worker/tasks') return json({ tasks: [], firstName: 'ALEX' })
      if (u === '/api/worker/notices') return json({ unackedRequired: 0, items: [] })
      if (u === '/api/worker/calendar') return json({ shifts: [], openShiftCount: 0 })
      return json({})
    })
    vi.spyOn(global, 'fetch').mockImplementation(fetchMock as unknown as typeof fetch)

    render(<WorkerDashboardClient role="STAFF" />)
    await waitFor(() => expect(screen.getByText('TASKS')).toBeDefined())
    expect(screen.getByText('NOTICES')).toBeDefined()
    expect(screen.getByText('MY SCHEDULE')).toBeDefined()

    for (const hidden of [
      'KITCHEN',
      'FOOD SAFETY',
      'MY AVAILABILITY',
      'AVAILABLE SHIFTS',
      'MY GUIDES',
      'MY POINTS',
      'HEAVENLY HELP',
      'FLOOR PLAN',
      'STOCKTAKE',
      'INVENTORY',
      'DELIVERIES',
      'TIME CLOCK',
      'GIFT CARDS',
      'EVENTS',
      'PARKING',
      'BREACH NOTICES',
      'STAFF BREACHES',
      'TRAINING STATUS',
      'TIPS',
    ]) {
      expect(screen.queryByText(hidden)).toBeNull()
    }

    const called = fetchMock.mock.calls.map(([u]) => String(u))
    for (const skipped of [
      '/api/worker/guides',
      '/api/worker/pathway',
      '/api/worker/stocktake',
      '/api/worker/timeclock/status',
      '/api/worker/events/access',
      '/api/worker/giftcards/access',
      '/api/worker/parking/access',
      '/api/worker/breach-notices/access',
      '/api/worker/food-safety/access',
      '/api/worker/tips?status=1',
    ]) {
      expect(called).not.toContain(skipped)
    }
  })

  it('skips the tasks fetch and live poll when the profile excludes tasks and still greets the worker', async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url)
      if (u === '/api/worker/access') {
        return json({
          allowedKeys: ['worker.notices.view'],
          profileName: 'NOTICES ONLY',
          isDefault: false,
          isAdminOverride: false,
          firstName: 'ALEX',
        })
      }
      if (u === '/api/worker/notices') return json({ unackedRequired: 0, items: [] })
      return json({})
    })
    vi.spyOn(global, 'fetch').mockImplementation(fetchMock as unknown as typeof fetch)

    render(<WorkerDashboardClient role="STAFF" />)
    await waitFor(() => expect(screen.getByText('NOTICES')).toBeDefined())
    expect(screen.getByText(/ALEX/)).toBeDefined()
    expect(screen.queryByText('TASKS')).toBeNull()
    expect(fetchMock.mock.calls.map(([u]) => String(u))).not.toContain('/api/worker/tasks')
  })

  it('keeps every tile when the access payload has no worker profile restriction (legacy default)', async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url)
      if (u === '/api/worker/access') return json({})
      if (u === '/api/worker/tasks') return json({ tasks: [], firstName: 'ALEX' })
      return json({})
    })
    vi.spyOn(global, 'fetch').mockImplementation(fetchMock as unknown as typeof fetch)

    render(<WorkerDashboardClient role="STAFF" />)
    await waitFor(() => expect(screen.getByText('TASKS')).toBeDefined())
    expect(screen.getByText('KITCHEN')).toBeDefined()
    expect(screen.getByText('DELIVERIES')).toBeDefined()
  })
})

describe('WorkerDashboardClient compact layout and theme (#500)', () => {
  beforeEach(() => {
    replaceMock.mockClear()
    localStorage.clear()
    document.documentElement.setAttribute('data-theme', 'dark')
    mockApi()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
    document.documentElement.setAttribute('data-theme', 'dark')
  })

  it('keeps the card layout as the default and shows the layout + theme controls', async () => {
    render(<WorkerDashboardClient role="STAFF" />)
    await waitFor(() => expect(screen.getByText('TASKS')).toBeDefined())

    expect(screen.getByText('▦ SQUARES')).toBeDefined()
    expect(screen.getByText('LIGHT MODE')).toBeDefined()
    expect(screen.getByText('NO TASKS TODAY')).toBeDefined()
    expect(screen.queryByRole('button', { name: 'TASKS' })).toBeNull()
    expect(localStorage.getItem('hospo-worker-dashboard-layout')).toBeNull()
  })

  it('toggles to compact squares, persists the choice and rehydrates it on remount', async () => {
    const { unmount } = render(<WorkerDashboardClient role="STAFF" />)
    await waitFor(() => expect(screen.getByText('TASKS')).toBeDefined())

    fireEvent.click(screen.getByText('▦ SQUARES'))
    await waitFor(() => expect(screen.getByText('▤ CARDS')).toBeDefined())
    expect(localStorage.getItem('hospo-worker-dashboard-layout')).toBe('compact')

    const tile = screen.getByRole('button', { name: 'TASKS' })
    expect(tile.className).toContain('aspect-square')
    expect(within(tile).getByText('TASKS')).toBeDefined()
    expect(screen.queryByText('NO TASKS TODAY')).toBeNull()
    unmount()

    render(<WorkerDashboardClient role="STAFF" />)
    await waitFor(() => expect(screen.getByText('▤ CARDS')).toBeDefined())
    expect(screen.getByRole('button', { name: 'TASKS' }).className).toContain('aspect-square')

    fireEvent.click(screen.getByText('▤ CARDS'))
    await waitFor(() => expect(screen.getByText('▦ SQUARES')).toBeDefined())
    expect(localStorage.getItem('hospo-worker-dashboard-layout')).toBe('cards')
    expect(screen.getByText('TASKS').closest('button')?.className).not.toContain('aspect-square')
  })

  it('applies the same access gates, badges and iframe navigation in compact mode', async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url)
      if (u === '/api/worker/access') {
        return json({
          allowedKeys: ['worker.tasks.view', 'worker.notices.view'],
          profileName: 'LIMITED',
          isDefault: false,
          isAdminOverride: false,
          firstName: 'ALEX',
        })
      }
      if (u === '/api/worker/tasks') {
        return json({
          tasks: [{ id: 't1', isDone: true, isSettled: true }],
          checklists: [],
          firstName: 'ALEX',
        })
      }
      if (u === '/api/worker/notices') return json({ unackedRequired: 2, items: [{}, {}] })
      return json({})
    })
    vi.spyOn(global, 'fetch').mockImplementation(fetchMock as unknown as typeof fetch)

    render(<WorkerDashboardClient role="STAFF" />)
    await waitFor(() => expect(screen.getByText('TASKS')).toBeDefined())
    fireEvent.click(screen.getByText('▦ SQUARES'))
    await waitFor(() => expect(screen.getByText('▤ CARDS')).toBeDefined())

    const tasksTile = screen.getByRole('button', { name: 'TASKS' })
    expect(within(tasksTile).getByText('1/1')).toBeDefined()
    const noticesTile = screen.getByRole('button', { name: 'NOTICES' })
    expect(within(noticesTile).getByText('2 NEW')).toBeDefined()
    expect(screen.queryByRole('button', { name: 'KITCHEN' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'FOOD SAFETY' })).toBeNull()

    fireEvent.click(tasksTile)
    await waitFor(() => expect(screen.getByText(/BACK TO DASHBOARD/)).toBeDefined())
    expect(document.querySelector('iframe')?.getAttribute('src')).toBe('/w/tasks')
  })

  it('keeps immersive mode and BACK TO DASHBOARD working from a compact view', async () => {
    render(<WorkerDashboardClient role="STAFF" />)
    await waitFor(() => expect(screen.getByText('TASKS')).toBeDefined())
    fireEvent.click(screen.getByText('▦ SQUARES'))
    await waitFor(() => expect(screen.getByText('▤ CARDS')).toBeDefined())

    fireEvent.click(screen.getByRole('button', { name: 'TASKS' }))
    await waitFor(() => expect(screen.getByText(/BACK TO DASHBOARD/)).toBeDefined())

    act(() => {
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'worker-immersive', immersive: true } }))
    })
    await waitFor(() => expect(screen.queryByText(/BACK TO DASHBOARD/)).toBeNull())
    act(() => {
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'worker-immersive', immersive: false } }))
    })
    await waitFor(() => expect(screen.getByText(/BACK TO DASHBOARD/)).toBeDefined())

    fireEvent.click(screen.getByText(/BACK TO DASHBOARD/))
    await waitFor(() => expect(screen.getByText('▤ CARDS')).toBeDefined())
    expect(screen.getByRole('button', { name: 'TASKS' }).className).toContain('aspect-square')
  })

  it('renders the ThemeToggle in the header and flips data-theme + localStorage', async () => {
    render(<WorkerDashboardClient role="STAFF" />)
    await waitFor(() => expect(screen.getByText('TASKS')).toBeDefined())

    expect(screen.getByText('LIGHT MODE')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'Switch to light mode' }))
    expect(document.documentElement.getAttribute('data-theme')).toBe('light')
    expect(localStorage.getItem('hospo-theme')).toBe('light')
    expect(screen.getByText('DARK MODE')).toBeDefined()

    fireEvent.click(screen.getByRole('button', { name: 'Switch to dark mode' }))
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
    expect(localStorage.getItem('hospo-theme')).toBe('dark')
  })

  it('shows the Staff Directory tile only when the profile grants worker.team.view and opens /w/team', async () => {
    vi.mocked(global.fetch).mockImplementation(async (url: string | URL | Request) => {
      const u = String(url)
      if (u === '/api/worker/access') {
        return json({ allowedKeys: ['worker.tasks.view', 'worker.team.view'], firstName: 'ALEX' })
      }
      if (u === '/api/worker/tasks') return json({ tasks: [], firstName: 'ALEX' })
      return json({})
    })
    const { unmount } = render(<WorkerDashboardClient />)
    await waitFor(() => expect(screen.getByText('TASKS')).toBeDefined())
    expect(screen.getByText('STAFF DIRECTORY')).toBeDefined()
    fireEvent.click(screen.getByText('STAFF DIRECTORY'))
    await waitFor(() => expect(screen.getByText(/BACK TO DASHBOARD/)).toBeDefined())
    expect(document.querySelector('iframe')?.getAttribute('src')).toBe('/w/team')
    unmount()

    vi.mocked(global.fetch).mockImplementation(async (url: string | URL | Request) => {
      const u = String(url)
      if (u === '/api/worker/tasks') return json({ tasks: [], firstName: 'ALEX' })
      if (u === '/api/worker/access') {
        return json({ allowedKeys: ['worker.tasks.view'], firstName: 'ALEX' })
      }
      return json({})
    })
    render(<WorkerDashboardClient />)
    await waitFor(() => expect(screen.getByText('TASKS')).toBeDefined())
    expect(screen.queryByText('STAFF DIRECTORY')).toBeNull()
  })

  it('keeps the Staff Directory tile gated on worker.team.view alone (#665)', async () => {
    vi.mocked(global.fetch).mockImplementation(async (url: string | URL | Request) => {
      const u = String(url)
      if (u === '/api/worker/access') {
        return json({
          allowedKeys: ['worker.tasks.view', 'worker.team.contacts', 'worker.team.call'],
          firstName: 'ALEX',
        })
      }
      if (u === '/api/worker/tasks') return json({ tasks: [], firstName: 'ALEX' })
      return json({})
    })
    render(<WorkerDashboardClient />)
    await waitFor(() => expect(screen.getByText('TASKS')).toBeDefined())
    expect(screen.queryByText('STAFF DIRECTORY')).toBeNull()
  })
})
