import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { CalendarClient } from '@/components/admin/CalendarClient'

const NOTIFICATION = {
  id: 'cal-1',
  noticeId: 'notice-1',
  kind: 'ACCESS_CLOSURE',
  title: 'ROAD CLOSURE',
  body: 'USE THE SIDE ENTRANCE',
  time: '09:00',
  allDay: false,
  location: 'ACCESS ROAD',
  visibility: 'EVERYONE',
  priority: 'IMPORTANT',
  pinned: false,
  requiresAck: true,
  recurrenceRule: null,
  repeats: false,
  audiences: [],
  recipientIds: [],
  startsAt: '2026-11-12T09:00:00.000Z',
  endsAt: '2026-11-12T17:00:00.000Z',
}

const MEETING = {
  id: 'meeting-1',
  title: 'WEEKLY MANAGERS',
  time: '09:00',
  allDay: false,
  location: 'OFFICE',
  status: 'SCHEDULED',
  startsAt: '2026-11-12T09:00:00.000Z',
  endsAt: '2026-11-12T10:00:00.000Z',
}

function mockCalendar(notifications: unknown[], meetings: unknown[] = [], events: unknown[] = [], licenceExpiries: unknown[] = [], managerChanges: unknown[] = [], closedDay: unknown = null) {
  return vi.spyOn(global, 'fetch').mockImplementation(async (input) => {
    const url = String(input)
    if (url.includes('/api/admin/calendar') && !url.includes('sync')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          days: {
            '2026-11-12': {
              shifts: [],
              timeOff: [],
              events,
              staffEvents: [],
              notifications,
              meetings,
              licenceExpiries,
              managerChanges,
              closedDay,
              dutiesRequired: false,
            },
          },
          pendingCount: 0,
          lastSyncedAt: null,
        }),
      } as Response
    }
    return { ok: true, status: 200, json: async () => [] } as Response
  })
}

const CLASHING_EVENT = {
  id: 'ce1',
  title: 'SMITH WEDDING',
  description: null,
  time: '18:00',
  allDay: false,
  location: null,
  source: 'IVVY',
  areaId: 'a1',
  areaName: 'RESTAURANT',
  areaColour: null,
  pax: 80,
  pdfPath: null,
  pdfUrl: null,
  startsAt: '2026-11-12T18:00:00.000Z',
  endsAt: '2026-11-12T23:00:00.000Z',
  ivvyBookingId: 55,
  blockout: false,
  clash: true,
}

const TWO_ROOM_TERRACE = {
  ...CLASHING_EVENT,
  id: 'ce2',
  areaId: 'a2',
  areaName: 'TERRACE',
  areaColour: '#60A5FA',
  time: '19:00',
  pax: 60,
  startsAt: '2026-11-12T19:00:00.000Z',
  endsAt: '2026-11-12T22:00:00.000Z',
  clash: false,
}

const TWO_ROOM_BALLROOM = {
  ...CLASHING_EVENT,
  id: 'ce1',
  areaId: 'a1',
  areaName: 'BALLROOM',
  areaColour: null,
  time: '18:00',
  pax: 80,
  description: 'BOOKING: ABC123\nSTATUS: CONFIRMED',
  startsAt: '2026-11-12T18:00:00.000Z',
  endsAt: '2026-11-12T23:00:00.000Z',
  clash: true,
}

