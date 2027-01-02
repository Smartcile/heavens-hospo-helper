import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}))

import { BudgetPageClient } from '@/components/admin/BudgetPageClient'

interface PeriodFixture {
  id: string
  year: number
  month: number
  totalBudget: number
  dailyWeights: Record<string, number>
  categories: Array<{ id: string; name: string; departmentId: string | null; percentage: number }>
  days: Array<{ id: string; date: string; isWorkingDay: boolean; label: string | null; pinnedAmount: number | null }>
  allocations: Array<{ budgetDayId: string; budgetCategoryId: string; amount: number; note: string | null }>
}

// Base month saved by the new grid: the stored REVENUE already matches what the
// generator produces (d2 has an explicit pin, d3 is closed), so it never prompts.
const PERIOD: PeriodFixture = {
  id: 'p1',
  year: 2026,
  month: 12,
  totalBudget: 30000,
  dailyWeights: { mon: 15, tue: 15, wed: 15, thu: 15, fri: 15, sat: 15, sun: 10 },
  categories: [{ id: 'rev', name: 'REVENUE', departmentId: null, percentage: 100 }],
  days: [
    { id: 'd1', date: '2026-12-01T00:00:00.000Z', isWorkingDay: true, label: null, pinnedAmount: null },
    { id: 'd2', date: '2026-12-02T00:00:00.000Z', isWorkingDay: true, label: 'CHRISTMAS DAY — CLOSED', pinnedAmount: 4300 },
    { id: 'd3', date: '2026-12-03T00:00:00.000Z', isWorkingDay: false, label: 'PUBLIC HOLIDAY', pinnedAmount: null },
  ],
  allocations: [
    { budgetDayId: 'd1', budgetCategoryId: 'rev', amount: 25700, note: null },
    { budgetDayId: 'd2', budgetCategoryId: 'rev', amount: 4300, note: null },
    { budgetDayId: 'd3', budgetCategoryId: 'rev', amount: 0, note: null },
  ],
}

// Same shape, but saved by the OLD editor: d1 carries a hand-typed amount with no
// pin, so the current weights disagree with the stored money.
const LEGACY_PERIOD: PeriodFixture = {
  ...PERIOD,
  days: [
    { id: 'd1', date: '2026-12-01T00:00:00.000Z', isWorkingDay: true, label: 'LEGACY DAY', pinnedAmount: null },
    { id: 'd2', date: '2026-12-02T00:00:00.000Z', isWorkingDay: true, label: null, pinnedAmount: null },
    { id: 'd3', date: '2026-12-03T00:00:00.000Z', isWorkingDay: false, label: null, pinnedAmount: null },
  ],
  allocations: [
    { budgetDayId: 'd1', budgetCategoryId: 'rev', amount: 12000, note: 'legacy note' },
    { budgetDayId: 'd2', budgetCategoryId: 'rev', amount: 15000, note: null },
    { budgetDayId: 'd3', budgetCategoryId: 'rev', amount: 0, note: null },
  ],
}

function clonePeriod(period: PeriodFixture): PeriodFixture {
  return JSON.parse(JSON.stringify(period)) as PeriodFixture
}

// A complete Response-shaped mock: a relative-URL fetch that escapes the mock
// would hit the real Node fetch, so every mocked route answers with a full
// Response (status/headers included).
function ok(body: unknown, onJson?: () => void) {
  return Promise.resolve({
    ok: true,
    status: 200,
    statusText: 'OK',
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => { onJson?.(); return body },
  } as Response)
}

const DEPARTMENTS = [{ id: 'dept-1', name: 'KITCHEN', venueId: 'v1' }]

type FetchCall = [RequestInfo | URL, RequestInit | undefined]

let fetchCalls: FetchCall[]
let activePeriod: PeriodFixture
let putFails = false
// Deterministic completion tracking for the departments fetch: every response
// that was requested must also be consumed before a test ends.
let departmentsStarted = 0
let departmentsSettled = 0

