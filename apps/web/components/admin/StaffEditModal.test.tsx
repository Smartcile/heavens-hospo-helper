import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, waitFor, fireEvent } from '@testing-library/react'
import { StaffEditModal } from '@/components/admin/StaffEditModal'

function mockFetch(overrides: { sectionWorkReviews?: { sectionId: string }[]; outcomeReasonPolicy?: string } = {}) {
  return vi.spyOn(global, 'fetch').mockImplementation((url: string | URL | Request, init?: RequestInit) => {
    const u = String(url)
    let body: unknown = []
    if (/\/api\/admin\/staff\/[^/]+\/pin$/.test(u)) {
      body = { pin: '4321' }
    } else if (/\/api\/admin\/staff\/[^/]+$/.test(u) && (init?.method ?? 'GET') === 'GET') {
      body = {
        id: 's1', firstName: 'JANE', lastName: 'SMITH', email: null, role: 'STAFF', venueId: 'v1',
        departmentId: null, isActive: true, hourlyRate: null, employmentType: null,
        outcomeReasonPolicy: overrides.outcomeReasonPolicy ?? 'INHERIT',
        swiftPosId: null, employeeNumber: 'E4102', myHrId: null, loadedReportsId: null, sections: [],
        sectionWorkReviews: overrides.sectionWorkReviews ?? [],
        positions: [{ positionId: 'p1', hourlyRate: 30 }],
        pinSet: true,
      }
    } else if (u.includes('/api/admin/venues')) {
      body = [{ id: 'v1', name: 'MAIN' }]
    } else if (u.includes('/api/admin/sections')) {
      body = [{ id: 'sec1', name: 'BAR', venueId: 'v1', departmentId: 'd1' }]
    } else if (u.includes('/api/admin/positions')) {
      body = [{ id: 'p1', name: 'BARISTA', venueId: 'v1', hourlyRate: 25 }]
    }
    return Promise.resolve({ ok: true, json: async () => body } as Response)
  })
}

describe('StaffEditModal', () => {
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); mockFetch() })
  afterEach(() => { vi.restoreAllMocks() })

  it('renders loading then the loaded staff member (no hook-order crash)', async () => {
    const { getByText, getByDisplayValue } = render(
      <StaffEditModal staffId="s1" role="ADMIN" onClose={() => {}} onSaved={() => {}} />
    )
    expect(getByText('LOADING')).toBeTruthy()
    await waitFor(() => expect(getByDisplayValue('JANE')).toBeTruthy())
  })

  it('shows the EDIT STAFF title', () => {
    const { getByText } = render(
      <StaffEditModal staffId="s1" role="MANAGER" onClose={() => {}} onSaved={() => {}} />
    )
    expect(getByText('EDIT STAFF')).toBeTruthy()
  })

  it('shows a pending section review chip without selecting the section', async () => {
    mockFetch({ sectionWorkReviews: [{ sectionId: 'sec1' }] })
    const { getByText, queryByText } = render(
      <StaffEditModal staffId="s1" role="ADMIN" onClose={() => {}} onSaved={() => {}} />
    )
    await waitFor(() => expect(getByText('BAR')).toBeTruthy())
    expect(getByText(/BAR · PENDING REVIEW/)).toBeTruthy()
    // Pending is only a prompt — the section is not treated as granted/selected.
    expect(queryByText('Sections worked (optional)')).toBeTruthy()
  })

  it('loads held positions with their rate and saves them without wiping the role', async () => {
    const spy = mockFetch()
    const { getByText, getAllByText, getByDisplayValue } = render(
      <StaffEditModal staffId="s1" role="ADMIN" onClose={() => {}} onSaved={() => {}} />
    )

    await waitFor(() => expect(getByDisplayValue('JANE')).toBeTruthy())
    expect(getAllByText('BARISTA').length).toBeGreaterThan(0)
    // The stored per-role override is surfaced in the rate input.
    await waitFor(() => expect(getByDisplayValue('30')).toBeTruthy())

    fireEvent.click(getByText('SAVE'))
    await waitFor(() => {
      const put = spy.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'PUT')
      expect(put).toBeDefined()
      const body = JSON.parse((put![1] as RequestInit).body as string)
      expect(body.positions).toEqual([{ positionId: 'p1', hourlyRate: 30 }])
      expect(body.positionIds).toBeUndefined()
    })
  })

  it('shows and saves the employee number from the STAFF SYNC IDS block', async () => {
    const spy = mockFetch()
    const { getByText, getByDisplayValue } = render(
      <StaffEditModal staffId="s1" role="ADMIN" onClose={() => {}} onSaved={() => {}} />,
    )

    await waitFor(() => expect(getByDisplayValue('E4102')).toBeTruthy())
    fireEvent.click(getByText('SAVE'))
    await waitFor(() => {
      const put = spy.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'PUT')
      const body = JSON.parse((put![1] as RequestInit).body as string)
      expect(body.employeeNumber).toBe('E4102')
    })
  })

  it('shows the saved reason policy and sends it in the PUT body (#126)', async () => {
    const spy = mockFetch({ outcomeReasonPolicy: 'WAIVE' })
    const { getByText, getByDisplayValue } = render(
      <StaffEditModal staffId="s1" role="ADMIN" onClose={() => {}} onSaved={() => {}} />
    )

    await waitFor(() => expect(getByDisplayValue('JANE')).toBeTruthy())
    expect(getByDisplayValue("DON'T ASK")).toBeTruthy()

    fireEvent.click(getByText('SAVE'))
    await waitFor(() => {
      const put = spy.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'PUT')
      const body = JSON.parse((put![1] as RequestInit).body as string)
      expect(body.outcomeReasonPolicy).toBe('WAIVE')
    })
  })

  it('GENERATE fills the floor PIN and shows it in plain text', async () => {
    const spy = mockFetch()
    const { getByText, getByPlaceholderText, getByDisplayValue } = render(
      <StaffEditModal staffId="s1" role="ADMIN" onClose={() => {}} onSaved={() => {}} />
    )

    await waitFor(() => expect(getByDisplayValue('JANE')).toBeTruthy())
    fireEvent.click(getByText('GENERATE'))

    const input = getByPlaceholderText('••••') as HTMLInputElement
    expect(input.value).toMatch(/^\d{4}$/)
    // The input is masked, so the generated value is also shown as text.
    expect(getByText(/GENERATED PIN:/).textContent).toContain(input.value)
    expect(spy.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === 'PUT')).toBe(false)
  })

  it('REVEAL shows the stored floor PIN for an admin', async () => {
    mockFetch()
    const { getByText, findByText, getByDisplayValue } = render(
      <StaffEditModal staffId="s1" role="ADMIN" onClose={() => {}} onSaved={() => {}} />
    )

    await waitFor(() => expect(getByDisplayValue('JANE')).toBeTruthy())
    fireEvent.click(getByText('REVEAL'))

    expect(await findByText('4321')).toBeTruthy()
  })

  it('does not offer REVEAL to a manager', async () => {
    mockFetch()
    const { queryByText, getByDisplayValue } = render(
      <StaffEditModal staffId="s1" role="MANAGER" onClose={() => {}} onSaved={() => {}} />
    )

    await waitFor(() => expect(getByDisplayValue('JANE')).toBeTruthy())
    expect(queryByText('REVEAL')).toBeNull()
    // The manager still gets GENERATE and can set a new PIN.
    expect(queryByText('GENERATE')).toBeTruthy()
  })
})
