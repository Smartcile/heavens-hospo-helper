import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { RoomBlockersPanel, type RoomBlockedPayload } from './RoomBlockersPanel'

const BLOCKER = {
  source: 'IVVY' as const,
  id: 'ce1',
  roomId: 'a1',
  roomName: 'MAIN DINING',
  title: 'SMITH WEDDING',
  startsAt: '2026-12-12 18:00',
  endsAt: '2026-12-12 23:00',
  allDay: false,
  href: '/admin/calendar',
}

const PAYLOAD: RoomBlockedPayload = {
  error: 'ROOM BLOCKED — RESTAURANT',
  code: 'ROOM_BLOCKED',
  canOverride: true,
  blockers: [
    BLOCKER,
    {
      source: 'BOOKING',
      id: 'b1',
      roomId: 'a2',
      roomName: 'BAR',
      title: 'JONES',
      startsAt: '2026-12-12 19:00',
      endsAt: '2026-12-12 21:00',
      allDay: false,
      href: '/admin/ops?tab=bookings',
    },
    {
      source: 'EVENT',
      id: 'e1',
      roomId: 'a3',
      roomName: 'DECK',
      title: 'WEDDING',
      startsAt: '2026-12-12 00:00',
      endsAt: '2026-12-13 00:00',
      allDay: true,
      href: '/admin/events?tab=events',
    },
  ],
}

describe('RoomBlockersPanel', () => {
  it('lists every blocker with its room, title, time and OPEN link', () => {
    render(<RoomBlockersPanel payload={PAYLOAD} onSubmit={vi.fn()} onCancel={vi.fn()} />)

    expect(screen.getByText('ROOM BLOCKED')).toBeTruthy()
    expect(screen.getByText('ROOM BLOCKED — RESTAURANT')).toBeTruthy()
    expect(screen.getByText(/IVVY/)).toBeTruthy()
    expect(screen.getByText(/SMITH WEDDING/)).toBeTruthy()
    expect(screen.getByText('SAT 12-12-2026 18:00–23:00')).toBeTruthy()
    expect(screen.getByText('SAT 12-12-2026 · ALL DAY')).toBeTruthy()
    const links = screen.getAllByText('OPEN →') as HTMLAnchorElement[]
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      '/admin/calendar',
      '/admin/ops?tab=bookings',
      '/admin/events?tab=events',
    ])
  })

  it('disables the override until the reason is at least 10 characters', () => {
    const onSubmit = vi.fn()
    render(<RoomBlockersPanel payload={PAYLOAD} onSubmit={onSubmit} onCancel={vi.fn()} />)

    const button = screen.getByText('OVERRIDE AND SAVE') as HTMLButtonElement
    expect(button.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText(/REASON \(REQUIRED, MIN 10 CHARACTERS\)/), {
      target: { value: 'TOO SHORT' },
    })
    expect(button.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText(/REASON \(REQUIRED, MIN 10 CHARACTERS\)/), {
      target: { value: 'APPROVED BY THE OWNER' },
    })
    expect(button.disabled).toBe(false)
    fireEvent.click(button)
    expect(onSubmit).toHaveBeenCalledWith('APPROVED BY THE OWNER')
  })

  it('shows no override control when canOverride is false', () => {
    render(
      <RoomBlockersPanel
        payload={{ ...PAYLOAD, canOverride: false }}
        onSubmit={vi.fn()}
        onCancel={vi.fn()}
      />,
    )
    expect(screen.queryByText('OVERRIDE AND SAVE')).toBeNull()
    expect(screen.queryByLabelText(/REASON/)).toBeNull()
    expect(screen.getByText('CANCEL')).toBeTruthy()
  })

  it('hides the override when the surface supplies no submit handler', () => {
    render(<RoomBlockersPanel payload={PAYLOAD} onCancel={vi.fn()} />)
    expect(screen.queryByText('OVERRIDE AND SAVE')).toBeNull()
  })

  it('cancels back to the form', () => {
    const onCancel = vi.fn()
    render(<RoomBlockersPanel payload={PAYLOAD} onSubmit={vi.fn()} onCancel={onCancel} />)
    fireEvent.click(screen.getByText('CANCEL'))
    expect(onCancel).toHaveBeenCalled()
  })
})
