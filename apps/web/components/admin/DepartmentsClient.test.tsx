import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { DepartmentsClient } from '@/components/admin/DepartmentsClient'

const VENUES = [
  { id: 'v1', name: 'VENUE ONE' },
  { id: 'v2', name: 'VENUE TWO' },
]

const DEPARTMENTS = [
  { id: 'd1', name: 'FOH', venueId: 'v1', colour: '#FACC15', isActive: true, venue: { id: 'v1', name: 'VENUE ONE' } },
  { id: 'd2', name: 'KITCHEN', venueId: 'v1', colour: '#4ADE80', isActive: true, venue: { id: 'v1', name: 'VENUE ONE' } },
  { id: 'd3', name: 'BAR', venueId: 'v2', colour: '#60A5FA', isActive: true, venue: { id: 'v2', name: 'VENUE TWO' } },
]

function json(data: unknown) {
  return Promise.resolve({ ok: true, json: () => Promise.resolve(data) } as Response)
}

function response(data: unknown): Response {
  return { ok: true, json: () => Promise.resolve(data) } as Response
}

function mockFetch() {
  const fn = vi.fn((url: string, init?: RequestInit) => {
    const u = String(url)
    if (u.startsWith('/api/admin/venues')) return json(VENUES)
    if (u.startsWith('/api/admin/departments')) {
      if (init?.method && init.method !== 'GET') return json({ id: 'd-new' })
      if (u === '/api/admin/departments?venueId=v1') return json(DEPARTMENTS.filter((d) => d.venueId === 'v1'))
      if (u === '/api/admin/departments?venueId=v2') return json(DEPARTMENTS.filter((d) => d.venueId === 'v2'))
      if (u === '/api/admin/departments') return json(DEPARTMENTS)
      return json([])
    }
    return json(null)
  })
  globalThis.fetch = fn as unknown as typeof fetch
  return fn
}

function calls(fn: ReturnType<typeof mockFetch>) {
  return (fn as unknown as { mock: { calls: [string, RequestInit?][] } }).mock.calls
}