describe('CalendarClient', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-15T12:00:00.000Z'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('renders without crashing with ADMIN role', () => {
    mockCalendar([])
    const { container } = render(
      <CalendarClient role="ADMIN" sessionVenueId="" />
    )
    expect(container).toBeTruthy()
  })

  it('renders calendar heading', () => {
    mockCalendar([])
    const { getByText } = render(
      <CalendarClient role="ADMIN" sessionVenueId="" />
    )
    expect(getByText('CALENDAR')).toBeTruthy()
  })

  it('shows the notification line and legend, hides it with the legend toggle', async () => {
    mockCalendar([NOTIFICATION])
    render(<CalendarClient role="ADMIN" sessionVenueId="v1" canNotify />)

    expect(await screen.findByText(/09:00 ROAD CLOSURE/)).toBeInTheDocument()
    const toggle = screen
      .getAllByRole('button', { name: /NOTIFICATION/ })
      .find((button) => button.textContent?.includes('▬'))
    expect(toggle).toBeTruthy()
    fireEvent.click(toggle!)
    await waitFor(() => expect(screen.queryByText(/09:00 ROAD CLOSURE/)).not.toBeInTheDocument())
  })

  it('opens the day modal with the notification and edit controls', async () => {
    mockCalendar([NOTIFICATION])
    render(<CalendarClient role="ADMIN" sessionVenueId="v1" canNotify />)

    const line = await screen.findByText(/09:00 ROAD CLOSURE/)
    fireEvent.click(line)
    expect(await screen.findByText('NOTIFICATIONS')).toBeInTheDocument()
    expect(screen.getByText('EDIT')).toBeInTheDocument()
    expect(screen.getByText('DEL')).toBeInTheDocument()
    expect(screen.getByText(/ACCESS ROAD/)).toBeInTheDocument()
  })

  it('marks a clashing imported event on the month chip and in the day modal (#306)', async () => {
    mockCalendar([], [], [CLASHING_EVENT])
    render(<CalendarClient role="ADMIN" sessionVenueId="v1" />)

    const chip = await screen.findByText(/SMITH WEDDING/)
    expect(chip.textContent).toContain('⚠')
    fireEvent.click(chip)
    expect(await screen.findByText('CLASH')).toBeInTheDocument()
  })

  it('renders a two-room iVvy booking as one month entry and one day-modal card (#376)', async () => {
    // Deliberately reversed input order — the group lists the earliest room first.
    mockCalendar([], [], [TWO_ROOM_TERRACE, TWO_ROOM_BALLROOM])
    render(<CalendarClient role="ADMIN" sessionVenueId="v1" />)

    const chip = await screen.findByText(/18:00 SMITH WEDDING/)
    expect(chip.textContent).toContain('⚠')
    // One month line for the booking, with the compact room/time sub-line.
    expect(screen.getAllByText(/SMITH WEDDING/)).toHaveLength(1)
    expect(screen.getByText('BALLROOM 18:00 · TERRACE 19:00')).toBeInTheDocument()
    expect(screen.queryByText(/19:00 SMITH WEDDING/)).not.toBeInTheDocument()
    expect(screen.queryByText(/\+1 EVENT/)).not.toBeInTheDocument()

    fireEvent.click(chip)
    expect(await screen.findByText('CLASH')).toBeInTheDocument()
    expect(screen.getAllByTestId('event-group-session')).toHaveLength(2)
    expect(screen.getByText('BALLROOM')).toBeInTheDocument()
    expect(screen.getByText('TERRACE')).toBeInTheDocument()
    expect(screen.getByText('18:00–23:00')).toBeInTheDocument()
    expect(screen.getByText('19:00–22:00')).toBeInTheDocument()
    // PAX stays per room — never summed.
    expect(screen.getByText('80 PAX')).toBeInTheDocument()
    expect(screen.getByText('60 PAX')).toBeInTheDocument()
    expect(screen.queryByText('140 PAX')).not.toBeInTheDocument()
    expect(screen.getAllByTitle('ROOM CLASH')).toHaveLength(1)
    // One BEO action for the whole booking.
    expect(screen.getAllByText('📄 BEO')).toHaveLength(1)
    // The booking description (including the booking code) is kept on the
    // grouped card, matching the singleton card.
    expect(screen.getByText(/BOOKING: ABC123/)).toBeInTheDocument()
  })

  it('leaves a single-room iVvy booking rendering as before with no grouped rows (#376)', async () => {
    mockCalendar([], [], [CLASHING_EVENT])
    render(<CalendarClient role="ADMIN" sessionVenueId="v1" />)

    const chip = await screen.findByText(/18:00 SMITH WEDDING/)
    expect(chip.textContent).toContain('⚠')
    expect(screen.queryByText(/RESTAURANT 18:00/)).not.toBeInTheDocument()
    fireEvent.click(chip)
    expect(await screen.findByText('CLASH')).toBeInTheDocument()
    expect(screen.queryAllByTestId('event-group-session')).toHaveLength(0)
    expect(screen.getByText('RESTAURANT')).toBeInTheDocument()
    expect(screen.getByText('80 PAX')).toBeInTheDocument()
    expect(screen.getAllByText('📄 BEO')).toHaveLength(1)
  })

  it('opens the day modal from the ?day= deep link (#306)', async () => {
    window.history.pushState({}, '', '/admin/calendar?month=2026-11&day=2026-11-12')
    mockCalendar([])
    try {
      render(<CalendarClient role="ADMIN" sessionVenueId="v1" />)
      expect(await screen.findByText('NO SHIFTS.')).toBeInTheDocument()
    } finally {
      window.history.pushState({}, '', '/')
    }
  })

  it('caps the month cell line at one and shows +N', async () => {
    mockCalendar([
      NOTIFICATION,
      { ...NOTIFICATION, id: 'cal-2', title: 'DELIVERY WINDOW', time: '10:00' },
    ])
    render(<CalendarClient role="ADMIN" sessionVenueId="v1" canNotify />)

    expect(await screen.findByText(/09:00 ROAD CLOSURE/)).toBeInTheDocument()
    expect(screen.queryByText(/10:00 DELIVERY WINDOW/)).not.toBeInTheDocument()
    expect(screen.getByText('+1 NOTIFICATION')).toBeInTheDocument()
  })

  it('shows a meeting line, the legend and a day-modal link to the Team tab', async () => {
    mockCalendar([], [MEETING])
    render(<CalendarClient role="ADMIN" sessionVenueId="v1" canViewMeetings />)

    expect(await screen.findByText(/◊ 09:00 WEEKLY MANAGERS/)).toBeInTheDocument()
    expect(screen.getByText('MEETING')).toBeInTheDocument()

    fireEvent.click(screen.getByText(/◊ 09:00 WEEKLY MANAGERS/))
    const section = await screen.findByText('MEETINGS')
    expect(section).toBeInTheDocument()
    const link = screen.getByText(/OPEN IN TEAM → MEETINGS/).closest('a')
    expect(link).toHaveAttribute('href', '/admin/team?tab=meetings&meeting=meeting-1')
  })

  it('caps meetings at one grid line and shows +N', async () => {
    mockCalendar([], [MEETING, { ...MEETING, id: 'meeting-2', title: 'FOH WRAP', time: '16:00' }])
    render(<CalendarClient role="ADMIN" sessionVenueId="v1" canViewMeetings />)
    expect(await screen.findByText(/◊ 09:00 WEEKLY MANAGERS/)).toBeInTheDocument()
    expect(screen.queryByText(/16:00 FOH WRAP/)).not.toBeInTheDocument()
    expect(screen.getByText('+1 MEETING')).toBeInTheDocument()
  })

  it('never renders the meeting lane or legend without team.meetings.view', async () => {
    mockCalendar([], [MEETING])
    render(<CalendarClient role="ADMIN" sessionVenueId="v1" />)
    // Wait for the grid, then assert no meeting content leaked into it.
    await screen.findByText('SUN')
    expect(screen.queryByText(/WEEKLY MANAGERS/)).not.toBeInTheDocument()
    expect(screen.queryByText(/◊ MEETING/)).not.toBeInTheDocument()
  })
})

