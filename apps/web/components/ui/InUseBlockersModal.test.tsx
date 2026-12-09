import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, fireEvent, cleanup } from '@testing-library/react'
import { InUseBlockersModal } from '@/components/ui/InUseBlockersModal'

const blockers = [
  { kind: 'EVENT', count: 3, label: 'Used by 3 events', href: '/admin/events?tab=events' },
  { kind: 'ROOM', count: 1, label: 'Used by a room', href: '/admin/settings?tab=rooms' },
]

describe('InUseBlockersModal', () => {
  afterEach(() => cleanup())

  it('renders the title, record name, summary and every labelled blocker with its OPEN link', () => {
    const { getByText, getAllByText } = render(
      <InUseBlockersModal
        open
        title="FLOOR PLAN IS STILL IN USE"
        name="MAIN DINING"
        summary="This floor plan is still in use (4 links). Remove it from the places below, or cancel."
        blockers={blockers}
        onClose={vi.fn()}
      />
    )

    expect(getByText('FLOOR PLAN IS STILL IN USE')).toBeTruthy()
    expect(getByText('MAIN DINING')).toBeTruthy()
    expect(getByText(/still in use \(4 links\)/)).toBeTruthy()
    expect(getByText('Used by 3 events')).toBeTruthy()
    expect(getByText('Used by a room')).toBeTruthy()

    const links = getAllByText('OPEN →')
    expect(links).toHaveLength(2)
    expect(links[0].closest('a')?.getAttribute('href')).toBe('/admin/events?tab=events')
    expect(links[1].closest('a')?.getAttribute('href')).toBe('/admin/settings?tab=rooms')
  })

  it('renders nothing while closed', () => {
    const { queryByText } = render(
      <InUseBlockersModal
        open={false}
        title="FLOOR PLAN IS STILL IN USE"
        name="MAIN DINING"
        summary="This floor plan is still in use (4 links)."
        blockers={blockers}
        onClose={vi.fn()}
      />
    )
    expect(queryByText('FLOOR PLAN IS STILL IN USE')).toBeNull()
  })

  it('closes via CANCEL', () => {
    const onClose = vi.fn()
    const { getByText } = render(
      <InUseBlockersModal
        open
        title="LAYOUT IS STILL IN USE"
        name="WEDDING"
        summary="This layout is still in use (1 link)."
        blockers={[blockers[1]]}
        onClose={onClose}
      />
    )

    fireEvent.click(getByText('CANCEL'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
