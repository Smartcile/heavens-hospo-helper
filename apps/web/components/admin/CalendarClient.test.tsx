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

function mockCalendar(notifications: unknown[], meetings: unknown[] = [], events: unknown[] = [], licenceExpiries: unknown[] = []) {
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

  it('never renders the licence lane without team.licences.view', async () => {
    mockCalendar([], [], [], [LICENCE])
    render(<CalendarClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('SUN')
    expect(screen.queryByText(/JANE/)).not.toBeInTheDocument()
    expect(screen.queryByText('LICENCE EXPIRY')).not.toBeInTheDocument()
  })
})
