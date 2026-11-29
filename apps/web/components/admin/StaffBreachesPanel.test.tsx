import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import { StaffBreachesPanel } from './StaffBreachesPanel'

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
    source: 'ADMIN',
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

const OPEN = row()
const RESOLVED = row({
  id: 'b2',
  staffName: 'JO BLOGGS',
  kind: 'ATTENDANCE',
  severity: 'MINOR',
  summary: 'LATE THREE SHIFTS',
  status: 'RESOLVED',
  // 09:30 / 09:45 on 21-11-2026 in Pacific/Auckland — the previous UTC day.
  acknowledgedAt: '2026-11-20T20:30:00.000Z',
  acknowledgedByName: 'JO BLOGGS',
  resolvedByName: 'MAX MANAGER',
  resolvedAt: '2026-11-20T20:45:00.000Z',
  resolutionNote: 'TRAINED',
})

const payload = {
  items: [OPEN, RESOLVED],
  staffOptions: [
    { id: 's1', name: 'JANE DOE' },
    { id: 's2', name: 'JO BLOGGS' },
  ],
  guideOptions: [{ id: 'g1', title: 'SAFE FRYER USE' }],
  canCreate: true,
  canResolve: true,
  timezone: 'Pacific/Auckland',
}

const props = {
  role: 'MANAGER',
  sessionVenueId: 'v1',
  canView: true,
  canCreate: true,
  canResolve: true,
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('StaffBreachesPanel', () => {
  it('lists the register with staff, severity and the acknowledgement state', async () => {
    fetchMock.mockImplementation((url: string) => {
      if (String(url).startsWith('/api/admin/staff-breaches?')) return json(payload)
      return json({})
    })
    render(<StaffBreachesPanel {...props} />)

    expect(await screen.findByText('JANE DOE', { selector: 'span' })).toBeInTheDocument()
    expect(screen.getByText('NO GLOVES ON THE FRYER')).toBeInTheDocument()
    expect(screen.getByText('JO BLOGGS', { selector: 'span' })).toBeInTheDocument()
    expect(screen.getByText('2 RECORDS')).toBeInTheDocument()
    expect(screen.getAllByText('NOT ACKED').length).toBeGreaterThan(0)
    expect(screen.getAllByText('ACKED').length).toBeGreaterThan(0)
    expect(screen.getAllByText(/BY MAX MANAGER/).length).toBeGreaterThan(0)
  })

  it('shows the NO ACCESS state and never calls the API', () => {
    render(<StaffBreachesPanel {...props} canView={false} />)
    expect(screen.getByText(/YOU DO NOT HAVE ACCESS TO THE STAFF BREACH REGISTER/)).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('renders ACK and RESOLVE instants in the venue timezone, not the UTC day', async () => {
    fetchMock.mockImplementation((url: string) => {
      if (String(url).startsWith('/api/admin/staff-breaches?')) return json(payload)
      return json({})
    })
    render(<StaffBreachesPanel {...props} />)
    await screen.findByText('JO BLOGGS', { selector: 'span' })
    fireEvent.click(screen.getByText('JO BLOGGS', { selector: 'span' }))

    // Both instants are 20-11-2026 in UTC and 21-11-2026 in Pacific/Auckland.
    expect(await screen.findByText('21-11-2026 · JO BLOGGS')).toBeInTheDocument()
    expect(screen.getByText('MAX MANAGER · 21-11-2026')).toBeInTheDocument()
  })

  it('reloads with the status filter in the query string', async () => {
    fetchMock.mockImplementation((url: string) => {
      if (String(url).startsWith('/api/admin/staff-breaches?')) return json(payload)
      return json({})
    })
    render(<StaffBreachesPanel {...props} />)
    await screen.findByText('JANE DOE', { selector: 'span' })

    fireEvent.change(screen.getByLabelText('Status filter'), { target: { value: 'OPEN' } })
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes('status=OPEN'))).toBe(true),
    )
  })

  it('records a breach against another person with the form values', async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (String(url).startsWith('/api/admin/staff-breaches') && (init?.method ?? 'GET') === 'POST') {
        return json({ breach: { id: 'b9' }, duplicate: true }, 201)
      }
      if (String(url).startsWith('/api/admin/staff-breaches?')) return json(payload)
      return json({})
    })
    render(<StaffBreachesPanel {...props} />)
    await screen.findByText('JANE DOE', { selector: 'span' })

    fireEvent.click(screen.getByRole('button', { name: '+ NEW BREACH' }))
    fireEvent.change(screen.getByLabelText('Staff member'), { target: { value: 's2' } })
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'POLICY' } })
    fireEvent.change(screen.getByLabelText('Severity'), { target: { value: 'CRITICAL' } })
    fireEvent.change(screen.getByLabelText('Summary'), { target: { value: 'left the safe open' } })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE BREACH' }))

    await waitFor(() => {
      const post = fetchMock.mock.calls.find(([url, init]) =>
        String(url) === '/api/admin/staff-breaches' && (init as RequestInit)?.method === 'POST',
      )
      expect(post).toBeTruthy()
      expect(JSON.parse(String((post?.[1] as RequestInit).body))).toMatchObject({
        staffId: 's2',
        kind: 'POLICY',
        severity: 'CRITICAL',
        summary: 'left the safe open',
        venueId: 'v1',
      })
    })
    expect(await screen.findByText(/AN OPEN BREACH OF THIS TYPE ALREADY EXISTS/)).toBeInTheDocument()
  })

  it('requires a note before resolving', async () => {
    fetchMock.mockImplementation((url: string) => {
      if (String(url).startsWith('/api/admin/staff-breaches?')) return json(payload)
      return json({})
    })
    render(<StaffBreachesPanel {...props} />)
    await screen.findByText('JANE DOE', { selector: 'span' })
    fireEvent.click(screen.getByText('JANE DOE', { selector: 'span' }))
    fireEvent.click(screen.getByRole('button', { name: 'RESOLVE' }))

    expect(await screen.findByText('ADD A NOTE EXPLAINING THE RESOLUTION')).toBeInTheDocument()
    expect(
      fetchMock.mock.calls.some(([, init]) => (init as RequestInit)?.method === 'PATCH'),
    ).toBe(false)
  })

  it('resolves with a note and reopens a resolved record', async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (String(url).startsWith('/api/admin/staff-breaches?') && (init?.method ?? 'GET') === 'GET') {
        return json(payload)
      }
      if (String(url).startsWith('/api/admin/staff-breaches/') && init?.method === 'PATCH') {
        return json({ breach: row({ status: 'RESOLVED' }) })
      }
      return json({})
    })
    render(<StaffBreachesPanel {...props} />)
    await screen.findByText('JANE DOE', { selector: 'span' })
    fireEvent.click(screen.getByText('JANE DOE', { selector: 'span' }))
    fireEvent.change(screen.getByPlaceholderText(/What was discussed/), {
      target: { value: 'TRAINED AND SIGNED OFF' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'RESOLVE' }))

    await waitFor(() => {
      const patch = fetchMock.mock.calls.find(([, init]) => (init as RequestInit)?.method === 'PATCH')
      expect(patch).toBeTruthy()
      expect(JSON.parse(String((patch?.[1] as RequestInit).body))).toMatchObject({
        action: 'RESOLVE',
        note: 'TRAINED AND SIGNED OFF',
      })
    })

    fireEvent.click(screen.getByText('JO BLOGGS', { selector: 'span' }))
    fireEvent.click(screen.getByRole('button', { name: 'REOPEN' }))
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url, init]) =>
          String(url).includes('/staff-breaches/b2') && (init as RequestInit)?.method === 'PATCH',
        ),
      ).toBe(true),
    )
  })

  it('deletes only after the confirmation', async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (String(url).startsWith('/api/admin/staff-breaches?') && (init?.method ?? 'GET') === 'GET') {
        return json(payload)
      }
      if (String(url).includes('/staff-breaches/b1') && init?.method === 'DELETE') return json({ ok: true })
      return json({})
    })
    render(<StaffBreachesPanel {...props} />)
    await screen.findByText('JANE DOE', { selector: 'span' })
    fireEvent.click(screen.getByText('JANE DOE', { selector: 'span' }))
    fireEvent.click(screen.getByRole('button', { name: 'DELETE' }))
    expect(
      fetchMock.mock.calls.some(([, init]) => (init as RequestInit)?.method === 'DELETE'),
    ).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'YES, DELETE' }))
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            String(url).includes('/staff-breaches/b1') && (init as RequestInit)?.method === 'DELETE',
        ),
      ).toBe(true),
    )
  })
})
