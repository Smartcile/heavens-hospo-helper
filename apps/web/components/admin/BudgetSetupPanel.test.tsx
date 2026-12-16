import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup, waitFor } from '@testing-library/react'
import { BudgetSetupPanel } from '@/components/admin/BudgetSetupPanel'

type Props = Parameters<typeof BudgetSetupPanel>[0]

function baseProps(overrides: Partial<Props> = {}): Props {
  return {
    role: 'MANAGER',
    selectedVenueId: 'v1',
    periodId: 'p1',
    totalBudget: 30000,
    dailyWeights: { mon: 15, tue: 15, wed: 15, thu: 15, fri: 15, sat: 15, sun: 10 },
    savedBreakdowns: [],
    budgetStats: null,
    onDepartmentsLoad: vi.fn(),
    onPeriodCreated: vi.fn(),
    onUpdateTotal: vi.fn(),
    onUpdateWeights: vi.fn(),
    onUpdateCategories: vi.fn(),
    onGenerate: vi.fn(),
    onOpenSyncModal: vi.fn(),
    onSave: vi.fn(),
    onDelete: vi.fn(),
    generating: false,
    saving: false,
    message: '',
    year: 2026,
    month: 12,
    ...overrides,
  }
}

function response(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body,
  } as Response
}

describe('BudgetSetupPanel departments lookup', () => {
  afterEach(() => {
    // Unmount before restoring the real fetch, so a pending lookup can never
    // escape to the Node fetch with a relative URL after the mocks are gone.
    cleanup()
    vi.restoreAllMocks()
  })

  it('loads the venue departments once and reports them', async () => {
    const departments = [{ id: 'dept-1', name: 'KITCHEN', venueId: 'v1' }]
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(response(departments))
    const onDepartmentsLoad = vi.fn()

    render(<BudgetSetupPanel {...baseProps({ onDepartmentsLoad })} />)

    await waitFor(() => expect(onDepartmentsLoad).toHaveBeenCalledWith(departments))
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(String(fetchSpy.mock.calls[0][0])).toBe('/api/admin/departments?venueId=v1')
  })

  it('aborts on unmount and ignores a response that resolves afterwards', async () => {
    let resolveJson!: (departments: unknown) => void
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue({
      ...response(null),
      json: () => new Promise((resolve) => { resolveJson = resolve }),
    } as Response)
    const onDepartmentsLoad = vi.fn()

    const { unmount } = render(<BudgetSetupPanel {...baseProps({ onDepartmentsLoad })} />)
    await waitFor(() => expect(typeof resolveJson).toBe('function'))

    const signal = (fetchSpy.mock.calls[0][1] as RequestInit).signal
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(signal!.aborted).toBe(false)

    unmount()
    expect(signal!.aborted).toBe(true)
    resolveJson([{ id: 'dept-1', name: 'KITCHEN', venueId: 'v1' }])

    // Flush the resolved json() and its .then() continuation.
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(onDepartmentsLoad).not.toHaveBeenCalled()
  })

  it('swallows a rejected lookup after unmount instead of leaking an unhandled rejection', async () => {
    let rejectFetch!: (reason?: unknown) => void
    vi.spyOn(global, 'fetch').mockImplementation(
      () => new Promise<Response>((_resolve, reject) => { rejectFetch = reject }),
    )
    const onDepartmentsLoad = vi.fn()

    const { unmount } = render(<BudgetSetupPanel {...baseProps({ onDepartmentsLoad })} />)
    unmount()
    rejectFetch(new TypeError('Failed to parse URL from /api/admin/departments?venueId=v1'))

    // Without the effect's .catch this rejection would be unhandled and Vitest
    // would fail the file, not just this test.
    await Promise.resolve()
    await Promise.resolve()
    expect(onDepartmentsLoad).not.toHaveBeenCalled()
  })
})