describe('DepartmentsClient', () => {
  beforeEach(() => {
    vi.stubGlobal('confirm', vi.fn(() => true))
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('scopes the list to the selected venue and hides the repeated venue name', async () => {
    const fetchMock = mockFetch()
    render(<DepartmentsClient role="ADMIN" venueId="v1" />)

    await screen.findByText('FOH')
    expect(screen.getByText('KITCHEN')).toBeTruthy()
    expect(screen.queryByText('BAR')).toBeNull()
    // The venue label is only repeated when ALL VENUES is selected.
    expect(screen.queryByText('VENUE ONE')).toBeNull()

    const urls = calls(fetchMock).map(([u]) => String(u))
    expect(urls).toContain('/api/admin/departments?venueId=v1')
    expect(urls).toContain('/api/admin/venues')
  })

  it('refetches when the venueId prop changes and swaps the list', async () => {
    const fetchMock = mockFetch()
    const { rerender } = render(<DepartmentsClient role="ADMIN" venueId="v1" />)

    await screen.findByText('FOH')
    expect(screen.queryByText('BAR')).toBeNull()

    rerender(<DepartmentsClient role="ADMIN" venueId="v2" />)

    await screen.findByText('BAR')
    await waitFor(() => expect(screen.queryByText('FOH')).toBeNull())

    const urls = calls(fetchMock).map(([u]) => String(u))
    expect(urls).toContain('/api/admin/departments?venueId=v2')
  })

  it('ignores a stale response that lands after the venue changed', async () => {
    let resolveV1!: (value: Response) => void
    const v1Response = new Promise<Response>((resolve) => { resolveV1 = resolve })
    const requested: string[] = []

    globalThis.fetch = vi.fn((url: string) => {
      const u = String(url)
      if (u.startsWith('/api/admin/venues')) return json(VENUES)
      if (u === '/api/admin/departments?venueId=v1') {
        requested.push(u)
        return v1Response
      }
      if (u === '/api/admin/departments?venueId=v2') {
        requested.push(u)
        return json(DEPARTMENTS.filter((d) => d.venueId === 'v2'))
      }
      return json(null)
    }) as unknown as typeof fetch

    const { rerender } = render(<DepartmentsClient role="ADMIN" venueId="v1" />)
    await waitFor(() => expect(requested).toContain('/api/admin/departments?venueId=v1'))

    rerender(<DepartmentsClient role="ADMIN" venueId="v2" />)
    await screen.findByText('BAR')

    resolveV1(response(DEPARTMENTS.filter((d) => d.venueId === 'v1')))
    await waitFor(() => expect(screen.queryByText('FOH')).toBeNull())
    expect(screen.getByText('BAR')).toBeTruthy()
  })

  it('closes an open modal when the venue changes', async () => {
    mockFetch()
    const { rerender } = render(<DepartmentsClient role="ADMIN" venueId="v1" />)

    await screen.findByText('FOH')
    fireEvent.click(screen.getByText('+ NEW DEPARTMENT'))
    expect(screen.getByRole('heading', { name: 'NEW DEPARTMENT' })).toBeTruthy()

    rerender(<DepartmentsClient role="ADMIN" venueId="v2" />)
    await screen.findByText('BAR')
    expect(screen.queryByRole('heading', { name: 'NEW DEPARTMENT' })).toBeNull()
  })

  it('lists every venue under ALL VENUES and keeps create disabled', async () => {
    const fetchMock = mockFetch()
    render(<DepartmentsClient role="ADMIN" venueId="" />)

    await screen.findByText('FOH')
    expect(screen.getByText('BAR')).toBeTruthy()
    expect(screen.getAllByText('VENUE ONE')).toHaveLength(2)
    expect(screen.getByText('VENUE TWO')).toBeTruthy()

    const urls = calls(fetchMock).map(([u]) => String(u))
    expect(urls).toContain('/api/admin/departments')

    const button = screen.getByText('+ NEW DEPARTMENT') as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(button.title).toBe('SELECT A VENUE IN THE LEFT PANEL')
    fireEvent.click(button)
    expect(screen.queryByRole('heading', { name: 'NEW DEPARTMENT' })).toBeNull()
  })

  it('creates a department for the active venue and reloads with the scoped query', async () => {
    const fetchMock = mockFetch()
    render(<DepartmentsClient role="ADMIN" venueId="v1" />)

    await screen.findByText('FOH')
    fireEvent.click(screen.getByText('+ NEW DEPARTMENT'))
    expect(screen.getByRole('heading', { name: 'NEW DEPARTMENT' })).toBeTruthy()
    // The venue label lookup still resolves the modal's venue name.
    expect(screen.getByText('VENUE ONE')).toBeTruthy()

    fireEvent.change(screen.getByPlaceholderText('e.g. BAR'), { target: { value: 'Bar' } })
    fireEvent.click(screen.getByText('SAVE'))

    await waitFor(() => {
      const post = calls(fetchMock).find(([, init]) => init?.method === 'POST')
      expect(post).toBeTruthy()
      expect(String(post![0])).toBe('/api/admin/departments')
      expect(JSON.parse(String(post![1]!.body))).toMatchObject({ name: 'Bar', venueId: 'v1' })
    })

    await waitFor(() => {
      const reloads = calls(fetchMock).filter(
        ([u, init]) => String(u) === '/api/admin/departments?venueId=v1' && !init?.method,
      )
      expect(reloads.length).toBeGreaterThanOrEqual(2)
    })
  })

  it('PUTs edits and DELETEs, reloading with the scoped query', async () => {
    const fetchMock = mockFetch()
    render(<DepartmentsClient role="ADMIN" venueId="v1" />)

    await screen.findByText('FOH')
    fireEvent.click(screen.getAllByText('EDIT')[0])
    fireEvent.change(screen.getByDisplayValue('FOH'), { target: { value: 'FRONT OF HOUSE' } })
    fireEvent.click(screen.getByText('SAVE'))

    await waitFor(() => {
      const put = calls(fetchMock).find(
        ([u, init]) => init?.method === 'PUT' && String(u) === '/api/admin/departments/d1',
      )
      expect(put).toBeTruthy()
      expect(JSON.parse(String(put![1]!.body))).toMatchObject({ name: 'FRONT OF HOUSE' })
    })

    fireEvent.click(screen.getAllByText('DELETE')[0])

    await waitFor(() => {
      const del = calls(fetchMock).find(
        ([u, init]) => init?.method === 'DELETE' && String(u) === '/api/admin/departments/d1',
      )
      expect(del).toBeTruthy()
    })

    const reloads = calls(fetchMock).filter(
      ([u, init]) => String(u) === '/api/admin/departments?venueId=v1' && !init?.method,
    )
    expect(reloads.length).toBeGreaterThanOrEqual(3)
  })
})
