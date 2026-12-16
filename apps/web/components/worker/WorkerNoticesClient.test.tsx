import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
const { immersive } = vi.hoisted(() => ({ immersive: vi.fn() }))
vi.mock('@/components/worker/useWorkerImmersive', () => ({ useWorkerImmersive: immersive }))

import { WorkerNoticesClient } from './WorkerNoticesClient'

const staffEvent = {
  id: 'e1',
  title: 'TEAM BRIEFING',
  description: 'Monthly all-staff briefing.',
  location: 'FUNCTION ROOM',
  startsAt: '2026-11-12T18:00:00.000Z',
  endsAt: '2026-11-12T20:00:00.000Z',
  allDay: false,
  attendanceRequired: true,
  allowMaybe: true,
  requireDeclineReason: false,
  responseDeadline: null,
  responseClosesAt: '2026-11-12T20:00:00.000Z',
  notes: null,
  organiserName: 'ADA MANAGER',
  reminderSentAt: null,
  response: 'PENDING',
  respondedAt: null,
  reason: null,
  canRespond: true,
  allowedResponses: ['ACCEPTED', 'DECLINED', 'MAYBE'],
  icsUrl: '/api/worker/staff-events/e1/ics',
}

const access = { canView: false, canPost: false, canDelete: false }
const noResponses = { noticeAcks: false, staffEventRsvps: false }
const inbox = {
  firstName: 'SAM',
  items: [],
  unackedRequired: 0,
  access,
  responseVisibility: null,
  canViewResponses: noResponses,
}

