import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))
import { NextRequest } from 'next/server'

const { getWorkerSession, workerStaffBreachAccess, acknowledgeStaffBreach, transitionStaffBreach } =
  vi.hoisted(() => ({
    getWorkerSession: vi.fn(),
    workerStaffBreachAccess: vi.fn(),
    acknowledgeStaffBreach: vi.fn(),
    transitionStaffBreach: vi.fn(),
  }))

vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@/lib/worker-staff-breach-access.server', () => ({ workerStaffBreachAccess }))
vi.mock('@/lib/staff-breach.server', () => ({ acknowledgeStaffBreach, transitionStaffBreach }))

import { PATCH } from './route'

const params = { params: { id: 'b1' } }
const req = (body: unknown) => ({ json: async () => body } as unknown as NextRequest)

beforeEach(() => {
  vi.clearAllMocks()
  getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'v1', role: 'STAFF' })
  workerStaffBreachAccess.mockResolvedValue({
    allowed: true,
    canViewAll: false,
    canCreate: false,
    canResolve: false,
    hasOwnRecord: true,
  })
  acknowledgeStaffBreach.mockResolvedValue({ ok: true, breach: { id: 'b1' }, already: false })
  transitionStaffBreach.mockResolvedValue({ ok: true, breach: { id: 'b1', status: 'RESOLVED' } })
})

describe('PATCH /api/worker/breaches/[id]', () => {
  it('requires a session', async () => {
    getWorkerSession.mockResolvedValue(null)
    expect((await PATCH(req({ action: 'ACK' }), params)).status).toBe(401)
  })

  it('lets the subject acknowledge without the resolve grant', async () => {
    const res = await PATCH(req({ action: 'ACK' }), params)
    expect(res.status).toBe(200)
    expect(acknowledgeStaffBreach).toHaveBeenCalledWith({
      id: 'b1',
      venueId: 'v1',
      staffId: 's1',
    })
    expect(workerStaffBreachAccess).not.toHaveBeenCalled()
  })

  it('passes an ACK 404 through (not your record)', async () => {
    acknowledgeStaffBreach.mockResolvedValue({ ok: false, status: 404, error: 'BREACH NOT FOUND' })
    expect((await PATCH(req({ action: 'ACK' }), params)).status).toBe(404)
  })

  it('refuses RESOLVE without the resolve grant', async () => {
    const res = await PATCH(req({ action: 'RESOLVE', note: 'DONE' }), params)
    expect(res.status).toBe(403)
    expect(transitionStaffBreach).not.toHaveBeenCalled()
  })

  it('resolves when the manager has the grant, passing the note', async () => {
    workerStaffBreachAccess.mockResolvedValue({
      allowed: true,
      canViewAll: true,
      canCreate: true,
      canResolve: true,
      hasOwnRecord: false,
    })
    const res = await PATCH(req({ action: 'RESOLVE', note: 'TRAINED' }), params)
    expect(res.status).toBe(200)
    expect(transitionStaffBreach).toHaveBeenCalledWith({
      id: 'b1',
      venueId: 'v1',
      action: 'RESOLVE',
      byId: 's1',
      note: 'TRAINED',
    })
  })

  it('rejects an unknown action', async () => {
    expect((await PATCH(req({ action: 'DELETE' }), params)).status).toBe(400)
  })

  it('passes a transition 409 through', async () => {
    workerStaffBreachAccess.mockResolvedValue({
      allowed: true,
      canViewAll: true,
      canCreate: true,
      canResolve: true,
      hasOwnRecord: false,
    })
    transitionStaffBreach.mockResolvedValue({ ok: false, status: 409, error: 'THIS BREACH IS ALREADY OPEN' })
    expect((await PATCH(req({ action: 'REOPEN' }), params)).status).toBe(409)
  })
})
