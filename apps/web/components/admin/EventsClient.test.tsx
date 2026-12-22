import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'

const mocks = vi.hoisted(() => ({
  params: new URLSearchParams(),
  push: vi.fn(),
  planner: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push }),
  useSearchParams: () => mocks.params,
}))
vi.mock('@/components/admin/LineTabs', () => ({ LineTabs: () => null }))
vi.mock('@/components/admin/EventsPlanner', () => ({
  EventsPlanner: (props: Record<string, unknown>) => {
    mocks.planner(props)
    return null
  },
}))
vi.mock('@/components/admin/EventTemplatesPanel', () => ({ EventTemplatesPanel: () => null }))
vi.mock('@/components/admin/EventRequestsPanel', () => ({ EventRequestsPanel: () => null }))
vi.mock('@/components/admin/BlockLibraryPanel', () => ({ BlockLibraryPanel: () => null }))
vi.mock('@/components/admin/EnquiriesPanel', () => ({ EnquiriesPanel: () => null }))
vi.mock('@/components/admin/PipelinePanel', () => ({ PipelinePanel: () => null }))
vi.mock('@/components/admin/FloorPlansClient', () => ({ FloorPlansClient: () => null }))
vi.mock('@/components/admin/RoomSetupsPanel', () => ({ RoomSetupsPanel: () => null }))

import { EventsClient } from './EventsClient'

const EVENT_ID = '11111111-1111-4111-8111-111111111111'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('EventsClient ?event deep link (#306)', () => {
  it('opens the events tab and passes a valid UUID to the planner', () => {
    mocks.params = new URLSearchParams(`event=${EVENT_ID}`)
    render(<EventsClient role="ADMIN" sessionVenueId="v1" />)
    expect(mocks.planner).toHaveBeenCalledWith(
      expect.objectContaining({ initialEventId: EVENT_ID }),
    )
  })

  it('rejects an arbitrary value and leaves the default tab alone', () => {
    mocks.params = new URLSearchParams('event=../../etc/passwd')
    render(<EventsClient role="ADMIN" sessionVenueId="v1" />)
    expect(mocks.planner).not.toHaveBeenCalled()
  })

  it('does not pass an invalid id when the events tab is explicitly selected', () => {
    mocks.params = new URLSearchParams('tab=events&event=not-a-uuid')
    render(<EventsClient role="ADMIN" sessionVenueId="v1" />)
    expect(mocks.planner).toHaveBeenCalledWith(
      expect.objectContaining({ initialEventId: null }),
    )
  })

  it('forwards the server-computed canCelebrate capability to the planner', () => {
    mocks.params = new URLSearchParams('tab=events')
    render(<EventsClient role="MANAGER" sessionVenueId="v1" canCelebrate={false} />)
    expect(mocks.planner).toHaveBeenCalledWith(
      expect.objectContaining({ canCelebrate: false }),
    )
  })

  it('forwards the server-computed canRequestReview capability to the planner', () => {
    mocks.params = new URLSearchParams('tab=events')
    render(<EventsClient role="MANAGER" sessionVenueId="v1" canRequestReview={false} />)
    expect(mocks.planner).toHaveBeenCalledWith(
      expect.objectContaining({ canRequestReview: false }),
    )
  })
})
