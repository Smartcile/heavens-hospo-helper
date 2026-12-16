import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { WorkerProfilesPanel } from './WorkerProfilesPanel'

const PROFILE = {
  id: 'p1',
  venueId: 'v1',
  venueName: 'THE TESTURANT',
  name: 'TASKS ONLY',
  description: 'FLOOR BASICS',
  isActive: true,
  permissionKeys: ['worker.tasks.view'],
  holderCount: 2,
}

const VENUES = [{ id: 'v1', name: 'THE TESTURANT' }]

function jsonResponse(body: unknown, ok = true): Promise<Response> {
  return Promise.resolve({ ok, json: async () => body } as Response)
}

describe('WorkerProfilesPanel', () => {
  beforeEach(() => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('lists profiles with description, permission summary and holder count', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(await jsonResponse([PROFILE]))
    render(<WorkerProfilesPanel venueId="v1" venues={VENUES} onClose={() => {}} />)

    expect(await screen.findByText('TASKS ONLY')).toBeTruthy()
    expect(screen.getByText('FLOOR BASICS')).toBeTruthy()
    expect(screen.getByText(/1 PERMISSION: TASKS/)).toBeTruthy()
    expect(screen.getByText(/2 HOLDERS/)).toBeTruthy()
  })

  it('creates a profile from a preset and sends the normalised keys', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/worker-profiles') && init?.method === 'POST') {
        return jsonResponse({
          ...PROFILE,
          id: 'p9',
          name: 'KITCHEN CREW',
          description: null,
          permissionKeys: ['worker.kitchen.view', 'worker.kitchen.status'],
          holderCount: 0,
        })
      }
      return jsonResponse([])
    })
    vi.spyOn(global, 'fetch').mockImplementation(fetchMock)

    render(<WorkerProfilesPanel venueId="v1" venues={VENUES} onClose={() => {}} />)
    await screen.findByText(/NO WORKER PROFILES YET/)
    fireEvent.click(screen.getByText('+ NEW PROFILE'))
    fireEvent.click(screen.getByText('KITCHEN CREW'))
    fireEvent.change(screen.getByPlaceholderText('PROFILE NAME'), { target: { value: 'kitchen crew' } })

    // An action checkbox implies its area view.
    fireEvent.click(screen.getByLabelText('TASKS CREATE / EDIT TASKS & LISTS'))
    fireEvent.click(screen.getByText('SAVE PROFILE'))

    await waitFor(() => {
      const postCall = fetchMock.mock.calls.find(
        ([u, init]) => String(u).includes('/worker-profiles') && (init as RequestInit)?.method === 'POST',
      )
      expect(postCall).toBeDefined()
      const body = JSON.parse(String((postCall![1] as RequestInit).body))
      expect(body.venueId).toBe('v1')
      expect(body.name).toBe('kitchen crew')
      expect(body.permissionKeys).toEqual(
        expect.arrayContaining([
          'worker.tasks.view',
          'worker.tasks.author',
          'worker.kitchen.view',
          'worker.kitchen.status',
        ]),
      )
    })
    expect(await screen.findByText('KITCHEN CREW')).toBeTruthy()
  })

  it('edits an existing profile', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/worker-profiles/p1') && init?.method === 'PUT') {
        return jsonResponse({ ...PROFILE, name: 'TASKS + NOTICES', permissionKeys: ['worker.tasks.view', 'worker.notices.view'] })
      }
      return jsonResponse([PROFILE])
    })
    vi.spyOn(global, 'fetch').mockImplementation(fetchMock)

    render(<WorkerProfilesPanel venueId="v1" venues={VENUES} onClose={() => {}} />)
    await screen.findByText('TASKS ONLY')
    fireEvent.click(screen.getByLabelText('EDIT PROFILE TASKS ONLY'))
    fireEvent.change(screen.getByPlaceholderText('PROFILE NAME'), { target: { value: 'TASKS + NOTICES' } })
    fireEvent.click(screen.getByLabelText('NOTICES READ & ACKNOWLEDGE NOTICES + STAFF EVENTS'))
    fireEvent.click(screen.getByText('SAVE PROFILE'))

    await waitFor(() => {
      const putCall = fetchMock.mock.calls.find(
        ([u, init]) => String(u).includes('/worker-profiles/p1') && (init as RequestInit)?.method === 'PUT',
      )
      expect(putCall).toBeDefined()
      const body = JSON.parse(String((putCall![1] as RequestInit).body))
      expect(body.name).toBe('TASKS + NOTICES')
      expect(body.permissionKeys).toEqual(
        expect.arrayContaining(['worker.tasks.view', 'worker.notices.view']),
      )
    })
    expect(await screen.findByText('TASKS + NOTICES')).toBeTruthy()
  })

  it('deletes a profile and surfaces a 409 IN USE without removing the row', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/worker-profiles/p1') && init?.method === 'DELETE') {
        return jsonResponse(
          { error: 'IN USE', assignedCount: 1, staff: [{ id: 's1', name: 'JANE SMITH' }] },
          false,
        )
      }
      return jsonResponse([PROFILE])
    })
    vi.spyOn(global, 'fetch').mockImplementation(fetchMock)

    render(<WorkerProfilesPanel venueId="v1" venues={VENUES} onClose={() => {}} />)
    await screen.findByText('TASKS ONLY')
    fireEvent.click(screen.getByLabelText('DELETE PROFILE TASKS ONLY'))

    expect(await screen.findByText(/IN USE — ASSIGNED TO 1 STAFF: JANE SMITH/)).toBeTruthy()
    expect(screen.getByText('TASKS ONLY')).toBeTruthy()
  })

  it('deletes an unassigned profile', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/worker-profiles/p1') && init?.method === 'DELETE') {
        return jsonResponse({ success: true })
      }
      return jsonResponse([PROFILE])
    })
    vi.spyOn(global, 'fetch').mockImplementation(fetchMock)

    render(<WorkerProfilesPanel venueId="v1" venues={VENUES} onClose={() => {}} />)
    await screen.findByText('TASKS ONLY')
    fireEvent.click(screen.getByLabelText('DELETE PROFILE TASKS ONLY'))

    await waitFor(() => {
      const deleteCall = fetchMock.mock.calls.find(
        ([u, init]) => String(u).includes('/worker-profiles/p1') && (init as RequestInit)?.method === 'DELETE',
      )
      expect(deleteCall).toBeDefined()
    })
    await waitFor(() => expect(screen.queryByText('TASKS ONLY')).toBeNull())
  })

  it('opens read-only on ALL VENUES (new profile disabled)', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(await jsonResponse([PROFILE]))
    render(<WorkerProfilesPanel venueId={null} venues={VENUES} onClose={() => {}} />)
    await screen.findByText('TASKS ONLY')
    expect(screen.getByText(/ALL VENUES/)).toBeTruthy()
    expect((screen.getByText('+ NEW PROFILE') as HTMLButtonElement).disabled).toBe(true)
  })

  it('shows the new-permission review strip, flags missing profiles and marks reviewed (#450)', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const u = String(input)
      if (u.includes('/api/admin/worker-profiles/review')) {
        if (init?.method === 'POST') {
          return jsonResponse({
            currentKeys: ['worker.kitchen.view'],
            reviewedKeys: ['worker.kitchen.view'],
            unreviewedKeys: [],
            allReviewed: true,
          })
        }
        return jsonResponse({
          currentKeys: ['worker.kitchen.view', 'worker.tasks.view'],
          reviewedKeys: ['worker.tasks.view'],
          unreviewedKeys: ['worker.kitchen.view'],
          allReviewed: false,
        })
      }
      return jsonResponse([PROFILE])
    })
    vi.spyOn(global, 'fetch').mockImplementation(fetchMock)

    render(<WorkerProfilesPanel venueId="v1" venues={VENUES} onClose={() => {}} />)
    await screen.findByText('TASKS ONLY')
    expect(await screen.findByText('1 NEW WORKER PERMISSION — REVIEW')).toBeTruthy()
    expect(screen.getByText(/KITCHEN — VIEW THE KITCHEN PASS/)).toBeTruthy()
    expect(screen.getByText(/NOT IN: TASKS ONLY/)).toBeTruthy()
    expect(document.body.textContent).toContain('UNASSIGNED STAFF (LEGACY DEFAULT) GET THEM AUTOMATICALLY')

    fireEvent.click(screen.getByText('MARK REVIEWED'))
    await waitFor(() => {
      const postCall = fetchMock.mock.calls.find(
        ([u, init]) =>
          String(u).includes('/api/admin/worker-profiles/review') && (init as RequestInit)?.method === 'POST',
      )
      expect(postCall).toBeDefined()
      expect(JSON.parse(String((postCall![1] as RequestInit).body))).toEqual({ venueId: 'v1' })
    })
    await waitFor(() => expect(screen.queryByText(/NEW WORKER PERMISSION/)).toBeNull())
  })
})
