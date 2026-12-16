import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { StaffPlatesPanel } from './StaffPlatesPanel'

const fetchMock = vi.fn()

function jsonResponse(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response)
}

const AREAS = {
  areas: [
    {
      id: 'a1',
      name: 'BACK LOT',
      notes: 'REAR GATE',
      isActive: true,
      sortOrder: 0,
      plateCount: 1,
      pendingCount: 1,
    },
    {
      id: 'a2',
      name: 'BASEMENT',
      notes: null,
      isActive: true,
      sortOrder: 1,
      plateCount: 0,
      pendingCount: 0,
    },
  ],
}

const DATA = {
  requests: [
    {
      id: 'r1',
      staffId: 's1',
      plate: 'NEW99',
      previousPlate: 'OLD1',
      reason: 'new car',
      status: 'PENDING',
      reviewNote: null,
      createdAt: '2026-11-12T09:00:00.000Z',
      staffParkingAreaId: 'a1',
      area: { id: 'a1', name: 'BACK LOT' },
      staff: { firstName: 'ALEX', lastName: 'SMITH' },
    },
  ],
  plates: [
    {
      id: 'p1',
      staffId: 's1',
      plate: 'OLD1',
      status: 'ACTIVE',
      enteredInSystem: false,
      approvedAt: '2026-11-01T09:00:00.000Z',
      createdAt: '2026-11-01T09:00:00.000Z',
      staffParkingAreaId: 'a1',
      area: { id: 'a1', name: 'BACK LOT' },
      staff: { firstName: 'ALEX', lastName: 'SMITH' },
    },
    {
      id: 'p2',
      staffId: 's1',
      plate: 'GONE1',
      status: 'RETIRED',
      enteredInSystem: true,
      approvedAt: null,
      createdAt: '2026-10-01T09:00:00.000Z',
      staffParkingAreaId: 'a1',
      area: { id: 'a1', name: 'BACK LOT' },
      staff: { firstName: 'ALEX', lastName: 'SMITH' },
    },
  ],
  counts: { pending: 1, toEnter: 1, active: 1 },
  timezone: 'Pacific/Auckland',
}

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const u = String(url)
    if (u.includes('/staff-areas')) {
      if (init?.method === 'DELETE') {
        return jsonResponse(
          { error: 'MOVE OR DEACTIVATE THE ACTIVE PLATES AND RESOLVE THE PENDING REQUESTS FIRST' },
          409,
        )
      }
      if (init?.method === 'POST') return jsonResponse({ area: { id: 'a3' } }, 201)
      if (init?.method === 'PUT') return jsonResponse({ area: { id: 'a1' } })
      return jsonResponse(AREAS)
    }
    if (u.includes('/review')) return jsonResponse({ ok: true })
    if (init?.method === 'PATCH') return jsonResponse({ plate: DATA.plates[0] })
    return jsonResponse(DATA)
  })
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('StaffPlatesPanel', () => {
  it('lists a pending request with its area, reason and staff name', async () => {
    render(<StaffPlatesPanel venueId="v1" />)
    expect(await screen.findByText(/ALEX SMITH · NEW99/)).toBeInTheDocument()
    expect(screen.getByText(/REASON: new car/)).toBeInTheDocument()
    expect(screen.getByText(/1 TO APPROVE/)).toBeInTheDocument()
    expect(screen.getAllByText(/AREA: BACK LOT/).length).toBeGreaterThan(0)
  })

  it('lists the areas with their counts', async () => {
    render(<StaffPlatesPanel venueId="v1" />)
    expect((await screen.findAllByText('BASEMENT')).length).toBeGreaterThan(0)
    expect(screen.getByText(/1 PLATE\(S\) · 1 PENDING · SORT 0/)).toBeInTheDocument()
    expect(screen.getByText('REAR GATE')).toBeInTheDocument()
  })

  it('approves a request with a note', async () => {
    render(<StaffPlatesPanel venueId="v1" />)
    await screen.findByText(/ALEX SMITH · NEW99/)

    fireEvent.change(screen.getByPlaceholderText('NOTE (OPTIONAL)'), {
      target: { value: 'checked' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'APPROVE' }))

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            String(url).includes('/review') && (init as RequestInit)?.method === 'POST',
        ),
      ).toBe(true),
    )
    const call = fetchMock.mock.calls.find(([url]) => String(url).includes('/review'))
    expect(JSON.parse(String((call?.[1] as RequestInit).body))).toEqual({
      action: 'APPROVE',
      note: 'checked',
    })
  })

  it('ticks a plate as entered', async () => {
    render(<StaffPlatesPanel venueId="v1" />)
    await screen.findByText(/ALEX SMITH · NEW99/)

    fireEvent.click(screen.getByRole('button', { name: 'TO ENTER (1)' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'ENTERED OLD1' }))

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            String(url).includes('/staff-plates/p1') &&
            (init as RequestInit)?.method === 'PATCH',
        ),
      ).toBe(true),
    )
    const call = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url).includes('/staff-plates/p1') && (init as RequestInit)?.method === 'PATCH',
    )
    expect(JSON.parse(String((call?.[1] as RequestInit).body))).toEqual({
      enteredInSystem: true,
    })
  })

  it('moves a plate to another area', async () => {
    render(<StaffPlatesPanel venueId="v1" />)
    await screen.findByText(/ALEX SMITH · NEW99/)

    fireEvent.click(screen.getByRole('button', { name: 'TO ENTER (1)' }))
    fireEvent.click(screen.getByRole('button', { name: 'MOVE' }))
    fireEvent.click(screen.getByRole('button', { name: 'SAVE MOVE' }))

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            String(url).includes('/staff-plates/p1') &&
            (init as RequestInit)?.method === 'PATCH',
        ),
      ).toBe(true),
    )
    const call = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url).includes('/staff-plates/p1') && (init as RequestInit)?.method === 'PATCH',
    )
    expect(JSON.parse(String((call?.[1] as RequestInit).body))).toEqual({
      staffParkingAreaId: 'a2',
    })
  })

  it('adds an area', async () => {
    render(<StaffPlatesPanel venueId="v1" />)
    await screen.findAllByText('BASEMENT')

    fireEvent.click(screen.getByRole('button', { name: '+ ADD AREA' }))
    fireEvent.change(screen.getByPlaceholderText('BACK LOT'), {
      target: { value: 'side yard' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE AREA' }))

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            String(url).endsWith('/staff-areas') && (init as RequestInit)?.method === 'POST',
        ),
      ).toBe(true),
    )
    const call = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url).endsWith('/staff-areas') && (init as RequestInit)?.method === 'POST',
    )
    expect(JSON.parse(String((call?.[1] as RequestInit).body))).toMatchObject({
      venueId: 'v1',
      name: 'side yard',
      isActive: true,
    })
  })

  it('edits an area', async () => {
    render(<StaffPlatesPanel venueId="v1" />)
    await screen.findAllByText('BASEMENT')

    fireEvent.click(screen.getAllByRole('button', { name: 'EDIT' })[0])
    fireEvent.change(screen.getByDisplayValue('BACK LOT'), {
      target: { value: 'back lot 2' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE AREA' }))

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            String(url).includes('/staff-areas/a1') &&
            (init as RequestInit)?.method === 'PUT',
        ),
      ).toBe(true),
    )
    const call = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url).includes('/staff-areas/a1') && (init as RequestInit)?.method === 'PUT',
    )
    expect(JSON.parse(String((call?.[1] as RequestInit).body))).toMatchObject({
      venueId: 'v1',
      name: 'back lot 2',
      isActive: true,
    })
  })

  it('hides MOVE on retired plates', async () => {
    render(<StaffPlatesPanel venueId="v1" />)
    await screen.findAllByText('BASEMENT')

    fireEvent.click(screen.getByRole('button', { name: 'ALL PLATES' }))
    expect(screen.getByText(/GONE1/)).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'MOVE' })).toHaveLength(1)
  })

  it('shows the shared-from banner and disables writes for a shared receiver (#424)', async () => {
    fetchMock.mockImplementation((url: string) => {
      const u = String(url)
      if (u.includes('/staff-areas')) return jsonResponse(AREAS)
      return jsonResponse({
        ...DATA,
        shared: true,
        canEdit: false,
        sharedFrom: { venueId: 'SRC', venueName: 'SOURCE VENUE' },
      })
    })
    render(<StaffPlatesPanel venueId="v1" />)
    expect(
      await screen.findByText('SHARED FROM SOURCE VENUE - MANAGE FREE THE PARKING IN SOURCE VENUE'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '+ ADD AREA' })).toBeDisabled()
    expect(screen.getAllByRole('button', { name: 'EDIT' })[0]).toBeDisabled()
    expect(screen.getAllByRole('button', { name: 'DELETE' })[0]).toBeDisabled()
    expect(screen.getByRole('button', { name: 'APPROVE' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'REJECT' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'TO ENTER (1)' }))
    expect(screen.getByRole('checkbox', { name: 'ENTERED OLD1' })).toBeDisabled()
  })

  it('shows the delete 409 message', async () => {
    render(<StaffPlatesPanel venueId="v1" />)
    await screen.findAllByText('BASEMENT')

    fireEvent.click(screen.getAllByRole('button', { name: 'DELETE' })[0])
    fireEvent.click(screen.getByRole('button', { name: 'CONFIRM DELETE' }))

    expect(
      await screen.findByText(
        'MOVE OR DEACTIVATE THE ACTIVE PLATES AND RESOLVE THE PENDING REQUESTS FIRST',
      ),
    ).toBeInTheDocument()
  })
})