describe('CalendarClient - licence expiries (#341)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-15T12:00:00.000Z'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  const LICENCE = {
    id: 'lic-1',
    staffId: 's1',
    staffName: 'JANE DOE',
    typeName: 'LCQ',
    expiresOn: '2026-11-12',
  }

  it('shows the licence expiry line, the legend and a day-modal deep link', async () => {
    mockCalendar([], [], [], [LICENCE])
    render(<CalendarClient role="ADMIN" sessionVenueId="v1" canViewLicences />)

    expect(await screen.findByText(/JANE/)).toBeInTheDocument()
    expect(screen.getByText('LICENCE EXPIRY')).toBeInTheDocument()

    fireEvent.click(screen.getByText(/JANE/))
    expect(await screen.findByText('LICENCES EXPIRING')).toBeInTheDocument()
    const link = screen.getByRole('link', { name: /JANE DOE/ })
    expect(link).toHaveAttribute('href', '/admin/team?tab=licences&licence=lic-1')
  })

  it('shows a venue licence month line and a venueLicence deep link (#431)', async () => {
    const VENUE_LICENCE = {
      id: 'vl-1',
      kind: 'VENUE',
      staffId: null,
      staffName: null,
      typeName: 'ON-LICENCE',
      expiresOn: '2026-11-12',
    }
    mockCalendar([], [], [], [VENUE_LICENCE])
    render(<CalendarClient role="ADMIN" sessionVenueId="v1" canViewLicences />)

    const monthLine = await screen.findByText(/⚠ LIC · ON-LICENCE/)
    fireEvent.click(monthLine)
    expect(await screen.findByText('LICENCES EXPIRING')).toBeInTheDocument()
    const link = screen.getByRole('link', { name: /VENUE · ON-LICENCE/ })
    expect(link).toHaveAttribute('href', '/admin/team?tab=licences&venueLicence=vl-1')
  })

  it('treats an entry with no kind as a staff licence defensively', async () => {
    const LEGACY = {
      id: 'lic-legacy',
      staffId: 's1',
      staffName: 'PAT STAFF',
      typeName: 'LCQ',
      expiresOn: '2026-11-12',
    }
    mockCalendar([], [], [], [LEGACY])
    render(<CalendarClient role="ADMIN" sessionVenueId="v1" canViewLicences />)

    expect(await screen.findByText(/⚠ LIC · PAT/)).toBeInTheDocument()
    fireEvent.click(screen.getByText(/⚠ LIC · PAT/))
    expect(await screen.findByText('LICENCES EXPIRING')).toBeInTheDocument()
    const link = screen.getByRole('link', { name: /PAT STAFF/ })
    expect(link).toHaveAttribute('href', '/admin/team?tab=licences&licence=lic-legacy')
  })

  it('never renders the licence lane without team.licences.view', async () => {
    mockCalendar([], [], [], [LICENCE])
    render(<CalendarClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('SUN')
    expect(screen.queryByText(/JANE/)).not.toBeInTheDocument()
    expect(screen.queryByText('LICENCE EXPIRY')).not.toBeInTheDocument()
  })
})

