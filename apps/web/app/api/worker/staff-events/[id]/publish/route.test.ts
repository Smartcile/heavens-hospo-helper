import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))

const { prisma, getWorkerSession, workerNoticeAccess } = vi.hoisted(() => ({
  prisma: {
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
    staffEvent: { findFirst: vi.fn(), update: vi.fn() },
    staffEventInvite: { count: vi.fn(), findMany: vi.fn(), updateMany: vi.fn(), upsert: vi.fn() },
    notice: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    $transaction: vi.fn(),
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

const existing = {
  id: 'e1', venueId: 'v1', status: 'DRAFT', title: 'TEAM BRIEFING',
  description: null, location: 'ROOM',
  startsAt: new Date('2026-11-12T18:00:00Z'), endsAt: new Date('2026-11-12T20:00:00Z'),
  allDay: false, attendanceRequired: true,
  audiences: [{ kind: 'DEPARTMENT', targetId: 'kitchen' }],
}

const updated = { ...existing, status: 'PUBLISHED' }

beforeEach(() => {
  vi.clearAllMocks()
  getWorkerSession.mockResolvedValue({ staffId: 'm1', venueId: 'v1', role: 'MANAGER' })
  workerNoticeAccess.mockResolvedValue(fullAccess)
  prisma.staff.findMany.mockResolvedValue([
    { id: 'a', departmentId: 'kitchen', sections: [], positions: [] },
  ])
  prisma.staffEvent.findFirst.mockResolvedValue(existing)
  prisma.staffEvent.update.mockResolvedValue(updated)
  prisma.staffEventInvite.count.mockResolvedValue(1)
  prisma.staffEventInvite.findMany.mockResolvedValue([])
  prisma.staffEventInvite.updateMany.mockResolvedValue({ count: 0 })
  prisma.staffEventInvite.upsert.mockResolvedValue({})
  prisma.notice.findUnique.mockResolvedValue(null)
  prisma.notice.create.mockResolvedValue({})
  prisma.notice.update.mockResolvedValue({})
  prisma.$transaction.mockImplementation(async (fn: (tx: typeof prisma) => unknown) => fn(prisma))
})

describe('POST /api/worker/staff-events/[id]/publish', () => {
  it('401s without a worker session', async () => {
    getWorkerSession.mockResolvedValue(null)
    expect((await POST({} as never, params)).status).toBe(401)
  })

  it('requires notices.notices.post', async () => {
    workerNoticeAccess.mockResolvedValue({ canView: true, canPost: false, canDelete: false })
    expect((await POST({} as never, params)).status).toBe(403)
    expect(prisma.staffEvent.findFirst).not.toHaveBeenCalled()
  })

  it('only publishes an event in the session venue (cross-venue is 404)', async () => {
    prisma.staffEvent.findFirst.mockResolvedValueOnce(null)
    expect((await POST({} as never, params)).status).toBe(404)
  })

  it('refuses a cancelled event', async () => {
    prisma.staffEvent.findFirst.mockResolvedValueOnce({ ...existing, status: 'CANCELLED' })
    expect((await POST({} as never, params)).status).toBe(409)
  })

  it('refuses an audience-less event with no invites (never a whole-venue accident)', async () => {
    prisma.staffEvent.findFirst.mockResolvedValueOnce({ ...existing, audiences: [] })
    prisma.staffEventInvite.count.mockResolvedValue(0)
    const res = await POST({} as never, params)
    expect(res.status).toBe(409)
    expect(prisma.staffEvent.update).not.toHaveBeenCalled()
  })

  it('publishes, materialises invites and sends the notice', async () => {
    const res = await POST({} as never, params)
    expect(res.status).toBe(200)
    expect(prisma.staffEvent.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'e1' },
      data: { status: 'PUBLISHED' },
    }))
    expect(prisma.staffEventInvite.upsert).toHaveBeenCalledTimes(1)
    expect(prisma.notice.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ staffEventId: 'e1', priority: 'IMPORTANT' }),
    }))
  })
})
