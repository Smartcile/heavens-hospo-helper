import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getWorkerSession: vi.fn(),
  requireWorkerKey: vi.fn(),
  createStaffCall: vi.fn(),
}))

vi.mock('@/lib/worker-session', () => ({ getWorkerSession: mocks.getWorkerSession }))
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: mocks.requireWorkerKey }))
vi.mock('@/lib/staff-calls.server', () => ({ createStaffCall: mocks.createStaffCall }))

import { POST } from './route'

const session = { staffId: 'caller1', venueId: 'v1', departmentId: null, firstName: 'CAL', expiresAt: Date.now() + 60_000 }

function request(body: unknown): Request {
  return new Request('http://x/api/worker/staff-directory/target1/calls', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

const call = {
  id: 'c1',
  staffId: 'target1',
  calledById: 'caller1',
  calledByName: 'CAL LER',
  calledAt: '2026-12-18T09:30:00.000Z',
  note: 'Rang about shift',
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getWorkerSession.mockResolvedValue(session)
  mocks.requireWorkerKey.mockResolvedValue(null)
  mocks.createStaffCall.mockResolvedValue({ ok: true, call })
})

describe('POST /api/worker/staff-directory/[id]/calls', () => {
  it('401s without a session and guards with worker.team.call', async () => {
    mocks.getWorkerSession.mockResolvedValue(null)
    mocks.requireWorkerKey.mockResolvedValue(
      NextResponse.json({ error: 'Unauthorized' }, { status: 401 }),
    )
    const res = await POST(request({}), { params: { id: 'target1' } })
    expect(res.status).toBe(401)
    expect(mocks.requireWorkerKey).toHaveBeenCalledWith(null, 'worker.team.call')
    expect(mocks.createStaffCall).not.toHaveBeenCalled()
  })

  it('403s when the profile excludes worker.team.call', async () => {
    mocks.requireWorkerKey.mockResolvedValue(
      NextResponse.json({ error: 'ACCESS DENIED', requiredKey: 'worker.team.call' }, { status: 403 }),
    )
    const res = await POST(request({}), { params: { id: 'target1' } })
    expect(res.status).toBe(403)
    expect(mocks.requireWorkerKey).toHaveBeenCalledWith(session, 'worker.team.call')
    expect(mocks.createStaffCall).not.toHaveBeenCalled()
  })

  it('creates with session venue/caller and ignores body venue/caller overrides', async () => {
    const res = await POST(
      request({
        calledAt: '2026-12-18T09:30:00.000Z',
        note: 'Rang about shift',
        venueId: 'other-venue',
        calledById: 'someone-else',
        staffId: 'someone-else',
      }),
      { params: { id: 'target1' } },
    )
    expect(res.status).toBe(201)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual(call)
    expect(mocks.createStaffCall).toHaveBeenCalledWith({
      venueId: 'v1',
      calledById: 'caller1',
      staffId: 'target1',
      calledAt: '2026-12-18T09:30:00.000Z',
      note: 'Rang about shift',
    })
  })

  it('404s when the target is outside the venue scope', async () => {
    mocks.createStaffCall.mockResolvedValue({ ok: false, status: 404, error: 'STAFF NOT FOUND' })
    const res = await POST(request({}), { params: { id: 'other' } })
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'STAFF NOT FOUND' })
  })

  it('422s on invalid JSON/body and validation errors', async () => {
    const badJson = await POST(request('{not-json'), { params: { id: 'target1' } })
    expect(badJson.status).toBe(422)
    const badBody = await POST(request('[]'), { params: { id: 'target1' } })
    expect(badBody.status).toBe(422)
    expect(mocks.createStaffCall).not.toHaveBeenCalled()

    mocks.createStaffCall.mockResolvedValue({ ok: false, status: 422, error: 'NOTE MUST BE 500 CHARACTERS OR LESS' })
    const res = await POST(request({ note: 'x' }), { params: { id: 'target1' } })
    expect(res.status).toBe(422)
    expect(await res.json()).toEqual({ error: 'NOTE MUST BE 500 CHARACTERS OR LESS' })
  })
})
