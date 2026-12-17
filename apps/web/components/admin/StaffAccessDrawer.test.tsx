import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { StaffAccessDrawer } from './StaffAccessDrawer'

const ACCESS_DATA = {
  restricted: false,
  venueId: 'v1',
  staffVenues: [],
  permissions: [],
}

const VENUES = [{ id: 'v1', name: 'THE TESTURANT' }]

describe('StaffAccessDrawer', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, _init?: RequestInit) =>
        Promise.resolve({
          ok: true,
          json: () => Promise.resolve(ACCESS_DATA),
        } as Response),
      ),
    )
  })

  it('renders the access tree with presets and a restricted toggle', async () => {
    render(<StaffAccessDrawer staffId="s1" staffName="JANE SMITH" staffRole="MANAGER" venues={VENUES} activeVenueId="v1" onClose={() => {}} />)
    expect(await screen.findByText('ACCESS — JANE SMITH')).toBeTruthy()
    expect(await screen.findByText('FULL ACCESS')).toBeTruthy()
    expect(screen.getByText('BAR MANAGER')).toBeTruthy()
    expect(screen.getByText('KITCHEN MANAGER')).toBeTruthy()
    expect(screen.getByText('H&S OFFICER')).toBeTruthy()
    expect(screen.getByText('PAYROLL')).toBeTruthy()
    expect(screen.getByText('COMPLIANCE')).toBeTruthy()
  })

  it('applying a preset checks its keys and grants the implied views', async () => {
    render(<StaffAccessDrawer staffId="s1" staffName="JANE SMITH" staffRole="MANAGER" venues={VENUES} activeVenueId="v1" onClose={() => {}} />)
    fireEvent.click(await screen.findByText('H&S OFFICER'))

    // H&S OFFICER grants 13 compliance keys: tasks view/create/edit,
    // deliveries view/create/edit, alerts view/raise/resolve and the four
    // compliance.records keys (#398).
    const areaBlock = screen.getByText('COMPLIANCE').closest('div') as HTMLElement
    const checked = areaBlock.querySelectorAll('input[type="checkbox"]:checked')
    expect(checked.length).toBe(13)
  })

  it('grants VIEW HIDDEN PAY to an unrestricted manager (#453)', async () => {
    const onClose = vi.fn()
    render(<StaffAccessDrawer staffId="s1" staffName="JANE SMITH" staffRole="MANAGER" venues={VENUES} activeVenueId="v1" onClose={onClose} />)
    const hidePayLabel = await screen.findByText('VIEW HIDDEN PAY')
    fireEvent.click(hidePayLabel.closest('label')!.querySelector('input')!)
    fireEvent.click(screen.getByText('SAVE ACCESS'))
    await waitFor(() => expect(onClose).toHaveBeenCalled())

    const fetchMock = vi.mocked(fetch)
    const putCall = fetchMock.mock.calls.find(
      ([u, init]) => String(u).includes('/permissions') && (init as RequestInit)?.method === 'PUT',
    )!
    const body = JSON.parse(String((putCall[1] as RequestInit).body))
    expect(body.restricted).toBe(false)
    expect(body.grants[0].keys).toEqual(
      expect.arrayContaining(['team.payroll.viewhidden', 'team.payroll.view']),
    )
  })

  it('saves the restricted flag and grants per venue', async () => {
    const onClose = vi.fn()
    render(<StaffAccessDrawer staffId="s1" staffName="JANE SMITH" staffRole="MANAGER" venues={VENUES} activeVenueId="v1" onClose={onClose} />)
    fireEvent.click(await screen.findByLabelText('RESTRICTED — GRANTS ONLY'))
    fireEvent.click(screen.getByText('SAVE ACCESS'))
    await waitFor(() => expect(onClose).toHaveBeenCalled())

    const fetchMock = vi.mocked(fetch)
    const putCall = fetchMock.mock.calls.find(([u, init]) => String(u).includes('/permissions') && (init as RequestInit)?.method === 'PUT')!
    expect(putCall).toBeDefined()
    const body = JSON.parse(String((putCall[1] as RequestInit).body))
    expect(body.restricted).toBe(true)
    expect(body.grants).toEqual([{ venueId: 'v1', keys: [] }])
  })

  it('applies a role\'s default grants and turns on restricted', async () => {
    const data = {
      ...ACCESS_DATA,
      roleDefaults: [
        { venueId: 'v1', permissionKey: 'compliance.tasks.view' },
        { venueId: 'v1', permissionKey: 'compliance.tasks.edit' },
      ],
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve(data) } as Response)),
    )
    const onClose = vi.fn()
    render(<StaffAccessDrawer staffId="s1" staffName="JANE SMITH" staffRole="MANAGER" venues={VENUES} activeVenueId="v1" onClose={onClose} />)
    fireEvent.click(await screen.findByText('APPLY ROLE DEFAULTS'))
    expect(screen.getByText('RESTRICTED')).toBeTruthy()

    fireEvent.click(screen.getByText('SAVE ACCESS'))
    await waitFor(() => expect(onClose).toHaveBeenCalled())

    const putCall = vi.mocked(fetch).mock.calls.find(
      ([u, init]) => String(u).includes('/permissions') && (init as RequestInit)?.method === 'PUT',
    )!
    const body = JSON.parse(String((putCall[1] as RequestInit).body))
    expect(body.restricted).toBe(true)
    expect(body.grants[0].keys).toEqual(expect.arrayContaining(['compliance.tasks.view', 'compliance.tasks.edit']))
  })

  it('does not edit grants under ALL VENUES', async () => {
    render(<StaffAccessDrawer staffId="s1" staffName="JANE SMITH" staffRole="MANAGER" venues={VENUES} activeVenueId="" onClose={() => {}} />)
    expect(await screen.findByText('SELECT A VENUE IN THE LEFT PANEL')).toBeTruthy()
    expect(screen.queryByText('SAVE ACCESS')).toBeNull()
  })

  it('shows the admin-access profile badge/explainer and venue tabs with a venue-access hint (#421)', async () => {
    const data = {
      ...ACCESS_DATA,
      workProfile: 'ADMIN_ONLY',
      staffVenues: [{ venueId: 'v2' }],
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve(data) } as Response)),
    )
    const venues = [{ id: 'v1', name: 'THE TESTURANT' }, { id: 'v2', name: 'SECOND VENUE' }]
    render(<StaffAccessDrawer staffId="s1" staffName="JANE SMITH" staffRole="MANAGER" venues={venues} activeVenueId="v1" onClose={() => {}} />)

    expect(await screen.findByText('ADMIN ACCESS')).toBeTruthy()
    expect(screen.getByText(/ADMIN ACCESS ONLY — NOT ROSTERED/)).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'THE TESTURANT' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'SECOND VENUE' })).toBeTruthy()
    expect(screen.getByText(/JWT VENUE ACCESS UPDATES AT NEXT LOGIN/)).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: 'SECOND VENUE' }))
    expect(document.body.textContent).toContain('WORKING IN: SECOND VENUE')
  })

  it('assigns a custom role per venue and saves the role assignment (#451)', async () => {
    const data = {
      ...ACCESS_DATA,
      roles: [
        {
          id: 'r1',
          venueId: 'v1',
          name: 'CALENDAR + PARKING',
          description: 'DESK TEAM',
          permissionKeys: ['calendar.calendar.view', 'performance.parking.view'],
        },
        { id: 'r2', venueId: 'v2', name: 'OTHER VENUE ROLE', permissionKeys: [] },
      ],
      roleByVenue: [{ venueId: 'v1', roleId: 'r1' }],
    }
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) =>
        Promise.resolve({
          ok: true,
          json: () => Promise.resolve(String(url).includes('/permissions') && init?.method === 'PUT' ? { success: true } : data),
        } as Response),
      ),
    )
    const onClose = vi.fn()
    render(<StaffAccessDrawer staffId="s1" staffName="JANE SMITH" staffRole="MANAGER" venues={VENUES} activeVenueId="v1" onClose={onClose} />)

    const select = (await screen.findByLabelText('ROLE')) as HTMLSelectElement
    expect(select.value).toBe('r1')
    expect(screen.getByText('ROLE: CALENDAR + PARKING')).toBeTruthy()
    expect(screen.getByText('RESTRICTED')).toBeTruthy()
    // Only roles for the selected venue are offered.
    expect(screen.queryByText('OTHER VENUE ROLE')).toBeNull()

    // Clearing the role restores the non-restricted state while preserving grants.
    fireEvent.change(select, { target: { value: '' } })
    expect(screen.getByText('FULL ACCESS')).toBeTruthy()
    expect(screen.queryByText('ROLE: CALENDAR + PARKING')).toBeNull()

    // Select it again and save.
    fireEvent.change(select, { target: { value: 'r1' } })
    fireEvent.click(screen.getByText('SAVE ACCESS'))
    await waitFor(() => expect(onClose).toHaveBeenCalled())

    const putCall = vi.mocked(fetch).mock.calls.find(
      ([u, init]) => String(u).includes('/permissions') && (init as RequestInit)?.method === 'PUT',
    )!
    const body = JSON.parse(String((putCall[1] as RequestInit).body))
    expect(body.restricted).toBe(false)
    expect(body.roleByVenue).toEqual([{ venueId: 'v1', roleId: 'r1' }])
  })

  it('creates a new role from the current selection and assigns it (#451)', async () => {
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (String(url).includes('/access-roles') && init?.method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              id: 'r9',
              venueId: 'v1',
              name: 'H&S TEAM',
              description: null,
              permissionKeys: ['compliance.tasks.view'],
            }),
        } as Response)
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ...ACCESS_DATA, roles: [] }) } as Response)
    })
    vi.stubGlobal('fetch', fetchMock)
    const onClose = vi.fn()
    render(<StaffAccessDrawer staffId="s1" staffName="JANE SMITH" staffRole="MANAGER" venues={VENUES} activeVenueId="v1" onClose={onClose} />)

    fireEvent.click(await screen.findByText('H&S OFFICER'))
    fireEvent.click(screen.getByText('SAVE AS NEW ROLE'))
    fireEvent.change(screen.getByLabelText('NEW ROLE NAME'), { target: { value: 'H&S TEAM' } })
    fireEvent.click(screen.getByText('SAVE ROLE'))

    await waitFor(() => {
      const postCall = fetchMock.mock.calls.find(
        ([u, init]) => String(u).includes('/access-roles') && (init as RequestInit)?.method === 'POST',
      )
      expect(postCall).toBeDefined()
      const body = JSON.parse(String((postCall![1] as RequestInit).body))
      expect(body.venueId).toBe('v1')
      expect(body.name).toBe('H&S TEAM')
      expect(body.permissionKeys).toEqual(expect.arrayContaining(['compliance.tasks.view']))
    })

    await waitFor(() => {
      const select = screen.getByLabelText('ROLE') as HTMLSelectElement
      expect(select.value).toBe('r9')
    })
    expect(screen.getByText('ROLE: H&S TEAM')).toBeTruthy()
  })

  it('hides the custom role selector for floor STAFF accounts (#451)', async () => {
    render(<StaffAccessDrawer staffId="s1" staffName="JANE SMITH" staffRole="STAFF" venues={VENUES} activeVenueId="v1" onClose={() => {}} />)
    await screen.findByText('FULL ACCESS')
    expect(screen.queryByLabelText('ROLE')).toBeNull()
    expect(screen.queryByText('SAVE AS NEW ROLE')).toBeNull()
  })

  it('assigns a worker app profile per venue and saves the assignment (#450)', async () => {
    const data = {
      ...ACCESS_DATA,
      workerProfiles: [
        {
          id: 'p1',
          venueId: 'v1',
          name: 'TASKS ONLY',
          description: 'FLOOR BASICS',
          permissionKeys: ['worker.tasks.view'],
        },
      ],
      workerProfileByVenue: [],
      workerBaselineKeysByVenue: [
        { venueId: 'v1', keys: ['worker.tasks.view', 'worker.kitchen.view'] },
      ],
    }
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) =>
        Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve(
              String(url).includes('/permissions') && init?.method === 'PUT' ? { success: true } : data,
            ),
        } as Response),
      ),
    )
    const onClose = vi.fn()
    render(
      <StaffAccessDrawer
        staffId="s1"
        staffName="JANE SMITH"
        staffRole="STAFF"
        venues={VENUES}
        activeVenueId="v1"
        onClose={onClose}
      />,
    )

    expect(await screen.findByText('WORKER APP ACCESS')).toBeTruthy()
    const select = screen.getByLabelText('WORKER APP PROFILE') as HTMLSelectElement
    expect(select.value).toBe('')
    expect(document.body.textContent).toContain('DEFAULT — ALL ALLOWED')
    expect(document.body.textContent).toContain('EFFECTIVE KEYS: 2')

    fireEvent.change(select, { target: { value: 'p1' } })
    expect(document.body.textContent).toContain('PROFILE: TASKS ONLY')
    expect(document.body.textContent).toContain('PROFILE ALLOWS:')
    // Profile ∩ baseline narrows the effective keys to one.
    expect(document.body.textContent).toContain('EFFECTIVE KEYS: 1')

    fireEvent.click(screen.getByText('SAVE ACCESS'))
    await waitFor(() => expect(onClose).toHaveBeenCalled())

    const putCall = vi.mocked(fetch).mock.calls.find(
      ([u, init]) => String(u).includes('/permissions') && (init as RequestInit)?.method === 'PUT',
    )!
    const body = JSON.parse(String((putCall[1] as RequestInit).body))
    expect(body.workerProfileByVenue).toEqual([{ venueId: 'v1', profileId: 'p1' }])
  })

  it('opens the worker profiles panel from the drawer when allowed (#450)', async () => {
    const onOpenWorkerProfiles = vi.fn()
    render(
      <StaffAccessDrawer
        staffId="s1"
        staffName="JANE SMITH"
        staffRole="STAFF"
        venues={VENUES}
        activeVenueId="v1"
        onClose={() => {}}
        onOpenWorkerProfiles={onOpenWorkerProfiles}
      />,
    )
    fireEvent.click(await screen.findByText('WORKER PROFILES'))
    expect(onOpenWorkerProfiles).toHaveBeenCalled()
  })
})

