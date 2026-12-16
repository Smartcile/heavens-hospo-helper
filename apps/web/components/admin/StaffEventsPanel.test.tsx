import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

vi.mock('@/components/ui/PdfViewerModal', () => ({
  PdfViewerModal: ({ target }: { target: { url: string } | null }) =>
    target ? <div data-testid="pdf-url">{target.url}</div> : null,
}))

import { StaffEventsPanel } from './StaffEventsPanel'

const event = {
  id: 'e1',
  title: 'TEAM BRIEFING',
  description: null,
  location: 'FUNCTION ROOM',
  startsAt: '2026-11-12T18:00:00.000Z',
  endsAt: '2026-11-12T20:00:00.000Z',
  allDay: false,
  attendanceRequired: true,
  allowMaybe: true,
  requireDeclineReason: false,
  responseDeadline: null,
  notes: null,
  status: 'PUBLISHED',
  reminderSentAt: null,
  venueId: 'v1',
  venueName: 'THE VENUE',
  audiences: [],
  attendance: { pending: 1, accepted: 1, declined: 1, maybe: 0, total: 3, responded: 2 },
}

const detail = {
  ...event,
  organiserName: 'ADA MANAGER',
  venueTimezone: 'Pacific/Auckland',
  invites: [
    { id: 'i1', staffId: 's1', staffName: 'JANE DOE', departmentName: 'KITCHEN', positionNames: ['CHEF'], response: 'ACCEPTED', reason: null, respondedAt: '2026-11-01T00:00:00.000Z' },
    { id: 'i2', staffId: 's2', staffName: 'JOHN SMITH', departmentName: 'BAR', positionNames: [], response: 'DECLINED', reason: 'SICK', respondedAt: '2026-11-02T00:00:00.000Z' },
    { id: 'i3', staffId: 's3', staffName: 'SAM LEE', departmentName: null, positionNames: [], response: 'PENDING', reason: null, respondedAt: null },
  ],
}

function mockApi(calls: { url: string; method: string }[], fail: string[] = []) {
  vi.spyOn(global, 'fetch').mockImplementation(async (input: unknown, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, method: init?.method ?? 'GET' })
    let payload: unknown = []
    if (url.includes('/api/admin/staff-events/e1')) payload = detail
    else if (url.includes('/api/admin/staff-events')) payload = [event]
    else if (url.includes('/api/admin/import/staff-events')) payload = { events: [], departments: [], sections: [], positions: [] }
    const blocked = fail.includes(url)
    return { ok: !blocked, status: blocked ? 403 : 200, json: async () => payload } as Response
  })
}

