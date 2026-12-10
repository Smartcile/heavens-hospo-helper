import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { RoomClashesWidget } from './RoomClashesWidget'
import type { RoomClashWidget } from '@/lib/room-clashes'

const ITEM = {
  id: 'c1',
  roomName: 'RESTAURANT',
  ivvy: {
    title: 'SMITH WEDDING',
    startsAt: '2026-12-12 18:00',
    endsAt: '2026-12-12 23:00',
    allDay: false,
    areaName: 'RESTAURANT',
    href: '/admin/calendar?month=2026-12&day=2026-12-12',
  },
  local: {
    kind: 'BOOKING' as const,
    title: 'JONES',
    startsAt: '2026-12-12 19:00',
    endsAt: '2026-12-12 21:00',
    allDay: false,
    areaName: 'MAIN DINING',
    venueName: 'VENUE ONE',
    canOpen: true,
    href: '/admin/ops?tab=bookings&date=2026-12-12',
  },
  detectedAt: '2026-12-01T00:00:00.000Z',
  acknowledgedAt: null,
}

function widget(overrides: Partial<RoomClashWidget> = {}): RoomClashWidget {
  return {
    count: 1,
    unacknowledged: 1,
    truncated: false,
    items: [ITEM],
    ...overrides,
  }
}

beforeEach(() => {
  vi.spyOn(global, 'fetch').mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ ok: true, action: 'ACK', resolvedPast: false }),
  } as Response)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('RoomClashesWidget', () => {
  it('shows the all-clear empty state', () => {
    render(<RoomClashesWidget data={widget({ count: 0, unacknowledged: 0, items: [] })} />)
    expect(screen.getByText('NO ROOM CLASHES — IVVY AND LOCAL BOOKINGS AGREE')).toBeTruthy()
  })

  it('renders an unavailable state when the dashboard payload is null', () => {
    render(<RoomClashesWidget data={null} />)
    expect(screen.getByText('CLASH CHECK UNAVAILABLE — RESCAN TO TRY AGAIN')).toBeTruthy()
  })

  it('lists the room, both sides, times and both OPEN links', () => {
    render(<RoomClashesWidget data={widget()} />)

    expect(screen.getByText('1 CLASH · 1 NEW')).toBeTruthy()
    expect(screen.getByText(/RESTAURANT/)).toBeTruthy()
    expect(screen.getByText(/IVVY SMITH WEDDING SAT 12-12-2026 18:00–23:00/)).toBeTruthy()
    expect(screen.getByText(/BOOKING JONES SAT 12-12-2026 19:00–21:00/)).toBeTruthy()

    const links = screen.getAllByRole('link') as HTMLAnchorElement[]
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/admin/calendar?month=2026-12&day=2026-12-12',
      '/admin/ops?tab=bookings&date=2026-12-12',
    ])
  })

  it('hides a local OPEN link the viewer cannot access and names the owner', () => {
    render(
      <RoomClashesWidget
        data={widget({ items: [{ ...ITEM, local: { ...ITEM.local, canOpen: false, venueName: 'VENUE TWO' } }] })}
      />,
    )
    expect(screen.getByText('OWNED BY VENUE TWO — OPEN IT THERE')).toBeTruthy()
    expect(screen.getAllByRole('link')).toHaveLength(1)
  })

  it('sorts unacknowledged rows by start and acknowledged rows below regardless of input order', () => {
    const acked = {
      ...ITEM,
      id: 'c-acked',
      ivvy: { ...ITEM.ivvy, title: 'ACKED EVENT', startsAt: '2026-12-12 08:00' },
      acknowledgedAt: '2026-12-01T00:00:00.000Z',
    }
    const fresh = {
      ...ITEM,
      id: 'c-fresh',
      ivvy: { ...ITEM.ivvy, title: 'FRESH EVENT', startsAt: '2026-12-12 18:00' },
    }
    render(
      <RoomClashesWidget
        data={widget({ count: 2, unacknowledged: 1, items: [acked, fresh] })}
      />,
    )
    const rows = screen.getAllByText(/IVVY (FRESH|ACKED) EVENT/)
    expect(rows[0].textContent).toContain('FRESH EVENT')
    expect(rows[1].textContent).toContain('ACKED EVENT')
  })

  it('keeps the server count when a truncated list is ACKed locally', async () => {
    render(
      <RoomClashesWidget
        data={widget({ count: 51, unacknowledged: 51, truncated: true })}
      />,
    )
    fireEvent.click(screen.getByText('ACK'))
    await waitFor(() => expect(screen.getByText('51 CLASHES · 50 NEW')).toBeTruthy())
    expect(screen.getByText(/SHOWING THE FIRST 1/)).toBeTruthy()
  })

  it('ACKs a live clash and marks the row acknowledged', async () => {
    render(<RoomClashesWidget data={widget()} />)
    fireEvent.click(screen.getByText('ACK'))

    await waitFor(() =>
      expect(global.fetch).toHaveBeenCalledWith('/api/admin/room-clashes/c1', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'ACK' }),
      }),
    )
    expect(await screen.findByText('ACKNOWLEDGED — STAYS UNTIL FIXED')).toBeTruthy()
    expect(screen.getByText('UNACK')).toBeTruthy()
    expect(screen.getByText('1 CLASH · 0 NEW')).toBeTruthy()
  })

  it('removes a past clash when the ACK resolves it server-side', async () => {
    vi.mocked(global.fetch).mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, action: 'ACK', resolvedPast: true }),
    } as Response)
    render(<RoomClashesWidget data={widget()} />)
    fireEvent.click(screen.getByText('ACK'))

    await waitFor(() => expect(screen.queryByText(/SMITH WEDDING/)).toBeNull())
    expect(screen.getByText('NO ROOM CLASHES — IVVY AND LOCAL BOOKINGS AGREE')).toBeTruthy()
  })

  it('UNACKs an acknowledged row', async () => {
    render(
      <RoomClashesWidget
        data={widget({
          unacknowledged: 0,
          items: [{ ...ITEM, acknowledgedAt: '2026-12-01T00:00:00.000Z' }],
        })}
      />,
    )
    fireEvent.click(screen.getByText('UNACK'))
    await waitFor(() =>
      expect(vi.mocked(global.fetch).mock.calls[0][1]).toMatchObject({
        body: JSON.stringify({ action: 'UNACK' }),
      }),
    )
  })

  it('RESCAN replaces the widget with the fresh payload', async () => {
    vi.mocked(global.fetch).mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ count: 0, unacknowledged: 0, truncated: false, items: [] }),
    } as Response)
    render(<RoomClashesWidget data={widget()} />)
    fireEvent.click(screen.getByText('RESCAN'))

    await waitFor(() =>
      expect(screen.getByText('NO ROOM CLASHES — IVVY AND LOCAL BOOKINGS AGREE')).toBeTruthy(),
    )
    expect(global.fetch).toHaveBeenCalledWith('/api/admin/room-clashes/scan', { method: 'POST' })
  })
})
