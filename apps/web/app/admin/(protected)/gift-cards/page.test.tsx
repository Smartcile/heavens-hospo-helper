import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  cookieValue: 'all' as string | undefined,
  venueFindUnique: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('next/headers', () => ({
  cookies: () => ({
    get: () => (mocks.cookieValue === undefined ? undefined : { value: mocks.cookieValue }),
  }),
}))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({
  prisma: { venue: { findUnique: mocks.venueFindUnique } },
}))
vi.mock('@/components/admin/VenueScopeNotice', () => ({
  VenueScopeNotice: () => <div data-testid="scope-notice" />,
}))
vi.mock('@/components/admin/GiftCardsClient', () => ({
  GiftCardsClient: (props: { venueId: string; defaultYear?: string }) => (
    <div data-testid="gift-cards" data-venue={props.venueId} data-year={props.defaultYear} />
  ),
}))

import GiftCardsPage from './page'

describe('GiftCardsPage wiring (B7)', () => {
  beforeEach(() => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: 'a1', role: 'ADMIN', venueId: 'home', availableVenueIds: ['home', 'v2'] },
    })
    mocks.cookieValue = 'all'
    mocks.venueFindUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
  })

  it('passes the resolved active venue and default year to the client', async () => {
    mocks.cookieValue = 'v2'
    render(await GiftCardsPage())
    expect(screen.getByTestId('gift-cards').dataset.venue).toBe('v2')
    expect(screen.getByTestId('gift-cards').dataset.year).toMatch(/^\d{4}$/)
    expect(screen.getByTestId('scope-notice')).toBeInTheDocument()
  })

  it('renders the ALL VENUES notice instead of the home-venue client', async () => {
    render(await GiftCardsPage())
    expect(screen.getByTestId('scope-notice')).toBeInTheDocument()
    expect(screen.queryByTestId('gift-cards')).toBeNull()
    expect(screen.getByText(/SELECT A VENUE IN THE LEFT PANEL TO MANAGE GIFT CARDS/)).toBeInTheDocument()
  })
})
