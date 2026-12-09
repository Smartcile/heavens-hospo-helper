import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
const { immersive } = vi.hoisted(() => ({ immersive: vi.fn() }))
vi.mock('@/components/worker/useWorkerImmersive', () => ({ useWorkerImmersive: immersive }))

import { WorkerStaffEventsPanel } from './WorkerStaffEventsPanel'

const fullAccess = { canView: true, canPost: true, canDelete: true }
const viewOnly = { canView: true, canPost: false, canDelete: false }

const event = {
  id: 'e1',
  title: 'TEAM BRIEFING',
  description: null,
  location: 'FUNCTION ROOM',
  startsAt: '2026-11-12T18:00:00.000Z',
  endsAt: '2026-11-12T20:00:00.000Z',
  allDay: false,
  attendanceRequired: true,
  allowMaybe: true,
  requireDeclineReason: false,
  responseDeadline: null,
  notes: null,
  status: 'DRAFT',
  reminderSentAt: null,
  audiences: [],
  inviteCount: 2,
  attendance: { pending: 1, accepted: 1, declined: 0, maybe: 0, total: 2, responded: 1 },
}

const refs = {
  departments: [{ id: 'kitchen', name: 'KITCHEN' }],
  sections: [{ id: 'pass', name: 'PASS' }],
  positions: [{ id: 'chef', name: 'CHEF' }],
  staff: [
    { id: 's1', firstName: 'ALEX', lastName: 'SMITH', departmentId: 'kitchen', sections: [], positions: [] },
  ],
}

interface Handler {
  status?: number
  body: unknown
}

function mockApi(handlers: Record<string, (init?: RequestInit) => Handler>) {
  const calls: { url: string; init?: RequestInit }[] = []
  vi.spyOn(global, 'fetch').mockImplementation(async (input: unknown, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, init })
    const handler = handlers[url]
    if (!handler) return { ok: true, status: 200, json: async () => ({}) } as Response
    const result = handler(init)
    return {
      ok: (result.status ?? 200) < 400,
      status: result.status ?? 200,
      json: async () => result.body,
    } as Response
  })
  return calls
}

function listHandler(overrides: Record<string, unknown> = {}) {
  return () => ({ body: { access: fullAccess, canViewResponses: true, events: [{ ...event, ...overrides }] } })
}

