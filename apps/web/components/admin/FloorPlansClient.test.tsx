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

  it('shows an accurate restored banner and clears it when the venue changes', async () => {
    let postCount = 0
    vi.spyOn(global, 'fetch').mockImplementation(((url: string, init?: RequestInit) => {
      if (init?.method === 'POST' && url === '/api/admin/floorplan') {
        postCount += 1
        const body = { id: 'p1', name: 'MAIN DINING', restored: true, restoredLayouts: 2 }
        return Promise.resolve({ ok: true, status: 201, json: async () => body } as Response)
      }
      if (url.startsWith('/api/admin/floorplan?')) {
        return Promise.resolve({ ok: true, json: async () => [] } as Response)
      }
      return Promise.resolve({ ok: true, json: async () => [] } as Response)
    }) as typeof fetch)

    const { getByText, getByPlaceholderText, findByText, queryByText, rerender } = render(
      <FloorPlansClient role="ADMIN" venueId="venue-1" />
    )

    fireEvent.click(getByText('+ NEW PLAN'))
    fireEvent.change(getByPlaceholderText('MAIN DINING'), { target: { value: 'Main Dining' } })
    fireEvent.change(getByPlaceholderText('main-dining'), { target: { value: 'main-dining' } })
    fireEvent.click(getByText('CREATE'))

    expect(await findByText('RESTORED MAIN DINING — 2 SAVED LAYOUTS BACK')).toBeTruthy()
    expect(postCount).toBe(1)

    // The banner describes the plan in the old venue — switching venue clears it.
    rerender(<FloorPlansClient role="ADMIN" venueId="venue-2" />)
    await waitFor(() =>
      expect(queryByText('RESTORED MAIN DINING — 2 SAVED LAYOUTS BACK')).toBeNull(),
    )
  })

  it('says when a restore matched no saved layouts, and clears the banner on the next create', async () => {
    let postCount = 0
    vi.spyOn(global, 'fetch').mockImplementation(((url: string, init?: RequestInit) => {
      if (init?.method === 'POST' && url === '/api/admin/floorplan') {
        postCount += 1
        const body = postCount === 1
          ? { id: 'p1', name: 'MAIN DINING', restored: true, restoredLayouts: 0 }
          : { id: 'p2', name: 'SECOND ROOM' }
        return Promise.resolve({ ok: true, status: 201, json: async () => body } as Response)
      }
      if (url.startsWith('/api/admin/floorplan?')) {
        return Promise.resolve({ ok: true, json: async () => [] } as Response)
      }
      return Promise.resolve({ ok: true, json: async () => [] } as Response)
    }) as typeof fetch)

    const { getByText, getByPlaceholderText, findByText, queryByText } = render(
      <FloorPlansClient role="ADMIN" venueId="venue-1" />
    )

    fireEvent.click(getByText('+ NEW PLAN'))
    fireEvent.change(getByPlaceholderText('MAIN DINING'), { target: { value: 'Main Dining' } })
    fireEvent.change(getByPlaceholderText('main-dining'), { target: { value: 'main-dining' } })
    fireEvent.click(getByText('CREATE'))

    const noLayouts = 'RESTORED MAIN DINING — NO SAVED LAYOUTS MATCHED; A DEFAULT WAS CREATED'
    expect(await findByText(noLayouts)).toBeTruthy()

    // The next create clears the banner.
    fireEvent.click(getByText('+ NEW PLAN'))
    fireEvent.change(getByPlaceholderText('MAIN DINING'), { target: { value: 'Second Room' } })
    fireEvent.change(getByPlaceholderText('main-dining'), { target: { value: 'second-room' } })
    fireEvent.click(getByText('CREATE'))

    await waitFor(() => expect(queryByText(noLayouts)).toBeNull())
    expect(postCount).toBe(2)
  })
})
