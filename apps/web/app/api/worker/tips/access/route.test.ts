import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))

const { getWorkerSession, workerTipsAccess } = vi.hoisted(() => ({
  getWorkerSession: vi.fn(),
  workerTipsAccess: vi.fn(),
}))
vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@/lib/worker-tips-access.server', () => ({ workerTipsAccess }))

import { GET } from './route'

beforeEach(() => vi.clearAllMocks())

describe('GET /api/worker/tips/access', () => {
  it('returns the three additive capabilities', async () => {
    getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'v1', role: 'MANAGER' })
    workerTipsAccess.mockResolvedValue({ allowed: true, canApprove: true, canIssue: false })
    expect(await (await GET()).json()).toEqual({
      allowed: true,
      canApprove: true,
      canIssue: false,
    })
  })

  it('denies floor staff and signed-out sessions', async () => {
    workerTipsAccess.mockResolvedValue({ allowed: false, canApprove: false, canIssue: false })
    expect(await (await GET()).json()).toEqual({
      allowed: false,
      canApprove: false,
      canIssue: false,
    })
    getWorkerSession.mockResolvedValue(null)
    expect(await (await GET()).json()).toEqual({
      allowed: false,
      canApprove: false,
      canIssue: false,
    })
  })
})