describe('CalendarClient - duty manager changes (#438)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-15T12:00:00.000Z'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  const CHANGE = {
    id: 'c1',
    staffName: 'JANE DOE',
    kind: 'NEW_CERTIFICATE_HOLDER',
    phase: 'EFFECTIVE',
    effectiveFrom: '2026-11-12',
    effectiveTo: null,
    deadline: '2026-11-16',
    deadlineStatus: 'DUE',
    outstanding: ['DLC', 'POLICE'],
  }
  const DEADLINE_CHANGE = { ...CHANGE, phase: 'DEADLINE' }

  it('shows the duty manager month line, legend and a day-modal deep link', async () => {
    mockCalendar([], [], [], [], [CHANGE])
    render(<CalendarClient role="ADMIN" sessionVenueId="v1" canViewLicences />)

    const line = await screen.findByText('◆ DUTY MGR · JANE')
    expect(line.className).toContain('text-accent')
    expect(screen.getByText('DUTY MANAGER CHANGE')).toBeInTheDocument()
    expect(screen.getByText('DUTY MANAGER DUE')).toBeInTheDocument()

    fireEvent.click(line)
    expect(await screen.findByText('DUTY MANAGER CHANGES')).toBeInTheDocument()
    const link = screen.getByRole('link', { name: /JANE DOE/ })
    expect(link).toHaveAttribute('href', '/admin/team?tab=licences&change=c1')
    expect(screen.getByText(/NEW CERTIFICATE HOLDER MANAGER/)).toBeInTheDocument()
    expect(screen.getByText(/EFFECTIVE 12-11-2026/)).toBeInTheDocument()
  })

  it('shows the deadline month line and deadline detail in the day modal', async () => {
    mockCalendar([], [], [], [], [DEADLINE_CHANGE])
    render(<CalendarClient role="ADMIN" sessionVenueId="v1" canViewLicences />)

    const line = await screen.findByText('⚠ DUTY MGR DUE · JANE')
    expect(line.className).toContain('text-danger')
    fireEvent.click(line)
    expect(await screen.findByText('DUTY MANAGER CHANGES')).toBeInTheDocument()
    expect(screen.getByText(/DUE 16-11-2026/)).toBeInTheDocument()
    const link = screen.getByRole('link', { name: /JANE DOE/ })
    expect(link).toHaveAttribute('href', '/admin/team?tab=licences&change=c1')
  })

  it('caps the duty manager lane independently of licence expiries and shows +N', async () => {
    const LICENCE = {
      id: 'lic-1',
      staffId: 's1',
      staffName: 'PAT STAFF',
      typeName: 'LCQ',
      expiresOn: '2026-11-12',
    }
    mockCalendar([], [], [], [LICENCE], [
      CHANGE,
      { ...CHANGE, id: 'c2', staffName: 'BEN SMITH' },
      { ...DEADLINE_CHANGE, id: 'c3', staffName: 'AMY TAUTAU' },
    ])
    render(<CalendarClient role="ADMIN" sessionVenueId="v1" canViewLicences />)

    expect(await screen.findByText('◆ DUTY MGR · JANE')).toBeInTheDocument()
    expect(screen.getByText('+2 DUTY MGR CHANGES')).toBeInTheDocument()
    // The licence line keeps its own cap and still surfaces.
    expect(screen.getByText(/⚠ LIC · PAT/)).toBeInTheDocument()
    expect(screen.queryByText(/BEN/)).not.toBeInTheDocument()
    expect(screen.queryByText(/AMY/)).not.toBeInTheDocument()
  })

  it('never renders the duty manager lane, legend or section without team.licences.view', async () => {
    mockCalendar([], [], [], [], [CHANGE, DEADLINE_CHANGE])
    render(<CalendarClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('SUN')
    expect(screen.queryByText(/DUTY MGR/)).not.toBeInTheDocument()
    expect(screen.queryByText('DUTY MANAGER CHANGE')).not.toBeInTheDocument()
    expect(screen.queryByText('DUTY MANAGER DUE')).not.toBeInTheDocument()
  })
})

