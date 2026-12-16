import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))

const { prisma, getWorkerSession, workerNoticeAccess } = vi.hoisted(() => ({
  prisma: {
    staffEvent: { findFirst: vi.fn(), update: vi.fn() },
    staffEventInvite: { updateMany: vi.fn() },
  },
  getWorkerSession: vi.fn(),
  workerNoticeAccess: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@/lib/worker-notice-access.server', () => ({ workerNoticeAccess }))

import { POST } from './route'

const params = { params: { id: 'e1' } }
const fullAccess = { canView: true, canPost: true, canDelete: true }

beforeEach(() => {
  vi.clearAllMocks()
  getWorkerSession.mockResolvedValue({ staffId: 'm1', venueId: 'v1', role: 'MANAGER' })
  workerNoticeAccess.mockResolvedValue(fullAccess)
  prisma.staffEvent.findFirst.mockResolvedValue({ id: 'e1', status: 'PUBLISHED' })
  prisma.staffEventInvite.updateMany.mockResolvedValue({ count: 2 })
  prisma.staffEvent.update.mockResolvedValue({})
})

describe('POST /api/worker/staff-events/[id]/remind', () => {
  it('401s without a worker session', async () => {
    getWorkerSession.mockResolvedValue(null)
    expect((await POST({} as never, params)).status).toBe(401)
  })

  it('requires notices.notices.post', async () => {
    workerNoticeAccess.mockResolvedValue({ canView: true, canPost: false, canDelete: false })
    expect((await POST({} as never, params)).status).toBe(403)
  })

  it('only reminds for an event in the session venue (cross-venue is 404)', async () => {
    prisma.staffEvent.findFirst.mockResolvedValueOnce(null)
    expect((await POST({} as never, params)).status).toBe(404)
    expect(prisma.staffEvent.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'e1', venueId: 'v1', deletedAt: null }),
    }))
  })

  it('refuses a draft', async () => {
    prisma.staffEvent.findFirst.mockResolvedValueOnce({ id: 'e1', status: 'DRAFT' })
    const res = await POST({} as never, params)
    expect(res.status).toBe(409)
    expect(prisma.staffEventInvite.updateMany).not.toHaveBeenCalled()
  })

  it('stamps the event and every pending invite', async () => {
    const res = await POST({} as never, params)
    const data = await res.json()
    expect(res.status).toBe(200)
    expect(prisma.staffEventInvite.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { staffEventId: 'e1', deletedAt: null, response: 'PENDING' },
      data: expect.objectContaining({ reminderSentAt: expect.any(Date) }),
    }))
    expect(prisma.staffEvent.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'e1' },
      data: expect.objectContaining({ reminderSentAt: expect.any(Date) }),
    }))
    expect(data.reminded).toBe(2)
  })
})