function applyPut(period: PeriodFixture, init?: RequestInit) {
  const body = JSON.parse(String(init?.body ?? '{}')) as {
    days?: Array<{ id: string; isWorkingDay: boolean; label?: string | null; pinnedAmount?: number | null }>
    allocations?: Array<{ budgetDayId: string; budgetCategoryId: string; amount: number; note?: string | null }>
  }
  for (const incoming of body.days ?? []) {
    const day = period.days.find((d) => d.id === incoming.id)
    if (!day) continue
    day.isWorkingDay = incoming.isWorkingDay
    if ('label' in incoming) day.label = incoming.label ?? null
    if ('pinnedAmount' in incoming) day.pinnedAmount = incoming.pinnedAmount ?? null
  }
  for (const incoming of body.allocations ?? []) {
    const row = period.allocations.find(
      (a) => a.budgetDayId === incoming.budgetDayId && a.budgetCategoryId === incoming.budgetCategoryId,
    )
    if (row) row.amount = incoming.amount
    else period.allocations.push({
      budgetDayId: incoming.budgetDayId,
      budgetCategoryId: incoming.budgetCategoryId,
      amount: incoming.amount,
      note: incoming.note ?? null,
    })
  }
}

function installFetch() {
  fetchCalls = []
  putFails = false
  departmentsStarted = 0
  departmentsSettled = 0
  activePeriod = clonePeriod(PERIOD)
  vi.spyOn(global, 'fetch').mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    fetchCalls.push([input, init])
    const url = String(input)
    if (url.startsWith('/api/admin/budget?')) return ok({ period: activePeriod, events: null })
    if (url.startsWith('/api/admin/closed-days/preview')) {
      return ok({
        closure: null,
        impact: {
          date: '2026-12-01',
          tasksDue: 2,
          shifts: 1,
          publishedShifts: 1,
          openShifts: 0,
          budgetDay: { exists: true, revenue: 0, pinnedAmount: null, year: 2026, month: 12 },
        },
      })
    }
    if (url.startsWith('/api/admin/departments')) {
      departmentsStarted += 1
      return ok(DEPARTMENTS, () => { departmentsSettled += 1 })
    }
    if (url.startsWith('/api/admin/budget/p1') && init?.method === 'PUT') {
      if (putFails) return Promise.resolve({ ok: false, status: 500, statusText: 'SERVER ERROR', headers: new Headers(), json: async () => ({}) } as Response)
      applyPut(activePeriod, init)
      return ok({ period: activePeriod })
    }
    return ok([])
  })
}

// Wait for the setup panel's departments lookup to run to completion. The panel
// unmounts while the page reloads and remounts when `loading` clears, so after a
// SAVE there is a second lookup; this waits until its response has been consumed
// instead of just counting fetch calls.
async function waitForDepartmentsSettled() {
  await waitFor(() => {
    expect(departmentsStarted).toBeGreaterThanOrEqual(2)
    expect(departmentsSettled).toBe(departmentsStarted)
  })
}

function lastPut() {
  const puts = fetchCalls.filter(
    ([url, init]) => String(url).startsWith('/api/admin/budget/p1') && init?.method === 'PUT',
  )
  return puts[puts.length - 1]
}

