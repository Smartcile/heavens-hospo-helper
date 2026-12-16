import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))

import { AvailabilityAdminClient } from '@/components/admin/AvailabilityAdminClient'
import { DEFAULT_AVAILABILITY_PRESET_SECTIONS } from '@/lib/availability'
import { GRID_VIEW_KEY } from '@/lib/availability-grid'
import { formatDateDMY, formatDateDayDMY, localDayKey, mondayOf, shiftDay } from '@/lib/date-nav'

const monday = mondayOf(localDayKey())

const data = {
  venueId: 'v1',
  staff: [
    { id: 'st1', firstName: 'TAYLOR', lastName: 'REED', employmentType: 'CASUAL' },
  ],
  entries: [],
  series: [],
  presets: DEFAULT_AVAILABILITY_PRESET_SECTIONS,
  queue: {
    pending: [
      {
        id: 'p1', staffId: 'st1', date: monday, type: 'UNAVAILABLE', isAllDay: true, startTime: null, endTime: null,
        windows: [], status: 'PENDING', timeOff: true, notes: 'LEAVE', reason: null, reviewNote: null,
        seriesId: null, seriesEndDate: null, lockedAt: null, lockedById: null, lockedReason: null,
      },
    ],
    requests: [
      {
        id: 'req1', staffId: 'st1', date: monday, scope: 'THIS', seriesId: null, action: 'SET',
        payload: { availability: { isAllDay: true, type: 'AVAILABLE', windows: [], timeOff: false, notes: null } },
        reason: 'SWAPPED A SHIFT', status: 'PENDING', reviewNote: null, createdAt: '2026-10-01T00:00:00.000Z',
      },
    ],
  },
}

function zIndexOf(el: Element | null): number {
  if (!el) return -1
  const match = (el as HTMLElement).className.match(/(?:^|\s)z-(\d+)(?=\s|$)/)
  return match ? Number(match[1]) : 0
}

function mockFetch(payload: unknown = data, weather: unknown = { configured: false }) {
  const spy = vi.spyOn(global, 'fetch').mockImplementation(async (url: unknown, init?: RequestInit) => {
    if (init?.method === 'POST') return { ok: true, status: 200, json: async () => ({ success: true }) } as Response
    if (String(url).includes('/api/admin/weather')) {
      return { ok: true, status: 200, json: async () => weather } as Response
    }
    return { ok: true, status: 200, json: async () => payload } as Response
  })
  return spy
}