describe('CalendarClient - supplier deliveries overlay (#680)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-15T12:00:00.000Z'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    window.localStorage.clear()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    window.localStorage.clear()
  })

  const OVERLAY = {
    canEdit: true,
    from: '2026-11-01',
    to: '2026-11-30',
    suppliers: [
      {
        id: 's1',
        name: 'BIDFOOD',
        isActive: true,
        deliveryDays: [1, 4],
        deliveryWindowFrom: '06:00',
        deliveryWindowTo: '12:00',
      },
    ],
    exceptions: [
      {
        id: 'e1',
        venueId: 'v1',
        supplierId: 's1',
        date: '2026-11-19',
        kind: 'NO_DELIVERY',
        timeFrom: null,
        timeTo: null,
        replacementDate: '2026-11-20',
        note: 'HOLIDAY',
        source: 'PUBLIC_HOLIDAY',
      },
      {
        id: 'e2',
        venueId: 'v1',
        supplierId: 's1',
        date: '2026-11-12',
        kind: 'SPECIAL_DELIVERY',
        timeFrom: '06:00',
        timeTo: '07:00',
        replacementDate: null,
        note: 'EARLY DROP',
        source: 'MANUAL',
      },
    ],
    deliveriesByDay: {
      '2026-11-16': [
        {
          supplierId: 's1',
          supplierName: 'BIDFOOD',
          supplierActive: true,
          status: 'REGULAR',
          kind: null,
          date: '2026-11-16',
          timeFrom: '06:00',
          timeTo: '12:00',
          replacementDate: null,
          note: null,
          source: null,
          exceptionId: null,
          movedFrom: null,
        },
      ],
      '2026-11-19': [
        {
          supplierId: 's1',
          supplierName: 'BIDFOOD',
          supplierActive: true,
          status: 'NO_DELIVERY',
          kind: 'NO_DELIVERY',
          date: '2026-11-19',
          timeFrom: null,
          timeTo: null,
          replacementDate: '2026-11-20',
          note: 'HOLIDAY',
          source: 'PUBLIC_HOLIDAY',
          exceptionId: 'e1',
          movedFrom: null,
        },
      ],
      '2026-11-20': [
        {
          supplierId: 's1',
          supplierName: 'BIDFOOD',
          supplierActive: true,
          status: 'MOVED_IN',
          kind: 'NO_DELIVERY',
          date: '2026-11-20',
          timeFrom: '06:00',
          timeTo: '12:00',
          replacementDate: null,
          note: 'HOLIDAY',
          source: 'PUBLIC_HOLIDAY',
          exceptionId: 'e1',
          movedFrom: '2026-11-19',
        },
      ],
      '2026-11-12': [
        {
          supplierId: 's1',
          supplierName: 'BIDFOOD',
          supplierActive: true,
          status: 'SPECIAL',
          kind: 'SPECIAL_DELIVERY',
          date: '2026-11-12',
          timeFrom: '06:00',
          timeTo: '07:00',
          replacementDate: null,
          note: 'EARLY DROP',
          source: 'MANUAL',
          exceptionId: 'e2',
          movedFrom: null,
        },
      ],
    },
    holidays: [],
  }

  function mockOverlay(overlay: unknown = OVERLAY, notifications: unknown[] = []) {
    return vi.spyOn(global, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.startsWith('/api/admin/supplier-delivery-exceptions')) {
        return { ok: true, status: 200, json: async () => overlay } as Response
      }
      if (url.includes('/api/admin/calendar') && !url.includes('sync')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            days: {
              '2026-11-12': {
                shifts: [],
                timeOff: [],
                events: [],
                staffEvents: [],
                notifications,
                meetings: [],
                licenceExpiries: [],
                managerChanges: [],
                dutiesRequired: false,
              },
            },
            pendingCount: 0,
            lastSyncedAt: null,
          }),
        } as Response
      }
      return { ok: true, status: 200, json: async () => [] } as Response
    })
  }

  it('hides the toggle without ops.inventory.view and never fetches the overlay', async () => {
    const spy = mockOverlay()
    render(<CalendarClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('SUN')
    expect(screen.queryByRole('button', { name: 'SUPPLIER DELIVERIES' })).not.toBeInTheDocument()
    expect(
      spy.mock.calls.some((call) => String(call[0]).includes('supplier-delivery-exceptions')),
    ).toBe(false)
  })

  it('disables the toggle in ALL VENUES view', async () => {
    const spy = mockOverlay()
    render(<CalendarClient role="ADMIN" sessionVenueId="" canViewSupplierDeliveries />)
    const toggle = await screen.findByRole('button', { name: 'SUPPLIER DELIVERIES' })
    expect(toggle).toBeDisabled()
    fireEvent.click(toggle)
    expect(
      spy.mock.calls.some((call) => String(call[0]).includes('supplier-delivery-exceptions')),
    ).toBe(false)
  })

  it('clicking the toggle fetches the month overlay and renders chips + legend', async () => {
    const spy = mockOverlay()
    render(<CalendarClient role="ADMIN" sessionVenueId="v1" canViewSupplierDeliveries />)
    await screen.findByText('SUN')
    expect(
      spy.mock.calls.some((call) => String(call[0]).includes('supplier-delivery-exceptions')),
    ).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'SUPPLIER DELIVERIES' }))
    expect(await screen.findByText('BIDFOOD · REGULAR · 06:00–12:00')).toBeInTheDocument()
    expect(screen.getByText('BIDFOOD · NO DELIVERY')).toBeInTheDocument()
    expect(screen.getByText('BIDFOOD · MOVED · 06:00–12:00')).toBeInTheDocument()
    expect(screen.getByText(/SUPPLIER DELIVERY$/)).toBeInTheDocument()

    const overlayCall = spy.mock.calls.find((call) =>
      String(call[0]).includes('supplier-delivery-exceptions'),
    )
    expect(String(overlayCall?.[0])).toContain('venueId=v1')
    expect(String(overlayCall?.[0])).toContain('from=2026-11-01')
    expect(String(overlayCall?.[0])).toContain('to=2026-11-30')
    expect(window.localStorage.getItem('calendar-supplier-deliveries')).toBe('1')

    const noDeliveryChip = screen.getByText('BIDFOOD · NO DELIVERY').closest('button')
    expect(noDeliveryChip?.className).toContain('line-through')
  })

  it('clicking a regular chip opens the quick reschedule modal and an exception chip opens edit', async () => {
    mockOverlay()
    render(<CalendarClient role="ADMIN" sessionVenueId="v1" canViewSupplierDeliveries />)
    await screen.findByText('SUN')
    fireEvent.click(screen.getByRole('button', { name: 'SUPPLIER DELIVERIES' }))

    const regularChip = await screen.findByText('BIDFOOD · REGULAR · 06:00–12:00')
    fireEvent.click(regularChip)
    expect(await screen.findByRole('button', { name: 'MOVE TO DATE' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'CHANGE TIME' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'NO DELIVERY' })).toBeInTheDocument()
    expect(screen.getByText('BIDFOOD · MON 2026-11-16')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'CANCEL' }))

    fireEvent.click(screen.getByText('BIDFOOD · NO DELIVERY'))
    expect(await screen.findByText('EDIT DELIVERY EXCEPTION')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'REVERT TO REGULAR' })).toBeInTheDocument()
  })

  const NOTIFICATION = {
    id: 'cal-1',
    noticeId: 'notice-1',
    kind: 'ACCESS_CLOSURE',
    title: 'ROAD CLOSURE',
    body: 'USE THE SIDE ENTRANCE',
    time: '09:00',
    allDay: false,
    location: 'ACCESS ROAD',
    visibility: 'EVERYONE',
    priority: 'IMPORTANT',
    pinned: false,
    requiresAck: true,
    recurrenceRule: null,
    repeats: false,
    audiences: [],
    recipientIds: [],
    startsAt: '2026-11-12T09:00:00.000Z',
    endsAt: '2026-11-12T17:00:00.000Z',
  }

  it('shows the day-modal supplier section and opens + SPECIAL DELIVERY prefilled with the day', async () => {
    mockOverlay(OVERLAY, [NOTIFICATION])
    render(<CalendarClient role="ADMIN" sessionVenueId="v1" canViewSupplierDeliveries />)
    await screen.findByText('SUN')
    fireEvent.click(screen.getByRole('button', { name: 'SUPPLIER DELIVERIES' }))
    expect(await screen.findByText('BIDFOOD · REGULAR · 06:00–12:00')).toBeInTheDocument()

    fireEvent.click(screen.getByText(/09:00 ROAD CLOSURE/))
    expect((await screen.findAllByText('BIDFOOD · SPECIAL · 06:00–07:00')).length).toBeGreaterThanOrEqual(2)
    expect(screen.getAllByText(/EARLY DROP/).length).toBeGreaterThanOrEqual(1)

    fireEvent.click(screen.getByRole('button', { name: '+ SPECIAL DELIVERY' }))
    expect(await screen.findByText('ADD DELIVERY EXCEPTION')).toBeInTheDocument()
    expect(screen.getByLabelText('SUPPLIER')).toBeInTheDocument()
    expect(screen.getByLabelText('DATE')).toHaveValue('2026-11-12')
  })

  it('removes an exception from the day modal and refetches the overlay', async () => {
    const spy = mockOverlay(OVERLAY, [NOTIFICATION])
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<CalendarClient role="ADMIN" sessionVenueId="v1" canViewSupplierDeliveries />)
    await screen.findByText('SUN')
    fireEvent.click(screen.getByRole('button', { name: 'SUPPLIER DELIVERIES' }))
    expect(await screen.findByText('BIDFOOD · REGULAR · 06:00–12:00')).toBeInTheDocument()

    fireEvent.click(screen.getByText(/09:00 ROAD CLOSURE/))
    await screen.findAllByText('BIDFOOD · SPECIAL · 06:00–07:00')
    fireEvent.click(screen.getByRole('button', { name: 'REMOVE' }))

    await waitFor(() =>
      expect(
        spy.mock.calls.some(
          (call) =>
            String(call[0]) === '/api/admin/supplier-delivery-exceptions/e2?venueId=v1' &&
            (call[1] as RequestInit | undefined)?.method === 'DELETE',
        ),
      ).toBe(true),
    )
    await waitFor(() =>
      expect(
        spy.mock.calls.filter((call) =>
          String(call[0]).startsWith('/api/admin/supplier-delivery-exceptions?'),
        ).length,
      ).toBeGreaterThanOrEqual(2),
    )
  })
})