const manageOptions = {
  departments: [{ id: 'bar', name: 'BAR' }],
  sections: [{ id: 'bar-top', name: 'BAR TOP' }],
  positions: [{ id: 'bartender', name: 'BARTENDER' }],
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

beforeEach(() => {
  immersive.mockClear()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('WorkerNoticesClient — staff event branch', () => {
  it('renders the inline staff event with Accept/Decline/Maybe and no GOT IT button', async () => {
    mockApi({
      '/api/worker/notices': () => ({
        body: {
          ...inbox,
          items: [{ id: 'n1', title: 'TEAM BRIEFING', body: 'briefing', priority: 'IMPORTANT', pinned: true, requiresAck: false, acked: false, createdAt: '2026-11-01T00:00:00.000Z', staffEvent }],
        },
      }),
    })
    render(<WorkerNoticesClient />)
    await screen.findByText('TEAM BRIEFING')
    expect(screen.getByText('Monthly all-staff briefing.')).toBeInTheDocument()
    expect(screen.getByText(/RESPONSES CLOSE AT/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'ACCEPT' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'DECLINE' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'MAYBE' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'GOT IT' })).not.toBeInTheDocument()
  })

  it('posts an accept to the staff-event respond endpoint', async () => {
    const calls = mockApi({
      '/api/worker/notices': () => ({
        body: {
          ...inbox,
          items: [{ id: 'n1', title: 'TEAM BRIEFING', body: 'briefing', priority: 'IMPORTANT', pinned: true, requiresAck: false, acked: false, createdAt: '2026-11-01T00:00:00.000Z', staffEvent }],
        },
      }),
    })
    render(<WorkerNoticesClient />)
    await screen.findByText('TEAM BRIEFING')
    fireEvent.click(screen.getByRole('button', { name: 'ACCEPT' }))
    await waitFor(() => {
      const call = calls.find((c) => c.url === '/api/worker/staff-events/e1/respond')
      expect(call).toBeTruthy()
      expect(JSON.parse((call!.init?.body as string) ?? '{}')).toMatchObject({ response: 'ACCEPTED' })
    })
  })

  it('offers RESPONSES on a staff event only when the role may see RSVPs', async () => {
    const calls = mockApi({
      '/api/worker/notices': () => ({
        body: {
          ...inbox,
          canViewResponses: { noticeAcks: false, staffEventRsvps: true },
          items: [{ id: 'n1', title: 'TEAM BRIEFING', body: 'briefing', priority: 'IMPORTANT', pinned: true, requiresAck: false, acked: false, createdAt: '2026-11-01T00:00:00.000Z', staffEvent }],
        },
      }),
      '/api/worker/staff-events/e1/attendance': () => ({
        body: {
          id: 'e1',
          title: 'TEAM BRIEFING',
          attendance: { pending: 0, accepted: 1, declined: 1, maybe: 0, total: 2, responded: 2 },
          invites: [
            { id: 'i1', staffName: 'ALEX SMITH', departmentName: 'BAR', positionNames: ['BARTENDER'], response: 'DECLINED', reason: 'SICK', respondedAt: '2026-11-01T00:00:00.000Z' },
            { id: 'i2', staffName: 'BEA JONES', departmentName: 'KITCHEN', positionNames: [], response: 'ACCEPTED', reason: null, respondedAt: null },
          ],
        },
      }),
    })
    render(<WorkerNoticesClient />)
    await screen.findByText('TEAM BRIEFING')
    fireEvent.click(screen.getByRole('button', { name: 'RESPONSES' }))
    await screen.findByText('ALEX SMITH')
    expect(screen.getByText(/REASON: SICK/)).toBeInTheDocument()
    expect(calls.some((c) => c.url === '/api/worker/staff-events/e1/attendance')).toBe(true)
  })
})

describe('WorkerNoticesClient — staff events tab', () => {
  it('hides the STAFF EVENTS tab without notices.notices.view', async () => {
    mockApi({ '/api/worker/notices': () => ({ body: inbox }) })
    render(<WorkerNoticesClient />)
    await screen.findByText('NO NOTICES RIGHT NOW.')
    expect(screen.queryByRole('button', { name: 'STAFF EVENTS' })).not.toBeInTheDocument()
  })

  it('shows the STAFF EVENTS tab with view access and opens the panel', async () => {
    const viewOnly = { canView: true, canPost: false, canDelete: false }
    const calls = mockApi({
      '/api/worker/notices': () => ({ body: { ...inbox, access: viewOnly } }),
      '/api/worker/staff-events': () => ({ body: { access: viewOnly, canViewResponses: false, events: [] } }),
      '/api/worker/staff-events/refs': () => ({ body: { departments: [], sections: [], positions: [], staff: [] } }),
    })
    render(<WorkerNoticesClient />)
    await screen.findByText('NO NOTICES RIGHT NOW.')
    fireEvent.click(screen.getByRole('button', { name: 'STAFF EVENTS' }))
    await screen.findByText('NO STAFF EVENTS YET.')
    expect(calls.some((c) => c.url === '/api/worker/staff-events')).toBe(true)
  })
})

describe('WorkerNoticesClient — notice management', () => {
  it('hides MANAGE from a worker without a notice grant', async () => {
    mockApi({ '/api/worker/notices': () => ({ body: inbox }) })
    render(<WorkerNoticesClient />)
    await screen.findByText('NO NOTICES RIGHT NOW.')
    expect(screen.queryByRole('button', { name: 'MANAGE' })).not.toBeInTheDocument()
  })

  it('shows MANAGE, the all-notices list and the editor when allowed', async () => {
    const managerAccess = { canView: true, canPost: true, canDelete: true }
    const calls = mockApi({
      '/api/worker/notices': () => ({ body: { ...inbox, access: managerAccess } }),
      '/api/worker/notices?manage=1': () => ({
        body: {
          access: managerAccess,
          responseVisibility: null,
          canViewResponses: noResponses,
          options: manageOptions,
          notices: [
            { id: 'n1', title: 'BAR MEETING', body: 'FRIDAY 3PM', priority: 'INFO', pinned: false, requiresAck: true, isActive: true, audiences: [{ kind: 'SECTION', targetId: 'bar-top' }], ackCount: 1, applicableCount: 3, createdAt: '2026-11-01T00:00:00.000Z' },
          ],
        },
      }),
      '/api/worker/notices/n1': () => ({ body: { success: true } }),
    })

    render(<WorkerNoticesClient />)
    await screen.findByText('NO NOTICES RIGHT NOW.')
    fireEvent.click(screen.getByRole('button', { name: 'MANAGE' }))
    await screen.findByText('BAR MEETING')
    expect(screen.getByText('SECTION BAR TOP')).toBeInTheDocument()
    expect(screen.getByText('READ 1/3')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'EDIT' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'DELETE' })).toBeInTheDocument()
    expect(calls.some((c) => c.url === '/api/worker/notices?manage=1')).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'EDIT' }))
    expect(screen.getByText('EDIT NOTICE')).toBeInTheDocument()
    expect(immersive).toHaveBeenCalledWith(true)
  })

  it('creates a notice with the edited fields and audiences', async () => {
    const managerAccess = { canView: true, canPost: true, canDelete: false }
    const calls = mockApi({
      '/api/worker/notices': (init) => {
        if (init?.method === 'POST') return { status: 201, body: { id: 'new' } }
        return { body: { ...inbox, access: managerAccess } }
      },
      '/api/worker/notices?manage=1': () => ({
        body: { access: managerAccess, responseVisibility: null, canViewResponses: noResponses, options: manageOptions, notices: [] },
      }),
    })

    render(<WorkerNoticesClient />)
    await screen.findByText('NO NOTICES RIGHT NOW.')
    fireEvent.click(screen.getByRole('button', { name: 'MANAGE' }))
    await screen.findByText('NO NOTICES YET.')
    fireEvent.click(screen.getByRole('button', { name: '+ NEW NOTICE' }))
    fireEvent.change(screen.getByPlaceholderText('STAFF MEETING FRIDAY 3PM'), { target: { value: 'BAR MEETING' } })
    fireEvent.change(screen.getByPlaceholderText('Details staff need to know...'), { target: { value: 'FRIDAY 3PM' } })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE' }))

    await waitFor(() => {
      const call = calls.find((c) => c.url === '/api/worker/notices' && c.init?.method === 'POST')
      expect(call).toBeTruthy()
      expect(JSON.parse((call!.init?.body as string) ?? '{}')).toMatchObject({
        title: 'BAR MEETING',
        body: 'FRIDAY 3PM',
        priority: 'INFO',
        isActive: true,
        audiences: [],
      })
    })
  })

  it('labels legacy department and recipient targeting, preserves them on edit', async () => {
    const postOnly = { canView: true, canPost: true, canDelete: false }
    const calls = mockApi({
      '/api/worker/notices': () => ({ body: { ...inbox, access: postOnly } }),
      '/api/worker/notices?manage=1': () => ({
        body: {
          access: postOnly,
          responseVisibility: null,
          canViewResponses: noResponses,
          options: manageOptions,
          notices: [
            {
              id: 'legacy', title: 'LEGACY NOTICE', body: 'OLD TARGETING', priority: 'INFO', pinned: false,
              requiresAck: false, isActive: true, departmentId: 'bar', departmentName: 'BAR', recipientCount: 2,
              audiences: [], ackCount: 0, applicableCount: 2, createdAt: '2026-11-01T00:00:00.000Z',
            },
          ],
        },
      }),
    })
    render(<WorkerNoticesClient />)
    await screen.findByText('NO NOTICES RIGHT NOW.')
    fireEvent.click(screen.getByRole('button', { name: 'MANAGE' }))
    await screen.findByText('LEGACY NOTICE')
    expect(screen.getByText('DEPARTMENT: BAR · RECIPIENTS (2)')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'EDIT' }))
    expect(screen.getByText('RECIPIENTS (2) — KEPT')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'SAVE' }))
    await waitFor(() => {
      const call = calls.find((c) => c.url === '/api/worker/notices/legacy' && c.init?.method === 'PUT')
      expect(call).toBeTruthy()
      expect(JSON.parse((call!.init?.body as string) ?? '{}')).toMatchObject({
        departmentId: 'bar',
        title: 'LEGACY NOTICE',
      })
    })
  })

  it('keeps DELETE hidden without the delete grant', async () => {
    const postOnly = { canView: true, canPost: true, canDelete: false }
    mockApi({
      '/api/worker/notices': () => ({ body: { ...inbox, access: postOnly } }),
      '/api/worker/notices?manage=1': () => ({
        body: {
          access: postOnly,
          responseVisibility: null,
          canViewResponses: noResponses,
          options: manageOptions,
          notices: [
            { id: 'n1', title: 'BAR MEETING', body: 'FRIDAY 3PM', priority: 'INFO', pinned: false, requiresAck: false, isActive: true, audiences: [], ackCount: 0, applicableCount: 3, createdAt: '2026-11-01T00:00:00.000Z' },
          ],
        },
      }),
    })
    render(<WorkerNoticesClient />)
    await screen.findByText('NO NOTICES RIGHT NOW.')
    fireEvent.click(screen.getByRole('button', { name: 'MANAGE' }))
    await screen.findByText('BAR MEETING')
    expect(screen.getByRole('button', { name: 'EDIT' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'DELETE' })).not.toBeInTheDocument()
  })

  it('opens the ack responses modal with the shared summary and per-person rows', async () => {
    const managerAccess = { canView: true, canPost: false, canDelete: false }
    mockApi({
      '/api/worker/notices': () => ({
        body: {
          ...inbox,
          access: managerAccess,
          canViewResponses: { noticeAcks: true, staffEventRsvps: false },
          items: [{ id: 'n1', title: 'BAR MEETING', body: 'FRIDAY', priority: 'INFO', pinned: false, requiresAck: true, acked: false, createdAt: '2026-11-01T00:00:00.000Z' }],
        },
      }),
      '/api/worker/notices/n1/acks': () => ({
        body: {
          title: 'BAR MEETING',
          requiresAck: true,
          applicable: 2,
          acked: 1,
          staff: [
            { id: 's1', name: 'ALEX SMITH', acked: true, ackedAt: '2026-11-01T00:00:00.000Z' },
            { id: 's2', name: 'BEA JONES', acked: false, ackedAt: null },
          ],
        },
      }),
    })

    render(<WorkerNoticesClient />)
    await screen.findByText('BAR MEETING')
    expect(screen.queryByRole('button', { name: 'GOT IT' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'RESPONSES' }))
    await screen.findByText('BEA JONES')
    expect(screen.getByText('2')).toBeInTheDocument()
    expect(screen.getByText(/NOT YET/)).toBeInTheDocument()
    expect(immersive).toHaveBeenCalledWith(true)
    expect(screen.queryByRole('button', { name: 'MANAGE' })).not.toBeInTheDocument()
  })
})