describe('AvailabilityAdminClient', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint
    localStorage.clear()
  })

  it('lists pending people and confirms a declaration by id', async () => {
    const spy = mockFetch()
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect((await screen.findAllByText('TAYLOR REED')).length).toBeGreaterThan(0)
    expect(screen.getByText('2 PENDING')).toBeDefined()
    fireEvent.click(screen.getByText('OPEN →'))

    expect(screen.getByText(/TIME OFF — CHECK PAY \/ EXTERNAL ENTRY/)).toBeDefined()
    expect(screen.getAllByText('COMMENTS').length).toBeGreaterThan(0)
    fireEvent.click(screen.getByText('CONFIRM'))

    await waitFor(() => {
      const post = spy.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'POST')
      const body = JSON.parse((post![1] as RequestInit).body as string)
      expect(body.ids).toEqual(['p1'])
      expect(body.action).toBe('APPROVE')
    })
    // The approval notice repeats the pay / external-entry reminder (#266).
    await waitFor(() => {
      expect(screen.getAllByText('TIME OFF — CHECK PAY / EXTERNAL ENTRY').length).toBeGreaterThan(1)
    })
  })

  it('pins the day header inside a capped scroll container above the staff column', async () => {
    mockFetch()
    const { container } = render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')

    // The sticky day row only works when its nearest scrollport is the capped
    // grid box (not <main>), so the class contract is the regression guard.
    const scroller = container.querySelector('[data-scroll-key="availability-grid"]') as HTMLElement
    expect(scroller).not.toBeNull()
    expect(scroller.className).toContain('overflow-auto')
    expect(scroller.className).toContain('overscroll-contain')
    expect(scroller.className).toContain('max-h-[70vh]')
    // Soft-save scroll restore keys off this attribute — keep it on the wrapper.
    expect(scroller.getAttribute('data-scroll-key')).toBe('availability-grid')

    const grid = scroller.querySelector('.grid') as HTMLElement
    const corner = Array.from(grid.children).find((el) =>
      (el as HTMLElement).className.includes('sticky top-0') && el.textContent === 'TEAM') as HTMLElement
    const dayHeader = screen.getAllByTitle('PIN AVAILABLE STAFF FOR THIS DAY')[0]
    const staffCell = screen.getAllByTitle('EDIT STAFF')[0].parentElement as HTMLElement

    expect(zIndexOf(corner)).toBe(30)
    expect(zIndexOf(dayHeader)).toBe(20)
    expect(zIndexOf(staffCell)).toBe(10)
    // The day row must paint over the horizontally pinned staff column.
    expect(zIndexOf(dayHeader)).toBeGreaterThan(zIndexOf(staffCell))

    // A pinned day keeps an opaque header background (no translucent success wash)
    // so scrolled rows cannot show through it.
    fireEvent.click(dayHeader)
    expect(await screen.findByText('● AVAILABLE FIRST')).toBeDefined()
    expect(dayHeader.className).toContain('bg-black')
    expect(dayHeader.className).not.toContain('bg-success/20')
    expect(dayHeader.className).toContain('border-t-success')
  })

  it('shows the weather strip aligned inside the availability grid when configured (#446)', async () => {
    const weekDates = Array.from({ length: 7 }, (_, i) => shiftDay(monday, i))
    const forecastDay = (date: string, i: number) => ({
      day: {
        date,
        weatherCode: 3,
        conditionLabel: 'CLOUDY',
        icon: '☁',
        tempMinC: 12 + i,
        tempMaxC: 21 + i,
        precipitationMm: 0,
        precipitationProbability: 25,
        windSpeedMaxKph: 38,
        windGustKph: 52,
        windDirectionDeg: 225,
        windDirection: 'SW',
        windDirections: ['SW'],
        windSectorMaxKph: { SW: 38 },
        windArrowRotation: 45,
        windArrowGlyph: '↗',
      },
      verdict: null,
      rules: [],
    })
    const weather = {
      configured: true,
      venue: { name: 'THE DECK', timezone: 'Pacific/Auckland', locationLabel: 'DEVONPORT' },
      fetchedAt: '2026-12-05T00:00:00.000Z',
      stale: false,
      error: null,
      current: null,
      // Only two of the seven displayed days have a forecast; the rest fall back to —.
      days: weekDates.slice(0, 2).map((date, i) => forecastDay(date, i)),
    }
    mockFetch(data, weather)
    const { container } = render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    await screen.findByText('WEATHER · DEVONPORT')

    const scroller = container.querySelector('[data-scroll-key="availability-grid"]') as HTMLElement
    const grid = scroller.querySelector('.grid') as HTMLElement
    const strip = grid.firstElementChild as HTMLElement
    expect(strip.style.gridColumn).toBe('1 / -1')
    expect(strip.className).not.toContain('sticky')

    const stripGrid = strip.firstElementChild as HTMLElement
    expect(grid.style.gridTemplateColumns).toBe('200px repeat(7, minmax(96px, 1fr))')
    expect(grid.style.minWidth).toBe('872px')
    expect(stripGrid.style.gridTemplateColumns).toBe(grid.style.gridTemplateColumns)
    expect(stripGrid.style.minWidth).toBe(grid.style.minWidth)

    const cells = Array.from(stripGrid.children) as HTMLElement[]
    expect(cells).toHaveLength(8)
    expect(cells[0].textContent).toContain('WEATHER · DEVONPORT')
    expect(cells[1].textContent).toContain('12°/21°C')
    expect(cells[2].textContent).toContain('13°/22°C')
    expect(cells[3].textContent).toContain('—')

    // #447: the strip follows the active grid metrics — FIT narrows the team
    // column to 160px and the day floor to 18px, and the strip must match.
    fireEvent.click(screen.getByRole('button', { name: 'FIT TO SCREEN' }))
    expect(grid.style.gridTemplateColumns).toBe('160px repeat(7, minmax(18px, 1fr))')
    expect(grid.style.minWidth).toBe('286px')
    expect(stripGrid.style.gridTemplateColumns).toBe(grid.style.gridTemplateColumns)
    expect(stripGrid.style.minWidth).toBe(grid.style.minWidth)
  })

  it('warns that an edit request removes time off (#266)', async () => {
    mockFetch({
      ...data,
      entries: [{
        id: 'a1', staffId: 'st1', date: monday, type: 'UNAVAILABLE', isAllDay: true, startTime: null, endTime: null,
        windows: [], status: 'APPROVED', timeOff: true, notes: null, reason: null, reviewNote: null,
        seriesId: null, seriesEndDate: null, lockedAt: null, lockedById: null, lockedReason: null,
      }],
    })
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('OPEN →'))

    expect(await screen.findByText(/REMOVES TIME OFF/)).toBeDefined()
  })

  it('reports the reverted declarations after a decline', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (_url: unknown, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return { ok: true, status: 200, json: async () => ({ updated: 1, superseded: 0, reverted: [monday] }) } as Response
      }
      return { ok: true, status: 200, json: async () => data } as Response
    })
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('OPEN →'))
    fireEvent.click(await screen.findByText('DECLINE'))

    expect((await screen.findAllByText('1 DAY DECLINED — REVERTED')).length).toBeGreaterThan(0)
  })

  it('shows the weekday in the declaration header', async () => {
    mockFetch()
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('OPEN →'))

    const header = await screen.findByText('DECLARATION')
    expect(header.parentElement?.textContent).toContain(formatDateDayDMY(monday))
  })

  it('applies a worker edit request from the person modal', async () => {
    const spy = mockFetch()
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('OPEN →'))
    expect(await screen.findByText('EDIT REQUEST')).toBeDefined()
    fireEvent.click(screen.getByText('APPLY'))

    await waitFor(() => {
      const post = spy.mock.calls.find((c) => String(c[0]).includes('/requests/req1'))
      expect(post).toBeDefined()
      const body = JSON.parse((post![1] as RequestInit).body as string)
      expect(body.action).toBe('APPLY')
    })
  })

  it('surfaces the LOCKED 409 and does not pretend the apply succeeded', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (url: unknown, init?: RequestInit) => {
      if (String(url).includes('/requests/req1') && init?.method === 'POST') {
        return {
          ok: false,
          status: 409,
          json: async () => ({ error: 'LOCKED — UNLOCK FIRST', locked: [monday], skipped: [monday] }),
        } as Response
      }
      return { ok: true, status: 200, json: async () => data } as Response
    })
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('OPEN →'))
    fireEvent.click(await screen.findByText('APPLY'))

    expect((await screen.findAllByText('LOCKED — UNLOCK FIRST')).length).toBeGreaterThan(0)
    expect(screen.getByText('EDIT REQUEST')).toBeDefined()
  })

  it('reports the skipped days after a partial apply', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (url: unknown, init?: RequestInit) => {
      if (String(url).includes('/requests/req1') && init?.method === 'POST') {
        return { ok: true, status: 200, json: async () => ({ success: true, skipped: [monday], wrote: 1 }) } as Response
      }
      return { ok: true, status: 200, json: async () => data } as Response
    })
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('OPEN →'))
    fireEvent.click(await screen.findByText('APPLY'))

    expect((await screen.findAllByText(/APPLIED — SKIPPED/)).length).toBeGreaterThan(0)
  })

  it('lists every target day and flags a locked one before applying', async () => {
    const lockedDay = monday
    const otherDay = shiftDay(monday, 7)
    const multiDay = {
      ...data,
      entries: [
        {
          id: 'e1', staffId: 'st1', date: lockedDay, type: 'UNAVAILABLE', isAllDay: true, startTime: null, endTime: null,
          windows: [], status: 'APPROVED', timeOff: false, notes: null, reason: null, reviewNote: null,
          seriesId: 's1', seriesEndDate: null, lockedAt: '2026-10-20T01:00:00.000Z', lockedById: 'm1', lockedReason: null,
        },
      ],
      queue: {
        pending: [],
        requests: [{
          ...data.queue.requests[0],
          scope: 'FROM',
          seriesId: 's1',
          payload: {
            availability: { isAllDay: true, type: 'AVAILABLE', windows: [], timeOff: false, notes: null },
            writeDates: [lockedDay, otherDay],
            removeDates: [],
          },
        }],
      },
    }
    mockFetch(multiDay)
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('OPEN →'))

    expect(await screen.findByText('TARGET DAYS:')).toBeDefined()
    expect(screen.getByText(formatDateDayDMY(otherDay))).toBeDefined()
    expect(screen.getAllByText('LOCKED').length).toBeGreaterThan(0)
    expect(screen.getByText('LOCKED — UNLOCK FIRST BEFORE APPLYING')).toBeDefined()
  })

  it('only lists people who have pending items', async () => {
    const withIdleStaff = {
      ...data,
      staff: [
        { id: 'st1', firstName: 'TAYLOR', lastName: 'REED', employmentType: 'CASUAL' },
        { id: 'st2', firstName: 'ANN', lastName: 'LEE', employmentType: 'CASUAL' },
      ],
    }
    mockFetch(withIdleStaff)
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    expect(screen.getAllByText('OPEN →')).toHaveLength(1)
    expect(screen.getByText('2 PENDING')).toBeDefined()
  })

  it('shows the current and proposed day plus the worker note on an edit request', async () => {
    const withCurrent = {
      ...data,
      entries: [
        {
          id: 'e1', staffId: 'st1', date: monday, type: 'UNAVAILABLE', isAllDay: true, startTime: null, endTime: null,
          windows: [], status: 'APPROVED', timeOff: false, notes: 'OLD NOTE', reason: null, reviewNote: null,
          seriesId: null, seriesEndDate: null, lockedAt: null, lockedById: null, lockedReason: null,
        },
      ],
      queue: {
        pending: [],
        requests: [{
          ...data.queue.requests[0],
          reason: 'SWAPPED A SHIFT',
          payload: { availability: { isAllDay: true, type: 'AVAILABLE', windows: [], timeOff: false, notes: 'NEW NOTE' } },
        }],
      },
    }
    mockFetch(withCurrent)
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('OPEN →'))

    // The request popup shows the weekday with a day-first DD-MM-YYYY date.
    expect(screen.getByText(new RegExp(`${formatDateDayDMY(monday)} · JUST THIS DAY`))).toBeDefined()
    expect(screen.getByText('CURRENT DAY')).toBeDefined()
    expect(screen.getByText('PROPOSED')).toBeDefined()
    expect(screen.getAllByText('NOTE: OLD NOTE').length).toBeGreaterThan(0)
    expect(screen.getByText('NOTE: NEW NOTE')).toBeDefined()
    expect(screen.getAllByText('COMMENTS').length).toBeGreaterThan(0)
    expect(await screen.findByText(/LEGACY REASON: SWAPPED A SHIFT/)).toBeDefined()
    expect(screen.getByText(/REPLACES THE CURRENT APPROVED DAY/)).toBeDefined()
  })

  it('opens the pending declaration in the editor and saves an override', async () => {
    const spy = mockFetch({ ...data, queue: { ...data.queue, requests: [] } })
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('OPEN →'))
    fireEvent.click(screen.getByText('OPEN / EDIT'))

    expect(await screen.findByText('COMMENTS')).toBeDefined()
    fireEvent.click(screen.getByText('SAVE'))

    await waitFor(() => {
      const post = spy.mock.calls.find((c) =>
        String(c[0]).endsWith('/api/admin/availability') && (c[1] as RequestInit | undefined)?.method === 'POST')
      expect(post).toBeDefined()
      const body = JSON.parse((post![1] as RequestInit).body as string)
      expect(body.staffId).toBe('st1')
      expect(body.availability.type).toBe('UNAVAILABLE')
      expect(body.availability.notes).toBe('LEAVE')
    })
    expect(spy.mock.calls.some((c) => String(c[0]).includes('/requests/'))).toBe(false)
  })

  it('opens a SET proposal in the editor, saves the override, then marks the request applied', async () => {
    const requestOnly = {
      ...data,
      queue: {
        pending: [],
        requests: [{
          ...data.queue.requests[0],
          payload: { availability: { isAllDay: true, type: 'AVAILABLE', windows: [], timeOff: false, notes: 'NEW NOTE' } },
        }],
      },
    }
    const spy = mockFetch(requestOnly)
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('OPEN →'))
    fireEvent.click(screen.getByText('OPEN / EDIT PROPOSED'))

    expect(await screen.findByText('COMMENTS')).toBeDefined()
    fireEvent.click(screen.getByText('SAVE'))

    await waitFor(() => {
      const save = spy.mock.calls.find((c) =>
        String(c[0]).endsWith('/api/admin/availability') && (c[1] as RequestInit | undefined)?.method === 'POST')
      expect(save).toBeDefined()
      const body = JSON.parse((save![1] as RequestInit).body as string)
      expect(body.availability.type).toBe('AVAILABLE')
      expect(body.availability.notes).toBe('NEW NOTE')
    })

    await waitFor(() => {
      const mark = spy.mock.calls.find((c) => String(c[0]).includes('/requests/req1'))
      expect(mark).toBeDefined()
      const body = JSON.parse((mark![1] as RequestInit).body as string)
      expect(body.action).toBe('MARK_APPLIED')
    })
  })

  it('does not retire the request when a save skips locked days', async () => {
    const requestOnly = {
      ...data,
      queue: {
        pending: [],
        requests: [{
          ...data.queue.requests[0],
          payload: { availability: { isAllDay: true, type: 'AVAILABLE', windows: [], timeOff: false, notes: 'NEW NOTE' } },
        }],
      },
    }
    const spy = vi.spyOn(global, 'fetch').mockImplementation(async (url: unknown, init?: RequestInit) => {
      if (String(url).endsWith('/api/admin/availability') && init?.method === 'POST') {
        return { ok: true, status: 200, json: async () => ({ mode: 'SAVED', saved: [], skipped: ['2026-10-22'] }) } as Response
      }
      if (init?.method === 'POST') return { ok: true, status: 200, json: async () => ({ success: true }) } as Response
      return { ok: true, status: 200, json: async () => requestOnly } as Response
    })
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('OPEN →'))
    fireEvent.click(screen.getByText('OPEN / EDIT PROPOSED'))
    fireEvent.click(await screen.findByText('SAVE'))

    expect(await screen.findByText(/SAVED — PROTECTED/)).toBeDefined()
    expect(spy.mock.calls.some((c) => String(c[0]).includes('/requests/req1'))).toBe(false)
  })

  it('shows a notice when confirming supersedes pending requests', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (url: unknown, init?: RequestInit) => {
      if (String(url).includes('/api/admin/availability/review') && init?.method === 'POST') {
        return { ok: true, status: 200, json: async () => ({ updated: 1, superseded: 2 }) } as Response
      }
      return { ok: true, status: 200, json: async () => data } as Response
    })
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('OPEN →'))
    fireEvent.click(screen.getByText('CONFIRM'))

    expect((await screen.findAllByText(/2 PENDING REQUESTS SUPERSEDED/)).length).toBeGreaterThan(0)
  })

  it('applies an old CLEAR request from the queue', async () => {
    const clearRequest = {
      ...data,
      entries: [
        {
          id: 'e1', staffId: 'st1', date: monday, type: 'UNAVAILABLE', isAllDay: true, startTime: null, endTime: null,
          windows: [], status: 'APPROVED', timeOff: false, notes: 'OLD NOTE', reason: null, reviewNote: null,
          seriesId: null, seriesEndDate: null, lockedAt: null, lockedById: null, lockedReason: null,
        },
      ],
      queue: {
        pending: [],
        requests: [{ ...data.queue.requests[0], action: 'CLEAR', payload: null }],
      },
    }
    const spy = mockFetch(clearRequest)
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('OPEN →'))
    expect(await screen.findByText('CLEAR THIS DAY')).toBeDefined()
    fireEvent.click(screen.getByText('APPLY'))

    await waitFor(() => {
      const post = spy.mock.calls.find((c) => String(c[0]).includes('/requests/req1'))
      expect(post).toBeDefined()
      const body = JSON.parse((post![1] as RequestInit).body as string)
      expect(body.action).toBe('APPLY')
    })
  })

  it('labels a CLEAR/FROM request as a series removal', async () => {
    const seriesRemoval = {
      ...data,
      entries: [
        {
          id: 'e1', staffId: 'st1', date: monday, type: 'UNAVAILABLE', isAllDay: true, startTime: null, endTime: null,
          windows: [], status: 'APPROVED', timeOff: false, notes: null, reason: null, reviewNote: null,
          seriesId: 's1', seriesEndDate: null, lockedAt: null, lockedById: null, lockedReason: null,
        },
      ],
      queue: {
        pending: [],
        requests: [{ ...data.queue.requests[0], action: 'CLEAR', scope: 'FROM', seriesId: 's1', payload: null }],
      },
    }
    mockFetch(seriesRemoval)
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('OPEN →'))

    expect(await screen.findByText(/CLEAR · REMOVE SERIES FROM THIS DAY/)).toBeDefined()
    expect(screen.getAllByText('REMOVE SERIES FROM THIS DAY').length).toBeGreaterThan(0)
  })

  it('keeps the proposed request open with an error when MARK_APPLIED fails', async () => {
    const requestOnly = {
      ...data,
      queue: {
        pending: [],
        requests: [{
          ...data.queue.requests[0],
          payload: { availability: { isAllDay: true, type: 'AVAILABLE', windows: [], timeOff: false, notes: 'NEW NOTE' } },
        }],
      },
    }
    vi.spyOn(global, 'fetch').mockImplementation(async (url: unknown, init?: RequestInit) => {
      if (String(url).includes('/requests/req1') && init?.method === 'POST') {
        return { ok: false, status: 403, json: async () => ({ error: 'Forbidden' }) } as Response
      }
      if (init?.method === 'POST') {
        return { ok: true, status: 200, json: async () => ({ success: true }) } as Response
      }
      return { ok: true, status: 200, json: async () => requestOnly } as Response
    })
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('OPEN →'))
    fireEvent.click(screen.getByText('OPEN / EDIT PROPOSED'))
    fireEvent.click(screen.getByText('SAVE'))

    expect((await screen.findAllByText(/COULD NOT BE MARKED APPLIED/)).length).toBeGreaterThan(0)
  })

  it('preserves the proposal scope and series id when saving an override', async () => {
    const seriesRequest = {
      ...data,
      series: [{ id: 's1', staffId: 'st1', startDate: monday, endDate: shiftDay(monday, 21), dates: [monday] }],
      queue: {
        pending: [],
        requests: [{
          ...data.queue.requests[0],
          scope: 'FROM',
          seriesId: 's1',
          payload: { availability: { isAllDay: true, type: 'AVAILABLE', windows: [], timeOff: false, notes: 'SERIES NOTE' } },
        }],
      },
    }
    const spy = mockFetch(seriesRequest)
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('OPEN →'))
    fireEvent.click(screen.getByText('OPEN / EDIT PROPOSED'))
    fireEvent.click(screen.getByText('SAVE'))

    await waitFor(() => {
      const save = spy.mock.calls.find((c) =>
        String(c[0]).endsWith('/api/admin/availability') && (c[1] as RequestInit | undefined)?.method === 'POST')
      expect(save).toBeDefined()
      const body = JSON.parse((save![1] as RequestInit).body as string)
      expect(body.scope).toBe('FROM')
      expect(body.seriesId).toBe('s1')
    })
  })

  it('filters the grid without hiding the approvals queue', async () => {
    mockFetch()
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByRole('button', { name: /FILTER STAFF/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: /TAYLOR REED/ }))
    fireEvent.click(screen.getByText('DONE'))

    expect(await screen.findByText('NO STAFF MATCH THE FILTER.')).toBeDefined()
    expect(screen.getByText('2 PENDING')).toBeDefined()
    expect(screen.getByText('OPEN →')).toBeDefined()
  })

  it('hides empty position groups after filtering staff', async () => {
    const grouped = {
      ...data,
      staff: [
        { id: 'st1', firstName: 'TAYLOR', lastName: 'REED', employmentType: 'CASUAL', positions: [{ id: 'p1', name: 'MANAGER', colour: '#F00' }] },
        { id: 'st2', firstName: 'ANN', lastName: 'LEE', employmentType: 'CASUAL', positions: [{ id: 'p2', name: 'SENIOR', colour: null }] },
      ],
      positions: [
        { id: 'p1', name: 'MANAGER', colour: '#F00', sortOrder: 0 },
        { id: 'p2', name: 'SENIOR', colour: null, sortOrder: 1 },
      ],
    }
    mockFetch(grouped)
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByRole('button', { name: /FILTER STAFF/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: /TAYLOR REED/ }))
    fireEvent.click(screen.getByText('DONE'))

    await waitFor(() => expect(screen.queryByText('MANAGER')).toBeNull())
    expect(screen.getByText('SENIOR')).toBeDefined()
    expect(screen.getByText('2 PENDING')).toBeDefined()
  })

  it('opens the override editor from the week grid and saves directly', async () => {
    const spy = mockFetch()
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getAllByText('—')[0])
    // The queue rows behind the modal also print "UNAVAILABLE" (labelled split
    // rows) — the editor's is the button.
    const unavailable = screen.getAllByText('UNAVAILABLE').find((el) => el.tagName === 'BUTTON')
    fireEvent.click(unavailable as HTMLElement)
    fireEvent.click(screen.getByText('SAVE'))

    await waitFor(() => {
      const post = spy.mock.calls.find((c) =>
        String(c[0]).endsWith('/api/admin/availability') && (c[1] as RequestInit | undefined)?.method === 'POST')
      expect(post).toBeDefined()
      const body = JSON.parse((post![1] as RequestInit).body as string)
      expect(body.staffId).toBe('st1')
      expect(body.availability.type).toBe('UNAVAILABLE')
    })
  })

  it('cancels a pending declaration from the queue without a verdict', async () => {
    const spy = mockFetch()
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('OPEN →'))
    fireEvent.click(screen.getByText('CANCEL'))

    await waitFor(() => {
      const post = spy.mock.calls.find((c) => String(c[0]).includes('/api/admin/availability/review'))
      expect(post).toBeDefined()
      const body = JSON.parse((post![1] as RequestInit).body as string)
      expect(body.action).toBe('DELETE')
      expect(body.ids).toEqual(['p1'])
    })
  })

  it('offers an ADMIN a series delete with a scope warning and no popup CLEAR', async () => {
    const withSeries = {
      ...data,
      entries: [
        {
          id: 'e1', staffId: 'st1', date: monday, type: 'AVAILABLE', isAllDay: true, startTime: null, endTime: null,
          windows: [], status: 'APPROVED', timeOff: false, notes: null, reason: null, reviewNote: null,
          seriesId: 's1', seriesEndDate: shiftDay(monday, 21), lockedAt: null, lockedById: null, lockedReason: null,
        },
      ],
      series: [{ id: 's1', startDate: monday, endDate: shiftDay(monday, 21), dates: [monday] }],
      queue: { pending: [], requests: [] },
    }
    const spy = mockFetch(withSeries)
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('00:00–24:00'))

    expect(await screen.findByText('DELETE SERIES')).toBeDefined()
    expect(screen.queryByText('CLEAR')).toBeNull()

    fireEvent.click(screen.getByText('DELETE SERIES'))
    expect(await screen.findByText('DELETE AVAILABILITY SERIES')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'WHOLE SERIES' }))

    await waitFor(() => {
      const post = spy.mock.calls.find((c) =>
        String(c[0]).endsWith('/api/admin/availability/delete-series') && (c[1] as RequestInit | undefined)?.method === 'POST')
      expect(post).toBeDefined()
      const body = JSON.parse((post![1] as RequestInit).body as string)
      expect(body).toMatchObject({ staffId: 'st1', date: monday, scope: 'ALL', seriesId: 's1' })
    })
  })

  it('does not offer series actions to a manager without the edit grant', async () => {
    const withSeries = {
      ...data,
      entries: [
        {
          id: 'e1', staffId: 'st1', date: monday, type: 'AVAILABLE', isAllDay: true, startTime: null, endTime: null,
          windows: [], status: 'APPROVED', timeOff: false, notes: null, reason: null, reviewNote: null,
          seriesId: 's1', seriesEndDate: shiftDay(monday, 21), lockedAt: null, lockedById: null, lockedReason: null,
        },
      ],
      series: [{ id: 's1', startDate: monday, endDate: shiftDay(monday, 21), dates: [monday] }],
      queue: { pending: [], requests: [] },
    }
    mockFetch(withSeries)
    render(<AvailabilityAdminClient role="MANAGER" sessionVenueId="v1" defaultVenueId="v1" canEdit={false} />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('00:00–24:00'))

    expect(screen.queryByText('DELETE SERIES')).toBeNull()
  })

  it('offers series actions to a restricted manager with the edit grant', async () => {
    const withSeries = {
      ...data,
      entries: [
        {
          id: 'e1', staffId: 'st1', date: monday, type: 'AVAILABLE', isAllDay: true, startTime: null, endTime: null,
          windows: [], status: 'APPROVED', timeOff: false, notes: null, reason: null, reviewNote: null,
          seriesId: 's1', seriesEndDate: shiftDay(monday, 21), lockedAt: null, lockedById: null, lockedReason: null,
        },
      ],
      series: [{ id: 's1', startDate: monday, endDate: shiftDay(monday, 21), dates: [monday] }],
      queue: { pending: [], requests: [] },
    }
    mockFetch(withSeries)
    render(<AvailabilityAdminClient role="MANAGER" sessionVenueId="v1" defaultVenueId="v1" canEdit />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('00:00–24:00'))

    expect(await screen.findByText('DELETE SERIES')).toBeDefined()
  })

  it('shows a stored note on an approved grid day', async () => {
    const withNote = {
      ...data,
      entries: [
        {
          id: 'e1', staffId: 'st1', date: monday, type: 'AVAILABLE', isAllDay: true, startTime: null, endTime: null,
          windows: [], status: 'APPROVED', timeOff: false, notes: 'SCHOOL PICKUP', reason: null, reviewNote: null,
          seriesId: null, seriesEndDate: null, lockedAt: null, lockedById: null, lockedReason: null,
        },
      ],
      queue: { pending: [], requests: [] },
    }
    mockFetch(withNote)
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    expect(await screen.findByText('NOTE: SCHOOL PICKUP')).toBeDefined()
  })

  it('opens the staff editor when a name in the grid is clicked', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (url: unknown) => {
      const u = String(url)
      if (/\/api\/admin\/staff\/[^/]+$/.test(u)) {
        return {
          ok: true, status: 200, json: async () => ({
            id: 'st1', firstName: 'TAYLOR', lastName: 'REED', email: null, role: 'STAFF', venueId: 'v1',
            departmentId: null, hourlyRate: null, employmentType: 'CASUAL', taxCode: null, kiwiSaverRate: null,
            studentLoan: false, swiftPosId: null, myHrId: null, loadedReportsId: null, sections: [], positions: [],
            staffVenues: [],
          }),
        } as Response
      }
      if (u.includes('/api/admin/venues') || u.includes('/api/admin/departments') || u.includes('/api/admin/sections') || u.includes('/api/admin/positions')) {
        return { ok: true, status: 200, json: async () => [] } as Response
      }
      return { ok: true, status: 200, json: async () => data } as Response
    })

    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    const nameButtons = await screen.findAllByTitle('EDIT STAFF')
    fireEvent.click(nameButtons[0])
    expect(await screen.findByText('EDIT STAFF')).toBeDefined()
  })

  it('renders the shared DateNav range control and position group headers', async () => {
    const grouped = {
      ...data,
      staff: [
        { id: 'st1', firstName: 'TAYLOR', lastName: 'REED', employmentType: 'CASUAL', positions: [{ id: 'p1', name: 'MANAGER', colour: '#F00' }] },
        { id: 'st2', firstName: 'ANN', lastName: 'LEE', employmentType: 'CASUAL', positions: [{ id: 'p2', name: 'SENIOR', colour: null }] },
      ],
      positions: [
        { id: 'p1', name: 'MANAGER', colour: '#F00', sortOrder: 0 },
        { id: 'p2', name: 'SENIOR', colour: null, sortOrder: 1 },
      ],
      queue: { pending: [], requests: [] },
      entries: [],
    }
    mockFetch(grouped)
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    // DateNav renders its SELECT trigger (same control as Orders/Roster).
    expect(await screen.findByTitle('SELECT DATE')).toBeDefined()
    expect(screen.getByText('MANAGER')).toBeDefined()
    expect(screen.getByText('SENIOR')).toBeDefined()
  })

  it('pins a day, keeps the position groups and floats the available staff within each', async () => {
    const pinned = {
      ...data,
      staff: [
        { id: 'st1', firstName: 'TAYLOR', lastName: 'REED', employmentType: 'CASUAL', positions: [{ id: 'p1', name: 'MANAGER', colour: null }] },
        { id: 'st2', firstName: 'ANN', lastName: 'LEE', employmentType: 'CASUAL', positions: [{ id: 'p1', name: 'MANAGER', colour: null }] },
      ],
      positions: [{ id: 'p1', name: 'MANAGER', colour: null, sortOrder: 0 }],
      entries: [
        {
          id: 'e1', staffId: 'st2', date: monday, type: 'AVAILABLE', isAllDay: true, startTime: null, endTime: null,
          windows: [], status: 'APPROVED', timeOff: false, notes: null, reason: null, reviewNote: null,
          seriesId: null, seriesEndDate: null, lockedAt: null, lockedById: null, lockedReason: null,
        },
      ],
      queue: { pending: [], requests: [] },
    }
    mockFetch(pinned)
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    let names = screen.getAllByText(/TAYLOR REED|ANN LEE/).map((el) => el.textContent ?? '')
    expect(names[names.length - 1]).toContain('ANN LEE')

    // Clicking the day header pins it (ANN is green for Monday).
    fireEvent.click(screen.getByText(/^MON \d+/))

    await waitFor(() => {
      names = screen.getAllByText(/TAYLOR REED|ANN LEE/).map((el) => el.textContent ?? '')
      expect(names[0]).toContain('ANN LEE')
      expect(names[names.length - 1]).toContain('TAYLOR REED')
    })
    expect(screen.getByText(/SHOWING STAFF AVAILABLE ON/)).toBeDefined()
    // The position grouping survives the pin.
    expect(screen.getByText('MANAGER')).toBeDefined()
  })

  it('drag-fills a day across the row from the corner handle', async () => {
    const withEntry = {
      ...data,
      entries: [
        {
          id: 'e1', staffId: 'st1', date: monday, type: 'AVAILABLE', isAllDay: true, startTime: null, endTime: null,
          windows: [], status: 'APPROVED', timeOff: false, notes: null, reason: null, reviewNote: null,
          seriesId: null, seriesEndDate: null, lockedAt: null, lockedById: null, lockedReason: null,
        },
      ],
      queue: { pending: [], requests: [] },
    }
    const spy = mockFetch(withEntry)
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    const handle = await screen.findByTitle('DRAG TO COPY THIS DAY')
    const target = document.querySelector('[data-fill-col="1"]') as HTMLElement
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => target })

    fireEvent(handle, new MouseEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }))
    fireEvent(handle, new MouseEvent('pointermove', { bubbles: true, clientX: 60, clientY: 60 }))
    fireEvent(handle, new MouseEvent('pointerup', { bubbles: true, clientX: 60, clientY: 60 }))

    expect(await screen.findByText('COPY AVAILABILITY')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'CONFIRM' }))

    await waitFor(() => {
      const post = spy.mock.calls.find((c) =>
        String(c[0]).endsWith('/api/admin/availability') && (c[1] as RequestInit | undefined)?.method === 'POST')
      expect(post).toBeDefined()
      const body = JSON.parse((post![1] as RequestInit).body as string)
      expect(body.staffId).toBe('st1')
      expect(body.date).toBe(shiftDay(monday, 1))
      expect(body.availability.type).toBe('AVAILABLE')
    })
  })

  it('does not copy anything when the drag confirmation is cancelled', async () => {
    const withEntry = {
      ...data,
      entries: [
        {
          id: 'e1', staffId: 'st1', date: monday, type: 'AVAILABLE', isAllDay: true, startTime: null, endTime: null,
          windows: [], status: 'APPROVED', timeOff: false, notes: null, reason: null, reviewNote: null,
          seriesId: null, seriesEndDate: null, lockedAt: null, lockedById: null, lockedReason: null,
        },
      ],
      queue: { pending: [], requests: [] },
    }
    const spy = mockFetch(withEntry)
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    const handle = await screen.findByTitle('DRAG TO COPY THIS DAY')
    const target = document.querySelector('[data-fill-col="1"]') as HTMLElement
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => target })

    fireEvent(handle, new MouseEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }))
    fireEvent(handle, new MouseEvent('pointermove', { bubbles: true, clientX: 60, clientY: 60 }))
    fireEvent(handle, new MouseEvent('pointerup', { bubbles: true, clientX: 60, clientY: 60 }))

    fireEvent.click(await screen.findByRole('button', { name: 'CANCEL' }))
    await waitFor(() => expect(screen.queryByText('COPY AVAILABILITY')).toBeNull())
    const post = spy.mock.calls.find((c) =>
      String(c[0]).endsWith('/api/admin/availability') && (c[1] as RequestInit | undefined)?.method === 'POST')
    expect(post).toBeUndefined()
  })

  it('shows a lock badge and unlocks through the day PATCH', async () => {
    const locked = {
      ...data,
      entries: [{
        id: 'e1', staffId: 'st1', date: monday, type: 'AVAILABLE', isAllDay: true, startTime: null, endTime: null,
        windows: [], status: 'APPROVED', timeOff: false, notes: null, reason: null, reviewNote: null,
        seriesId: null, seriesEndDate: null, lockedAt: '2026-10-20T01:00:00.000Z', lockedById: 'admin1', lockedReason: 'CONFIRMED',
      }],
      queue: { pending: [], requests: [] },
    }
    const spy = mockFetch(locked)
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    expect(screen.getByText('🔒 LOCKED')).toBeDefined()
    fireEvent.click(screen.getByText('00:00–24:00'))

    expect(await screen.findByText(/LOCKED — UNLOCK TO EDIT/)).toBeDefined()
    fireEvent.click(screen.getByText('UNLOCK'))

    await waitFor(() => {
      const patch = spy.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'PATCH')
      expect(patch).toBeDefined()
      expect(String(patch![0])).toBe('/api/admin/availability/e1')
      expect(JSON.parse((patch![1] as RequestInit).body as string)).toMatchObject({ locked: false })
    })
  })

  it('adds a comment on a locked day through the comment thread', async () => {
    const locked = {
      ...data,
      entries: [{
        id: 'e1', staffId: 'st1', date: monday, type: 'AVAILABLE', isAllDay: true, startTime: null, endTime: null,
        windows: [], status: 'APPROVED', timeOff: false, notes: null, reason: null, reviewNote: null,
        seriesId: null, seriesEndDate: null, lockedAt: '2026-10-20T01:00:00.000Z', lockedById: 'admin1', lockedReason: null,
      }],
      queue: { pending: [], requests: [] },
    }
    const spy = vi.spyOn(global, 'fetch').mockImplementation(async (url: unknown, init?: RequestInit) => {
      if (String(url).includes('/api/admin/availability/comments')) {
        if (init?.method === 'POST') {
          return { ok: true, status: 200, json: async () => ({ comment: { id: 'c1', body: 'AGREED ON THE PHONE', canDelete: true } }) } as Response
        }
        return { ok: true, status: 200, json: async () => ({ comments: [], canDelete: true }) } as Response
      }
      if (init?.method === 'POST') return { ok: true, status: 200, json: async () => ({ success: true }) } as Response
      return { ok: true, status: 200, json: async () => locked } as Response
    })
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('00:00–24:00'))
    const input = await screen.findByPlaceholderText('ADD A COMMENT')
    fireEvent.change(input, { target: { value: '  AGREED ON THE PHONE  ' } })
    fireEvent.click(screen.getByText('ADD'))

    await waitFor(() => {
      const post = spy.mock.calls.find((c) =>
        String(c[0]).includes('/api/admin/availability/comments') &&
        (c[1] as RequestInit | undefined)?.method === 'POST')
      expect(post).toBeDefined()
      expect(JSON.parse((post![1] as RequestInit).body as string)).toEqual({
        date: monday,
        body: 'AGREED ON THE PHONE',
        seriesId: null,
        staffId: 'st1',
        venueId: 'v1',
      })
    })
  })

  it('refreshes a queue-opened editor after locking without reopening', async () => {
    const spy = mockFetch()
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('OPEN →'))
    fireEvent.click(await screen.findByText('OPEN / EDIT'))

    fireEvent.change(screen.getByLabelText('Lock reason'), { target: { value: 'AGREED ON THE PHONE' } })
    fireEvent.click(screen.getByText('LOCK'))

    await waitFor(() => {
      const patch = spy.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'PATCH')
      expect(patch).toBeDefined()
      expect(JSON.parse((patch![1] as RequestInit).body as string)).toEqual({
        locked: true,
        lockedReason: 'AGREED ON THE PHONE',
      })
    })
    expect(await screen.findByText(/LOCKED — UNLOCK TO EDIT/)).toBeDefined()
    expect(screen.getByText('UNLOCK')).toBeDefined()
  })

  it('re-locks the day when a request proposal is saved as an override', async () => {
    const requestOnly = {
      ...data,
      queue: {
        pending: [],
        requests: [{
          ...data.queue.requests[0],
          payload: { availability: { isAllDay: true, type: 'AVAILABLE', windows: [], timeOff: false, notes: 'NEW NOTE' } },
        }],
      },
    }
    const spy = mockFetch(requestOnly)
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('OPEN →'))
    fireEvent.click(screen.getByText('OPEN / EDIT PROPOSED'))
    fireEvent.click(await screen.findByText('SAVE'))

    await waitFor(() => {
      const save = spy.mock.calls.find((c) =>
        String(c[0]).endsWith('/api/admin/availability') && (c[1] as RequestInit | undefined)?.method === 'POST')
      expect(save).toBeDefined()
      expect(JSON.parse((save![1] as RequestInit).body as string).lock).toBe(true)
    })
  })

  it('shift-click selects a day without opening the editor', async () => {
    const withEntry = {
      ...data,
      entries: [{
        id: 'e1', staffId: 'st1', date: monday, type: 'AVAILABLE', isAllDay: true, startTime: null, endTime: null,
        windows: [], status: 'APPROVED', timeOff: false, notes: null, reason: null, reviewNote: null,
        seriesId: null, seriesEndDate: null, lockedAt: null, lockedById: null, lockedReason: null,
      }],
      queue: { pending: [], requests: [] },
    }
    mockFetch(withEntry)
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('00:00–24:00'), { shiftKey: true })

    expect(screen.getByText('CLEAR SELECTED (1)')).toBeDefined()
    expect(screen.queryByText('AVAILABILITY — TAYLOR REED')).toBeNull()
  })

  it('bulk clears selected populated days and keeps the grid mounted', async () => {
    const withEntry = {
      ...data,
      entries: [{
        id: 'e1', staffId: 'st1', date: monday, type: 'AVAILABLE', isAllDay: true, startTime: null, endTime: null,
        windows: [], status: 'APPROVED', timeOff: false, notes: null, reason: null, reviewNote: null,
        seriesId: null, seriesEndDate: null, lockedAt: null, lockedById: null, lockedReason: null,
      }],
      queue: { pending: [], requests: [] },
    }
    const spy = mockFetch(withEntry)
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('SELECT DAYS'))
    fireEvent.click(screen.getByText('00:00–24:00'))
    fireEvent.click(screen.getByText('CLEAR SELECTED (1)'))

    await screen.findByText('CLEAR SELECTED DAYS')
    const clears = screen.getAllByRole('button', { name: 'CLEAR' })
    fireEvent.click(clears[clears.length - 1])

    await waitFor(() => {
      const post = spy.mock.calls.find((c) => String(c[0]).endsWith('/api/admin/availability/clear'))
      expect(post).toBeDefined()
      expect(JSON.parse((post![1] as RequestInit).body as string)).toMatchObject({
        staffId: 'st1', date: monday, scope: 'THIS',
      })
    })
    expect(screen.getByText('TAYLOR REED')).toBeDefined()
    expect(screen.queryByText('LOADING')).toBeNull()
  })

  it('skips locked days when drag-filling', async () => {
    const withEntry = {
      ...data,
      entries: [
        {
          id: 'e1', staffId: 'st1', date: monday, type: 'AVAILABLE', isAllDay: true, startTime: null, endTime: null,
          windows: [], status: 'APPROVED', timeOff: false, notes: null, reason: null, reviewNote: null,
          seriesId: null, seriesEndDate: null, lockedAt: null, lockedById: null, lockedReason: null,
        },
        {
          id: 'e2', staffId: 'st1', date: shiftDay(monday, 1), type: 'AVAILABLE', isAllDay: true, startTime: null, endTime: null,
          windows: [], status: 'APPROVED', timeOff: false, notes: null, reason: null, reviewNote: null,
          seriesId: null, seriesEndDate: null, lockedAt: '2026-10-20T01:00:00.000Z', lockedById: 'admin1', lockedReason: null,
        },
      ],
      queue: { pending: [], requests: [] },
    }
    const spy = mockFetch(withEntry)
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    const handle = (await screen.findAllByTitle('DRAG TO COPY THIS DAY'))[0]
    const target = document.querySelector('[data-fill-col="1"]') as HTMLElement
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => target })

    fireEvent(handle, new MouseEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }))
    fireEvent(handle, new MouseEvent('pointermove', { bubbles: true, clientX: 60, clientY: 60 }))
    fireEvent(handle, new MouseEvent('pointerup', { bubbles: true, clientX: 60, clientY: 60 }))

    expect(await screen.findByText(/LOCKED DAY SKIPPED/)).toBeDefined()
    expect(screen.queryByText('COPY AVAILABILITY')).toBeNull()
    const post = spy.mock.calls.find((c) =>
      String(c[0]).endsWith('/api/admin/availability') && (c[1] as RequestInit | undefined)?.method === 'POST')
    expect(post).toBeUndefined()
  })
  it('offers a weekly series when copying a series day', async () => {
    const withSeries = {
      ...data,
      entries: [
        {
          id: 'e1', staffId: 'st1', date: monday, type: 'AVAILABLE', isAllDay: true, startTime: null, endTime: null,
          windows: [], status: 'APPROVED', timeOff: false, notes: null, reason: null, reviewNote: null,
          seriesId: 's1', seriesEndDate: shiftDay(monday, 21),
        },
      ],
      series: [{ id: 's1', startDate: monday, endDate: shiftDay(monday, 21), dates: [monday] }],
      queue: { pending: [], requests: [] },
    }
    const spy = mockFetch(withSeries)
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    const handle = await screen.findByTitle('DRAG TO COPY THIS DAY')
    const target = document.querySelector('[data-fill-col="1"]') as HTMLElement
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => target })

    fireEvent(handle, new MouseEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }))
    fireEvent(handle, new MouseEvent('pointermove', { bubbles: true, clientX: 60, clientY: 60 }))
    fireEvent(handle, new MouseEvent('pointerup', { bubbles: true, clientX: 60, clientY: 60 }))

    expect(await screen.findByText('COPY AVAILABILITY')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'WEEKLY SERIES' }))
    fireEvent.click(screen.getByRole('button', { name: 'CONFIRM' }))

    await waitFor(() => {
      const post = spy.mock.calls.find((c) =>
        String(c[0]).endsWith('/api/admin/availability') && (c[1] as RequestInit | undefined)?.method === 'POST')
      expect(post).toBeDefined()
      const body = JSON.parse((post![1] as RequestInit).body as string)
      expect(body.date).toBe(shiftDay(monday, 1))
      expect(body.repeat).toEqual({ weeks: 4 })
      expect(body.seriesId).toBeNull()
    })
  })

  const avEntry = (id: string, date: string, lockedAt: string | null = null) => ({
    id, staffId: 'st1', date, type: 'AVAILABLE', isAllDay: true, startTime: null, endTime: null,
    windows: [], status: 'APPROVED', timeOff: false, notes: null, reason: null, reviewNote: null,
    seriesId: null, seriesEndDate: null, lockedAt, lockedById: lockedAt ? 'admin1' : null, lockedReason: null,
  })

  async function selectRangeTo(dayIndices: number[]) {
    fireEvent.click(screen.getByText('SELECT DAYS'))
    const cells = document.querySelectorAll('[data-fill-col]')
    fireEvent.click(cells[dayIndices[0]])
    fireEvent.click(cells[dayIndices[dayIndices.length - 1]], { shiftKey: true })
  }

  it('marks a restored day with its DECLINED date on the grid cell', async () => {
    const declinedAt = '2026-12-04T12:00:00.000Z'
    mockFetch({
      ...data,
      entries: [{ ...avEntry('e1', monday), declinedAt }],
      queue: { pending: [], requests: [] },
    })
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    expect(screen.getByText(`DECLINED ${formatDateDMY(localDayKey(new Date(declinedAt)))}`)).toBeDefined()
    // The restored row is APPROVED, so the plain APPROVED banner is absent.
    expect(screen.queryByText('APPROVED')).toBeNull()
  })

  it('shift-click selects a contiguous range of days on one row', async () => {
    mockFetch({
      ...data,
      entries: [avEntry('e1', monday), avEntry('e3', shiftDay(monday, 2))],
      queue: { pending: [], requests: [] },
    })
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    await selectRangeTo([0, 2])

    expect(screen.getByText('CLEAR SELECTED (3)')).toBeDefined()
    expect(screen.getByText('LOCK SELECTED (2)')).toBeDefined()
  })

  it('bulk locks every populated selected day with the reason', async () => {
    const spy = mockFetch({
      ...data,
      entries: [avEntry('e1', monday), avEntry('e3', shiftDay(monday, 2))],
      queue: { pending: [], requests: [] },
    })
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    await selectRangeTo([0, 2])
    fireEvent.click(screen.getByText('LOCK SELECTED (2)'))

    expect(await screen.findByText('LOCK SELECTED DAYS')).toBeDefined()
    fireEvent.change(screen.getByLabelText('Bulk lock reason'), { target: { value: '  AGREED ON THE PHONE  ' } })
    fireEvent.click(screen.getByRole('button', { name: 'LOCK' }))

    await waitFor(() => {
      const patches = spy.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === 'PATCH')
      expect(patches).toHaveLength(2)
      expect(patches.map((c) => String(c[0])).sort()).toEqual([
        '/api/admin/availability/e1',
        '/api/admin/availability/e3',
      ])
      for (const patch of patches) {
        expect(JSON.parse((patch[1] as RequestInit).body as string)).toEqual({
          locked: true,
          lockedReason: 'AGREED ON THE PHONE',
        })
      }
    })
    expect(await screen.findByText('2 DAYS LOCKED · 1 SKIPPED')).toBeDefined()
  })

  it('skips blank and already-locked selected days and treats the reason as optional', async () => {
    const spy = mockFetch({
      ...data,
      entries: [
        avEntry('e1', monday),
        avEntry('e2', shiftDay(monday, 1), '2026-10-20T01:00:00.000Z'),
      ],
      queue: { pending: [], requests: [] },
    })
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    await selectRangeTo([0, 2])

    expect(screen.getByText('LOCK SELECTED (1)')).toBeDefined()
    fireEvent.click(screen.getByText('LOCK SELECTED (1)'))
    fireEvent.click(await screen.findByRole('button', { name: 'LOCK' }))

    await waitFor(() => {
      const patches = spy.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === 'PATCH')
      expect(patches).toHaveLength(1)
      expect(String(patches[0][0])).toBe('/api/admin/availability/e1')
      expect(JSON.parse((patches[0][1] as RequestInit).body as string)).toEqual({
        locked: true,
        lockedReason: null,
      })
    })
    expect(await screen.findByText('1 DAY LOCKED · 2 SKIPPED')).toBeDefined()
  })

  it('bulk unlocks every locked selected day through the bulk route', async () => {
    const spy = vi.spyOn(global, 'fetch').mockImplementation(async (url: unknown, init?: RequestInit) => {
      if (String(url).includes('/locks/unlock') && init?.method === 'POST') {
        return { ok: true, status: 200, json: async () => ({ success: true, unlocked: [monday, shiftDay(monday, 2)], count: 2 }) } as Response
      }
      return {
        ok: true, status: 200,
        json: async () => ({
          ...data,
          entries: [
            avEntry('e1', monday, '2026-10-20T01:00:00.000Z'),
            avEntry('e3', shiftDay(monday, 2), '2026-10-20T01:00:00.000Z'),
          ],
          queue: { pending: [], requests: [] },
        }),
      } as Response
    })
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    await selectRangeTo([0, 2])

    expect(screen.queryByText('LOCK SELECTED (2)')).toBeNull()
    fireEvent.click(screen.getByText('UNLOCK SELECTED (2)'))
    expect(await screen.findByText('UNLOCK SELECTED DAYS')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'UNLOCK' }))

    await waitFor(() => {
      const post = spy.mock.calls.find((c) =>
        String(c[0]).includes('/api/admin/availability/locks/unlock') &&
        (c[1] as RequestInit | undefined)?.method === 'POST')
      expect(post).toBeDefined()
      expect(JSON.parse((post![1] as RequestInit).body as string)).toEqual({
        venueId: 'v1',
        ids: ['e1', 'e3'],
      })
    })
    expect(await screen.findByText(/2 DAYS UNLOCKED/)).toBeDefined()
  })

  it('shows both lock and unlock counts for a mixed selection', async () => {
    mockFetch({
      ...data,
      entries: [
        avEntry('e1', monday),
        avEntry('e2', shiftDay(monday, 1), '2026-10-20T01:00:00.000Z'),
      ],
      queue: { pending: [], requests: [] },
    })
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    await selectRangeTo([0, 1])

    expect(screen.getByText('LOCK SELECTED (1)')).toBeDefined()
    expect(screen.getByText('UNLOCK SELECTED (1)')).toBeDefined()
  })

  it('surfaces a failed bulk unlock inline', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (url: unknown, init?: RequestInit) => {
      if (String(url).includes('/locks/unlock') && init?.method === 'POST') {
        return { ok: false, status: 409, json: async () => ({ error: 'UNLOCK REJECTED' }) } as Response
      }
      return {
        ok: true, status: 200,
        json: async () => ({
          ...data,
          entries: [avEntry('e1', monday, '2026-10-20T01:00:00.000Z')],
          queue: { pending: [], requests: [] },
        }),
      } as Response
    })
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('SELECT DAYS'))
    fireEvent.click(document.querySelectorAll('[data-fill-col]')[0])
    fireEvent.click(screen.getByText('UNLOCK SELECTED (1)'))
    fireEvent.click(await screen.findByRole('button', { name: 'UNLOCK' }))

    expect(await screen.findByText(/FAILED TO UNLOCK — UNLOCK REJECTED/)).toBeDefined()
  })

  it('surfaces a failed bulk lock inline', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (_url: unknown, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        return { ok: false, status: 409, json: async () => ({ error: 'LOCK REJECTED' }) } as Response
      }
      return { ok: true, status: 200, json: async () => ({ ...data, entries: [avEntry('e1', monday)], queue: { pending: [], requests: [] } }) } as Response
    })
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('SELECT DAYS'))
    fireEvent.click(document.querySelectorAll('[data-fill-col]')[0])
    fireEvent.click(screen.getByText('LOCK SELECTED (1)'))
    fireEvent.click(await screen.findByRole('button', { name: 'LOCK' }))

    expect(await screen.findByText(/FAILED TO LOCK — LOCK REJECTED/)).toBeDefined()
  })

  it('hides the bulk-unlock action without the edit grant', async () => {
    mockFetch({
      ...data,
      entries: [avEntry('e1', monday, '2026-10-20T01:00:00.000Z')],
      queue: { pending: [], requests: [] },
    })
    render(<AvailabilityAdminClient role="MANAGER" sessionVenueId="v1" defaultVenueId="v1" canEdit={false} />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('SELECT DAYS'))
    fireEvent.click(document.querySelectorAll('[data-fill-col]')[0])

    expect(screen.getByText('CLEAR SELECTED (1)')).toBeDefined()
    expect(screen.queryByText(/UNLOCK SELECTED/)).toBeNull()
  })

  it('hides the bulk-lock action without the edit grant', async () => {
    mockFetch({
      ...data,
      entries: [avEntry('e1', monday)],
      queue: { pending: [], requests: [] },
    })
    render(<AvailabilityAdminClient role="MANAGER" sessionVenueId="v1" defaultVenueId="v1" canEdit={false} />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('SELECT DAYS'))
    fireEvent.click(document.querySelectorAll('[data-fill-col]')[0])

    expect(screen.getByText('CLEAR SELECTED (1)')).toBeDefined()
    expect(screen.queryByText(/LOCK SELECTED/)).toBeNull()
  })

  it('no longer renders the legacy review-note grid marker', async () => {
    mockFetch({
      ...data,
      entries: [{ ...avEntry('e1', monday), reviewNote: 'CALLED BACK' }],
      queue: { pending: [], requests: [] },
    })
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    expect(screen.queryByLabelText('Review note: CALLED BACK')).toBeNull()
  })

  it('shows the comment thread on a declaration and adds a comment', async () => {
    const spy = vi.spyOn(global, 'fetch').mockImplementation(async (url: unknown, init?: RequestInit) => {
      if (String(url).includes('/api/admin/availability/comments')) {
        if (init?.method === 'POST') {
          return {
            ok: true,
            status: 200,
            json: async () => ({ comment: { id: 'c1', body: 'CALLED BACK', source: 'MANAGER', canDelete: true } }),
          } as Response
        }
        return { ok: true, status: 200, json: async () => ({ comments: [], canDelete: true }) } as Response
      }
      if (init?.method === 'POST') return { ok: true, status: 200, json: async () => ({ success: true }) } as Response
      return { ok: true, status: 200, json: async () => ({ ...data, queue: { ...data.queue, requests: [] } }) } as Response
    })
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('OPEN →'))

    expect(screen.queryByLabelText('Review note for declaration')).toBeNull()
    expect(screen.queryByLabelText('Worker note for declaration')).toBeNull()

    const input = await screen.findByPlaceholderText('ADD A COMMENT')
    fireEvent.change(input, { target: { value: '  CALLED BACK  ' } })
    fireEvent.click(screen.getByText('ADD'))

    await waitFor(() => {
      const post = spy.mock.calls.find((c) =>
        String(c[0]).includes('/api/admin/availability/comments') &&
        (c[1] as RequestInit | undefined)?.method === 'POST')
      expect(post).toBeDefined()
      const body = JSON.parse((post![1] as RequestInit).body as string)
      expect(body).toEqual({ date: monday, body: 'CALLED BACK', seriesId: null, staffId: 'st1', venueId: 'v1' })
    })
  })

  it('posts a declaration comment to every day in the series', async () => {
    const p1 = { ...data.queue.pending[0], id: 'p1', date: monday, seriesId: 's1', seriesEndDate: null }
    const p2 = { ...data.queue.pending[0], id: 'p2', date: shiftDay(monday, 7), seriesId: 's1', seriesEndDate: null }
    const spy = vi.spyOn(global, 'fetch').mockImplementation(async (url: unknown, init?: RequestInit) => {
      if (String(url).includes('/api/admin/availability/comments')) {
        if (init?.method === 'POST') {
          return { ok: true, status: 200, json: async () => ({ comment: { id: 'c1', body: 'CALLED BACK', canDelete: true } }) } as Response
        }
        return { ok: true, status: 200, json: async () => ({ comments: [], canDelete: true, canAdd: true }) } as Response
      }
      if (init?.method === 'POST') return { ok: true, status: 200, json: async () => ({ success: true }) } as Response
      return { ok: true, status: 200, json: async () => ({ ...data, queue: { pending: [p1, p2], requests: [] } }) } as Response
    })
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('OPEN →'))

    const input = await screen.findByPlaceholderText('ADD A COMMENT')
    expect(screen.getByText(/ADD APPLIES THE COMMENT TO EVERY DAY/)).toBeDefined()
    fireEvent.change(input, { target: { value: 'CALLED BACK' } })
    fireEvent.click(screen.getByText('ADD'))

    await waitFor(() => {
      const posts = spy.mock.calls.filter((c) =>
        String(c[0]).includes('/api/admin/availability/comments') &&
        (c[1] as RequestInit | undefined)?.method === 'POST')
      expect(posts).toHaveLength(2)
      const dates = posts.map((p) => JSON.parse((p[1] as RequestInit).body as string).date).sort()
      expect(dates).toEqual([monday, shiftDay(monday, 7)].sort())
    })
  })

  it('deletes a comment from the declaration thread when the server allows it', async () => {
    const spy = vi.spyOn(global, 'fetch').mockImplementation(async (url: unknown, init?: RequestInit) => {
      if (String(url).includes('/api/admin/availability/comments')) {
        if (init?.method === 'DELETE') return { ok: true, status: 200, json: async () => ({ success: true }) } as Response
        return {
          ok: true,
          status: 200,
          json: async () => ({
            comments: [{
              id: 'c1', body: 'OLD NOTE', source: 'WORKER_APP', authorId: 'st1',
              authorName: 'TAYLOR REED', createdAt: '2026-11-12T01:00:00.000Z', canDelete: true,
            }],
            canDelete: true,
          }),
        } as Response
      }
      if (init?.method === 'POST') return { ok: true, status: 200, json: async () => ({ success: true }) } as Response
      return { ok: true, status: 200, json: async () => ({ ...data, queue: { ...data.queue, requests: [] } }) } as Response
    })
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('OPEN →'))

    fireEvent.click(await screen.findByLabelText('Delete comment c1'))

    await waitFor(() => {
      const del = spy.mock.calls.find((c) =>
        String(c[0]).includes('/api/admin/availability/comments') &&
        (c[1] as RequestInit | undefined)?.method === 'DELETE')
      expect(del).toBeDefined()
      expect(JSON.parse((del![1] as RequestInit).body as string)).toEqual({ id: 'c1', venueId: 'v1' })
    })
  })

  const seriesWithLocks = () => {
    const week2 = shiftDay(monday, 7)
    const week3 = shiftDay(monday, 14)
    return {
      week2,
      week3,
      data: {
        ...data,
        entries: [{
          id: 'e1', staffId: 'st1', date: monday, type: 'AVAILABLE', isAllDay: true, startTime: null, endTime: null,
          windows: [], status: 'APPROVED', timeOff: false, notes: null, reason: null, reviewNote: null,
          seriesId: 's1', seriesEndDate: shiftDay(monday, 21), lockedAt: null, lockedById: null, lockedReason: null,
        }],
        series: [{ id: 's1', staffId: 'st1', startDate: monday, endDate: shiftDay(monday, 21), dates: [monday] }],
        queue: { pending: [], requests: [] },
      },
      seriesDates: [
        { date: monday, locked: true, lockedAt: '2026-10-20T01:00:00.000Z', lockedReason: null },
        { date: week2, locked: true, lockedAt: '2026-10-20T01:00:00.000Z', lockedReason: null },
        { date: week3, locked: false, lockedAt: null, lockedReason: null },
      ],
    }
  }

  it('passes the selected locked days as unlockDates when deleting a series', async () => {
    const { week2, data: withSeries, seriesDates } = seriesWithLocks()
    const spy = vi.spyOn(global, 'fetch').mockImplementation(async (url: unknown, init?: RequestInit) => {
      const u = String(url)
      if (u.includes('/delete-series') && init?.method === 'POST') {
        return { ok: true, status: 200, json: async () => ({ mode: 'SAVED', skipped: [], unlocked: [monday, week2], unlockedCount: 2 }) } as Response
      }
      if (u.includes('/availability/series')) {
        return { ok: true, status: 200, json: async () => ({ staffId: 'st1', seriesId: 's1', total: 3, lockedCount: 2, dates: seriesDates }) } as Response
      }
      return { ok: true, status: 200, json: async () => withSeries } as Response
    })
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('00:00–24:00'))
    fireEvent.click(await screen.findByText('DELETE SERIES'))
    expect(await screen.findByText('2 OF 3 DAYS LOCKED')).toBeDefined()
    // The per-date review now reads the series from the read-only series route.
    expect(spy.mock.calls.some((c) => String(c[0]).includes('/api/admin/availability/series?'))).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'WHOLE SERIES' }))

    await waitFor(() => {
      const post = spy.mock.calls.find((c) =>
        String(c[0]).endsWith('/api/admin/availability/delete-series') && (c[1] as RequestInit | undefined)?.method === 'POST')
      expect(post).toBeDefined()
      const body = JSON.parse((post![1] as RequestInit).body as string)
      expect(body.scope).toBe('ALL')
      expect([...body.unlockDates].sort()).toEqual([monday, week2].sort())
    })
  })

  it('unlocks a locked series request and then applies it', async () => {
    const otherDay = shiftDay(monday, 7)
    const requestOnly = {
      ...data,
      entries: [{
        id: 'e1', staffId: 'st1', date: monday, type: 'UNAVAILABLE', isAllDay: true, startTime: null, endTime: null,
        windows: [], status: 'APPROVED', timeOff: false, notes: null, reason: null, reviewNote: null,
        seriesId: 's1', seriesEndDate: null, lockedAt: '2026-10-20T01:00:00.000Z', lockedById: 'm1', lockedReason: null,
      }],
      queue: {
        pending: [],
        requests: [{
          ...data.queue.requests[0],
          scope: 'FROM',
          seriesId: 's1',
          payload: {
            availability: { isAllDay: true, type: 'AVAILABLE', windows: [], timeOff: false, notes: null },
            writeDates: [monday, otherDay],
            removeDates: [],
          },
        }],
      },
    }
    const spy = vi.spyOn(global, 'fetch').mockImplementation(async (url: unknown, init?: RequestInit) => {
      if (String(url).includes('/locks/unlock') && init?.method === 'POST') {
        return { ok: true, status: 200, json: async () => ({ success: true, unlocked: [monday], count: 1 }) } as Response
      }
      if (String(url).includes('/requests/req1') && init?.method === 'POST') {
        return { ok: true, status: 200, json: async () => ({ success: true, skipped: [], wrote: 2 }) } as Response
      }
      return { ok: true, status: 200, json: async () => requestOnly } as Response
    })
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('OPEN →'))
    fireEvent.click(await screen.findByText('UNLOCK & APPLY'))

    expect(await screen.findByText('UNLOCK & APPLY REQUEST')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'UNLOCK & CONTINUE' }))

    await waitFor(() => {
      // Only the request's locked target row is unlocked — never a whole series.
      const unlock = spy.mock.calls.find((c) =>
        String(c[0]).includes('/api/admin/availability/locks/unlock') && (c[1] as RequestInit | undefined)?.method === 'POST')
      expect(unlock).toBeDefined()
      expect(JSON.parse((unlock![1] as RequestInit).body as string)).toEqual({
        venueId: 'v1', ids: ['e1'],
      })
      const apply = spy.mock.calls.find((c) => String(c[0]).includes('/requests/req1'))
      expect(apply).toBeDefined()
      expect(JSON.parse((apply![1] as RequestInit).body as string).action).toBe('APPLY')
    })
  })

  it('flags next-roster-week / past-cut-off requests as a warning without blocking APPLY', async () => {
    const withCutoff = {
      ...data,
      today: monday,
      cutoff: { day: 4, time: '17:00' },
      nowMinutes: 10 * 60,
    }
    const spy = mockFetch(withCutoff)
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    expect(screen.getByText(/PAST CUT-OFF \/ NEXT ROSTER WEEK REQUESTS/)).toBeDefined()

    fireEvent.click(screen.getByText('OPEN →'))
    expect((await screen.findAllByText('PAST CUT-OFF')).length).toBeGreaterThan(0)
    fireEvent.click(await screen.findByText('APPLY'))

    await waitFor(() => {
      const post = spy.mock.calls.find((c) => String(c[0]).includes('/requests/req1'))
      expect(post).toBeDefined()
      expect(JSON.parse((post![1] as RequestInit).body as string).action).toBe('APPLY')
    })
  })

  it('opens the read-only history from the grid toolbar and from a person', async () => {
    const history = {
      venueId: 'v1',
      today: monday,
      from: monday,
      to: monday,
      staff: [{ id: 'st1', name: 'TAYLOR REED' }],
      requests: [],
      days: [],
      truncated: false,
    }
    const spy = vi.spyOn(global, 'fetch').mockImplementation(async (url: unknown) => {
      if (String(url).includes('/availability/history')) {
        return { ok: true, status: 200, json: async () => history } as Response
      }
      return { ok: true, status: 200, json: async () => data } as Response
    })
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByRole('button', { name: 'HISTORY' }))

    expect(await screen.findByText('AVAILABILITY HISTORY')).toBeDefined()
    expect(spy.mock.calls.some((c) => String(c[0]).includes('/api/admin/availability/history?venueId=v1'))).toBe(true)

    // The person modal carries its own HISTORY shortcut, scoped to that person.
    fireEvent.click(screen.getByText('[ESC]'))
    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('OPEN →'))
    const historyButtons = await screen.findAllByRole('button', { name: 'HISTORY' })
    // The person modal is rendered before the grid toolbar, so its shortcut is first.
    fireEvent.click(historyButtons[0])

    await waitFor(() => {
      const scoped = spy.mock.calls.filter((c) => String(c[0]).includes('/availability/history'))
      expect(scoped.length).toBeGreaterThan(1)
      expect((screen.getByLabelText('Filter history by staff') as HTMLSelectElement).value).toBe('st1')
    })
  })

  it('opens the locked-days pop-up from the toolbar and unlocks a row', async () => {
    const locked = {
      venueId: 'v1',
      today: monday,
      timezone: 'Pacific/Auckland',
      from: monday,
      to: shiftDay(monday, 90),
      status: 'ALL',
      staff: [{ id: 'st1', name: 'TAYLOR REED' }],
      rows: [{
        id: 'a1', staffId: 'st1', staffName: 'TAYLOR REED', date: monday,
        type: 'AVAILABLE', isAllDay: true, windows: [], status: 'APPROVED',
        lockedAt: '2026-10-20T01:00:00.000Z', lockedById: 'm1', lockedByName: 'SAM LEE',
        lockedReason: 'PHONE', seriesId: null, seriesStartDate: null, seriesEndDate: null,
      }],
      series: [],
      events: [],
      counts: { total: 1, pending: 0, approved: 1, declined: 0, people: 1, series: 0, standalone: 1 },
      eventCounts: { total: 0, locks: 0, unlocks: 0 },
      truncated: false,
    }
    const spy = vi.spyOn(global, 'fetch').mockImplementation(async (url: unknown, init?: RequestInit) => {
      if (String(url).includes('/locks/unlock') && init?.method === 'POST') {
        return { ok: true, status: 200, json: async () => ({ success: true, unlocked: [monday], count: 1 }) } as Response
      }
      if (String(url).includes('/availability/locks')) {
        return { ok: true, status: 200, json: async () => locked } as Response
      }
      return { ok: true, status: 200, json: async () => data } as Response
    })
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByRole('button', { name: '🔒 LOCKS' }))

    expect(await screen.findByText('LOCKED DAYS')).toBeDefined()
    expect(screen.getByText(formatDateDayDMY(monday))).toBeDefined()
    expect(screen.getByText(/LOCKED BY SAM LEE/)).toBeDefined()
    expect(screen.getByText('LOCKED SINCE 20-10-2026')).toBeDefined()

    fireEvent.click(screen.getByRole('button', { name: 'UNLOCK' }))

    await waitFor(() => {
      const post = spy.mock.calls.find((c) =>
        String(c[0]).includes('/api/admin/availability/locks/unlock') &&
        (c[1] as RequestInit | undefined)?.method === 'POST')
      expect(post).toBeDefined()
      expect(JSON.parse((post![1] as RequestInit).body as string)).toEqual({ venueId: 'v1', ids: ['a1'] })
    })
    expect(await screen.findByText('1 DAY UNLOCKED')).toBeDefined()
  })

  it('badges and opens the approved time off to process list (#270)', async () => {
    const leave = {
      venueId: 'v1',
      today: monday,
      timezone: 'Pacific/Auckland',
      from: monday,
      to: monday,
      staff: [{ id: 'st1', name: 'TAYLOR REED' }],
      rows: [{
        id: 'a1', staffId: 'st1', date: monday, type: 'UNAVAILABLE', isAllDay: true,
        startTime: null, endTime: null, windows: [], status: 'APPROVED', timeOff: true,
        notes: null, reason: null, reviewNote: null, seriesId: null, seriesEndDate: null,
        lockedAt: null, lockedById: null, lockedReason: null, declinedAt: null,
        leaveProcessedAt: null, leaveProcessedById: null, leaveProcessedNote: null,
        staffName: 'TAYLOR REED', processedByName: null,
      }],
      counts: { total: 1, toProcess: 1, processed: 0 },
      truncated: false,
    }
    const spy = vi.spyOn(global, 'fetch').mockImplementation(async (url: unknown) => {
      if (String(url).includes('/availability/time-off')) {
        return { ok: true, status: 200, json: async () => leave } as Response
      }
      return { ok: true, status: 200, json: async () => ({ ...data, leaveToProcessCount: 1 }) } as Response
    })
    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(await screen.findByText('TIME OFF TO PROCESS (1)')).toBeDefined()
    fireEvent.click(screen.getByText('TIME OFF TO PROCESS (1)'))

    expect(await screen.findByText('TIME OFF TO PROCESS')).toBeDefined()
    expect(spy.mock.calls.some((c) => String(c[0]).includes('/api/admin/availability/time-off?venueId=v1'))).toBe(true)
    expect(await screen.findByText('MARK PROCESSED')).toBeDefined()
  })
})

