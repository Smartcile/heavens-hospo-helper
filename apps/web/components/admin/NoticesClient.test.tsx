import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { NoticesClient } from './NoticesClient'

const NOTICE = {
  id: 'notice-1',
  title: 'ROAD CLOSURE',
  body: 'USE THE SIDE ENTRANCE',
  priority: 'IMPORTANT',
  pinned: false,
  requiresAck: true,
  isActive: true,
  venueId: 'v1',
  departmentId: null,
  departmentName: null,
  audiences: [],
  recipientCount: 0,
  ackCount: 0,
  applicableCount: 4,
  createdAt: '2026-11-10T00:00:00.000Z',
  calendarNotification: {
    id: 'cal-1',
    kind: 'ACCESS_CLOSURE',
    visibility: 'EVERYONE',
    startsAt: '2026-11-12T09:00:00.000Z',
    endsAt: '2026-11-12T17:00:00.000Z',
    recurrenceRule: null,
  },
}

function mockFetch(notices: unknown[]) {
  return vi.spyOn(global, 'fetch').mockImplementation(async (input) => {
    const url = String(input)
    if (url.includes('/api/admin/notices/settings')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ visibility: { noticeAcks: { MANAGER: true, STAFF: false }, staffEventRsvps: { MANAGER: true, STAFF: false } }, canEdit: false }),
      } as Response
    }
    if (url.includes('/api/admin/notices')) {
      return { ok: true, status: 200, json: async () => notices } as Response
    }
    return { ok: true, status: 200, json: async () => [] } as Response
  })
}

afterEach(() => { vi.restoreAllMocks() })

describe('NoticesClient — calendar-linked notice', () => {
  it('shows the CALENDAR badge and OPEN IN CALENDAR instead of a generic edit', async () => {
    mockFetch([NOTICE])
    render(<NoticesClient role="ADMIN" sessionVenueId="v1" />)

    expect(await screen.findByText('ROAD CLOSURE')).toBeInTheDocument()
    expect(screen.getByText('CALENDAR')).toBeInTheDocument()
    const link = screen.getByText('OPEN IN CALENDAR →')
    expect(link.closest('a')).toHaveAttribute('href', '/admin/calendar?notification=cal-1&month=2026-11')
    expect(screen.queryByText('EDIT')).not.toBeInTheDocument()
    expect(screen.queryByText('DEACTIVATE')).not.toBeInTheDocument()
    expect(screen.getByText('DELETE')).toBeInTheDocument()
  })

  it('keeps the normal edit controls for an ordinary notice', async () => {
    mockFetch([{ ...NOTICE, id: 'notice-2', calendarNotification: null }])
    render(<NoticesClient role="ADMIN" sessionVenueId="v1" />)

    expect(await screen.findByText('EDIT')).toBeInTheDocument()
    expect(screen.getByText('DEACTIVATE')).toBeInTheDocument()
    expect(screen.queryByText('OPEN IN CALENDAR →')).not.toBeInTheDocument()
  })
})