describe('BudgetPageClient', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    installFetch()
  })

  afterEach(() => {
    // Unmount BEFORE the fetch/console mocks are restored. RTL registers its
    // auto-cleanup hook at import time, so under Vitest's stack hook ordering
    // (and an awaited afterEach) it runs AFTER this hook — leaving a window
    // where an in-flight load() can remount the panel and call the restored
    // real Node fetch with a relative URL (Vitest unhandled rejection).
    cleanup()
    vi.restoreAllMocks()
  })

  it('renders without crashing with required props', () => {
    vi.mocked(global.fetch).mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => [],
    } as Response)
    const { container } = render(
      <BudgetPageClient role="ADMIN" sessionVenueId="v1" year={2026} month={7} />
    )
    expect(container).toBeTruthy()
  })

  it('renders for MANAGER role', () => {
    vi.mocked(global.fetch).mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => [],
    } as Response)
    const { container } = render(
      <BudgetPageClient role="MANAGER" sessionVenueId="v2" year={2026} month={1} />
    )
    expect(container).toBeTruthy()
  })

  it('loads the saved label, pin and closed day without a legacy prompt', async () => {
    render(<BudgetPageClient role="MANAGER" sessionVenueId="v1" year={2026} month={12} />)
    expect(await screen.findByLabelText('LABEL DAY 2')).toHaveValue('CHRISTMAS DAY — CLOSED')
    expect(screen.getByLabelText('PIN DAY 2')).toHaveValue('4300')
    expect(screen.getByLabelText('CLOSED DAY 3').getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByLabelText('PIN DAY 3')).toBeNull()
    expect(screen.queryByText(/SAVED REVENUE DIFFERS/)).toBeNull()
  })

  it('keeps every generated day on the $100 grid and shows a non-round target as variance', async () => {
    activePeriod = { ...clonePeriod(PERIOD), totalBudget: 30021 }
    render(<BudgetPageClient role="MANAGER" sessionVenueId="v1" year={2026} month={12} />)
    await screen.findByLabelText('LABEL DAY 1')

    // Stored amounts equal the regenerated grid, so the legacy prompt never shows.
    expect(screen.queryByText(/SAVED REVENUE DIFFERS/)).toBeNull()
    expect(screen.getByLabelText('PIN DAY 2')).toHaveValue('4300')
    // Every generated day is a $100 multiple; the $21 target difference is the
    // SUMMARY variance, never forced into an odd day.
    expect(screen.getByText('$25,700')).toBeTruthy()
    expect(screen.getByText('$4,300')).toBeTruthy()
    // TARGET and the REVENUE allocation row both show the target budget.
    expect(screen.getAllByText('$30,021').length).toBeGreaterThan(0)
    expect(screen.getByText('-$21')).toBeTruthy()
  })

  it('toggling CLOSED opens the modal, regenerates and SAVE sends isWorkingDay false, pinnedAmount null, zero revenue and closures', async () => {
    render(<BudgetPageClient role="MANAGER" sessionVenueId="v1" year={2026} month={12} />)
    await screen.findByLabelText('CLOSED DAY 1')

    fireEvent.click(screen.getByLabelText('CLOSED DAY 1'))
    // The modal opens first; the day is not staged until confirmed.
    expect(await screen.findByText('CLOSE DAY — 2026-12-01')).toBeTruthy()
    expect(screen.getByLabelText('CLOSED DAY 1').getAttribute('aria-pressed')).toBe('false')
    const budgetBox = screen.getByLabelText('AFFECT BUDGET') as HTMLInputElement
    expect(budgetBox.checked).toBe(true)
    expect(budgetBox.disabled).toBe(true)
    await screen.findByText('2 TASKS DUE ON THIS DAY WILL NOT BE REQUIRED.')

    fireEvent.click(screen.getByRole('button', { name: 'CLOSE DAY' }))
    await waitFor(() =>
      expect(screen.getByLabelText('CLOSED DAY 1').getAttribute('aria-pressed')).toBe('true'),
    )
    // The pin input disappears and the day shows zero revenue.
    expect(screen.queryByLabelText('PIN DAY 1')).toBeNull()

    fireEvent.click(screen.getByText('SAVE'))

    await waitFor(() => {
      const put = lastPut()
      expect(put).toBeTruthy()
      const body = JSON.parse(String(put![1]!.body))
      expect(body.days.find((d: { id: string }) => d.id === 'd1')).toEqual({
        id: 'd1', isWorkingDay: false, label: null, pinnedAmount: null,
      })
      expect(body.closures).toEqual([
        {
          date: '2026-12-01',
          label: null,
          areas: { tasks: true, calendar: true, roster: true, budget: true },
        },
      ])
      const revenueForClosed = body.allocations.find(
        (a: { budgetDayId: string; budgetCategoryId: string }) =>
          a.budgetDayId === 'd1' && a.budgetCategoryId === 'rev',
      )
      expect(revenueForClosed.amount).toBe(0)
    })

    // SAVE reloads the period before it reports SAVED, so waiting for the
    // terminal message keeps no load() in flight when the test ends. The reload
    // remounts the setup panel and fires its departments fetch again; wait for
    // that response to be consumed too (a real completion, not a call count).
    await waitFor(() => expect(screen.getByText('SAVED')).toBeTruthy())
    await waitForDepartmentsSettled()
  })

  it('deselecting an area in the modal stages the opt-out in the closures payload', async () => {
    render(<BudgetPageClient role="MANAGER" sessionVenueId="v1" year={2026} month={12} />)
    await screen.findByLabelText('CLOSED DAY 1')

    fireEvent.click(screen.getByLabelText('CLOSED DAY 1'))
    await screen.findByText('CLOSE DAY — 2026-12-01')
    fireEvent.click(screen.getByLabelText('AFFECT ROSTER'))
    fireEvent.change(screen.getByLabelText('CLOSED DAY LABEL'), { target: { value: 'OPERATIONAL' } })
    expect((screen.getByLabelText('AFFECT ROSTER') as HTMLInputElement).checked).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'CLOSE DAY' }))

    await waitFor(() =>
      expect(screen.getByLabelText('CLOSED DAY 1').getAttribute('aria-pressed')).toBe('true'),
    )
    expect(screen.getByLabelText('CLOSED DAY 1').getAttribute('title')).toContain('NOT AFFECTING: ROSTER')
    expect(screen.getByText('NOT AFFECTING: ROSTER')).toBeTruthy()

    fireEvent.click(screen.getByText('SAVE'))
    await waitFor(() => {
      const put = lastPut()
      expect(put).toBeTruthy()
      const body = JSON.parse(String(put![1]!.body))
      expect(body.closures).toEqual([
        {
          date: '2026-12-01',
          label: 'OPERATIONAL',
          areas: { tasks: true, calendar: true, roster: false, budget: true },
        },
      ])
      expect(body.days.find((d: { id: string }) => d.id === 'd1')).toMatchObject({
        isWorkingDay: false, label: 'OPERATIONAL',
      })
    })
    await waitFor(() => expect(screen.getByText('SAVED')).toBeTruthy())
    await waitForDepartmentsSettled()
  })

  it('reopening a closed day shows the reversal preview and saves it open without a closure payload', async () => {
    render(<BudgetPageClient role="MANAGER" sessionVenueId="v1" year={2026} month={12} />)
    await screen.findByLabelText('CLOSED DAY 3')

    fireEvent.click(screen.getByLabelText('CLOSED DAY 3'))
    expect(await screen.findByText('REOPEN DAY — 2026-12-03')).toBeTruthy()
    expect(screen.getByText(/SHIFTS AND TASK COMPLETIONS ARE KEPT/)).toBeTruthy()
    expect((screen.getByLabelText('AFFECT BUDGET') as HTMLInputElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'REOPEN DAY' }))

    await waitFor(() =>
      expect(screen.getByLabelText('CLOSED DAY 3').getAttribute('aria-pressed')).toBe('false'),
    )
    fireEvent.click(screen.getByText('SAVE'))
    await waitFor(() => {
      const put = lastPut()
      expect(put).toBeTruthy()
      const body = JSON.parse(String(put![1]!.body))
      expect(body.days.find((d: { id: string }) => d.id === 'd3')).toMatchObject({
        isWorkingDay: true,
        pinnedAmount: null,
        label: 'PUBLIC HOLIDAY',
      })
      expect(body.closures).toBeUndefined()
    })
    await waitFor(() => expect(screen.getByText('SAVED')).toBeTruthy())
    await waitForDepartmentsSettled()
  })

  it('SAVE sends a typed label and a cleared pin', async () => {
    render(<BudgetPageClient role="MANAGER" sessionVenueId="v1" year={2026} month={12} />)
    await screen.findByLabelText('LABEL DAY 1')

    fireEvent.change(screen.getByLabelText('LABEL DAY 1'), { target: { value: 'PRIVATE FUNCTION' } })
    fireEvent.change(screen.getByLabelText('PIN DAY 2'), { target: { value: '' } })
    expect(screen.getByLabelText('PIN DAY 2')).toHaveValue('')

    fireEvent.click(screen.getByText('SAVE'))
    await waitFor(() => {
      const put = lastPut()
      expect(put).toBeTruthy()
      const body = JSON.parse(String(put![1]!.body))
      expect(body.days.find((d: { id: string }) => d.id === 'd1')).toMatchObject({ label: 'PRIVATE FUNCTION' })
      expect(body.days.find((d: { id: string }) => d.id === 'd2')).toMatchObject({ pinnedAmount: null })
    })
    await waitFor(() => expect(screen.getByText('SAVED')).toBeTruthy())
    await waitForDepartmentsSettled()
  })

  it('typing a decimal pin keystroke by keystroke keeps the cents (not 125)', async () => {
    render(<BudgetPageClient role="MANAGER" sessionVenueId="v1" year={2026} month={12} />)
    const pin = await screen.findByLabelText('PIN DAY 1')

    for (const value of ['1', '12', '12.', '12.5']) {
      fireEvent.change(pin, { target: { value } })
      expect(pin).toHaveValue(value)
    }
    fireEvent.blur(pin)
    expect(pin).toHaveValue('12.5')
    expect(screen.getByText('$12.50')).toBeTruthy()

    fireEvent.click(screen.getByText('SAVE'))
    await waitFor(() => {
      const put = lastPut()
      expect(put).toBeTruthy()
      const body = JSON.parse(String(put![1]!.body))
      const day = body.days.find((d: { id: string }) => d.id === 'd1')
      expect(day.pinnedAmount).toBe(12.5)
    })
    await waitFor(() => expect(screen.getByText('SAVED')).toBeTruthy())
    await waitForDepartmentsSettled()
  })

  it('typing a pin regenerates and GENERATE sends the day payload', async () => {
    render(<BudgetPageClient role="MANAGER" sessionVenueId="v1" year={2026} month={12} />)
    const pin = await screen.findByLabelText('PIN DAY 1')
    fireEvent.change(pin, { target: { value: '5000' } })
    expect(pin).toHaveValue('5000')

    fireEvent.click(screen.getByText('GENERATE GRID'))
    await waitFor(() => {
      const put = lastPut()
      expect(put).toBeTruthy()
      const body = JSON.parse(String(put![1]!.body))
      expect(body.days.find((d: { id: string }) => d.id === 'd1')).toMatchObject({
        isWorkingDay: true, pinnedAmount: 5000,
      })
    })
    // GENERATE is terminal (no reload follows), so the message is the last write.
    await waitFor(() => expect(screen.getByText('GENERATED')).toBeTruthy())
  })

  it('prompts on legacy saved amounts and KEEP AS PINS persists them as exact pins', async () => {
    activePeriod = clonePeriod(LEGACY_PERIOD)
    render(<BudgetPageClient role="MANAGER" sessionVenueId="v1" year={2026} month={12} />)

    expect(await screen.findByText(/SAVED REVENUE DIFFERS FROM THE DAILY WEIGHTS ON 1 DAY/)).toBeTruthy()
    // SAVE and GENERATE are blocked until the manager chooses.
    expect(screen.getByRole('button', { name: 'SAVE' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'GENERATE GRID' })).toBeDisabled()
    expect(screen.getByText('CHOOSE KEEP AS PINS OR REGENERATE BEFORE SAVING.')).toBeTruthy()

    fireEvent.click(screen.getByText('KEEP AS PINS'))

    await waitFor(() => {
      const put = lastPut()
      expect(put).toBeTruthy()
      const body = JSON.parse(String(put![1]!.body))
      expect(body.days.find((d: { id: string }) => d.id === 'd1')).toMatchObject({
        pinnedAmount: 12000, label: 'LEGACY DAY',
      })
      const d1Alloc = body.allocations.find((a: { budgetDayId: string }) => a.budgetDayId === 'd1')
      expect(d1Alloc).toMatchObject({ amount: 12000, note: 'legacy note' })
    })

    // Persisted immediately, so the reloaded month does not prompt again.
    expect(activePeriod.days.find((d) => d.id === 'd1')?.pinnedAmount).toBe(12000)
    await waitFor(() => expect(screen.queryByText(/SAVED REVENUE DIFFERS/)).toBeNull())
    expect(screen.getByLabelText('PIN DAY 1')).toHaveValue('12000')
    // KEEP AS PINS reloads before its terminal message, then the panel remounts.
    await waitFor(() => expect(screen.getByText('SAVED LEGACY AMOUNTS AS PINS')).toBeTruthy())
    await waitForDepartmentsSettled()
  })

  it('prompts on legacy saved amounts and REGENERATE persists the grid, labels and notes', async () => {
    activePeriod = clonePeriod(LEGACY_PERIOD)
    render(<BudgetPageClient role="MANAGER" sessionVenueId="v1" year={2026} month={12} />)

    expect(await screen.findByText(/SAVED REVENUE DIFFERS/)).toBeTruthy()
    fireEvent.click(screen.getByText('REGENERATE'))

    await waitFor(() => {
      const put = lastPut()
      expect(put).toBeTruthy()
      const body = JSON.parse(String(put![1]!.body))
      expect(body.days.find((d: { id: string }) => d.id === 'd1')).toMatchObject({
        pinnedAmount: null, label: 'LEGACY DAY',
      })
      const d1Alloc = body.allocations.find((a: { budgetDayId: string }) => a.budgetDayId === 'd1')
      expect(d1Alloc).toMatchObject({ amount: 15000, note: 'legacy note' })
    })

    expect(activePeriod.allocations.find((a) => a.budgetDayId === 'd1')?.amount).toBe(15000)
    await waitFor(() => expect(screen.queryByText(/SAVED REVENUE DIFFERS/)).toBeNull())
    // REGENERATE reloads before its terminal message, then the panel remounts.
    await waitFor(() => expect(screen.getByText('REGENERATED FROM WEIGHTS')).toBeTruthy())
    await waitForDepartmentsSettled()
  })

  it('a failed legacy save keeps the error and the prompt so nothing is overwritten', async () => {
    activePeriod = clonePeriod(LEGACY_PERIOD)
    putFails = true
    render(<BudgetPageClient role="MANAGER" sessionVenueId="v1" year={2026} month={12} />)

    expect(await screen.findByText(/SAVED REVENUE DIFFERS/)).toBeTruthy()
    fireEvent.click(screen.getByText('KEEP AS PINS'))

    await waitFor(() => expect(screen.getByText('SAVE FAILED')).toBeTruthy())
    expect(screen.getByText(/SAVED REVENUE DIFFERS/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'SAVE' })).toBeDisabled()
    expect(activePeriod.days.find((d) => d.id === 'd1')?.pinnedAmount).toBeNull()
  })

  it('manually pinning every differing day clears the prompt', async () => {
    activePeriod = clonePeriod(LEGACY_PERIOD)
    render(<BudgetPageClient role="MANAGER" sessionVenueId="v1" year={2026} month={12} />)

    expect(await screen.findByText(/SAVED REVENUE DIFFERS/)).toBeTruthy()
    // Pin the flagged day to its stored amount; the changed remainder then makes
    // d2 differ, so pin it too. Both are stored amounts.
    fireEvent.change(screen.getByLabelText('PIN DAY 1'), { target: { value: '12000' } })
    fireEvent.blur(screen.getByLabelText('PIN DAY 1'))
    fireEvent.change(screen.getByLabelText('PIN DAY 2'), { target: { value: '15000' } })
    fireEvent.blur(screen.getByLabelText('PIN DAY 2'))

    await waitFor(() => expect(screen.queryByText(/SAVED REVENUE DIFFERS/)).toBeNull())
    expect(screen.getByRole('button', { name: 'SAVE' })).not.toBeDisabled()
  })

  it('GENERATE persists the regenerated allocations so a reload does not re-prompt', async () => {
    activePeriod = clonePeriod(LEGACY_PERIOD)
    const view = render(<BudgetPageClient role="MANAGER" sessionVenueId="v1" year={2026} month={12} />)

    expect(await screen.findByText(/SAVED REVENUE DIFFERS/)).toBeTruthy()
    fireEvent.click(screen.getByText('REGENERATE'))
    await waitFor(() => expect(screen.queryByText(/SAVED REVENUE DIFFERS/)).toBeNull())

    // Unsaved pin edit, then GENERATE.
    const pin = screen.getByLabelText('PIN DAY 1')
    for (const value of ['1', '10', '100', '1000']) fireEvent.change(pin, { target: { value } })
    fireEvent.blur(pin)
    expect(screen.queryByText(/SAVED REVENUE DIFFERS/)).toBeNull()

    fireEvent.click(screen.getByText('GENERATE GRID'))
    await waitFor(() => {
      const put = lastPut()
      expect(put).toBeTruthy()
      const body = JSON.parse(String(put![1]!.body))
      expect(body.allocations).toBeTruthy()
      expect(body.allocations.find((a: { budgetDayId: string }) => a.budgetDayId === 'd1').amount).toBe(1000)
      expect(body.allocations.find((a: { budgetDayId: string }) => a.budgetDayId === 'd2').amount).toBe(29000)
    })
    await waitFor(() => expect(screen.getByText('GENERATED')).toBeTruthy())

    // Simulate a full reload: the persisted allocations must match the grid.
    view.unmount()
    render(<BudgetPageClient role="MANAGER" sessionVenueId="v1" year={2026} month={12} />)
    expect(await screen.findByLabelText('PIN DAY 1')).toHaveValue('1000')
    expect(screen.queryByText(/SAVED REVENUE DIFFERS/)).toBeNull()
    await waitForDepartmentsSettled()
  })

  it('does not prompt when the month has no stored allocations', async () => {
    activePeriod = { ...clonePeriod(PERIOD), allocations: [] }
    render(<BudgetPageClient role="MANAGER" sessionVenueId="v1" year={2026} month={12} />)
    await screen.findByLabelText('CLOSED DAY 1')
    expect(screen.queryByText(/SAVED REVENUE DIFFERS/)).toBeNull()
  })
})