beforeEach(() => {
  immersive.mockClear()
  vi.stubGlobal('confirm', vi.fn(() => true))
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('WorkerStaffEventsPanel — list and actions', () => {
  it('shows a DRAFT event with its management actions but no dead ATTENDANCE action', async () => {
    mockApi({
      '/api/worker/staff-events': listHandler(),
      '/api/worker/staff-events/refs': () => ({ body: refs }),
    })
    render(<WorkerStaffEventsPanel access={fullAccess} canViewResponses />)
    await screen.findByText('TEAM BRIEFING')
    expect(screen.getByText(/1 YES/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'PUBLISH' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'EDIT' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'DELETE' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '+ NEW STAFF EVENT' })).toBeInTheDocument()
    // The attendance route only serves PUBLISHED events.
    expect(screen.queryByRole('button', { name: 'ATTENDANCE' })).not.toBeInTheDocument()
  })

  it('offers ATTENDANCE on a PUBLISHED event', async () => {
    mockApi({
      '/api/worker/staff-events': listHandler({ status: 'PUBLISHED' }),
      '/api/worker/staff-events/refs': () => ({ body: refs }),
    })
    render(<WorkerStaffEventsPanel access={fullAccess} canViewResponses />)
    await screen.findByText('TEAM BRIEFING')
    expect(screen.getByRole('button', { name: 'ATTENDANCE' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'PUBLISH' })).not.toBeInTheDocument()
  })

  it('hides the write actions without the post/delete grants', async () => {
    mockApi({
      '/api/worker/staff-events': () => ({ body: { access: viewOnly, canViewResponses: true, events: [{ ...event, status: 'PUBLISHED' }] } }),
      '/api/worker/staff-events/refs': () => ({ body: refs }),
    })
    render(<WorkerStaffEventsPanel access={viewOnly} canViewResponses />)
    await screen.findByText('TEAM BRIEFING')
    expect(screen.queryByRole('button', { name: '+ NEW STAFF EVENT' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'PUBLISH' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'EDIT' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'DELETE' })).not.toBeInTheDocument()
    // Response viewing is a role setting, not a grant.
    expect(screen.getByRole('button', { name: 'ATTENDANCE' })).toBeInTheDocument()
  })

  it('hides the attendance action when the role may not see RSVPs', async () => {
    mockApi({
      '/api/worker/staff-events': () => ({ body: { access: viewOnly, canViewResponses: false, events: [{ ...event, status: 'PUBLISHED' }] } }),
      '/api/worker/staff-events/refs': () => ({ body: refs }),
    })
    render(<WorkerStaffEventsPanel access={viewOnly} canViewResponses={false} />)
    await screen.findByText('TEAM BRIEFING')
    expect(screen.queryByRole('button', { name: 'ATTENDANCE' })).not.toBeInTheDocument()
    // The response count is stripped too; the invite count remains.
    expect(screen.queryByText(/1 YES/)).not.toBeInTheDocument()
    expect(screen.getByText('2 INVITED')).toBeInTheDocument()
  })

  it('publishes, reminds and deletes through the worker routes', async () => {
    let status = 'DRAFT'
    const calls = mockApi({
      '/api/worker/staff-events': () => ({
        body: { access: fullAccess, canViewResponses: true, events: [{ ...event, status }] },
      }),
      '/api/worker/staff-events/refs': () => ({ body: refs }),
      '/api/worker/staff-events/e1/publish': () => {
        status = 'PUBLISHED'
        return { body: { success: true } }
      },
      '/api/worker/staff-events/e1/remind': () => ({ body: { success: true } }),
      '/api/worker/staff-events/e1': () => ({ body: { success: true } }),
    })
    render(<WorkerStaffEventsPanel access={fullAccess} canViewResponses />)
    await screen.findByText('TEAM BRIEFING')

    fireEvent.click(screen.getByRole('button', { name: 'PUBLISH' }))
    await waitFor(() => expect(calls.some((c) => c.url === '/api/worker/staff-events/e1/publish')).toBe(true))

    // A published event offers the reminder while replies are outstanding.
    const remindButton = await screen.findByRole('button', { name: 'REMIND NO-REPLIES' })
    fireEvent.click(remindButton)
    await waitFor(() => expect(calls.some((c) => c.url === '/api/worker/staff-events/e1/remind')).toBe(true))

    fireEvent.click(screen.getByRole('button', { name: 'DELETE' }))
    await waitFor(() => expect(calls.some((c) => c.url === '/api/worker/staff-events/e1' && c.init?.method === 'DELETE')).toBe(true))
  })
})

describe('WorkerStaffEventsPanel — editor', () => {
  it('creates an event with the edited fields, audiences and specific people', async () => {
    const calls = mockApi({
      '/api/worker/staff-events': (init) => {
        if (init?.method === 'POST') return { status: 201, body: { event: { id: 'new' } } }
        return { body: { access: fullAccess, canViewResponses: true, events: [] } }
      },
      '/api/worker/staff-events/refs': () => ({ body: refs }),
    })
    render(<WorkerStaffEventsPanel access={fullAccess} canViewResponses />)
    await screen.findByText('NO STAFF EVENTS YET.')
    fireEvent.click(screen.getByRole('button', { name: '+ NEW STAFF EVENT' }))
    expect(screen.getByText('NEW STAFF EVENT')).toBeInTheDocument()
    expect(immersive).toHaveBeenCalledWith(true)

    fireEvent.change(screen.getByPlaceholderText('TEAM BRIEFING'), { target: { value: 'BAR MEETING' } })
    fireEvent.change(screen.getByPlaceholderText('FUNCTION ROOM / ONLINE / TBC'), { target: { value: 'BAR' } })

    // Pick a department audience.
    const selects = screen.getAllByRole('combobox')
    fireEvent.change(selects[0], { target: { value: 'DEPARTMENT' } })
    fireEvent.change(selects[1], { target: { value: 'kitchen' } })
    fireEvent.click(screen.getByRole('button', { name: '+ ADD' }))

    fireEvent.click(screen.getByRole('button', { name: 'CREATE & NOTIFY' }))

    await waitFor(() => {
      const call = calls.find((c) => c.url === '/api/worker/staff-events' && c.init?.method === 'POST')
      expect(call).toBeTruthy()
      expect(JSON.parse((call!.init?.body as string) ?? '{}')).toMatchObject({
        title: 'BAR MEETING',
        location: 'BAR',
        publish: true,
        audiences: [{ kind: 'DEPARTMENT', targetId: 'kitchen' }],
        staffIds: [],
      })
    })
  })

  it('edits an event and keeps specific people derived from the manage detail', async () => {
    const calls = mockApi({
      '/api/worker/staff-events': () => ({ body: { access: fullAccess, canViewResponses: true, events: [{ ...event, status: 'PUBLISHED' }] } }),
      '/api/worker/staff-events/refs': () => ({ body: refs }),
      '/api/worker/staff-events/e1?manage=1': () => ({
        body: {
          ...event,
          status: 'PUBLISHED',
          venueTimezone: 'Pacific/Auckland',
          canViewResponses: true,
          audiences: [],
          invites: [{ id: 'i1', staffId: 's1', staffName: 'ALEX SMITH', departmentName: 'KITCHEN', positionNames: [], response: 'ACCEPTED' }],
        },
      }),
      '/api/worker/staff-events/e1': () => ({ body: { success: true } }),
    })
    render(<WorkerStaffEventsPanel access={fullAccess} canViewResponses />)
    await screen.findByText('TEAM BRIEFING')
    fireEvent.click(screen.getByRole('button', { name: 'EDIT' }))
    await screen.findByText('EDIT STAFF EVENT')
    // Wait for the manage detail so the specific-people list is loaded.
    await screen.findByText('ALEX SMITH')

    fireEvent.change(screen.getByPlaceholderText('TEAM BRIEFING'), { target: { value: 'TEAM BRIEFING UPDATED' } })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE' }))

    await waitFor(() => {
      const call = calls.find((c) => c.url === '/api/worker/staff-events/e1' && c.init?.method === 'PUT')
      expect(call).toBeTruthy()
      expect(JSON.parse((call!.init?.body as string) ?? '{}')).toMatchObject({
        title: 'TEAM BRIEFING UPDATED',
        audiences: [],
        staffIds: ['s1'],
      })
    })
  })

  it('omits staffIds when the manage detail has not landed, so the server keeps existing invitees', async () => {
    const calls = mockApi({
      '/api/worker/staff-events': () => ({ body: { access: fullAccess, canViewResponses: true, events: [{ ...event, status: 'PUBLISHED' }] } }),
      '/api/worker/staff-events/refs': () => ({ body: refs }),
      '/api/worker/staff-events/e1?manage=1': () => ({ status: 500, body: { error: 'NOPE' } }),
      '/api/worker/staff-events/e1': () => ({ body: { success: true } }),
    })
    render(<WorkerStaffEventsPanel access={fullAccess} canViewResponses />)
    await screen.findByText('TEAM BRIEFING')
    fireEvent.click(screen.getByRole('button', { name: 'EDIT' }))
    await screen.findByText('EDIT STAFF EVENT')
    await screen.findByText(/INVITEES ARE NOT LOADED YET/)

    fireEvent.change(screen.getByPlaceholderText('TEAM BRIEFING'), { target: { value: 'TEAM BRIEFING UPDATED' } })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE' }))

    await waitFor(() => {
      const call = calls.find((c) => c.url === '/api/worker/staff-events/e1' && c.init?.method === 'PUT')
      expect(call).toBeTruthy()
      const sent = JSON.parse((call!.init?.body as string) ?? '{}')
      expect(sent).not.toHaveProperty('staffIds')
      expect(sent).toMatchObject({ title: 'TEAM BRIEFING UPDATED' })
    })
  })

  it('shows a save error from the server inline', async () => {
    mockApi({
      '/api/worker/staff-events': (init) => {
        if (init?.method === 'POST') return { status: 422, body: { error: 'A TARGETED DEPARTMENT DOES NOT BELONG TO THIS VENUE' } }
        return { body: { access: fullAccess, canViewResponses: true, events: [] } }
      },
      '/api/worker/staff-events/refs': () => ({ body: refs }),
    })
    render(<WorkerStaffEventsPanel access={fullAccess} canViewResponses />)
    await screen.findByText('NO STAFF EVENTS YET.')
    fireEvent.click(screen.getByRole('button', { name: '+ NEW STAFF EVENT' }))
    fireEvent.change(screen.getByPlaceholderText('TEAM BRIEFING'), { target: { value: 'BAR MEETING' } })
    fireEvent.click(screen.getByRole('button', { name: 'CREATE & NOTIFY' }))
    await screen.findByText('A TARGETED DEPARTMENT DOES NOT BELONG TO THIS VENUE')
  })
})

describe('WorkerStaffEventsPanel — attendance', () => {
  it('opens the shared response list with per-person answers and reasons', async () => {
    const calls = mockApi({
      '/api/worker/staff-events': listHandler({ status: 'PUBLISHED' }),
      '/api/worker/staff-events/refs': () => ({ body: refs }),
      '/api/worker/staff-events/e1/attendance': () => ({
        body: {
          id: 'e1',
          title: 'TEAM BRIEFING',
          venueTimezone: 'Pacific/Auckland',
          attendance: { pending: 0, accepted: 1, declined: 1, maybe: 0, total: 2, responded: 2 },
          invites: [
            { id: 'i1', staffName: 'ALEX SMITH', departmentName: 'BAR', positionNames: ['BARTENDER'], response: 'DECLINED', reason: 'SICK', respondedAt: '2026-11-01T00:00:00.000Z' },
            { id: 'i2', staffName: 'BEA JONES', departmentName: 'KITCHEN', positionNames: [], response: 'ACCEPTED', reason: null, respondedAt: null },
          ],
        },
      }),
    })
    render(<WorkerStaffEventsPanel access={fullAccess} canViewResponses />)
    await screen.findByText('TEAM BRIEFING')
    fireEvent.click(screen.getByRole('button', { name: 'ATTENDANCE' }))
    await screen.findByText('ALEX SMITH')
    expect(screen.getByText(/REASON: SICK/)).toBeInTheDocument()
    expect(screen.getByText('BEA JONES')).toBeInTheDocument()
    // 00:00 UTC is 13:00 the same day in Pacific/Auckland (NZDT).
    expect(screen.getByText(/RESPONDED 01-11-2026 13:00/)).toBeInTheDocument()
    expect(calls.some((c) => c.url === '/api/worker/staff-events/e1/attendance')).toBe(true)
    expect(immersive).toHaveBeenCalledWith(true)
  })
})
