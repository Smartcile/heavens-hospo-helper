import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

const push = vi.fn()
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }))

import { WorkerBreachesClient } from './WorkerBreachesClient'

const fetchMock = vi.fn()

function json(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response
}

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'b1',
    staffId: 's1',
    staffName: 'JANE DOE',
    staffActive: true,
    kind: 'SAFETY',
    severity: 'SERIOUS',
    occurredOn: '2026-11-20',
    summary: 'NO GLOVES ON THE FRYER',
    detail: 'Told twice.',
    status: 'OPEN',
    source: 'WORKER',
    reportedByName: 'MAX MANAGER',
    linkedGuideId: null,
    linkedGuideTitle: null,
    acknowledgedAt: null,
    acknowledgedByName: null,
    resolvedByName: null,
    resolvedAt: null,
    resolutionNote: null,
    createdAt: '2026-11-20T08:00:00.000Z',
    ...overrides,
  }
}

const floorAccess = {
  allowed: true,
  canViewAll: false,
  canCreate: false,
  canResolve: false,
  hasOwnRecord: true,
}
const managerAccess = {
  allowed: true,
  canViewAll: true,
  canCreate: true,
  canResolve: true,
  hasOwnRecord: false,
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  push.mockReset()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('WorkerBreachesClient', () => {
  it('shows the person their own record and acknowledges it', async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (String(url) === '/api/worker/breaches' && (init?.method ?? 'GET') === 'GET') {
        return json({
          access: floorAccess,
          items: [row()],
          staffOptions: [],
          guideOptions: [],
          ownStaffId: 's1',
          timezone: 'Pacific/Auckland',
        })
      }
      if (String(url) === '/api/worker/breaches/b1' && init?.method === 'PATCH') {
        return json({ breach: row({ acknowledgedAt: '2026-11-21T01:00:00.000Z' }) })
      }
      return json({})
    })
    render(<WorkerBreachesClient />)

    expect(await screen.findByText('MY RECORD')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '+ NEW' })).toBeNull()
    fireEvent.click(screen.getByText('NO GLOVES ON THE FRYER'))
    fireEvent.click(screen.getByRole('button', { name: 'I HAVE READ THIS' }))

    await waitFor(() => {
      const patch = fetchMock.mock.calls.find(([, init]) => (init as RequestInit)?.method === 'PATCH')
      expect(patch).toBeTruthy()
      expect(JSON.parse(String((patch?.[1] as RequestInit).body))).toMatchObject({ action: 'ACK' })
    })
  })

  it('does not offer ACK on another person\'s row, even for a manager', async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (String(url) === '/api/worker/breaches' && (init?.method ?? 'GET') === 'GET') {
        return json({
          access: managerAccess,
          items: [row({ staffId: 's2', staffName: 'JO BLOGGS' })],
          staffOptions: [],
          guideOptions: [],
          ownStaffId: 's1',
          timezone: 'Pacific/Auckland',
        })
      }
      return json({})
    })
    render(<WorkerBreachesClient />)
    await screen.findByText('STAFF BREACHES')
    fireEvent.click(screen.getByText('NO GLOVES ON THE FRYER'))

    // The server only accepts an ACK from the subject.
    expect(screen.queryByRole('button', { name: 'I HAVE READ THIS' })).toBeNull()
    // A manager still gets the lifecycle action on that row.
    expect(screen.getByRole('button', { name: 'RESOLVE' })).toBeInTheDocument()
  })

  it('lets a manager acknowledge their OWN record', async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (String(url) === '/api/worker/breaches' && (init?.method ?? 'GET') === 'GET') {
        return json({
          access: managerAccess,
          items: [row()],
          staffOptions: [],
          guideOptions: [],
          ownStaffId: 's1',
          timezone: 'Pacific/Auckland',
        })
      }
      if (String(url) === '/api/worker/breaches/b1' && init?.method === 'PATCH') {
        return json({ breach: row({ acknowledgedAt: '2026-11-20T20:30:00.000Z' }) })
      }
      return json({})
    })
    render(<WorkerBreachesClient />)
    await screen.findByText('STAFF BREACHES')
    fireEvent.click(screen.getByText('NO GLOVES ON THE FRYER'))
    fireEvent.click(screen.getByRole('button', { name: 'I HAVE READ THIS' }))

    await waitFor(() => {
      const patch = fetchMock.mock.calls.find(([, init]) => (init as RequestInit)?.method === 'PATCH')
      expect(patch).toBeTruthy()
      expect(JSON.parse(String((patch?.[1] as RequestInit).body))).toMatchObject({ action: 'ACK' })
    })
  })

  it('shows ACKNOWLEDGED in the venue day, with no button, once acked', async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (String(url) === '/api/worker/breaches' && (init?.method ?? 'GET') === 'GET') {
        return json({
          access: floorAccess,
          items: [row({ acknowledgedAt: '2026-11-20T20:30:00.000Z', acknowledgedByName: 'JANE DOE' })],
          staffOptions: [],
          guideOptions: [],
          ownStaffId: 's1',
          timezone: 'Pacific/Auckland',
        })
      }
      return json({})
    })
    render(<WorkerBreachesClient />)
    await screen.findByText('MY RECORD')
    fireEvent.click(screen.getByText('NO GLOVES ON THE FRYER'))

    expect(screen.queryByRole('button', { name: 'I HAVE READ THIS' })).toBeNull()
    // 20:30 UTC is 09:30 the NEXT day in Pacific/Auckland.
    expect(await screen.findByText(/ACKNOWLEDGED · 21-11-2026/)).toBeInTheDocument()
  })

  it('lets a manager record a breach against another person', async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (String(url) === '/api/worker/breaches' && (init?.method ?? 'GET') === 'GET') {
        return json({
          access: managerAccess,
          items: [],
          staffOptions: [{ id: 's2', name: 'JO BLOGGS' }],
          guideOptions: [{ id: 'g1', title: 'SAFE FRYER USE' }],
          ownStaffId: 's1',
          timezone: 'Pacific/Auckland',
        })
      }
      if (String(url) === '/api/worker/breaches' && init?.method === 'POST') {
        return json({ breach: { id: 'b9' }, duplicate: false }, 201)
      }
      return json({})
    })
    render(<WorkerBreachesClient />)

    expect(await screen.findByText('STAFF BREACHES')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '+ NEW' }))
    expect(screen.getByText('NEW BREACH')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Staff member'), { target: { value: 's2' } })
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'SAFETY' } })
    fireEvent.change(screen.getByLabelText('Summary'), { target: { value: 'no gloves' } })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE BREACH' }))

    await waitFor(() => {
      const post = fetchMock.mock.calls.find(([, init]) => (init as RequestInit)?.method === 'POST')
      expect(post).toBeTruthy()
      expect(JSON.parse(String((post?.[1] as RequestInit).body))).toMatchObject({
        staffId: 's2',
        kind: 'SAFETY',
        summary: 'no gloves',
      })
    })
    expect(await screen.findByText('BREACH RECORDED')).toBeInTheDocument()
  })

  it('requires a note before a manager resolves from the phone', async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (String(url) === '/api/worker/breaches' && (init?.method ?? 'GET') === 'GET') {
        return json({
          access: managerAccess,
          items: [row()],
          staffOptions: [],
          guideOptions: [],
          ownStaffId: 's1',
          timezone: 'Pacific/Auckland',
        })
      }
      return json({})
    })
    render(<WorkerBreachesClient />)
    await screen.findByText('STAFF BREACHES')
    fireEvent.click(screen.getByText('NO GLOVES ON THE FRYER'))
    fireEvent.click(screen.getByRole('button', { name: 'RESOLVE' }))

    expect(await screen.findByText('ADD A NOTE EXPLAINING THE RESOLUTION')).toBeInTheDocument()
    expect(
      fetchMock.mock.calls.some(([, init]) => (init as RequestInit)?.method === 'PATCH'),
    ).toBe(false)
  })

  it('resolves with a note', async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (String(url) === '/api/worker/breaches' && (init?.method ?? 'GET') === 'GET') {
        return json({
          access: managerAccess,
          items: [row()],
          staffOptions: [],
          guideOptions: [],
          ownStaffId: 's1',
          timezone: 'Pacific/Auckland',
        })
      }
      if (String(url) === '/api/worker/breaches/b1' && init?.method === 'PATCH') {
        return json({ breach: row({ status: 'RESOLVED', resolutionNote: 'TRAINED' }) })
      }
      return json({})
    })
    render(<WorkerBreachesClient />)
    await screen.findByText('STAFF BREACHES')
    fireEvent.click(screen.getByText('NO GLOVES ON THE FRYER'))
    fireEvent.change(screen.getByPlaceholderText(/What was discussed/), {
      target: { value: 'TRAINED' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'RESOLVE' }))

    await waitFor(() => {
      const patch = fetchMock.mock.calls.find(([, init]) => (init as RequestInit)?.method === 'PATCH')
      expect(patch).toBeTruthy()
      expect(JSON.parse(String((patch?.[1] as RequestInit).body))).toMatchObject({
        action: 'RESOLVE',
        note: 'TRAINED',
      })
    })
  })

  it('shows a plain no-record state when the person has nothing', async () => {
    fetchMock.mockImplementation(() =>
      json({ error: 'Forbidden' }, 403),
    )
    render(<WorkerBreachesClient />)
    expect(await screen.findByText('NOTHING HAS BEEN RECORDED AGAINST YOU.')).toBeInTheDocument()
  })

  it('passes an initial ?staffId= filter to the breaches API for managers and can clear it', async () => {
    fetchMock.mockImplementation((url: string) => {
      if (String(url).startsWith('/api/worker/breaches')) {
        return json({
          access: managerAccess,
          items: [row({ staffId: 's2', staffName: 'ANN ROB' })],
          staffOptions: [],
          guideOptions: [],
          ownStaffId: 'm1',
          timezone: 'Pacific/Auckland',
        })
      }
      return json({})
    })
    render(<WorkerBreachesClient initialStaffId="s2" />)
    expect(await screen.findByText('STAFF BREACHES')).toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/worker/breaches?staffId=s2')).toBe(true)
    expect(await screen.findByText('FILTERED TO ANN ROB')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'SHOW ALL' }))
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => url === '/api/worker/breaches')).toBe(true),
    )
  })
})
