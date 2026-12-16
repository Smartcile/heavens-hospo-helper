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
})

