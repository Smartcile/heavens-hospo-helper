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

function mockCalendar(staffEvents: StaffEventRow[]) {
  vi.spyOn(global, 'fetch').mockImplementation(async () => (
    { ok: true, status: 200, json: async () => ({ shifts: [], staffEvents }) } as Response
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
})
