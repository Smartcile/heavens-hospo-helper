import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))

const pdfMocks = vi.hoisted(() => ({ PdfViewerModal: vi.fn(), generateRosterPdf: vi.fn() }))

vi.mock('@/components/ui/PdfViewerModal', () => ({
  PdfViewerModal: (props: Record<string, unknown>) => {
    pdfMocks.PdfViewerModal(props)
    return null
  },
}))

vi.mock('@/lib/roster-pdf', () => ({
  generateRosterPdf: pdfMocks.generateRosterPdf,
}))

import { RosterClient } from '@/components/admin/RosterClient'
import { keyOfDay, mondayOf, shiftDay } from '@/lib/date-nav'

// The roster grid renders the CURRENT week, so the mocked shift must land on
// this week's Monday or the block never appears (date-dependent test break).
const monday = mondayOf(keyOfDay(new Date()))

const data = {
  staff: [
    { id: 'st1', firstName: 'LIAM', lastName: 'HEAVEN', hourlyRate: 25, employmentType: 'FULL_TIME', departmentName: 'BAR', positions: [{ id: 'p1', name: 'BARISTA', colour: '#60A5FA' }] },
  ],
  shifts: [
    { id: 'sh1', staffId: 'st1', date: monday, startTime: '07:00', endTime: '16:00', breakMinutes: 30, colour: null, tag: null, status: 'PUBLISHED', positionName: 'BARISTA', positionColour: '#60A5FA' },
  ],
  blockedDays: {},
  availability: {},
  budgetedSalesByDate: { [monday]: 1000 },
  summary: { totalCost: 212.5, budgetedSales: 1000, staffingRatio: 21.25, totalPaidHours: 8.5 },
}

// A casual who has opted in on Monday and blocked Tuesday, plus a FT with no
// entries (implied available — no badge).
const availData = {
  staff: [
    { id: 'st1', firstName: 'LIAM', lastName: 'HEAVEN', hourlyRate: 25, employmentType: 'FULL_TIME', departmentName: 'BAR', positions: [] },
    { id: 'st2', firstName: 'TAYLOR', lastName: 'REED', hourlyRate: 22, employmentType: 'CASUAL', departmentName: 'FOH', positions: [] },
  ],
  shifts: [],
  blockedDays: {},
  availability: {
    st2: {
      [monday]: { id: 'a1', type: 'AVAILABLE', isAllDay: true, startTime: null, endTime: null, windows: [], status: 'APPROVED', timeOff: false, notes: null },
      [shiftDay(monday, 1)]: {
        id: 'a2', type: 'UNAVAILABLE', isAllDay: false, startTime: '09:00', endTime: '17:00',
        windows: [{ type: 'UNAVAILABLE', startTime: '09:00', endTime: '17:00' }],
        status: 'PENDING', timeOff: false, notes: 'UNI',
      },
    },
  },
  budgetedSalesByDate: {},
  summary: { totalCost: 0, budgetedSales: 0, staffingRatio: 0, totalPaidHours: 0 },
}

function zIndexOf(el: Element | null): number {
  if (!el) return -1
  const match = (el as HTMLElement).className.match(/(?:^|\s)z-(\d+)(?=\s|$)/)
  return match ? Number(match[1]) : 0
}

function mockFetch(responses: unknown[]) {
  const spy = vi.spyOn(global, 'fetch')
  let i = 0
  spy.mockImplementation(async (url: unknown) => {
    // The weather strip is best-effort and off by default; never consume a
    // sequenced response for it.
    if (String(url).includes('/api/admin/weather')) {
      return { ok: true, json: async () => ({ configured: false }) } as Response
    }
    const r = responses[Math.min(i, responses.length - 1)]
    i += 1
    return { ok: true, json: async () => r } as Response
  })
  return spy
}