describe('CalendarClient — venue closed days (#706)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-15T12:00:00.000Z'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  const CLOSURE = {
    id: 'c1',
    venueId: 'v1',
    date: '2026-11-12',
    label: 'CHRISTMAS',
    areas: { tasks: true, calendar: true, roster: true, budget: true },
  }

  it('shows a CLOSED badge with the label and a legend entry', async () => {
    mockCalendar([], [], [], [], [], CLOSURE)
    render(<CalendarClient role="ADMIN" sessionVenueId="v1" />)
    const badge = await screen.findByTestId('calendar-closed-day')
    expect(badge.textContent).toBe('CLOSED · CHRISTMAS')
    expect(badge.getAttribute('title')).toBe('CLOSED — CHRISTMAS')
    expect(screen.getAllByText('CLOSED').length).toBeGreaterThan(0)
  })

  it('marks a day closed from the day modal with immediate PUT + reload', async () => {
    const spy = mockCalendar([NOTIFICATION])
    render(<CalendarClient role="ADMIN" sessionVenueId="v1" canEditClosures />)
    fireEvent.click(await screen.findByText(/09:00 ROAD CLOSURE/))
    const mark = await screen.findByRole('button', { name: 'MARK DAY CLOSED' })
    fireEvent.click(mark)

    expect(await screen.findByText('CLOSE DAY — 2026-11-12')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('CLOSED DAY LABEL'), { target: { value: 'christmas' } })
    fireEvent.click(screen.getByLabelText('AFFECT ROSTER'))
    fireEvent.click(screen.getByRole('button', { name: 'CLOSE DAY' }))

    await waitFor(() => {
      const put = spy.mock.calls.find(
        (call) => String(call[0]) === '/api/admin/closed-days' && (call[1] as RequestInit | undefined)?.method === 'PUT',
      )
      expect(put).toBeDefined()
      expect(JSON.parse(String((put![1] as RequestInit).body))).toEqual({
        venueId: 'v1',
        date: '2026-11-12',
        label: 'CHRISTMAS',
        areas: { tasks: true, calendar: true, roster: false, budget: true },
      })
    })
  })

  it('edits the closed day areas from the day modal', async () => {
    const spy = mockCalendar([], [], [], [], [], CLOSURE)
    render(<CalendarClient role="ADMIN" sessionVenueId="v1" canEditClosures />)
    fireEvent.click(await screen.findByTestId('calendar-closed-day'))
    expect(await screen.findByText('CLOSED — CHRISTMAS')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'EDIT' }))

    expect(await screen.findByText('EDIT CLOSED DAY — 2026-11-12')).toBeInTheDocument()
    const tasksBox = screen.getByLabelText('AFFECT TASKS') as HTMLInputElement
    expect(tasksBox.checked).toBe(true)
    fireEvent.click(tasksBox)
    fireEvent.click(screen.getByRole('button', { name: 'SAVE CHANGES' }))

    await waitFor(() => {
      const put = spy.mock.calls.find(
        (call) => String(call[0]) === '/api/admin/closed-days' && (call[1] as RequestInit | undefined)?.method === 'PUT',
      )
      expect(put).toBeDefined()
      expect(JSON.parse(String((put![1] as RequestInit).body))).toMatchObject({
        venueId: 'v1',
        date: '2026-11-12',
        label: 'CHRISTMAS',
        areas: { tasks: false, calendar: true, roster: true, budget: true },
      })
    })
  })

  it('reopens a closed day from the day modal with DELETE + reload', async () => {
    const spy = mockCalendar([], [], [], [], [], CLOSURE)
    render(<CalendarClient role="ADMIN" sessionVenueId="v1" canEditClosures />)
    fireEvent.click(await screen.findByTestId('calendar-closed-day'))
    fireEvent.click(await screen.findByRole('button', { name: 'REOPEN' }))

    expect(await screen.findByText('REOPEN DAY — 2026-11-12')).toBeInTheDocument()
    expect(screen.getByText(/SHIFTS AND TASK COMPLETIONS ARE KEPT/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'REOPEN DAY' }))

    await waitFor(() => {
      expect(
        spy.mock.calls.some(
          (call) => String(call[0]) === '/api/admin/closed-days/c1' && (call[1] as RequestInit | undefined)?.method === 'DELETE',
        ),
      ).toBe(true)
    })
  })

  it('hides closure controls without an edit grant', async () => {
    mockCalendar([NOTIFICATION], [], [], [], [], CLOSURE)
    render(<CalendarClient role="ADMIN" sessionVenueId="v1" />)
    fireEvent.click(await screen.findByText(/09:00 ROAD CLOSURE/))
    expect(await screen.findByText('CLOSED — CHRISTMAS')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'EDIT' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'REOPEN' })).toBeNull()
  })
})
