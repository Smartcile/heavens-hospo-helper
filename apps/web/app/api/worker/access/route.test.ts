import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getWorkerSession: vi.fn(),
  resolveWorkerAccessForSession: vi.fn(),
}))

vi.mock('@/lib/worker-session', () => ({ getWorkerSession: mocks.getWorkerSession }))
vi.mock('@/lib/worker-access.server', () => ({
  resolveWorkerAccessForSession: mocks.resolveWorkerAccessForSession,
}))

import { GET } from './route'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getWorkerSession.mockResolvedValue({
    staffId: 's1',
    venueId: 'v1',
    departmentId: null,
    firstName: 'ALEX',
    role: 'STAFF',
    expiresAt: Date.now() + 60_000,
  })
  mocks.resolveWorkerAccessForSession.mockResolvedValue({
    allowedKeys: ['worker.tasks.view', 'worker.kitchen.view'],
    profileName: 'TASKS + KITCHEN',
    isDefault: false,
    isAdminOverride: false,
  })
})

describe('GET /api/worker/access', () => {
  it('requires a worker session', async () => {
    mocks.getWorkerSession.mockResolvedValueOnce(null)
    expect((await GET()).status).toBe(401)
    expect(mocks.resolveWorkerAccessForSession).not.toHaveBeenCalled()
  })

  it('returns the effective allowed keys, profile name and flags', async () => {
    const res = await GET()
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(await res.json()).toEqual({
      allowedKeys: ['worker.tasks.view', 'worker.kitchen.view'],
      profileName: 'TASKS + KITCHEN',
      isDefault: false,
      isAdminOverride: false,
      firstName: 'ALEX',
    })
  })

  it('reports the legacy default / admin override flags from the resolver', async () => {
    mocks.resolveWorkerAccessForSession.mockResolvedValueOnce({
      allowedKeys: ['worker.tasks.view'],
      profileName: null,
      isDefault: true,
      isAdminOverride: true,
    })
    const res = await GET()
    expect(await res.json()).toMatchObject({
      isDefault: true,
      isAdminOverride: true,
      profileName: null,
    })
  })
})