describe('AvailabilityAdminClient overlap confirmation (#264)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
  })

  it('shows the 409 conflict and re-sends the plan with MERGE', async () => {
    let posts = 0
    const spy = vi.spyOn(global, 'fetch').mockImplementation(async (url: unknown, init?: RequestInit) => {
      if (String(url).endsWith('/api/admin/availability') && init?.method === 'POST') {
        posts += 1
        if (posts === 1) {
          return {
            ok: false,
            status: 409,
            json: async () => ({
              error: 'OVERLAPPING SERIES',
              needs: 'OVERLAP',
              conflicts: [{ seriesId: 'b', dates: [monday], startDate: monday, endDate: null, count: 1 }],
              takeoverDates: [],
              locked: [],
            }),
          } as Response
        }
        return { ok: true, status: 200, json: async () => ({ mode: 'SAVED', skipped: [] }) } as Response
      }
      return { ok: true, status: 200, json: async () => ({ ...data, queue: { ...data.queue, requests: [] } }) } as Response
    })

    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('OPEN →'))
    fireEvent.click(screen.getByText('OPEN / EDIT'))
    fireEvent.click(await screen.findByText('SAVE'))

    expect(await screen.findByText('OVERLAPPING SERIES')).toBeDefined()
    // A manager gets both merge and take-over.
    fireEvent.click(screen.getByText('MERGE'))

    await waitFor(() => {
      const postCalls = spy.mock.calls.filter((c) =>
        String(c[0]).endsWith('/api/admin/availability') && (c[1] as RequestInit | undefined)?.method === 'POST')
      expect(postCalls).toHaveLength(2)
      const body = JSON.parse((postCalls[1][1] as RequestInit).body as string)
      expect(body.confirmOverlap).toBe(true)
      expect(body.overlapAction).toBe('MERGE')
    })
  })

  it('unlocks the listed days, retries, and asks about the remaining overlap again', async () => {
    let posts = 0
    const spy = vi.spyOn(global, 'fetch').mockImplementation(async (url: unknown, init?: RequestInit) => {
      if (String(url).endsWith('/api/admin/availability') && init?.method === 'POST') {
        posts += 1
        if (posts === 1) {
          return {
            ok: false,
            status: 409,
            json: async () => ({
              error: 'OVERLAPPING SERIES',
              needs: 'BOTH',
              conflicts: [{ seriesId: 'b', dates: [monday], startDate: monday, endDate: null, count: 1 }],
              takeoverDates: [],
              locked: [monday],
            }),
          } as Response
        }
        if (posts === 2) {
          // unlockOnly: exactly the listed lock is cleared, no availability write.
          return { ok: true, status: 200, json: async () => ({ mode: 'UNLOCKED', unlocked: [monday] }) } as Response
        }
        if (posts === 3) {
          // Retry still overlaps; the unlocked list is now empty.
          return {
            ok: false,
            status: 409,
            json: async () => ({
              error: 'OVERLAPPING SERIES',
              needs: 'OVERLAP',
              conflicts: [{ seriesId: 'b', dates: [monday], startDate: monday, endDate: null, count: 1 }],
              takeoverDates: [],
              locked: [],
            }),
          } as Response
        }
        return { ok: true, status: 200, json: async () => ({ mode: 'SAVED', skipped: [] }) } as Response
      }
      return { ok: true, status: 200, json: async () => ({ ...data, queue: { ...data.queue, requests: [] } }) } as Response
    })

    render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText('TAYLOR REED')
    fireEvent.click(screen.getByText('OPEN →'))
    fireEvent.click(screen.getByText('OPEN / EDIT'))
    fireEvent.click(await screen.findByText('SAVE'))

    expect(await screen.findByText('OVERLAPPING SERIES + LOCKED DAYS')).toBeDefined()
    fireEvent.click(screen.getByText('UNLOCK 1 DAY & CONTINUE'))

    // Retry still 409s on the overlap: the modal re-opens without the lock.
    expect(await screen.findByText('OVERLAPPING SERIES')).toBeDefined()
    expect(screen.queryByRole('button', { name: /UNLOCK/ })).toBeNull()

    fireEvent.click(screen.getByText('TAKE OVER'))

    await waitFor(() => {
      const postCalls = spy.mock.calls.filter((c) =>
        String(c[0]).endsWith('/api/admin/availability') && (c[1] as RequestInit | undefined)?.method === 'POST')
      expect(postCalls).toHaveLength(4)
      const unlock = JSON.parse((postCalls[1][1] as RequestInit).body as string)
      expect(unlock).toMatchObject({ unlockOnly: true, confirmUnlock: true })
      const retry = JSON.parse((postCalls[2][1] as RequestInit).body as string)
      expect(retry.unlockOnly ?? false).toBe(false)
      expect(retry.confirmOverlap ?? false).toBe(false)
      const takeOver = JSON.parse((postCalls[3][1] as RequestInit).body as string)
      expect(takeOver).toMatchObject({ confirmOverlap: true, overlapAction: 'KEEP_BOTH' })
    })
  })
})

