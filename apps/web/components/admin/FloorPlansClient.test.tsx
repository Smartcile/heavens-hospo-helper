import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, fireEvent, waitFor } from '@testing-library/react'
import { FloorPlansClient } from '@/components/admin/FloorPlansClient'

const planSummary = {
  id: 'p1',
  name: 'MAIN DINING',
  slug: 'main-dining',
  isDefault: true,
  roomWidth: 2000,
  roomDepth: 1500,
  gridUnit: 50,
  _count: { elements: 4 },
}

describe('FloorPlansClient', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => [],
    } as Response)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('renders without crashing (initial state)', () => {
    const { container } = render(
      <FloorPlansClient role="ADMIN" venueId="venue-1" />
    )
    expect(container).toBeTruthy()
  })

  it('renders the FLOOR PLAN heading', () => {
    const { getByText } = render(
      <FloorPlansClient role="ADMIN" venueId="venue-1" />
    )
    expect(getByText('FLOOR PLAN')).toBeTruthy()
  })

  it('renders with MANAGER role and venueId', () => {
    const { container } = render(
      <FloorPlansClient role="MANAGER" venueId="venue-a" />
    )
    expect(container).toBeTruthy()
  })

  it('opens the in-use blockers modal on a 409 DELETE and does not reload the list', async () => {
    const calls: string[] = []
    vi.spyOn(global, 'fetch').mockImplementation(((url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`)
      if (init?.method === 'DELETE') {
        return Promise.resolve({
          ok: false,
          status: 409,
          json: async () => ({
            error: 'IN USE',
            blockers: [
              { kind: 'EVENT', count: 2, label: 'Used by 2 events', href: '/admin/events?tab=events' },
              { kind: 'ROOM', count: 1, label: 'Used by a room', href: '/admin/settings?tab=rooms' },
            ],
          }),
        } as Response)
      }
      if (url === '/api/admin/venues') return Promise.resolve({ ok: true, json: async () => [] } as Response)
      if (url.startsWith('/api/admin/floorplan?')) {
        return Promise.resolve({ ok: true, json: async () => [planSummary] } as Response)
      }
      return Promise.resolve({ ok: true, json: async () => [] } as Response)
    }) as typeof fetch)
    vi.stubGlobal('confirm', vi.fn(() => true))

    const { getByText, getAllByText, findByText } = render(
      <FloorPlansClient role="ADMIN" venueId="venue-1" />
    )

    await findByText('MAIN DINING')
    fireEvent.click(getByText('DELETE'))

    expect(await findByText('FLOOR PLAN IS STILL IN USE')).toBeTruthy()
    expect(getAllByText('MAIN DINING').length).toBeGreaterThanOrEqual(2) // card + modal
    expect(getByText('Used by 2 events')).toBeTruthy()
    expect(getByText('Used by a room')).toBeTruthy()
    expect(getByText(/still in use \(3 links\)/)).toBeTruthy()

    // The blocker must not trigger a reload that would hide the outcome.
    await waitFor(() =>
      expect(calls.filter((c) => c === 'GET /api/admin/floorplan?venueId=venue-1')).toHaveLength(1),
    )
    expect(calls).toContain('DELETE /api/admin/floorplan/p1')
  })

  it('falls through to reloading the list when a 409 is not an IN USE blocker response', async () => {
    const calls: string[] = []
    vi.spyOn(global, 'fetch').mockImplementation(((url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`)
      if (init?.method === 'DELETE') {
        return Promise.resolve({
          ok: false,
          status: 409,
          json: async () => ({ error: 'SOMETHING ELSE' }), // no blockers array
        } as Response)
      }
      if (url === '/api/admin/venues') return Promise.resolve({ ok: true, json: async () => [] } as Response)
      if (url.startsWith('/api/admin/floorplan?')) {
        return Promise.resolve({ ok: true, json: async () => [planSummary] } as Response)
      }
      return Promise.resolve({ ok: true, json: async () => [] } as Response)
    }) as typeof fetch)
    vi.stubGlobal('confirm', vi.fn(() => true))

    const { getByText, findByText, queryByText } = render(
      <FloorPlansClient role="ADMIN" venueId="venue-1" />
    )

    await findByText('MAIN DINING')
    fireEvent.click(getByText('DELETE'))

    // The list reloads (the old behaviour) and the blocker modal never opens.
    await waitFor(() =>
      expect(calls.filter((c) => c === 'GET /api/admin/floorplan?venueId=venue-1')).toHaveLength(2),
    )
    expect(queryByText('FLOOR PLAN IS STILL IN USE')).toBeNull()
  })
})
