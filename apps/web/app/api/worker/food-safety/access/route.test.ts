import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getWorkerSession: vi.fn(),
  requireWorkerKey: vi.fn(),
  workerFoodSafetyAccessForVenue: vi.fn(),
}))

vi.mock('@/lib/worker-session', () => ({ getWorkerSession: mocks.getWorkerSession }))
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: mocks.requireWorkerKey }))
vi.mock('@/lib/food-safety-records.server', () => ({
  workerFoodSafetyAccessForVenue: mocks.workerFoodSafetyAccessForVenue,
}))

import { GET } from './route'

const session = {
  staffId: 'st1',
  venueId: 'v1',
  departmentId: null,
  firstName: 'ALEX',
  role: 'STAFF',
  expiresAt: 0,
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getWorkerSession.mockResolvedValue(session)
  mocks.requireWorkerKey.mockResolvedValue(null)
  mocks.workerFoodSafetyAccessForVenue.mockResolvedValue({ enabled: true, today: '2026-12-15' })
})

describe('GET /api/worker/food-safety/access', () => {
  it('401s without a session and passes through a profile denial', async () => {
    mocks.getWorkerSession.mockResolvedValue(null)
    expect((await GET()).status).toBe(401)
    expect(mocks.requireWorkerKey).toHaveBeenCalledWith(null, 'worker.food-safety.view')

    mocks.requireWorkerKey.mockResolvedValue(
      NextResponse.json({ error: 'ACCESS DENIED' }, { status: 403 }),
    )
    const denied = await GET()
    expect(denied.status).toBe(403)
    expect(mocks.workerFoodSafetyAccessForVenue).not.toHaveBeenCalled()
  })

  it('returns the venue toggle for this worker session venue', async () => {
    expect(await (await GET()).json()).toEqual({ enabled: true })
    expect(mocks.workerFoodSafetyAccessForVenue).toHaveBeenCalledWith('v1')

    mocks.workerFoodSafetyAccessForVenue.mockResolvedValue({ enabled: false, today: '2026-12-15' })
    expect(await (await GET()).json()).toEqual({ enabled: false })
  })
})