describe('StaffEventsPanel', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('shows the event, attendance counts and reminder action', async () => {
    const calls: { url: string; method: string }[] = []
    mockApi(calls)
    render(<StaffEventsPanel role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('TEAM BRIEFING')
    expect(screen.getByText('PUBLISHED')).toBeInTheDocument()
    expect(screen.getByText('REQUIRED')).toBeInTheDocument()
    expect(screen.getByText('1 YES')).toBeInTheDocument()
    expect(screen.getByText('1 NO')).toBeInTheDocument()
    expect(screen.getByText('1 NO REPLY')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'REMIND NO-REPLIES' }))
    await waitFor(() => {
      expect(calls.some((c) => c.url === '/api/admin/staff-events/e1/remind' && c.method === 'POST')).toBe(true)
    })
  })

  it('opens the attendance list with names, roles, response times and decline reasons', async () => {
    mockApi([])
    render(<StaffEventsPanel role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('TEAM BRIEFING')
    fireEvent.click(screen.getByRole('button', { name: 'ATTENDANCE' }))
    await screen.findByText('JANE DOE')
    expect(screen.getByText('JOHN SMITH')).toBeInTheDocument()
    expect(screen.getByText('SAM LEE')).toBeInTheDocument()
    expect(screen.getByText('KITCHEN / CHEF')).toBeInTheDocument()
    expect(screen.getByText('RESPONDED 01-11-2026 13:00')).toBeInTheDocument()
    expect(screen.getByText('REASON: SICK')).toBeInTheDocument()
    expect(screen.getByText('NO REPLY')).toBeInTheDocument()
    // Header repeats the essentials so the list is readable on its own.
    expect(screen.getByText(/REQUIRED · MAYBE ALLOWED/)).toBeInTheDocument()
    expect(screen.getAllByText(/FUNCTION ROOM/).length).toBeGreaterThan(0)
  })

  it('opens the attendance sheet in the viewer from the modal and the event row', async () => {
    mockApi([])
    render(<StaffEventsPanel role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('TEAM BRIEFING')

    fireEvent.click(screen.getByRole('button', { name: 'PDF' }))
    expect((await screen.findByTestId('pdf-url')).textContent).toBe('/api/admin/staff-events/e1/pdf?inline=1')

    fireEvent.click(screen.getByRole('button', { name: 'ATTENDANCE' }))
    await screen.findByText('JANE DOE')
    fireEvent.click(screen.getByRole('button', { name: '⬇ ATTENDANCE PDF' }))
    expect(screen.getByTestId('pdf-url').textContent).toBe('/api/admin/staff-events/e1/pdf?inline=1')
  })

  it('previews the import end date and toggles ALL DAY without losing the typed times', async () => {
    mockApi([])
    render(<StaffEventsPanel role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('TEAM BRIEFING')

    fireEvent.click(screen.getByRole('button', { name: '⬆ IMPORT FROM EMAIL' }))
    fireEvent.click(await screen.findByRole('button', { name: 'NEXT' }))
    fireEvent.change(screen.getByPlaceholderText('PASTE THE JSON ANSWER HERE...'), {
      target: {
        value: JSON.stringify({
          event: { title: 'BRIEFING', date: '2026-11-12', endDate: '2026-11-13', startTime: '5:00 PM', endTime: '7:00 PM' },
        }),
      },
    })
    fireEvent.click(screen.getByRole('button', { name: 'PREVIEW' }))

    expect(await screen.findByLabelText('ALL DAY FOR BRIEFING')).toBeInTheDocument()
    expect(screen.getByText('2026-11-12 → 2026-11-13 · 17:00–19:00')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'EDIT BRIEFING' }))
    expect(screen.getByText('END DATE (YYYY-MM-DD, BLANK = SAME DAY)')).toBeInTheDocument()

    const start = screen.getByLabelText('START (HH:mm) FOR BRIEFING')
    expect(start).toHaveValue('17:00')

    fireEvent.click(screen.getByLabelText('ALL DAY FOR BRIEFING'))
    expect(start).toHaveValue('')
    expect(screen.getByText(/· ALL DAY/)).toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('ALL DAY FOR BRIEFING'))
    expect(start).toHaveValue('17:00')
    expect(screen.getByLabelText('END (HH:mm) FOR BRIEFING')).toHaveValue('19:00')
  })

  it('surfaces a visible warning when a picker is forbidden', async () => {
    mockApi([], ['/api/admin/staff?venueId=v1'])
    render(<StaffEventsPanel role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('TEAM BRIEFING')
    expect(await screen.findByText(/SOME PICKERS COULD NOT LOAD \(STAFF\)/)).toBeInTheDocument()
  })

  it('disables IMPORT FROM EMAIL and + NEW STAFF EVENT under ALL VENUES', async () => {
    mockApi([])
    render(<StaffEventsPanel role="ADMIN" sessionVenueId="home" defaultVenueId="" />)
    await screen.findByText('TEAM BRIEFING')

    expect((screen.getByRole('button', { name: '⬆ IMPORT FROM EMAIL' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '+ NEW STAFF EVENT' }) as HTMLButtonElement).disabled).toBe(true)
  })
})
