import { describe, expect, it, vi, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { VenueScopeNotice } from '@/components/admin/VenueScopeNotice'

function mockScope(scope: unknown) {
  globalThis.fetch = vi.fn(() =>
    Promise.resolve({ ok: true, json: () => Promise.resolve(scope) }),
  ) as unknown as typeof fetch
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('VenueScopeNotice', () => {
  it('shows ALL VENUES — READ ONLY for the aggregate scope', async () => {
    mockScope({ mode: 'ALL', venueId: null, venueName: null })
    render(<VenueScopeNotice />)

    await waitFor(() => expect(screen.getByText('ALL VENUES — READ ONLY')).toBeTruthy())
    expect(screen.getByText(/SELECT A VENUE IN THE LEFT PANEL TO MAKE CHANGES/)).toBeTruthy()
  })

  it('names the active venue for a specific scope', async () => {
    mockScope({ mode: 'VENUE', venueId: 'v1', venueName: 'DEMO VENUE' })
    render(<VenueScopeNotice />)

    await waitFor(() => expect(screen.getByText('DEMO VENUE')).toBeTruthy())
    expect(screen.getByText('WORKING IN:')).toBeTruthy()
  })

  it('renders nothing when the scope cannot be read', async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.resolve({ ok: false, json: () => Promise.resolve(null) }),
    ) as unknown as typeof fetch
    const { container } = render(<VenueScopeNotice />)
    await waitFor(() => expect(container.querySelector('[data-testid="venue-scope-notice"]')).toBeNull())
  })
})
