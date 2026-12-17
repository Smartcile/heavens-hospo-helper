import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, waitFor, fireEvent } from '@testing-library/react'
import { StaffEditModal } from '@/components/admin/StaffEditModal'

function mockFetch(overrides: { sectionWorkReviews?: { sectionId: string }[]; outcomeReasonPolicy?: string; workProfile?: string; role?: string; email?: string | null; venues?: { id: string; name: string }[]; sections?: { sectionId: string }[]; positions?: { positionId: string; hourlyRate: number | null }[]; hourlyRate?: number | null; payHidden?: boolean; canViewHiddenPay?: boolean } = {}) {
  return vi.spyOn(global, 'fetch').mockImplementation((url: string | URL | Request, init?: RequestInit) => {
    const u = String(url)
    let body: unknown = []
    if (/\/api\/admin\/staff\/[^/]+\/pin$/.test(u)) {
      body = { pin: '4321' }
    } else if (/\/api\/admin\/staff\/[^/]+$/.test(u) && (init?.method ?? 'GET') === 'GET') {
      body = {
        id: 's1', firstName: 'JANE', lastName: 'SMITH', email: overrides.email ?? null, role: overrides.role ?? 'STAFF',
        workProfile: overrides.workProfile ?? 'OPERATIONAL', venueId: 'v1',
        departmentId: 'd1', isActive: true, hourlyRate: overrides.hourlyRate !== undefined ? overrides.hourlyRate : 25,
        payHidden: overrides.payHidden ?? false,
        canViewHiddenPay: overrides.canViewHiddenPay,
        employmentType: 'PART_TIME',
        outcomeReasonPolicy: overrides.outcomeReasonPolicy ?? 'INHERIT',
        swiftPosId: null, employeeNumber: 'E4102', myHrId: null, loadedReportsId: null,
        sections: overrides.sections ?? [],
        sectionWorkReviews: overrides.sectionWorkReviews ?? [],
        positions: overrides.positions ?? [{ positionId: 'p1', hourlyRate: 30 }],
        pinSet: true,
      }
    } else if (u.includes('/api/admin/venues')) {
      body = overrides.venues ?? [{ id: 'v1', name: 'MAIN' }]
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

  it('shows the WORK PROFILE selector, hides operational fields for ADMIN_ONLY and sends workProfile while preserving stored values', async () => {
    const spy = mockFetch({
      role: 'MANAGER',
      email: 'bea@example.com',
      workProfile: 'ADMIN_ONLY',
      venues: [{ id: 'v1', name: 'MAIN' }, { id: 'v2', name: 'TWO' }],
    })
    const { getByText, getByDisplayValue, queryByText, findByDisplayValue } = render(
      <StaffEditModal staffId="s1" role="ADMIN" onClose={() => {}} onSaved={() => {}} />,
    )

    await waitFor(() => expect(getByDisplayValue('JANE')).toBeTruthy())
    expect(getByDisplayValue('ADMIN ACCESS ONLY — NOT ROSTERED')).toBeTruthy()
    expect(getByText(/ADMIN PANEL ONLY — NOT ROSTERED/)).toBeTruthy()
    // Operational fields are hidden for admin-access-only profiles.
    expect(queryByText('Department')).toBeNull()
    expect(queryByText('Hourly Rate ($)')).toBeNull()
    expect(queryByText('NZ PAYROLL')).toBeNull()
    expect(queryByText('Positions held (optional)')).toBeNull()
    expect(queryByText('Sections worked (optional)')).toBeNull()
    expect(queryByText('Floor PIN — optional (leave blank to keep)')).toBeNull()
    // Shared venues and sync ids remain available.
    expect(getByText('SHARED VENUES (OPTIONAL)')).toBeTruthy()
    expect(getByText(/ADMIN ACCESS VENUES DO NOT NEED VENUE SHARING ENABLED/)).toBeTruthy()
    expect(await findByDisplayValue('E4102')).toBeTruthy()

    fireEvent.click(getByText('SAVE'))
    await waitFor(() => {
      const put = spy.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'PUT')
      expect(put).toBeDefined()
      const body = JSON.parse((put![1] as RequestInit).body as string)
      expect(body.workProfile).toBe('ADMIN_ONLY')
      // Stored operational values are preserved (not blanked) even though hidden.
      expect(body.positions).toEqual([{ positionId: 'p1', hourlyRate: 30 }])
      expect(body.departmentId).toBe('d1')
      expect(body.hourlyRate).toBe(25)
    })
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

  it('hides and clears positions and sections when switching to ADMIN, and omits them from SAVE (#449)', async () => {
    const spy = mockFetch({
      role: 'STAFF',
      email: 'jane@venue.nz',
      sections: [{ sectionId: 'sec1' }],
    })
    const { getByText, getByDisplayValue, queryByText, queryByDisplayValue } = render(
      <StaffEditModal staffId="s1" role="ADMIN" onClose={() => {}} onSaved={() => {}} />,
    )

    await waitFor(() => expect(getByDisplayValue('JANE')).toBeTruthy())
    expect(getByText('Positions held (optional)')).toBeTruthy()
    expect(getByText('Sections worked (optional)')).toBeTruthy()
    expect(getByDisplayValue('30')).toBeTruthy()

    // STAFF → ADMIN clears the relation state and hides both controls.
    fireEvent.change(getByDisplayValue('STAFF'), { target: { value: 'ADMIN' } })
    expect(queryByText('Positions held (optional)')).toBeNull()
    expect(queryByText('Sections worked (optional)')).toBeNull()

    // Switching back to STAFF must not resurrect the pre-switch selections.
    fireEvent.change(getByDisplayValue('ADMIN'), { target: { value: 'STAFF' } })
    expect(getByText('Positions held (optional)')).toBeTruthy()
    expect(getByText('Sections worked (optional)')).toBeTruthy()
    expect(queryByDisplayValue('30')).toBeNull()
    expect(getByText('BAR').className).not.toContain('bg-white')

    fireEvent.change(getByDisplayValue('STAFF'), { target: { value: 'ADMIN' } })
    fireEvent.click(getByText('SAVE'))
    await waitFor(() => {
      const put = spy.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'PUT')
      expect(put).toBeDefined()
      const body = JSON.parse((put![1] as RequestInit).body as string)
      expect(body.role).toBe('ADMIN')
      expect(body.sectionIds).toBeUndefined()
      expect(body.positions).toBeUndefined()
    })
  })

  it('loads an existing ADMIN with legacy positions/sections blank, hidden and saves clean (#449)', async () => {
    const spy = mockFetch({
      role: 'ADMIN',
      email: 'admin@venue.nz',
      sections: [{ sectionId: 'sec1' }],
    })
    const { getByText, getByDisplayValue, queryByText, queryByDisplayValue } = render(
      <StaffEditModal staffId="s1" role="ADMIN" onClose={() => {}} onSaved={() => {}} />,
    )

    await waitFor(() => expect(getByDisplayValue('JANE')).toBeTruthy())
    expect(queryByText('Positions held (optional)')).toBeNull()
    expect(queryByText('Sections worked (optional)')).toBeNull()

    // Switching to STAFF reveals blank state rather than the stale stored rows.
    fireEvent.change(getByDisplayValue('ADMIN'), { target: { value: 'STAFF' } })
    expect(getByText('Positions held (optional)')).toBeTruthy()
    expect(getByText('Sections worked (optional)')).toBeTruthy()
    expect(queryByDisplayValue('30')).toBeNull()
    expect(getByText('BAR').className).not.toContain('bg-white')

    fireEvent.change(getByDisplayValue('STAFF'), { target: { value: 'ADMIN' } })
    fireEvent.click(getByText('SAVE'))
    await waitFor(() => {
      const put = spy.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'PUT')
      expect(put).toBeDefined()
      const body = JSON.parse((put![1] as RequestInit).body as string)
      expect(body.role).toBe('ADMIN')
      expect(body.sectionIds).toBeUndefined()
      expect(body.positions).toBeUndefined()
    })
  })

  it('shows PAY HIDDEN and omits pay fields from the save for a manager without the key (#453)', async () => {
    const spy = mockFetch({
      hourlyRate: null,
      payHidden: true,
      canViewHiddenPay: false,
      positions: [{ positionId: 'p1', hourlyRate: null }],
    })
    const { getByText, getByDisplayValue, queryByText, queryByPlaceholderText } = render(
      <StaffEditModal staffId="s1" role="MANAGER" onClose={() => {}} onSaved={() => {}} />,
    )

    await waitFor(() => expect(getByDisplayValue('JANE')).toBeTruthy())
    expect(getByText('PAY HIDDEN — POSITION RATES KEPT AS STORED')).toBeTruthy()
    expect(queryByText('Per-position rate (blank = position rate, then base)')).toBeNull()
    expect(queryByPlaceholderText('23.50')).toBeNull()
    expect(queryByText('HIDE PAY')).toBeNull()

    fireEvent.click(getByText('SAVE'))
    await waitFor(() => {
      const put = spy.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'PUT')
      expect(put).toBeDefined()
      const body = JSON.parse((put![1] as RequestInit).body as string)
      expect(body.hourlyRate).toBeUndefined()
      expect(body.positions).toBeUndefined()
      expect(body.positionIds).toEqual(['p1'])
      expect(body.payHidden).toBeUndefined()
    })
  })

  it('shows the visible rates and sends the toggle for an ADMIN hidden-pay viewer (#453)', async () => {
    const spy = mockFetch({
      hourlyRate: 30,
      payHidden: true,
      canViewHiddenPay: true,
      positions: [{ positionId: 'p1', hourlyRate: 28 }],
    })
    const { getByText, getByDisplayValue } = render(
      <StaffEditModal staffId="s1" role="ADMIN" onClose={() => {}} onSaved={() => {}} />,
    )

    await waitFor(() => expect(getByDisplayValue('JANE')).toBeTruthy())
    expect(getByDisplayValue('30')).toBeTruthy()
    expect(getByDisplayValue('28')).toBeTruthy()
    const toggle = getByText('HIDE PAY').closest('label')!.querySelector('input') as HTMLInputElement
    expect(toggle.checked).toBe(true)
    fireEvent.click(toggle)
    fireEvent.click(getByText('SAVE'))
    await waitFor(() => {
      const put = spy.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'PUT')
      expect(put).toBeDefined()
      const body = JSON.parse((put![1] as RequestInit).body as string)
      expect(body.payHidden).toBe(false)
      expect(body.hourlyRate).toBe(30)
      expect(body.positions).toEqual([{ positionId: 'p1', hourlyRate: 28 }])
    })
  })
})
