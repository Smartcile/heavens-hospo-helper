import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  cookieValue: 'all' as string | undefined,
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('next/headers', () => ({
  cookies: () => ({
    get: () => (mocks.cookieValue === undefined ? undefined : { value: mocks.cookieValue }),
  }),
}))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/components/admin/ReportsClient', () => ({
  ReportsClient: (props: { defaultVenueId?: string }) => (
    <div data-testid="reports" data-venue={props.defaultVenueId} />
  ),
}))

import ReportsPage from './page'

describe('ReportsPage wiring (B2)', () => {
  beforeEach(() => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: 'a1', role: 'ADMIN', venueId: 'home', availableVenueIds: ['home', 'v2'] },
    })
    mocks.cookieValue = 'all'
  })

  it('passes the resolved active venue to the client', async () => {
    mocks.cookieValue = 'v2'
    render(await ReportsPage({ searchParams: {} }))
    expect(screen.getByTestId('reports').dataset.venue).toBe('v2')
  })

  it('passes an empty venue under ALL VENUES so the aggregate read renders', async () => {
    render(await ReportsPage({ searchParams: {} }))
    expect(screen.getByTestId('reports').dataset.venue).toBe('')
  })
})
