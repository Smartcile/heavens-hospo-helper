import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AvailabilityLocksModal } from '@/components/admin/AvailabilityLocksModal'
import { formatDateDayDMY } from '@/lib/date-nav'

const monday = '2026-12-07'
const week2 = '2026-12-14'

const lockedData = {
  venueId: 'v1',
  today: monday,
  timezone: 'Pacific/Auckland',
  from: monday,
  to: '2027-03-07',
  status: 'ALL',
  staff: [{ id: 'st1', name: 'TAYLOR REED' }],
  rows: [
    {
      id: 'a1', staffId: 'st1', staffName: 'TAYLOR REED', date: monday,
      type: 'AVAILABLE', isAllDay: true, windows: [], status: 'APPROVED',
      lockedAt: '2026-12-01T01:00:00.000Z', lockedById: 'm1', lockedByName: 'SAM LEE',
      lockedReason: 'PHONE', seriesId: 's1', seriesStartDate: monday, seriesEndDate: week2,
    },
    {
      id: 'a2', staffId: 'st1', staffName: 'TAYLOR REED', date: week2,
      type: 'UNAVAILABLE', isAllDay: true, windows: [], status: 'PENDING',
      lockedAt: '2026-12-02T01:00:00.000Z', lockedById: 'm1', lockedByName: 'SAM LEE',
      lockedReason: null, seriesId: null, seriesStartDate: null, seriesEndDate: null,
    },
  ],
  series: [{ id: 's1', staffId: 'st1', startDate: monday, endDate: week2, count: 1 }],
  events: [
    {
      id: 'e1', staffId: 'st1', staffName: 'TAYLOR REED', date: monday, action: 'LOCK',
      actorId: 'm1', actorName: 'SAM LEE', reason: 'PHONE', createdAt: '2026-12-01T01:00:00.000Z',
    },
    {
      id: 'e2', staffId: 'st1', staffName: 'TAYLOR REED', date: monday, action: 'UNLOCK',
      actorId: 'm1', actorName: 'SAM LEE', reason: null, createdAt: '2026-12-02T01:00:00.000Z',
    },
  ],
  counts: { total: 2, pending: 1, approved: 1, declined: 0, people: 1, series: 1, standalone: 1 },
  eventCounts: { total: 2, locks: 1, unlocks: 1 },
  truncated: false,
}

function mockLocks(data: unknown = lockedData) {
  return vi.spyOn(global, 'fetch').mockImplementation(async (_url: unknown, init?: RequestInit) => {
    if (init?.method === 'POST') {
      return { ok: true, status: 200, json: async () => ({ success: true, unlocked: [monday], count: 1 }) } as Response
    }
    return { ok: true, status: 200, json: async () => data } as Response
  })
}

describe('AvailabilityLocksModal', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('renders the locked days grouped by person with series context and history', async () => {
    mockLocks()
    render(
      <AvailabilityLocksModal
        isOpen
        onClose={vi.fn()}
        venueId="v1"
        canEdit
        onOpenDay={vi.fn()}
      />,
    )

    expect(await screen.findAllByText('TAYLOR REED')).toBeDefined()
    expect(screen.getByText(formatDateDayDMY(monday))).toBeDefined()
    expect(screen.getByText(formatDateDayDMY(week2))).toBeDefined()
    expect(screen.getByText('SERIES DAY')).toBeDefined()
    expect(screen.getAllByText(/LOCKED BY SAM LEE/).length).toBe(2)
    expect(screen.getByText(/REASON: PHONE/)).toBeDefined()
    // One day has history; the other predates it and shows LOCKED SINCE.
    expect(screen.getByText(/LOCKED 1× · LAST UNLOCKED 02-12-2026 BY SAM LEE/)).toBeDefined()
    expect(screen.getByText('LOCKED SINCE 02-12-2026')).toBeDefined()
    expect(screen.getAllByText('APPROVED').length).toBeGreaterThan(0)
    expect(screen.getAllByText('PENDING').length).toBeGreaterThan(0)
  })

  it('applies the status/series/staff filters to the view and query', async () => {
    const spy = mockLocks()
    render(
      <AvailabilityLocksModal isOpen onClose={vi.fn()} venueId="v1" canEdit onOpenDay={vi.fn()} />,
    )

    await screen.findAllByText('TAYLOR REED')
    fireEvent.change(screen.getByLabelText('Filter locks by status'), { target: { value: 'PENDING' } })

    await waitFor(() => {
      expect(spy.mock.calls.some((c) => String(c[0]).includes('status=PENDING'))).toBe(true)
    })
    // The client filter keeps it instant while the refetch lands.
    await waitFor(() => {
      expect(screen.queryByText('SERIES DAY')).toBeNull()
    })

    fireEvent.change(screen.getByLabelText('Filter locks by series'), { target: { value: 'STANDALONE' } })
    expect(screen.getByText(formatDateDayDMY(week2))).toBeDefined()
  })

  it('unlocks a multi-selection through the bulk route', async () => {
    const spy = mockLocks()
    render(
      <AvailabilityLocksModal isOpen onClose={vi.fn()} venueId="v1" canEdit onOpenDay={vi.fn()} />,
    )

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByLabelText(`Select locked day ${monday}`))
    fireEvent.click(screen.getByLabelText(`Select locked day ${week2}`))
    fireEvent.click(screen.getByText('UNLOCK SELECTED (2)'))

    await waitFor(() => {
      const post = spy.mock.calls.find((c) =>
        String(c[0]).includes('/api/admin/availability/locks/unlock') &&
        (c[1] as RequestInit | undefined)?.method === 'POST')
      expect(post).toBeDefined()
      expect(JSON.parse((post![1] as RequestInit).body as string)).toEqual({ venueId: 'v1', ids: ['a1', 'a2'] })
    })
    expect(await screen.findByText('1 DAY UNLOCKED')).toBeDefined()
  })

  it('hides every unlock action without the edit grant', async () => {
    mockLocks()
    render(
      <AvailabilityLocksModal isOpen onClose={vi.fn()} venueId="v1" canEdit={false} onOpenDay={vi.fn()} />,
    )

    await screen.findAllByText('TAYLOR REED')
    expect(screen.queryByText(/UNLOCK SELECTED/)).toBeNull()
    expect(screen.queryByLabelText(`Select locked day ${monday}`)).toBeNull()
    expect(screen.queryByRole('button', { name: 'UNLOCK' })).toBeNull()
    // OPEN always stays available.
    expect(screen.getAllByText('OPEN').length).toBeGreaterThan(0)
  })

  it('shows every lock/unlock event on the HISTORY tab', async () => {
    mockLocks()
    render(
      <AvailabilityLocksModal isOpen onClose={vi.fn()} venueId="v1" canEdit onOpenDay={vi.fn()} />,
    )

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('HISTORY (2)'))

    expect(await screen.findByText('LOCK')).toBeDefined()
    expect(screen.getByText('UNLOCK')).toBeDefined()
    expect(screen.getAllByText(/BY SAM LEE/).length).toBeGreaterThan(0)
    expect(screen.getByText('REASON: PHONE')).toBeDefined()
  })

  it('opens the day editor for a row', async () => {
    const onOpenDay = vi.fn()
    const onClose = vi.fn()
    mockLocks()
    render(
      <AvailabilityLocksModal isOpen onClose={onClose} venueId="v1" canEdit onOpenDay={onOpenDay} />,
    )

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getAllByText('OPEN')[0])
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onOpenDay).toHaveBeenCalledWith(expect.objectContaining({ id: 'a1' }))
  })
})
