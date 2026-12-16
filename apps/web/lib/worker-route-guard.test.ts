import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkerSession } from '@hospo-ops/types'

const mocks = vi.hoisted(() => ({ workerProfileAllows: vi.fn() }))
vi.mock('@/lib/worker-access.server', () => ({
  workerProfileAllows: mocks.workerProfileAllows,
}))

import { requireWorkerKey, WORKER_INFRA_ROUTE_ALLOWLIST } from './worker-route-guard'

const session: WorkerSession = {
  staffId: 's1',
  venueId: 'v1',
  departmentId: null,
  firstName: 'ALEX',
  role: 'STAFF',
  expiresAt: 0,
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.workerProfileAllows.mockResolvedValue(true)
})

describe('requireWorkerKey', () => {
  it('returns 401 without a worker session', async () => {
    const res = await requireWorkerKey(null, 'worker.tasks.view')
    expect(res?.status).toBe(401)
    expect(mocks.workerProfileAllows).not.toHaveBeenCalled()
  })

  it('returns null when the profile allows the key', async () => {
    expect(await requireWorkerKey(session, 'worker.kitchen.view')).toBeNull()
    expect(mocks.workerProfileAllows).toHaveBeenCalledWith(session, 'worker.kitchen.view')
  })

  it('returns a 403 ACCESS DENIED naming the required key when denied', async () => {
    mocks.workerProfileAllows.mockResolvedValueOnce(false)
    const res = await requireWorkerKey(session, 'worker.kitchen.view')
    expect(res?.status).toBe(403)
    expect(await res!.json()).toEqual({
      error: 'ACCESS DENIED',
      requiredKey: 'worker.kitchen.view',
    })
  })

  it('keeps infrastructure routes in the documented allowlist', () => {
    expect(WORKER_INFRA_ROUTE_ALLOWLIST).toEqual(
      expect.arrayContaining([
        'login/route.ts',
        'logout/route.ts',
        'session/route.ts',
        'session/refresh/route.ts',
        'switch/route.ts',
        'upload/route.ts',
        'upload-video/route.ts',
        'weather/route.ts',
        'access/route.ts',
      ]),
    )
  })
})