describe('RosterClient', () => {
  beforeEach(() => {
    pdfMocks.PdfViewerModal.mockReset()
    pdfMocks.generateRosterPdf.mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint
  })

  it('renders the roster grid with staff, shift blocks and summary footer', async () => {
    mockFetch([[], [], data]) // venues, positions, roster

    render(<RosterClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(await screen.findByText('ROSTER EDITOR')).toBeDefined()
    await waitFor(() => {
      expect(screen.getByText(/LIAM HEAVEN/)).toBeDefined()
      expect(screen.getByText(/07:00 — 16:00/)).toBeDefined()
      expect(screen.getByText(/TOTAL COST/)).toBeDefined()
      expect(screen.getAllByText(/\$212\.50/).length).toBeGreaterThan(0)
      expect(screen.getByText(/BUDGETED SALES \(EXCL GST\)/)).toBeDefined()
      expect(screen.getByText(/STAFFING RATIO/)).toBeDefined()
      expect(screen.getByText(/21\.25%/)).toBeDefined()
      expect(screen.getByText(/TOTAL PAID HOURS/)).toBeDefined()
    })
  })

  it('pins the day header inside a capped scroll container above the staff column', async () => {
    mockFetch([[], [], data])
    const { container } = render(<RosterClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findByText(/LIAM HEAVEN/)

    // The sticky day row only works when its nearest scrollport is the capped
    // grid box (not <main>), so the class contract is the regression guard.
    const scroller = container.querySelector('[data-scroll-key="roster-grid"]') as HTMLElement
    expect(scroller).not.toBeNull()
    expect(scroller.className).toContain('overflow-auto')
    expect(scroller.className).toContain('overscroll-contain')
    expect(scroller.className).toContain('max-h-[70vh]')

    const grid = scroller.firstElementChild as HTMLElement
    const headerCells = Array.from(grid.children).filter((el) =>
      (el as HTMLElement).className.includes('sticky top-0')) as HTMLElement[]
    // TEAM corner + seven day headers.
    expect(headerCells).toHaveLength(8)

    const corner = headerCells.find((el) => el.textContent === 'TEAM')!
    const dayHeader = screen.getAllByTitle('PIN THIS DAY — FLOAT WHO IS FREE TO THE TOP')[0].closest('.sticky') as HTMLElement
    const staffCell = screen.getByText(/LIAM HEAVEN/).parentElement as HTMLElement

    expect(zIndexOf(corner)).toBe(30)
    expect(zIndexOf(dayHeader)).toBe(20)
    expect(zIndexOf(staffCell)).toBe(10)
    // The day row must paint over the horizontally pinned staff column.
    expect(zIndexOf(dayHeader)).toBeGreaterThan(zIndexOf(staffCell))

    // The header background stays opaque so scrolled rows cannot show through.
    fireEvent.click(screen.getAllByTitle('PIN THIS DAY — FLOAT WHO IS FREE TO THE TOP')[0])
    await waitFor(() => expect(screen.getByText('PINNED')).toBeDefined())
    expect(dayHeader.className).toContain('bg-black')
  })

  it('shows toolbar controls: DAY/WEEK, TODAY, PRINT, PUBLISH, ANALYZE, VISUALIZE', async () => {
    mockFetch([[], [], data])

    render(<RosterClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(await screen.findByText('PRINT')).toBeDefined()
    expect(screen.getByText('DAY')).toBeDefined()
    expect(screen.getByText('WEEK')).toBeDefined()
    expect(screen.getAllByText('TODAY').length).toBeGreaterThan(0)
    expect(screen.getByText('ANALYZE')).toBeDefined()
    expect(screen.getByText('VISUALIZE')).toBeDefined()
    expect(screen.getByText(/PUBLISH/)).toBeDefined()
    // Venue switching lives in the sidebar switcher — no in-page venue select.
    expect(screen.queryByText('Venue')).toBeNull()
  })

  it('opens the generated roster PDF in the in-app viewer and revokes the blob URL', async () => {
    mockFetch([[], [], data])
    const originalCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
    const originalRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')
    const createObjectURL = vi.fn(() => 'blob:roster')
    const revokeObjectURL = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true })
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true })
    pdfMocks.generateRosterPdf.mockReturnValue({ output: () => new Blob(['%PDF-1.4']) })

    try {
      const { unmount } = render(<RosterClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
      fireEvent.click(await screen.findByText('PRINT'))

      expect(createObjectURL).toHaveBeenCalledTimes(1)
      const target = (pdfMocks.PdfViewerModal.mock.calls.at(-1)?.[0] as { target?: { url: string; downloadUrl: string; filename: string } }).target
      expect(target).toMatchObject({
        url: 'blob:roster',
        downloadUrl: 'blob:roster',
        filename: `ROSTER-${monday}.pdf`,
      })
      // Never revoked while the viewer is open.
      expect(revokeObjectURL).not.toHaveBeenCalled()

      unmount()
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:roster')
    } finally {
      if (originalCreate) Object.defineProperty(URL, 'createObjectURL', originalCreate)
      else delete (URL as unknown as Record<string, unknown>).createObjectURL
      if (originalRevoke) Object.defineProperty(URL, 'revokeObjectURL', originalRevoke)
      else delete (URL as unknown as Record<string, unknown>).revokeObjectURL
    }
  })

  it('uses the shared date nav and toggles compact density', async () => {
    mockFetch([[], [], data])

    render(<RosterClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    // DateNav (same control as Clocks) renders its SELECT trigger.
    expect(await screen.findByTitle('SELECT DATE')).toBeDefined()

    const compact = screen.getByText('COMPACT')
    expect(compact.className).not.toContain('bg-white')
    compact.click()
    await waitFor(() => expect(compact.className).toContain('bg-white'))
  })

  it('opens the analyze modal with per-role totals', async () => {
    mockFetch([[], [], data])

    render(<RosterClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    const analyze = await screen.findByText('ANALYZE')
    analyze.click()
    await waitFor(() => {
      expect(screen.getByText(/ROLE ANALYSIS/)).toBeDefined()
      expect(screen.getAllByText(/BARISTA/).length).toBeGreaterThan(0)
      expect(screen.getAllByText(/8\.50HRS/).length).toBeGreaterThan(0)
    })
  })

  it('shows hours only for a hidden person while the server totals include their real cost (#453)', async () => {
    const hiddenData = {
      ...data,
      staff: [
        {
          ...data.staff[0],
          hourlyRate: null,
          payHidden: true,
          payVisible: false,
          positions: [{ id: 'p1', name: 'BARISTA', colour: '#60A5FA', rate: null }],
        },
      ],
      staffTotals: { st1: { hours: 8.5, cost: null, shiftCount: 1 } },
      positionTotals: [{ name: 'BARISTA', hours: 8.5, cost: 212.5, count: 1 }],
      summary: { totalCost: 212.5, budgetedSales: 1000, staffingRatio: 21.25, totalPaidHours: 8.5 },
    }
    mockFetch([[], [], hiddenData])

    render(<RosterClient role="MANAGER" sessionVenueId="v1" defaultVenueId="v1" />)

    const hours = await screen.findByText('8.50HRS')
    // The member's own cell must not print the hidden dollar figure.
    const cell = hours.closest('div.sticky') as HTMLElement
    expect(cell.textContent).not.toContain('$')
    // The footer summary still includes the hidden person's real cost.
    await waitFor(() => {
      expect(screen.getByText(/TOTAL COST/)).toBeDefined()
      expect(screen.getByText('$212.50')).toBeDefined()
      expect(screen.getByText('21.25%')).toBeDefined()
    })
  })

  it('overlays availability badges on the grid and shows the legend', async () => {
    mockFetch([[], [], availData])

    render(<RosterClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await waitFor(() => {
      expect(screen.getByText(/TAYLOR REED/)).toBeDefined()
    })
    // AVAILABLE on Monday; the Tuesday block-out leaves the rest of the day
    // free, so it reads SPLIT (not a blanket UNAVAILABLE); UNSET for the
    // casual's other days.
    expect(screen.getAllByText('AVAILABLE').length).toBeGreaterThan(0)
    expect(screen.getAllByText('SPLIT').length).toBeGreaterThan(0)
    expect(screen.getAllByText(/FREE /).length).toBeGreaterThan(0)
    expect(screen.getAllByText('UNSET').length).toBeGreaterThan(0)
    // A pending declaration carries its PENDING chip on the grid.
    expect(screen.getAllByText('PENDING').length).toBeGreaterThan(0)
    // Legend.
    expect(screen.getByText('Unavailable')).toBeDefined()
    expect(screen.getByText('Available')).toBeDefined()
    expect(screen.getByText(/Unset \(casual\)/)).toBeDefined()
    expect(screen.getByText(/Split \(part of day\)/)).toBeDefined()
  })

  it('pins a day and floats people who are free that day to the top', async () => {
    mockFetch([[], [], availData])

    render(<RosterClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findByText(/TAYLOR REED/)
    const names = () => screen.getAllByText(/LIAM HEAVEN|TAYLOR REED/).map((el) => el.textContent ?? '')
    // Data order first: LIAM leads.
    expect(names()[0]).toContain('LIAM')

    // Pin Monday — Taylor (available that day) floats above Liam (no entry).
    const pins = screen.getAllByTitle('PIN THIS DAY — FLOAT WHO IS FREE TO THE TOP')
    fireEvent.click(pins[0])
    await waitFor(() => expect(screen.getByText('PINNED')).toBeDefined())
    expect(names()[0]).toContain('TAYLOR')
  })

  it('opens the staff editor when the name is clicked', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (url: unknown) => {
      const u = String(url)
      if (/\/api\/admin\/staff\/[^/]+$/.test(u)) {
        return {
          ok: true, json: async () => ({
            id: 'st1', firstName: 'LIAM', lastName: 'HEAVEN', email: null, role: 'STAFF', venueId: 'v1',
            departmentId: null, hourlyRate: null, employmentType: 'FULL_TIME', taxCode: null, kiwiSaverRate: null,
            studentLoan: false, swiftPosId: null, myHrId: null, loadedReportsId: null, sections: [], positions: [],
            staffVenues: [],
          }),
        } as Response
      }
      if (u.includes('/api/admin/venues') || u.includes('/api/admin/departments') || u.includes('/api/admin/sections') || u.includes('/api/admin/positions')) {
        return { ok: true, json: async () => [] } as Response
      }
      return { ok: true, json: async () => data } as Response
    })

    render(<RosterClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findByText(/LIAM HEAVEN/)
    fireEvent.click(screen.getByTitle('EDIT STAFF'))
    expect(await screen.findByText('EDIT STAFF')).toBeDefined()
  })

  it('groups staff under position headers and toggles the grouped view', async () => {
    const positioned = {
      ...data,
      staff: [{ ...data.staff[0], positions: [{ id: 'p1', name: 'BARISTA', colour: '#60A5FA' }] }],
    }
    mockFetch([[], [{ id: 'p1', name: 'BARISTA', colour: '#60A5FA' }], positioned])

    render(<RosterClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findByText(/LIAM HEAVEN/)
    // Group header label + the staff cell's position line + the shift block.
    expect(screen.getAllByText('BARISTA').length).toBe(3)

    fireEvent.click(screen.getByText('GROUP'))
    await waitFor(() => expect(screen.getAllByText('BARISTA').length).toBe(2))
  })

  it('switches between the staff roster and the event roster', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (url: unknown) => {
      const u = String(url)
      if (u.includes('/api/admin/event-roster')) {
        return { ok: true, json: async () => ({ areas: [], events: [], queue: [], positions: [], lastSyncedAt: null }) } as Response
      }
      if (u.includes('/api/admin/venues') || u.includes('/api/admin/positions')) {
        return { ok: true, json: async () => [] } as Response
      }
      return { ok: true, json: async () => data } as Response
    })

    render(<RosterClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findByText(/LIAM HEAVEN/)

    fireEvent.click(screen.getByText('EVENTS'))
    expect(await screen.findByText('↻ SYNC CALENDARS')).toBeDefined()
    expect(await screen.findByText('+ NEW EVENT')).toBeDefined()
    // The same staff grid is shared — the person and their shift stay visible.
    expect(screen.getByText(/LIAM HEAVEN/)).toBeDefined()
    expect(screen.getByText(/07:00 — 16:00/)).toBeDefined()

    fireEvent.click(screen.getByText('STAFF'))
    await waitFor(() => expect(screen.queryByText('↻ SYNC CALENDARS')).toBeNull())
    expect(screen.getByText(/LIAM HEAVEN/)).toBeDefined()
  })

  it('prefills the role with the person\'s default position when creating a shift', async () => {
    mockFetch([[], [{ id: 'p1', name: 'BARISTA', colour: '#60A5FA' }], data])

    render(<RosterClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await screen.findByText(/LIAM HEAVEN/)

    const emptyCell = document.querySelector('[data-fill-row="0"][data-fill-col="1"]') as HTMLElement
    fireEvent.click(emptyCell)
    await screen.findByText(/NEW SHIFT/)
    const roleSelect = screen.getByText('Role').parentElement?.querySelector('select') as HTMLSelectElement
    expect(roleSelect.value).toBe('p1')
  })

  it('drags a shift onto another person and moves it', async () => {
    const twoStaff = {
      ...data,
      staff: [
        data.staff[0],
        { id: 'st2', firstName: 'TAYLOR', lastName: 'REED', hourlyRate: 22, employmentType: 'FULL_TIME', departmentName: 'FOH', positions: [] },
      ],
    }
    const spy = mockFetch([[], [], twoStaff])

    render(<RosterClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await screen.findByText(/TAYLOR REED/)

    const block = screen.getByText(/07:00 — 16:00/).parentElement as HTMLElement
    const target = document.querySelector('[data-fill-row="1"][data-fill-col="0"]') as HTMLElement
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => target })

    fireEvent(block, new MouseEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }))
    fireEvent(block, new MouseEvent('pointermove', { bubbles: true, clientX: 60, clientY: 60 }))
    fireEvent(block, new MouseEvent('pointerup', { bubbles: true, clientX: 60, clientY: 60 }))

    expect(await screen.findByText('MOVE SHIFT')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'CONFIRM' }))

    await waitFor(() => {
      const put = spy.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'PUT')
      expect(put).toBeDefined()
      const body = JSON.parse((put![1] as RequestInit).body as string)
      expect(body.staffId).toBe('st2')
      expect(body.date).toBe(monday)
    })
  })

  it('drag-fills the shift across days from the corner handle', async () => {
    const spy = mockFetch([[], [], data])

    render(<RosterClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await screen.findByText(/07:00 — 16:00/)

    const handle = screen.getByTitle('DRAG TO COPY THIS SHIFT')
    const target = document.querySelector('[data-fill-row="0"][data-fill-col="2"]') as HTMLElement
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => target })

    fireEvent(handle, new MouseEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }))
    fireEvent(handle, new MouseEvent('pointermove', { bubbles: true, clientX: 60, clientY: 60 }))
    fireEvent(handle, new MouseEvent('pointerup', { bubbles: true, clientX: 60, clientY: 60 }))

    expect(await screen.findByText('COPY SHIFT')).toBeDefined()
    expect(screen.getByText(/NO SERIES IS CREATED/)).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'CONFIRM' }))

    await waitFor(() => {
      const posts = spy.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST')
      const dates = posts.map((p) => JSON.parse((p[1] as RequestInit).body as string).date)
      expect(dates).toContain(shiftDay(monday, 1))
      expect(dates).toContain(shiftDay(monday, 2))
    })
  })

  it('overlays the day\'s events as chips in the day headers and opens the staffing modal', async () => {
    const eventData = {
      areas: [{ id: 'ar1', name: 'MEETING ROOM 1', colour: '#60A5FA', capacity: 12, floorPlanSlug: null, floorPlanName: null }],
      events: [
        {
          id: 'ev1', areaId: 'ar1', feedId: null, title: 'BOARD MEETING', description: null,
          location: 'MEETING ROOM 1', source: 'MANUAL',
          startsAt: `${monday}T10:00:00.000Z`, endsAt: `${monday}T12:00:00.000Z`,
          allDay: false, pax: 8, pdfPath: null, pdfUrl: null, floorPlanSlug: null, floorPlanName: null,
          staffing: [
            { id: 'sl1', positionId: 'p1', positionName: 'BARISTA', positionColour: '#60A5FA', label: null, count: 1, startTime: '09:00', endTime: '13:00', breakMinutes: 0, note: null, sortOrder: 0 },
          ],
          openShifts: [],
          shifts: [
            { id: 'shx', staffId: 'st1', staffName: 'LIAM HEAVEN', positionName: 'BARISTA', positionColour: null, date: monday, startTime: '09:00', endTime: '13:00', breakMinutes: 0, tag: 'EVENT', status: 'DRAFT', fromClaim: true },
          ],
        },
      ],
      queue: [],
      positions: [{ id: 'p1', name: 'BARISTA', colour: '#60A5FA' }],
      lastSyncedAt: null,
    }
    vi.spyOn(global, 'fetch').mockImplementation(async (url: unknown) => {
      const u = String(url)
      if (u.includes('/api/admin/event-roster')) {
        return { ok: true, json: async () => eventData } as Response
      }
      if (u.includes('/api/admin/venues') || u.includes('/api/admin/positions')) {
        return { ok: true, json: async () => [] } as Response
      }
      return { ok: true, json: async () => data } as Response
    })

    render(<RosterClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await screen.findByText(/LIAM HEAVEN/)

    fireEvent.click(screen.getByText('EVENTS'))

    // Chip in Monday's header: time + title + area + pax.
    expect(await screen.findByText('10:00 BOARD MEETING')).toBeDefined()
    expect(screen.getByText(/MEETING ROOM 1 · 8 PAX/)).toBeDefined()

    fireEvent.click(screen.getByText('10:00 BOARD MEETING'))
    expect(await screen.findByText('REQUIRED STAFF')).toBeDefined()
    expect(screen.getByText('ROSTERED SHIFTS (1)')).toBeDefined()
    expect(screen.getByText('CLAIMED')).toBeDefined()
    expect(screen.getByText(/LIAM HEAVEN · 09:00–13:00/)).toBeDefined()
    // Manual events can be edited straight from the staffing modal.
    expect(screen.getByText('EDIT EVENT')).toBeDefined()
  })

  it('groups rooms of one iVvy booking into one EVENTS chip with OTHER fallback and keeps a blockout separate (#376)', async () => {
    const eventRow = (overrides: Record<string, unknown>) => ({
      id: 'ev',
      areaId: 'ar1',
      feedId: null,
      title: 'SMITH WEDDING',
      description: null,
      location: 'BALLROOM',
      source: 'IVVY',
      uid: 'ivvy-session-55-900',
      ivvyBookingId: 55,
      blockout: false,
      startsAt: `${monday}T18:00:00.000Z`,
      endsAt: `${monday}T23:00:00.000Z`,
      allDay: false,
      pax: 80,
      pdfPath: null,
      pdfUrl: null,
      floorPlanSlug: null,
      floorPlanName: null,
      staffing: [],
      openShifts: [],
      shifts: [],
      ...overrides,
    })
    const eventData = {
      areas: [
        { id: 'ar1', name: 'BALLROOM', colour: '#60A5FA', capacity: 100, floorPlanSlug: null, floorPlanName: null },
        { id: 'ar2', name: 'TERRACE', colour: null, capacity: 40, floorPlanSlug: null, floorPlanName: null },
      ],
      events: [
        // Later room first in the payload; the chip still shows the earliest first.
        eventRow({
          id: 'ev-terrace',
          areaId: 'ar2',
          location: 'TERRACE',
          uid: 'ivvy-session-55-901',
          startsAt: `${monday}T19:00:00.000Z`,
          endsAt: `${monday}T22:00:00.000Z`,
          description: 'TERRACE SESSION DETAIL',
          pax: 60,
        }),
        eventRow({
          id: 'ev-unknown-room',
          areaId: null,
          location: '   ',
          uid: 'ivvy-session-55-902',
          startsAt: `${monday}T20:00:00.000Z`,
          endsAt: `${monday}T21:00:00.000Z`,
          pax: 50,
        }),
        eventRow({
          id: 'ev-ballroom',
          description: 'PRIMARY SESSION DETAIL',
        }),
        eventRow({
          id: 'ev-blockout',
          title: 'BLOCKED — MAINTENANCE',
          uid: 'ivvy-blockout-9',
          ivvyBookingId: 55,
          blockout: true,
          startsAt: `${monday}T12:00:00.000Z`,
          endsAt: `${monday}T13:00:00.000Z`,
        }),
      ],
      queue: [],
      positions: [],
      lastSyncedAt: null,
    }
    vi.spyOn(global, 'fetch').mockImplementation(async (url: unknown) => {
      const u = String(url)
      if (u.includes('/api/admin/event-roster')) {
        return { ok: true, json: async () => eventData } as Response
      }
      if (u.includes('/api/admin/venues') || u.includes('/api/admin/positions')) {
        return { ok: true, json: async () => [] } as Response
      }
      return { ok: true, json: async () => data } as Response
    })

    render(<RosterClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await screen.findByText(/LIAM HEAVEN/)
    fireEvent.click(screen.getByText('EVENTS'))

    const chipLine = await screen.findByText('18:00 SMITH WEDDING')
    // One chip for the booking, naming both rooms and their times.
    expect(screen.getAllByText(/SMITH WEDDING/)).toHaveLength(1)
    expect(screen.queryByText('19:00 SMITH WEDDING')).toBeNull()
    expect(screen.getByText('BALLROOM 18:00 · TERRACE 19:00 · OTHER 20:00')).toBeDefined()
    expect(chipLine.closest('button')?.getAttribute('title')).toBe(
      'SMITH WEDDING · BALLROOM 18:00 · TERRACE 19:00 · OTHER 20:00',
    )
    // The blockout is never folded into the booking chip.
    expect(screen.getByText('12:00 BLOCKED — MAINTENANCE')).toBeDefined()

    // Clicking the grouped chip opens the existing staffing modal for the
    // earliest session.
    fireEvent.click(chipLine)
    expect(await screen.findByText('REQUIRED STAFF')).toBeDefined()
    expect(screen.getByText('PRIMARY SESSION DETAIL')).toBeDefined()
    expect(screen.queryByText('TERRACE SESSION DETAIL')).toBeNull()
  })

  it('shows weekly hour targets and an under-minimum warning', async () => {
    const targeted = {
      ...data,
      staff: [{ ...data.staff[0], minHoursPerWeek: 10, wantedHoursPerWeek: 20, targetHoursPerWeek: 30 }],
    }
    mockFetch([[], [], targeted])

    render(<RosterClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findByText(/LIAM HEAVEN/)
    // The mocked shift is 8.5 paid hours, so it is below the 10h minimum.
    expect(screen.getByText('8.5H · 1.5H UNDER MIN')).toBeDefined()
    expect(screen.getByText('MIN 10H · WANTED 20H · TARGET 30H')).toBeDefined()
  })

  it('hides weekly hour targets in DAY view because the total is one day only', async () => {
    const targeted = {
      ...data,
      staff: [{ ...data.staff[0], minHoursPerWeek: 10, wantedHoursPerWeek: 20, targetHoursPerWeek: 30 }],
    }
    mockFetch([[], [], targeted])

    render(<RosterClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findByText('8.5H · 1.5H UNDER MIN')
    fireEvent.click(screen.getByText('DAY'))

    await waitFor(() => expect(screen.queryByText('8.5H · 1.5H UNDER MIN')).toBeNull())
    expect(screen.queryByText('MIN 10H · WANTED 20H · TARGET 30H')).toBeNull()
  })

  it('aligns the configured weather strip inside the roster grid with the day columns (#446)', async () => {
    const weekDates = Array.from({ length: 7 }, (_, i) => shiftDay(monday, i))
    const forecastDay = (date: string, i: number) => ({
      day: {
        date,
        weatherCode: 3,
        conditionLabel: 'CLOUDY',
        icon: '☁',
        tempMinC: 10 + i,
        tempMaxC: 20 + i,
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
    const weatherPayload = {
      configured: true,
      venue: { name: 'THE DECK', timezone: 'Pacific/Auckland', locationLabel: 'DEVONPORT' },
      fetchedAt: '2026-12-05T00:00:00.000Z',
      stale: false,
      error: null,
      current: null,
      days: weekDates.map((date, i) => forecastDay(date, i)),
    }
    vi.spyOn(global, 'fetch').mockImplementation(async (url: unknown) => {
      const u = String(url)
      if (u.includes('/api/admin/weather')) {
        return { ok: true, json: async () => weatherPayload } as Response
      }
      if (u.includes('/api/admin/venues') || u.includes('/api/admin/positions')) {
        return { ok: true, json: async () => [] } as Response
      }
      return { ok: true, json: async () => data } as Response
    })

    const { container } = render(<RosterClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await screen.findByText(/LIAM HEAVEN/)
    await screen.findByText('WEATHER · DEVONPORT')

    const scroller = container.querySelector('[data-scroll-key="roster-grid"]') as HTMLElement
    const grid = scroller.firstElementChild as HTMLElement
    const strip = grid.firstElementChild as HTMLElement
    expect(strip.style.gridColumn).toBe('1 / -1')
    expect(strip.className).not.toContain('sticky')

    const stripGrid = strip.firstElementChild as HTMLElement
    expect(grid.style.gridTemplateColumns).toBe('220px repeat(7, minmax(140px, 1fr))')
    expect(grid.style.minWidth).toBe('1200px')
    expect(stripGrid.style.gridTemplateColumns).toBe(grid.style.gridTemplateColumns)
    expect(stripGrid.style.minWidth).toBe(grid.style.minWidth)

    const cells = Array.from(stripGrid.children) as HTMLElement[]
    expect(cells).toHaveLength(8)
    expect(cells[0].textContent).toContain('WEATHER · DEVONPORT')
    // Week cells follow the Mon–Sun column order.
    weekDates.forEach((_, i) => {
      expect(cells[i + 1].textContent).toContain(`${10 + i}°/${20 + i}°C`)
    })
    // The sticky header contract is unchanged by the extra first row.
    const headerCells = Array.from(grid.children).filter((el) =>
      (el as HTMLElement).className.includes('sticky top-0'),
    )
    expect(headerCells).toHaveLength(8)

    // Day view (1 column) keeps the strip aligned too.
    fireEvent.click(screen.getByText('DAY'))
    await waitFor(() => {
      const dayGrid = container.querySelector('[data-scroll-key="roster-grid"]')?.firstElementChild as HTMLElement | null
      expect(dayGrid?.style.gridTemplateColumns).toBe('220px repeat(1, minmax(140px, 1fr))')
    })
    const dayGrid = container.querySelector('[data-scroll-key="roster-grid"]')!.firstElementChild as HTMLElement
    const dayStripGrid = dayGrid.firstElementChild!.firstElementChild as HTMLElement
    expect(dayGrid.style.minWidth).toBe('360px')
    expect(dayStripGrid.style.gridTemplateColumns).toBe(dayGrid.style.gridTemplateColumns)
    expect(dayStripGrid.style.minWidth).toBe(dayGrid.style.minWidth)
    expect(Array.from(dayStripGrid.children)).toHaveLength(2)
  })

  it('disables TEMPLATES, COPY WEEK and SLOTS under ALL VENUES', async () => {
    mockFetch([[], []])
    render(<RosterClient role="ADMIN" sessionVenueId="v1" defaultVenueId="" />)

    await screen.findByText('ROSTER EDITOR')
    expect((screen.getByRole('button', { name: 'TEMPLATES' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'COPY WEEK' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'SLOTS' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'PUBLISH' }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('RosterClient — venue closed days (#706)', () => {
  const closedData = {
    ...data,
    closedDays: [
      {
        id: 'c1',
        venueId: 'v1',
        date: monday,
        label: 'PUBLIC HOLIDAY',
        areas: { tasks: true, calendar: true, roster: true, budget: true },
      },
      {
        id: 'c2',
        venueId: 'v1',
        date: shiftDay(monday, 1),
        label: 'OPERATIONAL DAY',
        areas: { tasks: true, calendar: true, roster: false, budget: true },
      },
    ],
  }

  it('shows the closed badge for roster-affected days only and nothing extra for operational days', async () => {
    mockFetch([[], [], closedData])
    render(<RosterClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await screen.findByText(/LIAM HEAVEN/)
    const badges = screen.getAllByTestId('roster-closed-day')
    expect(badges).toHaveLength(1)
    expect(badges[0].textContent).toBe('CLOSED · PUBLIC HOLIDAY')
    expect(badges[0].getAttribute('title')).toBe('CLOSED — PUBLIC HOLIDAY')
    expect(screen.queryByText(/OPERATIONAL DAY/)).toBeNull()
  })

  it('soft-confirms (never blocks) saving a shift on a roster-closed day', async () => {
    const spy = mockFetch([[], [], closedData])
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    render(<RosterClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await screen.findByText(/LIAM HEAVEN/)

    fireEvent.click(screen.getByText(/07:00 — 16:00/))
    await screen.findByText(/EDIT SHIFT/)
    fireEvent.click(screen.getByRole('button', { name: 'SAVE' }))

    expect(confirm).toHaveBeenCalledWith(
      'VENUE CLOSED — ROSTER AFFECTED (PUBLIC HOLIDAY). ASSIGN THIS SHIFT ANYWAY?',
    )
    expect(spy.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === 'PUT')).toBe(false)

    confirm.mockReturnValue(true)
    fireEvent.click(screen.getByRole('button', { name: 'SAVE' }))
    await waitFor(() => {
      const put = spy.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'PUT')
      expect(put).toBeDefined()
      expect(JSON.parse((put![1] as RequestInit).body as string)).toMatchObject({ date: monday })
    })
  })

  it('never confirms a shift on a roster-deselected operational day', async () => {
    const spy = mockFetch([[], [], {
      ...data,
      closedDays: [{
        id: 'c2',
        venueId: 'v1',
        date: monday,
        label: 'OPERATIONAL DAY',
        areas: { tasks: true, calendar: true, roster: false, budget: true },
      }],
    }])
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<RosterClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await screen.findByText(/LIAM HEAVEN/)

    fireEvent.click(screen.getByText(/07:00 — 16:00/))
    await screen.findByText(/EDIT SHIFT/)
    fireEvent.click(screen.getByRole('button', { name: 'SAVE' }))

    expect(confirm).not.toHaveBeenCalled()
    await waitFor(() => {
      expect(spy.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === 'PUT')).toBe(true)
    })
  })
})
