import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))
import { NextRequest } from 'next/server'

const { getWorkerSession, reopenNotRequiredGroup } = vi.hoisted(() => ({
  getWorkerSession: vi.fn(),
  reopenNotRequiredGroup: vi.fn(),
}))

vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@/lib/task-groups.server', () => ({ reopenNotRequiredGroup }))

import { POST } from './route'

const req = (body: unknown) =>
  ({
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body,
  }) as unknown as NextRequest

describe('POST /api/worker/checklists/[id]/not-required/reopen', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getWorkerSession.mockResolvedValue({ staffId: 'st1', venueId: 'v1', departmentId: 'd1' })
  })

  it('returns 401 without a worker session', async () => {
    getWorkerSession.mockResolvedValue(null)

    const res = await POST(req({ groupLabel: 'OUTSIDE' }), { params: { id: 'c1' } })

    expect(res.status).toBe(401)
    expect(reopenNotRequiredGroup).not.toHaveBeenCalled()
  })

  it('delegates the group and returns the reopened count / untouched task ids', async () => {
    reopenNotRequiredGroup.mockResolvedValue({
      ok: true,
      reopened: 1,
      untouched: ['t2'],
    })

    const res = await POST(req({ groupLabel: 'outside' }), { params: { id: 'c1' } })

    expect(reopenNotRequiredGroup).toHaveBeenCalledWith({
      staffId: 'st1',
      venueId: 'v1',
      departmentId: 'd1',
      checklistId: 'c1',
      groupLabel: 'outside',
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ reopened: 1, untouched: ['t2'] })
  })

  it('passes an error status through and defaults a missing label to blank', async () => {
    reopenNotRequiredGroup.mockResolvedValue({ ok: false, status: 404, error: 'Not found' })

    const res = await POST(req({}), { params: { id: 'c1' } })

    expect(reopenNotRequiredGroup).toHaveBeenCalledWith(expect.objectContaining({ groupLabel: '' }))
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Not found' })
  })
})
