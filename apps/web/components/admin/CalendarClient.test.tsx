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

function mockCalendar(notifications: unknown[]) {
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
              events: [],
              staffEvents: [],
              notifications,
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
    const toggle = screen.getByRole('button', { name: /NOTIFICATION/ })
    fireEvent.click(toggle)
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
})
