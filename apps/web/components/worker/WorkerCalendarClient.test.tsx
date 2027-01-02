import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))

import { WorkerCalendarClient } from './WorkerCalendarClient'

interface StaffEventRow {
  id: string
  title: string
  location: string | null
  startsAt: string
  endsAt: string | null
  allDay: boolean
  attendanceRequired: boolean
  response: string
  canRespond: boolean
  icsUrl: string
}

function staffEvent(overrides: Partial<StaffEventRow> = {}): StaffEventRow {
  return {
    id: 'e1',
    title: 'TEAM BRIEFING',
    location: 'FUNCTION ROOM',
    startsAt: '2026-11-12T18:00:00.000Z',
    endsAt: '2026-11-12T20:00:00.000Z',
    allDay: false,
    attendanceRequired: true,
    response: 'PENDING',
    canRespond: true,
    icsUrl: '/api/worker/staff-events/e1/ics',
    ...overrides,
  }
}

function mockCalendar(staffEvents: StaffEventRow[], notifications: unknown[] = [], meetings: unknown[] = [], closedDays: unknown[] = []) {
  vi.spyOn(global, 'fetch').mockImplementation(async () => (
    { ok: true, status: 200, json: async () => ({ shifts: [], staffEvents, notifications, meetings, closedDays }) } as Response
  ))
}

describe('WorkerCalendarClient', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('keeps the single-day staff event line unchanged', async () => {
    mockCalendar([staffEvent()])
    render(<WorkerCalendarClient />)
    expect(await screen.findByText(/thu, 12 nov · 18:00–20:00/i)).toBeInTheDocument()
  })

  it('names both days for a timed multi-day staff event', async () => {
    mockCalendar([staffEvent({ startsAt: '2026-11-12T09:00:00.000Z', endsAt: '2026-11-14T17:00:00.000Z' })])
    render(<WorkerCalendarClient />)
    expect(await screen.findByText('12-11-2026 09:00 – 14-11-2026 17:00')).toBeInTheDocument()
    expect(screen.queryByText(/thu, 12 nov/i)).not.toBeInTheDocument()
  })

  it('names both days and marks an all-day multi-day staff event', async () => {
    mockCalendar([staffEvent({ allDay: true, startsAt: '2026-11-12T00:00:00.000Z', endsAt: '2026-11-14T23:59:00.000Z' })])
    render(<WorkerCalendarClient />)
    expect(await screen.findByText('12-11-2026 – 14-11-2026 · ALL DAY')).toBeInTheDocument()
  })

  it('lists a target calendar notification with a NEEDS GOT IT link', async () => {
    mockCalendar([], [
      {
        id: 'cal-1',
        noticeId: 'notice-1',
        kind: 'ACCESS_CLOSURE',
        title: 'ROAD CLOSURE',
        location: 'ACCESS ROAD',
        allDay: false,
        visibility: 'EVERYONE',
        recurrenceRule: null,
        repeats: false,
        requiresAck: true,
        needsAck: true,
        startsAt: '2026-11-16T09:00:00.000Z',
        endsAt: '2026-11-16T17:00:00.000Z',
      },
    ])
    render(<WorkerCalendarClient />)
    expect(await screen.findByText('ON THE CALENDAR')).toBeInTheDocument()
    expect(screen.getByText('ROAD CLOSURE')).toBeInTheDocument()
    expect(screen.getByText('ACCESS CLOSURE')).toBeInTheDocument()
    expect(screen.getByText('ACCESS ROAD')).toBeInTheDocument()
    const link = screen.getByText('NEEDS GOT IT →')
    expect(link.closest('a')).toHaveAttribute('href', '/w/notices')
  })

  it('shows a repeating notification marker and clears the badge when acked', async () => {
    mockCalendar([], [
      {
        id: 'cal-2',
        noticeId: 'notice-2',
        kind: 'NOTICE',
        title: 'STOCK DELIVERY',
        location: null,
        allDay: true,
        visibility: 'EVERYONE',
        recurrenceRule: 'FREQ=WEEKLY;BYDAY=MO',
        repeats: true,
        requiresAck: true,
        needsAck: false,
        startsAt: '2026-11-16T00:00:00.000Z',
        endsAt: '2026-11-16T23:59:00.000Z',
      },
    ])
    render(<WorkerCalendarClient />)
    expect(await screen.findByText('↻ REPEATS')).toBeInTheDocument()
    expect(screen.queryByText('NEEDS GOT IT →')).not.toBeInTheDocument()
  })

  it('lists an attended manager meeting read-only', async () => {
    mockCalendar([], [], [
      {
        id: 'meeting-1',
        title: 'WEEKLY MANAGERS',
        location: 'OFFICE',
        startsAt: '2026-11-12T09:00:00.000Z',
        endsAt: '2026-11-12T10:00:00.000Z',
        allDay: false,
        status: 'SCHEDULED',
      },
    ])
    render(<WorkerCalendarClient />)
    expect(await screen.findByText('MEETINGS')).toBeInTheDocument()
    expect(screen.getByText('WEEKLY MANAGERS')).toBeInTheDocument()
    expect(screen.getByText('OFFICE')).toBeInTheDocument()
    expect(screen.getByText('SCHEDULED')).toBeInTheDocument()
    // Read-only: no actions offered from the phone.
    expect(screen.queryByText(/OPEN|EDIT|NOTES/)).not.toBeInTheDocument()
  })

  it('shows an empty meetings message when none apply', async () => {
    mockCalendar([])
    render(<WorkerCalendarClient />)
    expect(await screen.findByText('NO MEETINGS TO ATTEND.')).toBeInTheDocument()
  })

  it('marks calendar-affected closed days with their label (#706)', async () => {
    mockCalendar([], [], [], [
      {
        id: 'c1',
        venueId: 'v1',
        date: '2026-12-25',
        label: 'CHRISTMAS',
        areas: { tasks: true, calendar: true, roster: true, budget: true },
      },
    ])
    render(<WorkerCalendarClient />)
    const section = await screen.findByTestId('worker-closed-days')
    expect(section.textContent).toMatch(/CLOSED · .*25.*Dec/i)
    expect(section.textContent).toContain('CHRISTMAS')
  })

  it('renders no closed-day section when none apply', async () => {
    mockCalendar([])
    render(<WorkerCalendarClient />)
    await screen.findByText('NO MEETINGS TO ATTEND.')
    expect(screen.queryByTestId('worker-closed-days')).toBeNull()
  })
})
