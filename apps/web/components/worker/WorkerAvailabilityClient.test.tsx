import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))

import { WorkerAvailabilityClient } from '@/components/worker/WorkerAvailabilityClient'
import { formatDateDMY, localDayKey, parseDay, shiftDay } from '@/lib/date-nav'
import { DEFAULT_AVAILABILITY_PRESET_SECTIONS } from '@/lib/availability'

const todayKey = localDayKey()
const payload = {
  employmentType: 'CASUAL',
  lockDays: 0,
  today: todayKey,
  presets: DEFAULT_AVAILABILITY_PRESET_SECTIONS,
  entries: [
    {
      id: 'a1', date: todayKey, type: 'AVAILABLE', isAllDay: true, startTime: null, endTime: null,
      windows: [], status: 'APPROVED', timeOff: false, notes: null, reason: null, reviewNote: null,
      seriesId: null, seriesEndDate: null, lockedAt: null, lockedById: null, lockedReason: null,
    },
  ],
  series: [],
  requests: [],
}

function useMonthView() {
  window.sessionStorage.setItem('hospo-worker-availability-view', 'month')
}

describe('WorkerAvailabilityClient', () => {
  beforeEach(() => { window.sessionStorage.clear() })
  afterEach(() => { vi.restoreAllMocks() })

  it('renders the calendar, legend, view toggle and casual hint', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue({ ok: true, status: 200, json: async () => payload } as Response)

    render(<WorkerAvailabilityClient />)

    expect(await screen.findByText('MY AVAILABILITY')).toBeDefined()
    expect(screen.getByText('month')).toBeDefined()
    expect(screen.getByText('week')).toBeDefined()
    expect(screen.getByText('Available')).toBeDefined()
    expect(screen.getByText('Unavailable')).toBeDefined()
    expect(screen.getByText('Unset')).toBeDefined()
    expect(screen.getByText(/TAP THE DAYS YOU CAN WORK/)).toBeDefined()
  })

  it('saves an all-day UNAVAILABLE day with the new payload shape', async () => {
    useMonthView()
    const spy = vi.spyOn(global, 'fetch').mockImplementation(async (_url: unknown, init?: RequestInit) => {
      if (init?.method === 'POST') return { ok: true, status: 200, json: async () => ({ mode: 'SAVED', skipped: [] }) } as Response
      return { ok: true, status: 200, json: async () => payload } as Response
    })

    render(<WorkerAvailabilityClient />)
    await screen.findByText('MY AVAILABILITY')

    fireEvent.click(screen.getByText(String(parseDay(todayKey).getUTCDate())))
    fireEvent.click(await screen.findByText('UNAVAILABLE'))
    fireEvent.click(screen.getByRole('button', { name: /^SAVE/ }))

    await waitFor(() => {
      const post = spy.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'POST')
      expect(post).toBeDefined()
      const body = JSON.parse((post![1] as RequestInit).body as string)
      expect(body.date).toBe(todayKey)
      expect(body.availability.type).toBe('UNAVAILABLE')
      expect(body.availability.isAllDay).toBe(true)
    })
  })

  it('sends a time-off request tick in the payload', async () => {
    useMonthView()
    const spy = vi.spyOn(global, 'fetch').mockImplementation(async (_url: unknown, init?: RequestInit) => {
      if (init?.method === 'POST') return { ok: true, status: 200, json: async () => ({ mode: 'REQUEST', requestId: 'r1', skipped: [] }) } as Response
      return { ok: true, status: 200, json: async () => payload } as Response
    })

    render(<WorkerAvailabilityClient />)
    await screen.findByText('MY AVAILABILITY')

    fireEvent.click(screen.getByText(String(parseDay(todayKey).getUTCDate())))
    fireEvent.click(await screen.findByText('TIME OFF REQUEST'))
    fireEvent.click(screen.getByRole('button', { name: /^SAVE/ }))

    await waitFor(() => {
      const post = spy.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'POST')
      const body = JSON.parse((post![1] as RequestInit).body as string)
      expect(body.availability.timeOff).toBe(true)
      // A fully available day flips to UNAVAILABLE when leave is ticked (#266).
      expect(body.availability.type).toBe('UNAVAILABLE')
      expect(body.availability.isAllDay).toBe(true)
    })
    expect(await screen.findByText(/EDIT REQUEST SENT/)).toBeDefined()
  })

  it('shows the server message when time off blocks no time (#266)', async () => {
    useMonthView()
    vi.spyOn(global, 'fetch').mockImplementation(async (_url: unknown, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return {
          ok: false,
          status: 400,
          json: async () => ({ error: 'TIME OFF MUST BLOCK SOME OF THE DAY — UNTICK TIME OFF OR MARK TIME UNAVAILABLE' }),
        } as Response
      }
      return { ok: true, status: 200, json: async () => payload } as Response
    })

    render(<WorkerAvailabilityClient />)
    await screen.findByText('MY AVAILABILITY')

    fireEvent.click(screen.getByText(String(parseDay(todayKey).getUTCDate())))
    fireEvent.click(await screen.findByText('TIME OFF REQUEST'))
    fireEvent.click(screen.getByRole('button', { name: /^SAVE/ }))

    expect(await screen.findByText(/TIME OFF MUST BLOCK SOME OF THE DAY/)).toBeDefined()
  })

  it('lists pending requests, shows the note and cancels one', async () => {
    const withRequest = {
      ...payload,
      requests: [{
        id: 'r1', date: todayKey, scope: 'THIS', action: 'CLEAR', seriesId: null,
        reason: 'FAMILY',
        payload: { availability: { notes: 'FAMILY' } },
      }],
    }
    const spy = vi.spyOn(global, 'fetch').mockImplementation(async (_url: unknown, init?: RequestInit) => {
      if (init?.method === 'DELETE') return { ok: true, status: 200, json: async () => ({ success: true }) } as Response
      return { ok: true, status: 200, json: async () => withRequest } as Response
    })

    render(<WorkerAvailabilityClient />)
    await screen.findByText('MY AVAILABILITY')

    expect(screen.getByText('WAITING FOR A MANAGER')).toBeDefined()
    // A CLEAR request reads as a cancel request to the worker.
    expect(screen.getByText(/CANCEL · JUST THIS DAY/)).toBeDefined()
    expect(screen.getByText('NOTE: FAMILY')).toBeDefined()
    fireEvent.click(screen.getByText('CANCEL REQUEST'))

    await waitFor(() => {
      const del = spy.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'DELETE')
      expect(del).toBeDefined()
      expect(String(del![0])).toBe(`/api/worker/availability/requests/r1`)
    })
    expect(await screen.findByText(/REQUEST CANCELLED/)).toBeDefined()
  })

  it('switches to the week view and shows each day as a track', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue({ ok: true, status: 200, json: async () => payload } as Response)

    render(<WorkerAvailabilityClient />)
    await screen.findByText('MY AVAILABILITY')

    fireEvent.click(screen.getByText('week'))
    expect(await screen.findByText('ALL DAY')).toBeDefined()
    expect(screen.getByText('TODAY')).toBeDefined()
  })

  it('shows the stored note on a month cell', async () => {
    useMonthView()
    const withNote = {
      ...payload,
      entries: [{ ...payload.entries[0], notes: 'NEED SUNDAY OFF' }],
    }
    vi.spyOn(global, 'fetch').mockResolvedValue({ ok: true, status: 200, json: async () => withNote } as Response)

    render(<WorkerAvailabilityClient />)
    await screen.findByText('MY AVAILABILITY')

    expect(await screen.findByText('NOTE: NEED SUNDAY OFF')).toBeDefined()
  })

  it('shows the stored note on a week card', async () => {
    const withNote = {
      ...payload,
      entries: [{ ...payload.entries[0], notes: 'NEED SUNDAY OFF' }],
    }
    vi.spyOn(global, 'fetch').mockResolvedValue({ ok: true, status: 200, json: async () => withNote } as Response)

    render(<WorkerAvailabilityClient />)
    await screen.findByText('MY AVAILABILITY')

    fireEvent.click(screen.getByText('week'))
    expect(await screen.findByText('NOTE: NEED SUNDAY OFF')).toBeDefined()
  })

  it('shows the weekly request deadline when the venue sets one', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue({
      ok: true, status: 200,
      json: async () => ({ ...payload, cutoff: { day: 4, time: '17:00' } }),
    } as Response)

    render(<WorkerAvailabilityClient />)
    expect(await screen.findByText(/THURSDAY 17:00/)).toBeDefined()
  })

  it('shows a DECLINED date marker on a restored month cell', async () => {
    useMonthView()
    const declinedAt = `${todayKey}T12:00:00.000Z`
    const restored = { ...payload, entries: [{ ...payload.entries[0], declinedAt }] }
    vi.spyOn(global, 'fetch').mockResolvedValue({ ok: true, status: 200, json: async () => restored } as Response)

    render(<WorkerAvailabilityClient />)
    await screen.findByText('MY AVAILABILITY')

    expect(screen.getByText(`DECLINED ${formatDateDMY(localDayKey(new Date(declinedAt)))}`)).toBeDefined()
    // The restored day still reads as APPROVED availability, not DEFAULT.
    expect(screen.getByText('Available')).toBeDefined()
  })

  it('shows a DECLINED date marker on a restored week card', async () => {
    const declinedAt = `${todayKey}T12:00:00.000Z`
    const restored = { ...payload, entries: [{ ...payload.entries[0], declinedAt }] }
    vi.spyOn(global, 'fetch').mockResolvedValue({ ok: true, status: 200, json: async () => restored } as Response)

    render(<WorkerAvailabilityClient />)
    await screen.findByText('MY AVAILABILITY')
    fireEvent.click(screen.getByText('week'))

    expect(await screen.findByText(`DECLINED ${formatDateDMY(localDayKey(new Date(declinedAt)))}`)).toBeDefined()
    expect(screen.getByText('ALL DAY')).toBeDefined()
  })

  it('defaults to the week view', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue({ ok: true, status: 200, json: async () => payload } as Response)

    render(<WorkerAvailabilityClient />)
    await screen.findByText('MY AVAILABILITY')

    expect(screen.getByText('TODAY')).toBeDefined()
    expect(screen.queryByText('MON')).toBeNull()
  })

  it('ignores an invalid saved view and restores a valid one on remount', async () => {
    window.sessionStorage.setItem('hospo-worker-availability-view', 'nonsense')
    vi.spyOn(global, 'fetch').mockResolvedValue({ ok: true, status: 200, json: async () => payload } as Response)

    const { unmount } = render(<WorkerAvailabilityClient />)
    await screen.findByText('MY AVAILABILITY')
    expect(screen.getByText('TODAY')).toBeDefined()

    fireEvent.click(screen.getByText('month'))
    unmount()

    render(<WorkerAvailabilityClient />)
    await screen.findByText('MY AVAILABILITY')
    expect(screen.getByText('MON')).toBeDefined()
  })

  it('defaults a weekly-series day to JUST THIS DAY', async () => {
    useMonthView()
    const seriesDay = {
      ...payload,
      entries: [{ ...payload.entries[0], seriesId: 's1' }],
      series: [{ id: 's1', startDate: todayKey, endDate: null, count: 104 }],
    }
    const spy = vi.spyOn(global, 'fetch').mockImplementation(async (_url: unknown, init?: RequestInit) => {
      if (init?.method === 'POST') return { ok: true, status: 200, json: async () => ({ mode: 'SAVED', skipped: [] }) } as Response
      return { ok: true, status: 200, json: async () => seriesDay } as Response
    })

    render(<WorkerAvailabilityClient />)
    await screen.findByText('MY AVAILABILITY')
    fireEvent.click(screen.getByText(String(parseDay(todayKey).getUTCDate())))

    expect(await screen.findByText('JUST THIS DAY')).toBeDefined()
    // JUST THIS DAY is preselected; FROM stays available but is not the default.
    expect(screen.getByText('JUST THIS DAY').className).toContain('bg-white')
    expect(screen.getByText('FROM THIS DAY ONWARDS').className).not.toContain('bg-white')
    fireEvent.click(screen.getByRole('button', { name: /^SAVE$/ }))

    await waitFor(() => {
      const post = spy.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'POST')
      expect(post).toBeDefined()
      const body = JSON.parse((post![1] as RequestInit).body as string)
      expect(body.scope).toBe('THIS')
      expect(body.seriesId).toBe('s1')
    })
  })

  it('still sends FROM when the worker chooses the series edit', async () => {
    useMonthView()
    const seriesDay = {
      ...payload,
      entries: [{ ...payload.entries[0], seriesId: 's1' }],
      series: [{ id: 's1', startDate: todayKey, endDate: null, count: 104 }],
    }
    const spy = vi.spyOn(global, 'fetch').mockImplementation(async (_url: unknown, init?: RequestInit) => {
      if (init?.method === 'POST') return { ok: true, status: 200, json: async () => ({ mode: 'SAVED', skipped: [] }) } as Response
      return { ok: true, status: 200, json: async () => seriesDay } as Response
    })

    render(<WorkerAvailabilityClient />)
    await screen.findByText('MY AVAILABILITY')
    fireEvent.click(screen.getByText(String(parseDay(todayKey).getUTCDate())))
    fireEvent.click(await screen.findByText('FROM THIS DAY ONWARDS'))
    fireEvent.click(screen.getByRole('button', { name: /^SAVE$/ }))

    await waitFor(() => {
      const post = spy.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'POST')
      expect(post).toBeDefined()
      const body = JSON.parse((post![1] as RequestInit).body as string)
      expect(body.scope).toBe('FROM')
    })
  })

  it('leaves a non-series day unchanged with no scope choice', async () => {
    useMonthView()
    const spy = vi.spyOn(global, 'fetch').mockImplementation(async (_url: unknown, init?: RequestInit) => {
      if (init?.method === 'POST') return { ok: true, status: 200, json: async () => ({ mode: 'SAVED', skipped: [] }) } as Response
      return { ok: true, status: 200, json: async () => payload } as Response
    })

    render(<WorkerAvailabilityClient />)
    await screen.findByText('MY AVAILABILITY')
    fireEvent.click(screen.getByText(String(parseDay(todayKey).getUTCDate())))

    expect(await screen.findByText('TIME OFF REQUEST')).toBeDefined()
    expect(screen.queryByText('JUST THIS DAY')).toBeNull()
    expect(screen.queryByText('FROM THIS DAY ONWARDS')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /^SAVE$/ }))

    await waitFor(() => {
      const post = spy.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'POST')
      expect(post).toBeDefined()
      const body = JSON.parse((post![1] as RequestInit).body as string)
      expect(body.scope).toBeNull()
    })
  })

  it('shows a manager lock and sends the series save as a FROM change request', async () => {
    useMonthView()
    const locked = {
      ...payload,
      entries: [{
        ...payload.entries[0],
        seriesId: 's1',
        lockedAt: '2026-10-20T01:00:00.000Z',
        lockedReason: 'CONFIRMED',
      }],
      series: [{ id: 's1', startDate: todayKey, endDate: null, count: 104 }],
    }
    const spy = vi.spyOn(global, 'fetch').mockImplementation(async (_url: unknown, init?: RequestInit) => {
      if (init?.method === 'POST') return { ok: true, status: 200, json: async () => ({ mode: 'REQUEST', requestId: 'r1', skipped: [] }) } as Response
      return { ok: true, status: 200, json: async () => locked } as Response
    })

    render(<WorkerAvailabilityClient />)
    await screen.findByText('MY AVAILABILITY')
    fireEvent.click(screen.getByText(String(parseDay(todayKey).getUTCDate())))

    expect(await screen.findByText(/YOUR CHANGES WILL BE SENT AS A REQUEST/)).toBeDefined()
    // The series edit is still a deliberate, explicit choice.
    fireEvent.click(screen.getByText('FROM THIS DAY ONWARDS'))
    expect(screen.queryByText('ALL IN THE SERIES')).toBeNull()
    fireEvent.click(screen.getByText('SEND CHANGE REQUEST'))

    await waitFor(() => {
      const post = spy.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'POST')
      expect(post).toBeDefined()
      const body = JSON.parse((post![1] as RequestInit).body as string)
      expect(body.scope).toBe('FROM')
      expect(body.seriesId).toBe('s1')
    })
  })

  it('requests removal of a weekly series and never deletes it', async () => {
    useMonthView()
    const seriesDay = {
      ...payload,
      entries: [{
        ...payload.entries[0],
        seriesId: 's1',
        type: 'UNAVAILABLE',
      }],
      series: [{ id: 's1', startDate: todayKey, endDate: null, count: 104 }],
    }
    const spy = vi.spyOn(global, 'fetch').mockImplementation(async (url: unknown, init?: RequestInit) => {
      if (String(url).includes('/series-request')) {
        const skipped = [todayKey, shiftDay(todayKey, 7)]
        return { ok: true, status: 200, json: async () => ({ mode: 'REQUEST', requestId: 'r2', skipped }) } as Response
      }
      return { ok: true, status: 200, json: async () => seriesDay } as Response
    })

    render(<WorkerAvailabilityClient />)
    await screen.findByText('MY AVAILABILITY')
    fireEvent.click(screen.getByText(String(parseDay(todayKey).getUTCDate())))
    fireEvent.click(await screen.findByText('REQUEST REMOVAL'))

    expect(await screen.findByText(/ASKS A MANAGER TO REMOVE THE WEEKLY SERIES/)).toBeDefined()
    fireEvent.click(screen.getByText('SEND REMOVAL REQUEST'))

    await waitFor(() => {
      const post = spy.mock.calls.find((c) => String(c[0]).includes('/series-request'))
      expect(post).toBeDefined()
      expect((post![1] as RequestInit).method).toBe('POST')
      const body = JSON.parse((post![1] as RequestInit).body as string)
      expect(body.seriesId).toBe('s1')
      expect(body.date).toBe(todayKey)
    })
    // The exact locked days are named, day-first, and the worker is told to ask a manager.
    expect(await screen.findByText(/REMOVAL REQUEST SENT · PROTECTED: .*\d{2}-\d{2}-\d{4}/)).toBeDefined()
    expect(screen.getByText(/ASK A MANAGER TO UNLOCK THESE DAYS/)).toBeDefined()
    expect(spy.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === 'DELETE')).toBe(false)
  })

  it('labels a pending series removal as REMOVE SERIES', async () => {
    const withRemoval = {
      ...payload,
      requests: [{
        id: 'r1', date: todayKey, scope: 'FROM', action: 'CLEAR', seriesId: 's1',
        reason: null, payload: null,
      }],
    }
    vi.spyOn(global, 'fetch').mockResolvedValue({ ok: true, status: 200, json: async () => withRemoval } as Response)

    render(<WorkerAvailabilityClient />)
    await screen.findByText('MY AVAILABILITY')

    expect(screen.getByText(/REMOVE SERIES · FROM THIS DAY/)).toBeDefined()
  })

  it('adds an own comment on a locked day through the comment thread', async () => {
    useMonthView()
    const locked = {
      ...payload,
      entries: [{ ...payload.entries[0], lockedAt: '2026-10-20T01:00:00.000Z' }],
    }
    const spy = vi.spyOn(global, 'fetch').mockImplementation(async (url: unknown, init?: RequestInit) => {
      if (String(url).includes('/api/worker/availability/comments')) {
        if (init?.method === 'POST') {
          return { ok: true, status: 200, json: async () => ({ comment: { id: 'c1', body: 'CALLED IN', canDelete: false } }) } as Response
        }
        return { ok: true, status: 200, json: async () => ({ comments: [], canDelete: false }) } as Response
      }
      return { ok: true, status: 200, json: async () => locked } as Response
    })

    render(<WorkerAvailabilityClient />)
    await screen.findByText('MY AVAILABILITY')
    fireEvent.click(screen.getByText(String(parseDay(todayKey).getUTCDate())))

    expect(screen.queryByPlaceholderText('NOTE FOR THE MANAGER (OPTIONAL)')).toBeNull()
    const input = await screen.findByPlaceholderText('ADD A COMMENT')
    fireEvent.change(input, { target: { value: '  CALLED IN  ' } })
    fireEvent.click(screen.getByText('ADD'))

    await waitFor(() => {
      const post = spy.mock.calls.find((c) =>
        String(c[0]).includes('/api/worker/availability/comments') &&
        (c[1] as RequestInit | undefined)?.method === 'POST')
      expect(post).toBeDefined()
      expect(JSON.parse((post![1] as RequestInit).body as string)).toEqual({
        date: todayKey,
        body: 'CALLED IN',
        seriesId: null,
      })
    })
  })

  it('does not offer a worker clear action on the page or in the editor', async () => {
    useMonthView()
    vi.spyOn(global, 'fetch').mockResolvedValue({ ok: true, status: 200, json: async () => payload } as Response)

    render(<WorkerAvailabilityClient />)
    await screen.findByText('MY AVAILABILITY')

    expect(screen.queryByText('SELECT DAYS')).toBeNull()

    fireEvent.click(screen.getByText(String(parseDay(todayKey).getUTCDate())))
    expect(await screen.findByText('TIME OFF REQUEST')).toBeDefined()
    expect(screen.queryByText('CLEAR')).toBeNull()
    expect(screen.queryByText('CLEAR SELECTED DAYS')).toBeNull()
  })

  it('shift-click still opens the day editor instead of selecting days', async () => {
    useMonthView()
    vi.spyOn(global, 'fetch').mockResolvedValue({ ok: true, status: 200, json: async () => payload } as Response)

    render(<WorkerAvailabilityClient />)
    await screen.findByText('MY AVAILABILITY')

    fireEvent.click(screen.getByText(String(parseDay(todayKey).getUTCDate())), { shiftKey: true })

    expect(await screen.findByText('TIME OFF REQUEST')).toBeDefined()
    expect(screen.queryByText(/SELECTED/)).toBeNull()
  })
  it('does not offer drag-copy on a filled editable day', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue({ ok: true, status: 200, json: async () => payload } as Response)

    render(<WorkerAvailabilityClient />)
    await screen.findByText('MY AVAILABILITY')
    expect(screen.queryByTitle('DRAG TO COPY THIS DAY')).toBeNull()
  })

  it('flashes NOTHING CHANGED when the server reports an unchanged save', async () => {
    useMonthView()
    vi.spyOn(global, 'fetch').mockImplementation(async (_url: unknown, init?: RequestInit) => {
      if (init?.method === 'POST') return { ok: true, status: 200, json: async () => ({ mode: 'UNCHANGED', skipped: [] }) } as Response
      return { ok: true, status: 200, json: async () => payload } as Response
    })

    render(<WorkerAvailabilityClient />)
    await screen.findByText('MY AVAILABILITY')
    fireEvent.click(screen.getByText(String(parseDay(todayKey).getUTCDate())))
    fireEvent.click(screen.getByRole('button', { name: /^SAVE/ }))

    expect(await screen.findByText(/NOTHING CHANGED — YOUR AVAILABILITY STAYS AS IT IS/)).toBeDefined()
  })

  it('lights the REQ badge on every day a request targets', async () => {
    useMonthView()
    // Both dates must sit inside the visible month, whatever today is.
    const monthStart = `${todayKey.slice(0, 8)}01`
    const second = shiftDay(monthStart, 1)
    const withTargets = {
      ...payload,
      // The request is anchored on another day but also targets the month start.
      requests: [{ id: 'r1', date: second, scope: 'FROM', action: 'SET', seriesId: 's1', targetDates: [monthStart, second] }],
    }
    vi.spyOn(global, 'fetch').mockResolvedValue({ ok: true, status: 200, json: async () => withTargets } as Response)

    render(<WorkerAvailabilityClient />)
    await screen.findByText('MY AVAILABILITY')

    // Both target dates show the badge — not only the request's anchor.
    expect(screen.getAllByText('REQ')).toHaveLength(2)
  })

  it('badges a visible day covered by a request anchored before the visible range', async () => {
    useMonthView()
    const withEarlierAnchor = {
      ...payload,
      requests: [{
        id: 'r1',
        date: shiftDay(todayKey, -35),
        scope: 'FROM',
        action: 'SET',
        seriesId: 's1',
        targetDates: [todayKey],
      }],
    }
    vi.spyOn(global, 'fetch').mockResolvedValue({ ok: true, status: 200, json: async () => withEarlierAnchor } as Response)

    render(<WorkerAvailabilityClient />)
    await screen.findByText('MY AVAILABILITY')

    expect(screen.getByText('REQ')).toBeDefined()
    fireEvent.click(screen.getByText(String(parseDay(todayKey).getUTCDate())))

    expect(await screen.findByText(/YOU HAVE A PENDING REQUEST FOR THIS DAY/)).toBeDefined()
    expect(screen.getByText('REPLACE REQUEST')).toBeDefined()
  })
})

