import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { PositionsPanel } from '@/components/admin/PositionsPanel'

const POSITIONS = [
  { id: 'p1', name: 'BARTENDER', colour: null, departmentId: 'd1', department: { id: 'd1', name: 'FOH' }, _count: { staff: 3 } },
  { id: 'p2', name: 'DUTY MANAGER', colour: null, departmentId: null, department: null, _count: { staff: 1 } },
]
const DEPARTMENTS = [{ id: 'd1', name: 'FOH', venueId: 'v1' }]

function mockFetch(positions = POSITIONS) {
  return vi.fn((url: string) => {
    if (url.startsWith('/api/admin/positions/readiness')) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) })
    }
    if (url.startsWith('/api/admin/positions')) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve(positions) })
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve(DEPARTMENTS) })
  }) as unknown as typeof fetch
}

describe('PositionsPanel', () => {
  beforeEach(() => { globalThis.fetch = mockFetch() })
  afterEach(() => { vi.restoreAllMocks() })

  it('lists positions with their department and staff count', async () => {
    render(<PositionsPanel venueId="v1" />)
    await waitFor(() => expect(screen.getByText('BARTENDER')).toBeTruthy())
    expect(screen.getByText(/FOH · 3 STAFF/)).toBeTruthy()
  })

  // A role like DUTY MANAGER deliberately has no department — it spans all of
  // them — and must not render as though it were unassigned by mistake.
  it('shows ALL DEPARTMENTS for a position with no department', async () => {
    render(<PositionsPanel venueId="v1" />)
    await waitFor(() => expect(screen.getByText('DUTY MANAGER')).toBeTruthy())
    expect(screen.getByText(/ALL DEPARTMENTS · 1 STAFF/)).toBeTruthy()
  })

  it('shows an empty state when there are no positions', async () => {
    globalThis.fetch = mockFetch([])
    render(<PositionsPanel venueId="v1" />)
    await waitFor(() => expect(screen.getByText('NO POSITIONS YET.')).toBeTruthy())
  })

  it('does not POST when the name is blank', async () => {
    render(<PositionsPanel venueId="v1" />)
    await waitFor(() => expect(screen.getByText('BARTENDER')).toBeTruthy())
    fireEvent.click(screen.getByText('+ ADD'))
    const calls = (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls
    expect(calls.some((c) => (c[1] as { method?: string } | undefined)?.method === 'POST')).toBe(false)
  })

  it('POSTs the new position with the active venue', async () => {
    render(<PositionsPanel venueId="v1" />)
    await waitFor(() => expect(screen.getByText('BARTENDER')).toBeTruthy())

    fireEvent.change(screen.getByPlaceholderText('BARTENDER'), { target: { value: 'BARISTA' } })
    fireEvent.click(screen.getByText('+ ADD'))

    await waitFor(() => {
      const calls = (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls
      const post = calls.find((c) => (c[1] as { method?: string } | undefined)?.method === 'POST')
      expect(post).toBeTruthy()
      expect(JSON.parse((post![1] as { body: string }).body)).toMatchObject({
        name: 'BARISTA',
        venueId: 'v1',
      })
    })
  })

  it('scopes the departments, positions and readiness lookups to the active venue', async () => {
    globalThis.fetch = mockFetch()
    render(<PositionsPanel venueId="v1" />)
    await waitFor(() => expect(screen.getByText('BARTENDER')).toBeTruthy())

    const calls = (globalThis.fetch as unknown as { mock: { calls: [string][] } }).mock.calls
    const urls = calls.map(([u]) => String(u))
    expect(urls).toContain('/api/admin/positions?venueId=v1')
    expect(urls).toContain('/api/admin/departments?venueId=v1')
    expect(urls).toContain('/api/admin/positions/readiness?venueId=v1')
  })

  it('disables adding a position until a venue is selected', async () => {
    globalThis.fetch = mockFetch([])
    render(<PositionsPanel venueId="" />)
    await waitFor(() => expect(screen.getByText('NO POSITIONS YET.')).toBeTruthy())

    const addButton = screen.getByText('+ ADD') as HTMLButtonElement
    expect(addButton.disabled).toBe(true)
    expect(addButton.title).toBe('SELECT A VENUE IN THE LEFT PANEL')
    expect(screen.getByText('SELECT A VENUE IN THE LEFT PANEL')).toBeTruthy()

    fireEvent.change(screen.getByPlaceholderText('BARTENDER'), { target: { value: 'BARISTA' } })
    fireEvent.click(addButton)

    const calls = (globalThis.fetch as unknown as { mock: { calls: [string, RequestInit?][] } }).mock.calls
    expect(calls.some(([, init]) => init?.method === 'POST')).toBe(false)
    const urls = calls.map(([u]) => String(u))
    expect(urls).toContain('/api/admin/positions')
    expect(urls).toContain('/api/admin/departments')
    expect(urls.some((u) => u.startsWith('/api/admin/positions/readiness'))).toBe(false)
  })

  it('edits a position to remove a department', async () => {
    const position = {
      id: 'p1', name: 'BARTENDER', colour: null, departmentId: 'd1', departmentIds: ['d1'],
      hourlyRate: 25, department: { id: 'd1', name: 'FOH' }, _count: { staff: 0 },
    }
    const depts = [
      { id: 'd1', name: 'FOH', venueId: 'v1' },
      { id: 'd2', name: 'MANAGERS', venueId: 'v1' },
    ]
    globalThis.fetch = vi.fn((url: string, init?: RequestInit) => {
      const json = (data: unknown) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) } as Response)
      const u = String(url)
      if (u.startsWith('/api/admin/positions/readiness')) return json({})
      if (u.startsWith('/api/admin/positions') && (init?.method === 'PUT')) return json({})
      if (u.startsWith('/api/admin/positions')) return json([position])
      if (u.startsWith('/api/admin/departments')) return json(depts)
      return json(null)
    }) as unknown as typeof fetch

    render(<PositionsPanel venueId="v1" />)
    await waitFor(() => expect(screen.getByText('BARTENDER')).toBeTruthy())

    fireEvent.click(screen.getByText('EDIT'))
    // FOH is currently attached — the edit modal's chip is the last FOH button in
    // the DOM (the create form also shows one); click it to remove the department.
    fireEvent.click(screen.getAllByRole('button', { name: 'FOH' }).at(-1)!)
    fireEvent.click(screen.getByText('SAVE'))

    await waitFor(() => {
      const calls = (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls
      const put = calls.find(
        (c) => (c[1] as { method?: string } | undefined)?.method === 'PUT' && String(c[0]).includes('/api/admin/positions/p1'),
      )
      expect(put).toBeTruthy()
      expect(JSON.parse((put![1] as { body: string }).body).departmentIds).toEqual([])
    })
  })
})
