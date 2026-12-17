import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { StaffClient } from './StaffClient'

const STAFF = {
  id: 's1',
  firstName: 'JANE',
  lastName: 'SMITH',
  email: 'jane@venue.nz',
  role: 'STAFF',
  venueId: 'v1',
  departmentId: null,
  isActive: true,
  restricted: false,
  profilePhotoUrl: null,
  hourlyRate: null,
  employmentType: null,
  minHoursPerWeek: null,
  wantedHoursPerWeek: null,
  targetHoursPerWeek: null,
  taxCode: null,
  kiwiSaverRate: null,
  studentLoan: false,
  swiftPosId: null,
  myHrId: null,
  loadedReportsId: null,
  venue: { id: 'v1', name: 'MAIN' },
  department: null,
  sections: [],
  positions: [],
  pinSet: true,
}

function jsonResponse(body: unknown): Promise<Response> {
  return Promise.resolve({ ok: true, json: async () => body } as Response)
}

describe('StaffClient — generated floor PIN', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.startsWith('/api/admin/staff')) return jsonResponse([STAFF])
      if (url.startsWith('/api/admin/venues')) return jsonResponse([{ id: 'v1', name: 'MAIN' }])
      if (url.startsWith('/api/admin/positions')) return jsonResponse([])
      return jsonResponse([])
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('shows the generated PIN in plain text so it can be read and written down', async () => {
    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)

    await screen.findByText('SMITH, JANE')
    fireEvent.click(screen.getByRole('button', { name: 'EDIT' }))

    const input = (await waitFor(() => screen.getByPlaceholderText('••••'))) as HTMLInputElement
    fireEvent.click(screen.getByRole('button', { name: 'GENERATE' }))

    expect(input.value).toMatch(/^\d{4}$/)
    // The input stays masked, so the same value must be visible as text.
    expect(screen.getByText(/GENERATED PIN:/).textContent).toContain(input.value)
  })

  it('shows the ADMIN ACCESS badge, shared venue chips and the profile filter (#421)', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.startsWith('/api/admin/staff')) {
        return jsonResponse([
          { ...STAFF, workProfile: 'OPERATIONAL' },
          {
            ...STAFF,
            id: 's2',
            firstName: 'BEA',
            lastName: 'HORAN',
            role: 'MANAGER',
            workProfile: 'ADMIN_ONLY',
            venueId: 'v2',
            venue: { id: 'v2', name: 'HOME VENUE' },
            staffVenues: [{ venueId: 'v1', venue: { id: 'v1', name: 'MAIN' } }],
          },
        ])
      }
      if (url.startsWith('/api/admin/venues')) {
        return jsonResponse([{ id: 'v1', name: 'MAIN' }, { id: 'v2', name: 'HOME VENUE' }])
      }
      if (url.startsWith('/api/admin/positions')) return jsonResponse([])
      return jsonResponse([])
    })

    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('SMITH, JANE')
    // Filter button + the ADMIN_ONLY row badge.
    expect(screen.getAllByText('ADMIN ACCESS').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText('+ MAIN')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'ADMIN ACCESS' }))
    expect(screen.queryByText('SMITH, JANE')).toBeNull()
    expect(screen.getByText('HORAN, BEA')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'OPERATIONAL' }))
    expect(screen.getByText('SMITH, JANE')).toBeTruthy()
    expect(screen.queryByText('HORAN, BEA')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'ALL' }))
    expect(screen.getByText('SMITH, JANE')).toBeTruthy()
    expect(screen.getByText('HORAN, BEA')).toBeTruthy()
  })

  it('hides positions and sections in the NEW STAFF modal when Software Role is ADMIN (#449)', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.startsWith('/api/admin/staff')) return jsonResponse([STAFF])
      if (url.startsWith('/api/admin/venues')) return jsonResponse([{ id: 'v1', name: 'MAIN' }])
      if (url.startsWith('/api/admin/sections')) {
        return jsonResponse([{ id: 'sec1', name: 'BAR', venueId: 'v1', departmentId: 'd1' }])
      }
      if (url.startsWith('/api/admin/positions')) {
        return jsonResponse([{ id: 'p1', name: 'BARISTA', venueId: 'v1', departmentId: null, departmentIds: [], hourlyRate: 25 }])
      }
      return jsonResponse([])
    })

    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('SMITH, JANE')
    fireEvent.click(screen.getByRole('button', { name: '+ NEW STAFF' }))

    expect(screen.getByText('Positions (optional)')).toBeTruthy()
    expect(screen.getByText('Sections worked (optional)')).toBeTruthy()
    fireEvent.change(screen.getByDisplayValue('STAFF'), { target: { value: 'ADMIN' } })
    expect(screen.queryByText('Positions (optional)')).toBeNull()
    expect(screen.queryByText('Sections worked (optional)')).toBeNull()
  })

  it('edits an existing ADMIN with blank positions/sections and stays blank when switched to STAFF (#449)', async () => {
    const adminStaff = {
      ...STAFF,
      id: 's2',
      firstName: 'ADA',
      lastName: 'OPS',
      role: 'ADMIN',
      email: 'ada@venue.nz',
      sections: [{ sectionId: 'sec1' }],
      positions: [
        { positionId: 'p1', hourlyRate: 30, position: { id: 'p1', name: 'BARISTA', hourlyRate: 25 } },
      ],
    }
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.startsWith('/api/admin/staff')) return jsonResponse([adminStaff])
      if (url.startsWith('/api/admin/venues')) return jsonResponse([{ id: 'v1', name: 'MAIN' }])
      if (url.startsWith('/api/admin/sections')) {
        return jsonResponse([{ id: 'sec1', name: 'BAR', venueId: 'v1', departmentId: 'd1' }])
      }
      if (url.startsWith('/api/admin/positions')) {
        return jsonResponse([{ id: 'p1', name: 'BARISTA', venueId: 'v1', departmentId: null, departmentIds: [], hourlyRate: 25 }])
      }
      return jsonResponse([])
    })

    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('OPS, ADA')
    fireEvent.click(screen.getByRole('button', { name: 'EDIT' }))
    await screen.findByDisplayValue('ADA')

    // ADMIN hides the controls entirely.
    expect(screen.queryByText('Positions (optional)')).toBeNull()
    expect(screen.queryByText('Sections worked (optional)')).toBeNull()

    // Switching ADMIN → STAFF shows blank state (legacy selections were discarded on load).
    fireEvent.change(screen.getByDisplayValue('ADMIN'), { target: { value: 'STAFF' } })
    expect(screen.getByText('Positions (optional)')).toBeTruthy()
    expect(screen.getByText('Sections worked (optional)')).toBeTruthy()
    expect(screen.queryByDisplayValue('30')).toBeNull()
    expect(screen.getByText('BAR').className).not.toContain('bg-white')
  })

  it('hides operational fields in the NEW STAFF modal when ADMIN ACCESS ONLY is selected (#421)', async () => {
    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('SMITH, JANE')
    fireEvent.click(screen.getByRole('button', { name: '+ NEW STAFF' }))

    expect(screen.getByText('ROSTER HOURS PER WEEK')).toBeTruthy()
    fireEvent.change(screen.getByDisplayValue('OPERATIONAL'), { target: { value: 'ADMIN_ONLY' } })
    expect(screen.queryByText('ROSTER HOURS PER WEEK')).toBeNull()
    expect(screen.queryByText('NZ PAYROLL')).toBeNull()
    expect(screen.queryByText('Department')).toBeNull()
    expect(screen.getByText(/ADMIN PANEL ONLY — NOT ROSTERED/)).toBeTruthy()
    expect(screen.getByText('STAFF SYNC IDS')).toBeTruthy()
  })

  it('shows the ACCESS ROLES entry point to ADMIN only (#451)', async () => {
    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('SMITH, JANE')
    expect(screen.getByRole('button', { name: 'ACCESS ROLES' })).toBeTruthy()
  })

  it('hides the ACCESS ROLES entry point from a manager (#451)', async () => {
    render(<StaffClient role="MANAGER" sessionVenueId="v1" />)
    await screen.findByText('SMITH, JANE')
    expect(screen.queryByRole('button', { name: 'ACCESS ROLES' })).toBeNull()
  })

  it('labels shared staff with their home venue and keeps them read-only for a receiving manager (#423)', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.startsWith('/api/admin/staff')) {
        return jsonResponse([
          {
            ...STAFF,
            id: 's2',
            firstName: 'BEA',
            lastName: 'HORAN',
            venueId: 'v2',
            venue: { id: 'v2', name: 'HOME VENUE' },
            homeVenueId: 'v2',
            shared: true,
          },
        ])
      }
      if (url.startsWith('/api/admin/venues')) return jsonResponse([{ id: 'v1', name: 'MAIN' }])
      return jsonResponse([])
    })

    render(<StaffClient role="MANAGER" sessionVenueId="v1" />)
    await screen.findByText('HORAN, BEA')
    expect(screen.getByText('SHARED · HOME VENUE')).toBeTruthy()
    expect(screen.getByText('EDIT AT HOME VENUE')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'EDIT' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'DELETE' })).toBeNull()
  })
})