describe('WorkerAvailabilityClient overlap confirmation (#264)', () => {
  beforeEach(() => { window.sessionStorage.clear() })
  afterEach(() => { vi.restoreAllMocks() })

  it('shows the 409 conflict, then re-sends with TAKE OVER', async () => {
    useMonthView()
    let posts = 0
    const spy = vi.spyOn(global, 'fetch').mockImplementation(async (_url: unknown, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts += 1
        if (posts === 1) {
          return {
            ok: false,
            status: 409,
            json: async () => ({
              error: 'OVERLAPPING SERIES',
              needs: 'OVERLAP',
              conflicts: [{ seriesId: 'b', dates: [todayKey], startDate: todayKey, endDate: null, count: 1 }],
              takeoverDates: [],
              locked: [],
            }),
          } as Response
        }
        return { ok: true, status: 200, json: async () => ({ mode: 'SAVED', skipped: [] }) } as Response
      }
      return { ok: true, status: 200, json: async () => payload } as Response
    })

    render(<WorkerAvailabilityClient />)
    await screen.findByText('MY AVAILABILITY')

    fireEvent.click(screen.getByText(String(parseDay(todayKey).getUTCDate())))
    fireEvent.click(await screen.findByText('UNAVAILABLE'))
    fireEvent.click(screen.getByRole('button', { name: /^SAVE/ }))

    expect(await screen.findByText('OVERLAPPING SERIES')).toBeDefined()
    // A worker never gets MERGE or UNLOCK.
    expect(screen.queryByText('MERGE')).toBeNull()
    expect(screen.queryByText(/UNLOCK/)).toBeNull()

    fireEvent.click(screen.getByText('TAKE OVER'))

    await waitFor(() => {
      const postCalls = spy.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST')
      expect(postCalls).toHaveLength(2)
      const body = JSON.parse((postCalls[1][1] as RequestInit).body as string)
      expect(body.confirmOverlap).toBe(true)
      expect(body.overlapAction).toBe('KEEP_BOTH')
      expect(body.confirmUnlock).toBe(false)
    })
    expect(await screen.findByText(/SAVED/)).toBeDefined()
  })

  it('shows the exact protected days after a partial save', async () => {
    useMonthView()
    vi.spyOn(global, 'fetch').mockImplementation(async (_url: unknown, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ mode: 'SAVED', skipped: [todayKey] }),
        } as Response
      }
      return { ok: true, status: 200, json: async () => payload } as Response
    })

    render(<WorkerAvailabilityClient />)
    await screen.findByText('MY AVAILABILITY')

    fireEvent.click(screen.getByText(String(parseDay(todayKey).getUTCDate())))
    fireEvent.click(await screen.findByText('UNAVAILABLE'))
    fireEvent.click(screen.getByRole('button', { name: /^SAVE/ }))

    expect(await screen.findByText(/PROTECTED:.*\d{2}-\d{2}-\d{4}/)).toBeDefined()
  })
})
