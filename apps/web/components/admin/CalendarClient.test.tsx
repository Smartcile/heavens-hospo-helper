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

function mockCalendar(notifications: unknown[], meetings: unknown[] = [], events: unknown[] = [], licenceExpiries: unknown[] = [], managerChanges: unknown[] = []) {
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