describe('AvailabilityAdminClient grid view (#447)', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint
    localStorage.clear()
  })

  const gridEntry = (overrides: Record<string, unknown> = {}) => ({
    id: 'e1', staffId: 'st1', date: monday, type: 'AVAILABLE', isAllDay: true,
    startTime: null, endTime: null, windows: [], status: 'APPROVED', timeOff: false,
    notes: null, reason: null, reviewNote: null, seriesId: null, seriesEndDate: null,
    lockedAt: null, lockedById: null, lockedReason: null, declinedAt: null,
    leaveProcessedAt: null, leaveProcessedById: null, leaveProcessedNote: null,
    ...overrides,
  })

  const gridData = (entries: unknown[] = []) => ({
    ...data,
    entries,
    queue: { pending: [], requests: [] },
  })

  function mockGridFetch(entries: unknown[] = []) {
    return vi.spyOn(global, 'fetch').mockImplementation(async (_url: unknown, init?: RequestInit) => {
      if (init?.method === 'POST') return { ok: true, status: 200, json: async () => ({ success: true }) } as Response
      return { ok: true, status: 200, json: async () => gridData(entries) } as Response
    })
  }

  async function renderGrid(entries: unknown[] = []) {
    const spy = mockGridFetch(entries)
    const utils = render(<AvailabilityAdminClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await screen.findAllByText('TAYLOR REED')
    return { ...utils, spy }
  }

  function gridOf(container: HTMLElement): HTMLElement | null {
    const scroller = container.querySelector('[data-scroll-key="availability-grid"]') as HTMLElement | null
    return (scroller?.querySelector('.grid') as HTMLElement | null) ?? null
  }

  function fitButton(): HTMLButtonElement {
    return screen.getByRole('button', { name: 'FIT TO SCREEN' }) as HTMLButtonElement
  }

  function zoomOutButton(): HTMLButtonElement {
    return screen.getByRole('button', { name: 'ZOOM OUT' }) as HTMLButtonElement
  }

  function zoomInButton(): HTMLButtonElement {
    return screen.getByRole('button', { name: 'ZOOM IN' }) as HTMLButtonElement
  }

  function zoomReadout(): string {
    return screen.getByTitle('CURRENT GRID ZOOM').textContent ?? ''
  }

  it('defaults to 100% fixed columns with FIT off and notes visible', async () => {
    const { container } = await renderGrid([gridEntry({ notes: 'SCHOOL PICKUP' })])
    const grid = gridOf(container) as HTMLElement
    expect(grid.style.gridTemplateColumns).toBe('200px repeat(7, minmax(96px, 1fr))')
    expect(grid.style.minWidth).toBe('872px')
    expect(fitButton().getAttribute('aria-pressed')).toBe('false')
    expect(zoomReadout()).toBe('100%')
    expect(zoomOutButton().disabled).toBe(false)
    expect(zoomInButton().disabled).toBe(false)
    expect(screen.getByText('NOTE: SCHOOL PICKUP')).toBeDefined()
    expect(screen.queryByLabelText('NOTE: SCHOOL PICKUP')).toBeNull()
  })

  it('FIT TO SCREEN fits the columns, hides notes behind a marker and toggles back', async () => {
    const { container } = await renderGrid([gridEntry({ notes: 'SCHOOL PICKUP' })])
    fireEvent.click(fitButton())

    expect(fitButton().getAttribute('aria-pressed')).toBe('true')
    expect(zoomReadout()).toBe('FIT')
    let grid = gridOf(container) as HTMLElement
    expect(grid.style.gridTemplateColumns).toBe('160px repeat(7, minmax(18px, 1fr))')
    expect(grid.style.minWidth).toBe('286px')
    expect(screen.queryByText('NOTE: SCHOOL PICKUP')).toBeNull()
    const marker = screen.getByLabelText('NOTE: SCHOOL PICKUP')
    expect(marker.getAttribute('title')).toBe('SCHOOL PICKUP')

    // A compact cell still opens the day editor.
    const cell = container.querySelectorAll('[data-fill-col]')[0]
    fireEvent.click(cell)
    expect(await screen.findByText('AVAILABILITY — TAYLOR REED')).toBeDefined()
    fireEvent.click(screen.getByText('[ESC]'))
    await waitFor(() => expect(screen.queryByText('AVAILABILITY — TAYLOR REED')).toBeNull())

    fireEvent.click(fitButton())
    expect(fitButton().getAttribute('aria-pressed')).toBe('false')
    expect(zoomReadout()).toBe('100%')
    grid = gridOf(container) as HTMLElement
    expect(grid.style.gridTemplateColumns).toBe('200px repeat(7, minmax(96px, 1fr))')
    expect(grid.style.minWidth).toBe('872px')
    expect(screen.getByText('NOTE: SCHOOL PICKUP')).toBeDefined()
  })

  it('zooms out to 75% hiding notes and zooms in to 125%/150% restoring them', async () => {
    const { container } = await renderGrid([gridEntry({ notes: 'SCHOOL PICKUP' })])

    fireEvent.click(zoomOutButton())
    expect(zoomReadout()).toBe('75%')
    let grid = gridOf(container) as HTMLElement
    expect(grid.style.gridTemplateColumns).toBe('200px repeat(7, minmax(72px, 1fr))')
    expect(grid.style.minWidth).toBe('704px')
    expect(screen.queryByText('NOTE: SCHOOL PICKUP')).toBeNull()
    expect(screen.getByLabelText('NOTE: SCHOOL PICKUP')).toBeDefined()

    fireEvent.click(zoomInButton())
    expect(zoomReadout()).toBe('100%')
    expect(screen.getByText('NOTE: SCHOOL PICKUP')).toBeDefined()

    fireEvent.click(zoomInButton())
    expect(zoomReadout()).toBe('125%')
    grid = gridOf(container) as HTMLElement
    expect(grid.style.gridTemplateColumns).toBe('200px repeat(7, minmax(120px, 1fr))')
    expect(grid.style.minWidth).toBe('1040px')
    expect(screen.getByText('NOTE: SCHOOL PICKUP')).toBeDefined()

    fireEvent.click(zoomInButton())
    expect(zoomReadout()).toBe('150%')
    expect(zoomInButton().disabled).toBe(true)
    expect(zoomOutButton().disabled).toBe(false)
    grid = gridOf(container) as HTMLElement
    expect(grid.style.gridTemplateColumns).toBe('200px repeat(7, minmax(144px, 1fr))')
  })

  it('disables ZOOM OUT at the 50% floor', async () => {
    const { container } = await renderGrid()
    fireEvent.click(zoomOutButton())
    fireEvent.click(zoomOutButton())
    expect(zoomReadout()).toBe('50%')
    expect(zoomOutButton().disabled).toBe(true)
    expect(zoomInButton().disabled).toBe(false)
    const grid = gridOf(container) as HTMLElement
    expect(grid.style.gridTemplateColumns).toBe('200px repeat(7, minmax(48px, 1fr))')
    expect(grid.style.minWidth).toBe('536px')
  })

  it('disables zoom while FIT is on and restores the last zoom when FIT turns off', async () => {
    const { container } = await renderGrid()
    fireEvent.click(zoomOutButton())
    expect(zoomReadout()).toBe('75%')

    fireEvent.click(fitButton())
    expect(fitButton().getAttribute('aria-pressed')).toBe('true')
    expect(zoomReadout()).toBe('FIT')
    expect(zoomOutButton().disabled).toBe(true)
    expect(zoomInButton().disabled).toBe(true)
    fireEvent.click(zoomInButton())
    expect(zoomReadout()).toBe('FIT')

    fireEvent.click(fitButton())
    expect(fitButton().getAttribute('aria-pressed')).toBe('false')
    expect(zoomReadout()).toBe('75%')
    const grid = gridOf(container) as HTMLElement
    expect(grid.style.gridTemplateColumns).toBe('200px repeat(7, minmax(72px, 1fr))')
  })

  it('hydrates a stored FIT preference on mount', async () => {
    localStorage.setItem(GRID_VIEW_KEY, JSON.stringify({ fit: true, zoom: 125 }))
    const { container } = await renderGrid([gridEntry({ notes: 'SCHOOL PICKUP' })])
    expect(fitButton().getAttribute('aria-pressed')).toBe('true')
    expect(zoomReadout()).toBe('FIT')
    const grid = gridOf(container) as HTMLElement
    expect(grid.style.gridTemplateColumns).toBe('160px repeat(7, minmax(18px, 1fr))')
    expect(screen.queryByText('NOTE: SCHOOL PICKUP')).toBeNull()
  })

  it('hydrates a stored fixed zoom on mount', async () => {
    localStorage.setItem(GRID_VIEW_KEY, JSON.stringify({ fit: false, zoom: 75 }))
    const { container } = await renderGrid()
    expect(fitButton().getAttribute('aria-pressed')).toBe('false')
    expect(zoomReadout()).toBe('75%')
    const grid = gridOf(container) as HTMLElement
    expect(grid.style.gridTemplateColumns).toBe('200px repeat(7, minmax(72px, 1fr))')
  })

  it('writes the grid preference on FIT and zoom changes, keeping the last zoom', async () => {
    await renderGrid()
    fireEvent.click(zoomOutButton())
    expect(JSON.parse(localStorage.getItem(GRID_VIEW_KEY) ?? 'null')).toEqual({ fit: false, zoom: 75 })
    fireEvent.click(fitButton())
    expect(JSON.parse(localStorage.getItem(GRID_VIEW_KEY) ?? 'null')).toEqual({ fit: true, zoom: 75 })
    fireEvent.click(fitButton())
    expect(JSON.parse(localStorage.getItem(GRID_VIEW_KEY) ?? 'null')).toEqual({ fit: false, zoom: 75 })
  })

  it('falls back to defaults when stored grid preference is malformed', async () => {
    localStorage.setItem(GRID_VIEW_KEY, '{not json')
    const { container } = await renderGrid([gridEntry({ notes: 'SCHOOL PICKUP' })])
    expect(fitButton().getAttribute('aria-pressed')).toBe('false')
    expect(zoomReadout()).toBe('100%')
    const grid = gridOf(container) as HTMLElement
    expect(grid.style.gridTemplateColumns).toBe('200px repeat(7, minmax(96px, 1fr))')
    expect(screen.getByText('NOTE: SCHOOL PICKUP')).toBeDefined()
  })

  it('auto-fits a month range on first visit with empty storage', async () => {
    const { container } = await renderGrid([gridEntry({ notes: 'SCHOOL PICKUP' })])
    expect(fitButton().getAttribute('aria-pressed')).toBe('false')

    fireEvent.click(screen.getByTitle('SELECT DATE'))
    fireEvent.click(screen.getByRole('button', { name: 'MONTH' }))
    fireEvent.click(screen.getByRole('button', { name: 'APPLY' }))

    await waitFor(() => {
      expect(fitButton().getAttribute('aria-pressed')).toBe('true')
      const grid = gridOf(container)
      expect(grid).not.toBeNull()
      const match = (grid as HTMLElement).style.gridTemplateColumns.match(/^160px repeat\((\d+), minmax\(18px, 1fr\)\)$/)
      expect(match).not.toBeNull()
      expect(Number(match![1])).toBeGreaterThan(14)
    })
    expect(zoomReadout()).toBe('FIT')
    expect(screen.queryByText('NOTE: SCHOOL PICKUP')).toBeNull()
    // First visit auto-fit must not count as a stored user preference.
    expect(localStorage.getItem(GRID_VIEW_KEY)).toBeNull()
  })

  it('keeps shift-range selection and drag-fill working in compact FIT mode', async () => {
    const { spy } = await renderGrid([gridEntry()])
    fireEvent.click(fitButton())

    const cells = document.querySelectorAll('[data-fill-col]')
    fireEvent.click(cells[0], { shiftKey: true })
    expect(screen.getByText('CLEAR SELECTED (1)')).toBeDefined()
    expect(screen.queryByText('AVAILABILITY — TAYLOR REED')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'CANCEL' }))

    const handle = await screen.findByTitle('DRAG TO COPY THIS DAY')
    const target = document.querySelector('[data-fill-col="1"]') as HTMLElement
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => target })

    fireEvent(handle, new MouseEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }))
    fireEvent(handle, new MouseEvent('pointermove', { bubbles: true, clientX: 60, clientY: 60 }))
    fireEvent(handle, new MouseEvent('pointerup', { bubbles: true, clientX: 60, clientY: 60 }))

    expect(await screen.findByText('COPY AVAILABILITY')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'CONFIRM' }))

    await waitFor(() => {
      const post = spy.mock.calls.find((c) =>
        String(c[0]).endsWith('/api/admin/availability') && (c[1] as RequestInit | undefined)?.method === 'POST')
      expect(post).toBeDefined()
      expect(JSON.parse((post![1] as RequestInit).body as string)).toMatchObject({
        staffId: 'st1',
        date: shiftDay(monday, 1),
      })
    })
  })

  it('uses compact badges and note marker with full wording in titles in FIT mode', async () => {
    const declinedAt = '2026-12-04T12:00:00.000Z'
    const declinedLabel = `DECLINED ${formatDateDMY(localDayKey(new Date(declinedAt)))}`
    const { container } = await renderGrid([
      gridEntry({
        lockedAt: '2026-10-20T01:00:00.000Z',
        lockedById: 'admin1',
        lockedReason: 'CONFIRMED',
        status: 'PENDING',
        timeOff: true,
        notes: 'SCHOOL PICKUP',
        declinedAt,
      }),
    ])

    fireEvent.click(fitButton())

    expect(screen.queryByText('🔒 LOCKED')).toBeNull()
    const locked = screen.getByLabelText('LOCKED')
    expect(locked.getAttribute('title')).toBe('LOCKED — CONFIRMED')
    expect(screen.getByLabelText('PENDING').textContent).toBe('PEND')
    expect(screen.getByLabelText('TIME OFF').textContent).toBe('TO')
    expect(screen.getByLabelText(declinedLabel).textContent).toBe('↺')
    expect(screen.queryByText('NOTE: SCHOOL PICKUP')).toBeNull()
    const marker = screen.getByLabelText('NOTE: SCHOOL PICKUP')
    expect(marker.getAttribute('title')).toBe('SCHOOL PICKUP')
    const grid = gridOf(container) as HTMLElement
    expect(grid.querySelector('[title="ALL DAY"]')).not.toBeNull()
  })
})
