import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  meetingActionVenueId: vi.fn(),
  makeTaskFromMeetingAction: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({ guardAccess: mocks.guardAccess }))
vi.mock('@/lib/meeting-actions.server', () => ({
  meetingActionVenueId: mocks.meetingActionVenueId,
  makeTaskFromMeetingAction: mocks.makeTaskFromMeetingAction,
}))

import { POST } from './route'

function session(role: 'ADMIN' | 'MANAGER', homeVenueId: string) {
  return { user: { id: 'staff-1', role, venueId: homeVenueId, availableVenueIds: [homeVenueId] } }
}

function request(): NextRequest {
  return {
    nextUrl: new URL('http://localhost/api/admin/meeting-actions/a1/task'),
    cookies: { get: () => undefined },
    json: async () => ({}),
  } as unknown as NextRequest
}

const params = { params: { id: 'a1' } }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'v1'))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.meetingActionVenueId.mockResolvedValue('v1')
  mocks.makeTaskFromMeetingAction.mockResolvedValue({ ok: true, value: { taskId: 'task-1' } })
})

describe('POST /api/admin/meeting-actions/[id]/task', () => {
  it('requires BOTH the meetings-manage and task-create grants', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect((await POST(request(), params)).status).toBe(401)

    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1'))
    mocks.guardAccess.mockResolvedValueOnce(null).mockResolvedValueOnce({ status: 403 })
    expect((await POST(request(), params)).status).toBe(403)
    expect(mocks.makeTaskFromMeetingAction).not.toHaveBeenCalled()

    mocks.guardAccess.mockResolvedValueOnce({ status: 403 }).mockResolvedValueOnce(null)
    expect((await POST(request(), params)).status).toBe(403)
  })

  it('creates the task and returns it', async () => {
    const res = await POST(request(), params)
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({ taskId: 'task-1' })
    expect(mocks.makeTaskFromMeetingAction).toHaveBeenCalledWith('a1')
  })

  it('403s another venue, 404s a missing action and passes a 409 through', async () => {
    mocks.meetingActionVenueId.mockResolvedValue('v2')
    expect((await POST(request(), params)).status).toBe(403)

    mocks.meetingActionVenueId.mockResolvedValue(null)
    expect((await POST(request(), params)).status).toBe(404)

    mocks.meetingActionVenueId.mockResolvedValue('v1')
    mocks.makeTaskFromMeetingAction.mockResolvedValue({ ok: false, status: 409, error: 'TASK ALREADY LINKED' })
    const res = await POST(request(), params)
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'TASK ALREADY LINKED' })
  })
})
