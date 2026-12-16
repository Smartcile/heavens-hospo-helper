import { describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))

const { getWorkerSession, workerStaffBreachAccess } = vi.hoisted(() => ({
  getWorkerSession: vi.fn(),
  workerStaffBreachAccess: vi.fn(),
}))

vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@/lib/worker-staff-breach-access.server', () => ({ workerStaffBreachAccess }))

import { GET } from './route'

describe('GET /api/worker/breaches/access', () => {
  it('returns the resolved access payload', async () => {
    getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'v1', role: 'MANAGER' })
    workerStaffBreachAccess.mockResolvedValue({
      allowed: true,
      canViewAll: true,
      canCreate: true,
      canResolve: true,
      hasOwnRecord: false,
    })
    const data = await (await GET()).json()
    expect(data).toEqual({
      allowed: true,
      canViewAll: true,
      canCreate: true,
      canResolve: true,
      hasOwnRecord: false,
    })
  })

  it('returns the denied payload without a session', async () => {
    getWorkerSession.mockResolvedValue(null)
    workerStaffBreachAccess.mockResolvedValue({
      allowed: false,
      canViewAll: false,
      canCreate: false,
      canResolve: false,
      hasOwnRecord: false,
    })
    const data = await (await GET()).json()
    expect(data.allowed).toBe(false)
    expect(workerStaffBreachAccess).toHaveBeenCalledWith(null)
  })
})
