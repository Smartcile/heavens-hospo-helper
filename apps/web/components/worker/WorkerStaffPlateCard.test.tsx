import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { WorkerStaffPlateCard } from './WorkerStaffPlateCard'

const fetchMock = vi.fn()

function jsonResponse(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response)
}

const PLATE = {
  id: 'p1',
  plate: 'OLD1',
  status: 'ACTIVE',
  enteredInSystem: false,
  createdAt: '2026-11-01T09:00:00.000Z',
}

const REQUEST = {
  id: 'r1',
  plate: 'NEW99',
  previousPlate: 'OLD1',
  reason: 'new car',
  status: 'PENDING',
  reviewNote: null,
  createdAt: '2026-11-12T09:00:00.000Z',
}

const TWO_AREAS = {
  enabled: true,
  areas: [
    {
      id: 'a1',
      name: 'BACK LOT',
      notes: 'REAR GATE',
      isActive: true,
      sortOrder: 0,
      plates: [PLATE],
      requests: [REQUEST],
    },
    {
      id: 'a2',
      name: 'BASEMENT',
      notes: null,
      isActive: true,
      sortOrder: 1,
      plates: [],
      requests: [],
    },
  ],
  plates: [PLATE],
  requests: [REQUEST],
  settings: { name: 'STAFF CARPARK', notes: 'OLD NOTE' },
}

const ONE_AREA = {
  enabled: true,
  areas: [TWO_AREAS.areas[0]],
  plates: [PLATE],
  requests: [REQUEST],
  settings: { name: 'BACK LOT', notes: 'REAR GATE' },
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('WorkerStaffPlateCard', () => {
  it('renders nothing when staff plates are off', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ enabled: false }))
    const { container } = render(<WorkerStaffPlateCard />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(container.innerHTML).toBe('')
  })

  it('shows the current plate, system state and pending request inside its area', async () => {
    fetchMock.mockImplementation((_url: string, init?: RequestInit) =>
      init?.method === 'POST' ? jsonResponse({ request: { id: 'r2' } }) : jsonResponse(TWO_AREAS),
    )
    render(<WorkerStaffPlateCard />)

    expect(await screen.findByText('OLD1')).toBeInTheDocument()
    expect(screen.getByText('BACK LOT')).toBeInTheDocument()
    expect(screen.getByText('BASEMENT')).toBeInTheDocument()
    expect(screen.getByText(/NOT IN THE SYSTEM YET/)).toBeInTheDocument()
    expect(screen.getByText(/WAITING FOR APPROVAL/)).toBeInTheDocument()
    expect(screen.getByText('REAR GATE')).toBeInTheDocument()
  })

  it('shows a small shared-from note when the venue shares FTP (#424)', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        ...TWO_AREAS,
        sharedFrom: { venueId: 'SRC', venueName: 'SOURCE VENUE' },
      }),
    )
    render(<WorkerStaffPlateCard />)
    expect(await screen.findByText('SHARED FROM SOURCE VENUE')).toBeInTheDocument()
  })

  it('keeps the one-screen flow with a single area', async () => {
    fetchMock.mockResolvedValue(jsonResponse(ONE_AREA))
    render(<WorkerStaffPlateCard />)

    expect(await screen.findByText('OLD1')).toBeInTheDocument()
    expect(screen.getAllByText('BACK LOT')).toHaveLength(1)
    expect(
      screen.getByRole('button', { name: '+ ADD ANOTHER PLATE' }),
    ).toBeInTheDocument()
  })

  it('asks a manager to set up an area when there are none', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ enabled: true, areas: [], plates: [], requests: [] }),
    )
    render(<WorkerStaffPlateCard />)
    expect(
      await screen.findByText('ASK A MANAGER TO SET UP A PARKING AREA.'),
    ).toBeInTheDocument()
  })

  it('falls back to the legacy flat payload when areas is missing', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        enabled: true,
        plates: [PLATE],
        requests: [REQUEST],
        settings: { name: 'STAFF CARPARK', notes: null },
      }),
    )
    render(<WorkerStaffPlateCard />)

    expect(await screen.findByText('OLD1')).toBeInTheDocument()
    expect(screen.getByText('STAFF CARPARK')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: '+ ADD ANOTHER PLATE' }),
    ).toBeInTheDocument()
  })

  it('sends an add/change request with the area and a required note', async () => {
    fetchMock.mockImplementation((_url: string, init?: RequestInit) =>
      init?.method === 'POST' ? jsonResponse({ request: { id: 'r2' } }) : jsonResponse(TWO_AREAS),
    )
    render(<WorkerStaffPlateCard />)
    await screen.findByText('OLD1')

    fireEvent.click(screen.getByRole('button', { name: '+ ADD ANOTHER PLATE' }))
    fireEvent.change(screen.getByPlaceholderText('ABC123'), {
      target: { value: 'new 99' },
    })
    fireEvent.change(screen.getByPlaceholderText(/WHY IS THIS CHANGING/i), {
      target: { value: 'second car' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'SEND FOR APPROVAL' }))

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([, init]) => (init as RequestInit)?.method === 'POST'),
      ).toBe(true),
    )
    const call = fetchMock.mock.calls.find(([, init]) => (init as RequestInit)?.method === 'POST')
    expect(JSON.parse(String((call?.[1] as RequestInit).body))).toMatchObject({
      licensePlate: 'NEW99',
      reason: 'second car',
      replacePlateId: null,
      staffParkingAreaId: 'a1',
    })
  })

  it('sends the area whose add button was used in a multi-area list', async () => {
    fetchMock.mockImplementation((_url: string, init?: RequestInit) =>
      init?.method === 'POST' ? jsonResponse({ request: { id: 'r3' } }) : jsonResponse(TWO_AREAS),
    )
    render(<WorkerStaffPlateCard />)
    await screen.findByText('OLD1')

    // BACK LOT already has a plate (ADD ANOTHER), BASEMENT has none (ADD MY).
    const addButtons = screen.getAllByRole('button', { name: '+ ADD MY NUMBER PLATE' })
    fireEvent.click(addButtons[0])
    fireEvent.change(screen.getByPlaceholderText('ABC123'), {
      target: { value: 'BASE1' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'SEND FOR APPROVAL' }))

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([, init]) => (init as RequestInit)?.method === 'POST'),
      ).toBe(true),
    )
    const call = fetchMock.mock.calls.find(([, init]) => (init as RequestInit)?.method === 'POST')
    expect(JSON.parse(String((call?.[1] as RequestInit).body))).toMatchObject({
      licensePlate: 'BASE1',
      staffParkingAreaId: 'a2',
    })
  })
})
