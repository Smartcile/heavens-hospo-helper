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
vi.mock('@/components/admin/VenueScopeNotice', () => ({
  VenueScopeNotice: () => <div data-testid="scope-notice" />,
}))
vi.mock('@/components/admin/NoticesClient', () => ({
  NoticesClient: (props: { defaultVenueId?: string }) => (
    <div data-testid="notices" data-venue={props.defaultVenueId} />
  ),
}))

import NoticesPage from './page'

describe('NoticesPage wiring (B1)', () => {
  beforeEach(() => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: 'a1', role: 'ADMIN', venueId: 'home', availableVenueIds: ['home', 'v2'] },
    })
    mocks.cookieValue = 'all'
  })

  it('passes the resolved active venue to the notices client', async () => {
    mocks.cookieValue = 'v2'
    render(await NoticesPage())
    expect(screen.getByTestId('notices').dataset.venue).toBe('v2')
  })

  it('renders the scope notice and passes an empty venue under ALL VENUES', async () => {
    render(await NoticesPage())
    expect(screen.getByTestId('scope-notice')).toBeInTheDocument()
    expect(screen.getByTestId('notices').dataset.venue).toBe('')
  })
})
