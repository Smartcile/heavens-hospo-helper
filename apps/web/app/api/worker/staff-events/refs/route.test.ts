import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))

const { prisma, getWorkerSession, workerNoticeAccess } = vi.hoisted(() => ({
  prisma: {
    department: { findMany: vi.fn() },
    section: { findMany: vi.fn() },
    position: { findMany: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
  },
  getWorkerSession: vi.fn(),
  workerNoticeAccess: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@/lib/worker-notice-access.server', () => ({ workerNoticeAccess }))

import { GET } from './route'

beforeEach(() => {
  vi.clearAllMocks()
  getWorkerSession.mockResolvedValue({ staffId: 'staff1', venueId: 'v1', role: 'MANAGER' })
  workerNoticeAccess.mockResolvedValue({ canView: true, canPost: true, canDelete: true })
  prisma.department.findMany.mockResolvedValue([{ id: 'kitchen', name: 'KITCHEN' }])
  prisma.section.findMany.mockResolvedValue([{ id: 'pass', name: 'PASS' }])
  prisma.position.findMany.mockResolvedValue([{ id: 'chef', name: 'CHEF' }])
  prisma.staff.findMany.mockResolvedValue([
    { id: 's1', firstName: 'JANE', lastName: 'DOE', departmentId: 'kitchen', sections: [], positions: [] },
  ])
})

describe('GET /api/worker/staff-events/refs', () => {
  it('401s without a worker session', async () => {
    getWorkerSession.mockResolvedValue(null)
    expect((await GET()).status).toBe(401)
  })

  it('requires notices.notices.view', async () => {
    workerNoticeAccess.mockResolvedValue({ canView: false, canPost: false, canDelete: false })
    expect((await GET()).status).toBe(403)
    expect(prisma.department.findMany).not.toHaveBeenCalled()
  })

  it('returns venue-scoped departments, sections, roles and active staff', async () => {
    const res = await GET()
    const data = await res.json()
    expect(res.status).toBe(200)
    expect(prisma.department.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ venueId: 'v1', deletedAt: null }),
    }))
    expect(prisma.staff.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ venueId: 'v1', deletedAt: null, isActive: true }),
    }))
    expect(data.departments).toEqual([{ id: 'kitchen', name: 'KITCHEN' }])
    expect(data.staff[0]).toMatchObject({ id: 's1', firstName: 'JANE' })
  })
})
