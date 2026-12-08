import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { TimeOffToProcessModal, type LeaveProcessedRow } from '@/components/admin/TimeOffToProcessModal'

function row(over: Partial<LeaveProcessedRow> = {}): LeaveProcessedRow {
  return {
    id: 'a1',
    staffId: 'st1',
    date: '2026-10-15',
    type: 'UNAVAILABLE',
    isAllDay: true,
    startTime: null,
    endTime: null,
    windows: [],
    status: 'APPROVED',
    timeOff: true,
    notes: null,
    reason: null,
    reviewNote: null,
    seriesId: null,
    seriesEndDate: null,
    lockedAt: null,
    lockedById: null,
    lockedReason: null,
    declinedAt: null,
    leaveProcessedAt: null,
    leaveProcessedById: null,
    leaveProcessedNote: null,
    staffName: 'ANN LEE',
    processedByName: null,
    ...over,
  } as LeaveProcessedRow
}

const payload = {
  venueId: 'v1',
  today: '2026-10-10',
  timezone: 'Pacific/Auckland',
  from: '2026-07-13',
  to: '2027-01-08',
  staff: [{ id: 'st1', name: 'ANN LEE' }],
  rows: [
    row(),
    row({
      id: 'a2',
      date: '2026-10-22',
      seriesId: 's1',
      leaveProcessedAt: '2026-10-23T01:00:00.000Z',
      leaveProcessedById: 'u1',
      leaveProcessedNote: 'PAY RUN 44',
      processedByName: 'JO MANAGER',
    }),
  ],
  counts: { total: 2, toProcess: 1, processed: 1 },
  truncated: false,
}

function mockFetch(data: unknown = payload) {
  return vi.spyOn(global, 'fetch').mockImplementation(async (url: unknown, init?: RequestInit) => {
    if (init?.method === 'PATCH') {
      return { ok: true, status: 200, json: async () => ({ success: true }) } as Response
    }
    if (String(url).includes('/time-off') && String(url).includes('processed=PROCESSED')) {
      return { ok: true, status: 200, json: async () => ({ ...payload, rows: [payload.rows[1]] }) } as Response
    }
    return { ok: true, status: 200, json: async () => data } as Response
  })
}

function renderModal(props: Partial<Parameters<typeof TimeOffToProcessModal>[0]> = {}) {
  const onClose = vi.fn()
  const onOpenDay = vi.fn()
  const onChanged = vi.fn()
  render(
    <TimeOffToProcessModal
      isOpen
      onClose={onClose}
      venueId="v1"
      onOpenDay={onOpenDay}
      onChanged={onChanged}
      {...props}
    />,
  )
  return { onClose, onOpenDay, onChanged }
}

describe('TimeOffToProcessModal', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('lists approved leave with its leave windows, state and processed note', async () => {
    mockFetch()
    renderModal()

    expect(await screen.findAllByText('ANN LEE')).toBeDefined()
    expect(screen.getAllByText('TO PROCESS').length).toBeGreaterThan(0)
    expect(screen.getByText(/PAY RUN 44/)).toBeDefined()
    expect(screen.getByText(/1 TO PROCESS/)).toBeDefined()
    expect(screen.getByText(/1 PROCESSED/)).toBeDefined()
    expect(screen.getByText('MARK PROCESSED')).toBeDefined()
  })

  it('marks a day processed with the optional note via the day PATCH', async () => {
    const spy = mockFetch()
    const { onChanged } = renderModal()

    await screen.findAllByText('ANN LEE')
    fireEvent.click(screen.getByText('MARK PROCESSED'))
    fireEvent.change(screen.getByLabelText('Pay or external entry note'), { target: { value: 'PAY RUN 45' } })
    fireEvent.click(screen.getByText('CONFIRM'))

    await waitFor(() => {
      const patch = spy.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'PATCH')
      expect(patch).toBeDefined()
      expect(String(patch![0])).toContain('/api/admin/availability/a1')
      expect(JSON.parse((patch![1] as RequestInit).body as string)).toEqual({
        leaveProcessed: true,
        leaveProcessedNote: 'PAY RUN 45',
      })
    })
    expect(onChanged).toHaveBeenCalled()
  })

  it('requires a confirmation before undoing a processed day', async () => {
    const spy = mockFetch()
    renderModal()

    await screen.findAllByText('ANN LEE')
    fireEvent.click(screen.getByText('UNDO'))
    expect(screen.getByText('PUT THIS DAY BACK ON THE LIST?')).toBeDefined()
    expect(spy.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === 'PATCH')).toBe(false)

    fireEvent.click(screen.getByText('CONFIRM UNDO'))

    await waitFor(() => {
      const patch = spy.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'PATCH')
      expect(JSON.parse((patch![1] as RequestInit).body as string)).toEqual({
        leaveProcessed: false,
        leaveProcessedNote: null,
      })
    })
  })

  it('opens the day editor without writing anything', async () => {
    const spy = mockFetch()
    const { onOpenDay } = renderModal()

    await screen.findAllByText('ANN LEE')
    fireEvent.click(screen.getAllByText('OPEN')[0])

    expect(onOpenDay).toHaveBeenCalledWith(expect.objectContaining({ id: 'a1', staffId: 'st1', date: '2026-10-15' }))
    expect(spy.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === 'PATCH')).toBe(false)
  })

  it('hides the actions for a view-only manager but still lists the days', async () => {
    mockFetch()
    renderModal({ canEdit: false })

    expect(await screen.findAllByText('ANN LEE')).toBeDefined()
    expect(screen.queryByText('MARK PROCESSED')).toBeNull()
    expect(screen.queryByText('UNDO')).toBeNull()
    expect(screen.getAllByText('OPEN').length).toBeGreaterThan(0)
  })

  it('refetches with the processed filter', async () => {
    const spy = mockFetch()
    renderModal()

    await screen.findAllByText('ANN LEE')
    fireEvent.change(screen.getByLabelText('Filter time off by processed state'), { target: { value: 'PROCESSED' } })

    await waitFor(() => {
      const urls = spy.mock.calls.map((c) => String(c[0]))
      expect(urls.some((u) => u.includes('processed=PROCESSED'))).toBe(true)
    })
    // The processed-row view only shows the processed badge, no MARK PROCESSED.
    await waitFor(() => expect(screen.queryByText('MARK PROCESSED')).toBeNull())
  })

  it('resets the state filter and range when reopened', async () => {
    mockFetch()
    const onClose = vi.fn()
    const { rerender } = render(<TimeOffToProcessModal isOpen onClose={onClose} venueId="v1" />)

    await screen.findAllByText('ANN LEE')
    fireEvent.change(screen.getByLabelText('Filter time off by processed state'), { target: { value: 'ALL' } })
    fireEvent.change(screen.getByLabelText('Filter time off by date range'), { target: { value: 'PAST_30' } })
    expect((screen.getByLabelText('Filter time off by processed state') as HTMLSelectElement).value).toBe('ALL')

    rerender(<TimeOffToProcessModal isOpen={false} onClose={onClose} venueId="v1" />)
    rerender(<TimeOffToProcessModal isOpen onClose={onClose} venueId="v1" />)

    await waitFor(() => {
      expect((screen.getByLabelText('Filter time off by processed state') as HTMLSelectElement).value).toBe('TO_PROCESS')
      expect((screen.getByLabelText('Filter time off by date range') as HTMLSelectElement).value).toBe('SPAN_180')
    })
  })
})
