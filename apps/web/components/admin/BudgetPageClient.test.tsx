import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}))

import { BudgetPageClient } from '@/components/admin/BudgetPageClient'

const PERIOD = {
  id: 'p1',
  year: 2026,
  month: 12,
  totalBudget: 30000,
  dailyWeights: { mon: 15, tue: 15, wed: 15, thu: 15, fri: 15, sat: 15, sun: 10 },
  categories: [{ id: 'rev', name: 'REVENUE', departmentId: null, percentage: 100 }],
  days: [
    { id: 'd1', date: '2026-12-01T00:00:00.000Z', isWorkingDay: true, label: null, pinnedAmount: null },
    { id: 'd2', date: '2026-12-02T00:00:00.000Z', isWorkingDay: true, label: 'CHRISTMAS DAY — CLOSED', pinnedAmount: 4321 },
    { id: 'd3', date: '2026-12-03T00:00:00.000Z', isWorkingDay: false, label: 'PUBLIC HOLIDAY', pinnedAmount: null },
  ],
  allocations: [
    { budgetDayId: 'd1', budgetCategoryId: 'rev', amount: 15000, note: null },
    { budgetDayId: 'd2', budgetCategoryId: 'rev', amount: 4321, note: null },
    { budgetDayId: 'd3', budgetCategoryId: 'rev', amount: 0, note: null },
  ],
}

function ok(body: unknown) {
  return Promise.resolve({ ok: true, json: async () => body } as Response)
}

type FetchCall = [RequestInfo | URL, RequestInit | undefined]

let fetchCalls: FetchCall[]

function installFetch() {
  fetchCalls = []
  vi.spyOn(global, 'fetch').mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    fetchCalls.push([input, init])
    const url = String(input)
    if (url.startsWith('/api/admin/budget?')) return ok({ period: PERIOD, events: null })
    if (url.startsWith('/api/admin/departments')) return ok([])
    if (url.startsWith('/api/admin/budget/p1') && init?.method === 'PUT') return ok({ period: PERIOD })
    return ok([])
  })
}

describe('BudgetPageClient', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    installFetch()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('renders without crashing with required props', () => {
    vi.mocked(global.fetch).mockResolvedValue({
      ok: true,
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
      json: async () => [],
    } as Response)
    const { container } = render(
      <BudgetPageClient role="MANAGER" sessionVenueId="v2" year={2026} month={1} />
    )
    expect(container).toBeTruthy()
  })

  it('loads the saved label, pin and closed day', async () => {
    render(<BudgetPageClient role="MANAGER" sessionVenueId="v1" year={2026} month={12} />)
    expect(await screen.findByLabelText('LABEL DAY 2')).toHaveValue('CHRISTMAS DAY — CLOSED')
    expect(screen.getByLabelText('PIN DAY 2')).toHaveValue(4321)
    expect(screen.getByLabelText('CLOSED DAY 3').getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByLabelText('PIN DAY 3')).toBeNull()
  })

  it('toggling CLOSED regenerates and SAVE sends isWorkingDay false, pinnedAmount null and zero revenue', async () => {
    render(<BudgetPageClient role="MANAGER" sessionVenueId="v1" year={2026} month={12} />)
    await screen.findByLabelText('CLOSED DAY 1')

    fireEvent.click(screen.getByLabelText('CLOSED DAY 1'))
    expect(screen.getByLabelText('CLOSED DAY 1').getAttribute('aria-pressed')).toBe('true')
    // The pin input disappears and the day shows zero revenue.
    expect(screen.queryByLabelText('PIN DAY 1')).toBeNull()

    fireEvent.click(screen.getByText('SAVE'))

    await waitFor(() => {
      const put = fetchCalls.find(
        ([url, init]) => String(url).startsWith('/api/admin/budget/p1') && init?.method === 'PUT',
      )
      expect(put).toBeTruthy()
      const body = JSON.parse(String(put![1]!.body))
      expect(body.days.find((d: { id: string }) => d.id === 'd1')).toEqual({
        id: 'd1', isWorkingDay: false, label: null, pinnedAmount: null,
      })
      const revenueForClosed = body.allocations.find(
        (a: { budgetDayId: string; budgetCategoryId: string }) =>
          a.budgetDayId === 'd1' && a.budgetCategoryId === 'rev',
      )
      expect(revenueForClosed.amount).toBe(0)
    })

    // SAVE reloads the period, which remounts the setup panel and fires its
    // departments fetch again. Let that settle while fetch is still mocked so
    // no real request escapes after the test (and the mocks are restored).
    await waitFor(() => {
      const departmentCalls = fetchCalls.filter(([url]) => String(url).startsWith('/api/admin/departments'))
      expect(departmentCalls.length).toBeGreaterThanOrEqual(2)
    })
  })

  it('typing a pin regenerates and GENERATE sends the day payload', async () => {
    render(<BudgetPageClient role="MANAGER" sessionVenueId="v1" year={2026} month={12} />)
    const pin = await screen.findByLabelText('PIN DAY 1')
    fireEvent.change(pin, { target: { value: '5000' } })
    expect(pin).toHaveValue(5000)

    fireEvent.click(screen.getByText('GENERATE GRID'))
    await waitFor(() => {
      const put = fetchCalls.find(
        ([url, init]) => String(url).startsWith('/api/admin/budget/p1') && init?.method === 'PUT',
      )
      expect(put).toBeTruthy()
      const body = JSON.parse(String(put![1]!.body))
      expect(body.days.find((d: { id: string }) => d.id === 'd1')).toMatchObject({
        isWorkingDay: true, pinnedAmount: 5000,
      })
    })
  })
})
