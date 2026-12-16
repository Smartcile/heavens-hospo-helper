import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AccessRolesPanel } from './AccessRolesPanel'

const ROLE = {
  id: 'r1',
  venueId: 'v1',
  venueName: 'THE TESTURANT',
  name: 'CALENDAR + PARKING',
  description: 'DESK TEAM',
  isActive: true,
  permissionKeys: ['calendar.calendar.view', 'performance.parking.view'],
  holderCount: 2,
}

const VENUES = [{ id: 'v1', name: 'THE TESTURANT' }]

function jsonResponse(body: unknown, ok = true): Promise<Response> {
  return Promise.resolve({ ok, json: async () => body } as Response)
}

describe('AccessRolesPanel', () => {
  beforeEach(() => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('lists roles with holder counts and permission summary', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(await jsonResponse([ROLE]))
    render(<AccessRolesPanel venueId="v1" venues={VENUES} onClose={() => {}} />)

    expect(await screen.findByText('CALENDAR + PARKING')).toBeTruthy()
    expect(screen.getByText('DESK TEAM')).toBeTruthy()
    expect(screen.getByText(/2 PERMISSIONS: CALENDAR \+ PERFORMANCE/)).toBeTruthy()
    expect(screen.getByText(/2 HOLDERS/)).toBeTruthy()
  })

  it('creates a role from the permission tree checklist', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/access-roles') && init?.method === 'POST') {
        return jsonResponse({
          ...ROLE,
          id: 'r9',
          name: 'H&S TEAM',
          description: null,
          permissionKeys: ['compliance.tasks.view'],
          holderCount: 0,
        })
      }
      return jsonResponse([])
    })
    vi.spyOn(global, 'fetch').mockImplementation(fetchMock)

    render(<AccessRolesPanel venueId="v1" venues={VENUES} onClose={() => {}} />)
    await screen.findByText(/NO CUSTOM ROLES YET/)
    fireEvent.click(screen.getByText('+ NEW ROLE'))
    fireEvent.change(screen.getByPlaceholderText('ROLE NAME'), { target: { value: 'H&S TEAM' } })
    // Tick H&S TASKS → VIEW (checkboxes are rendered in the permission tree).
    const complianceBlock = screen.getByText('COMPLIANCE').closest('div') as HTMLElement
    const firstCheckbox = complianceBlock.querySelector('input[type="checkbox"]') as HTMLInputElement
    fireEvent.click(firstCheckbox)
    fireEvent.click(screen.getByText('SAVE ROLE'))

    await waitFor(() => {
      const postCall = fetchMock.mock.calls.find(
        ([u, init]) => String(u).includes('/access-roles') && (init as RequestInit)?.method === 'POST',
      )
      expect(postCall).toBeDefined()
      const body = JSON.parse(String((postCall![1] as RequestInit).body))
      expect(body.venueId).toBe('v1')
      expect(body.name).toBe('H&S TEAM')
      expect(body.permissionKeys).toEqual(['compliance.tasks.view'])
    })
    expect(await screen.findByText('H&S TEAM')).toBeTruthy()
  })

  it('edits an existing role and deletes another', async () => {
    const second = { ...ROLE, id: 'r2', name: 'BAR ONLY', permissionKeys: [], holderCount: 0 }
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/access-roles/r1') && init?.method === 'PUT') {
        return jsonResponse({ ...ROLE, name: 'FRONT DESK', description: 'UPDATED' })
      }
      if (String(input).includes('/access-roles/r2') && init?.method === 'DELETE') {
        return jsonResponse({ success: true })
      }
      return jsonResponse([ROLE, second])
    })
    vi.spyOn(global, 'fetch').mockImplementation(fetchMock)

    render(<AccessRolesPanel venueId="v1" venues={VENUES} onClose={() => {}} />)
    await screen.findByText('CALENDAR + PARKING')

    fireEvent.click(screen.getByLabelText('EDIT ROLE CALENDAR + PARKING'))
    fireEvent.change(screen.getByPlaceholderText('ROLE NAME'), { target: { value: 'FRONT DESK' } })
    fireEvent.change(screen.getByPlaceholderText('DESCRIPTION (OPTIONAL)'), {
      target: { value: 'UPDATED' },
    })
    fireEvent.click(screen.getByText('SAVE ROLE'))

    await waitFor(() => {
      const putCall = fetchMock.mock.calls.find(
        ([u, init]) => String(u).includes('/access-roles/r1') && (init as RequestInit)?.method === 'PUT',
      )
      expect(putCall).toBeDefined()
      const body = JSON.parse(String((putCall![1] as RequestInit).body))
      expect(body.name).toBe('FRONT DESK')
      expect(body.description).toBe('UPDATED')
      expect(body.permissionKeys).toEqual(ROLE.permissionKeys)
    })
    expect(await screen.findByText('FRONT DESK')).toBeTruthy()

    fireEvent.click(screen.getByLabelText('DELETE ROLE BAR ONLY'))
    await waitFor(() => {
      const deleteCall = fetchMock.mock.calls.find(
        ([u, init]) => String(u).includes('/access-roles/r2') && (init as RequestInit)?.method === 'DELETE',
      )
      expect(deleteCall).toBeDefined()
    })
    await waitFor(() => expect(screen.queryByText('BAR ONLY')).toBeNull())
  })

  it('opens read-only on ALL VENUES (new role disabled)', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(await jsonResponse([ROLE]))
    render(<AccessRolesPanel venueId={null} venues={VENUES} onClose={() => {}} />)
    await screen.findByText('CALENDAR + PARKING')
    expect(screen.getByText(/ALL VENUES/)).toBeTruthy()
    expect((screen.getByText('+ NEW ROLE') as HTMLButtonElement).disabled).toBe(true)
  })
})
