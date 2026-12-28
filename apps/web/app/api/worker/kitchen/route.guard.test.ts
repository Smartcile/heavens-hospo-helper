import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getWorkerSession: vi.fn(),
  workerProfileAllows: vi.fn(),
  prisma: {
    venue: { findUnique: vi.fn() },
    wooOrder: { findMany: vi.fn() },
    floorPlanSetup: { findMany: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
  },
}))

vi.mock('@/lib/worker-session', () => ({ getWorkerSession: mocks.getWorkerSession }))
vi.mock('@/lib/worker-access.server', () => ({
  workerProfileAllows: mocks.workerProfileAllows,
}))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))

import { GET } from './route'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getWorkerSession.mockResolvedValue({
    staffId: 's1',
    venueId: 'v1',
    departmentId: null,
    firstName: 'ALEX',
    role: 'STAFF',
    expiresAt: 0,
  })
  mocks.workerProfileAllows.mockResolvedValue(true)
  mocks.prisma.venue.findUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
  mocks.prisma.wooOrder.findMany.mockResolvedValue([])
  mocks.prisma.floorPlanSetup.findMany.mockResolvedValue([])
  mocks.prisma.staff.findMany.mockResolvedValue([])
})

describe('GET /api/worker/kitchen route guard (#450)', () => {
  it('returns 401 without a worker session', async () => {
    mocks.getWorkerSession.mockResolvedValueOnce(null)
    expect((await GET()).status).toBe(401)
    expect(mocks.workerProfileAllows).not.toHaveBeenCalled()
  })

  it('allows a default worker (no profile assignment / legacy allow)', async () => {
    const res = await GET()
    expect(res.status).toBe(200)
    expect(mocks.workerProfileAllows).toHaveBeenCalledWith(
      expect.objectContaining({ staffId: 's1' }),
      'worker.kitchen.view',
    )
    expect(mocks.prisma.wooOrder.findMany).toHaveBeenCalled()
  })

  it('returns 403 ACCESS DENIED when the assigned profile excludes the kitchen', async () => {
    mocks.workerProfileAllows.mockResolvedValueOnce(false)
    const res = await GET()
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({
      error: 'ACCESS DENIED',
      requiredKey: 'worker.kitchen.view',
    })
    expect(mocks.prisma.wooOrder.findMany).not.toHaveBeenCalled()
  })
})
