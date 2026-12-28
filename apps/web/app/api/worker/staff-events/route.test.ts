import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockNoStaffAccess, mockStaffWithAccess } from '@/test-helpers/access'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))
import { NextRequest } from 'next/server'

const { prisma, getWorkerSession, workerNoticeAccess, validateNoticeTargets } = vi.hoisted(() => ({
  prisma: {
    staff: { findUnique: vi.fn(), count: vi.fn(), findMany: vi.fn() },
    venue: { findUnique: vi.fn() },
    staffEvent: { findMany: vi.fn(), create: vi.fn() },
    staffEventInvite: { findMany: vi.fn(), updateMany: vi.fn(), upsert: vi.fn() },
    notice: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    $transaction: vi.fn(),
  },
  getWorkerSession: vi.fn(),
  workerNoticeAccess: vi.fn(),
  validateNoticeTargets: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@/lib/worker-notice-access.server', () => ({ workerNoticeAccess }))
vi.mock('@/lib/notice-audiences.server', () => ({ validateNoticeTargets }))

import { GET, POST } from './route'

const session = { staffId: 'staff1', venueId: 'v1', firstName: 'ALEX', role: 'MANAGER', departmentId: null }
const fullAccess = { canView: true, canPost: true, canDelete: true }
const viewOnly = { canView: true, canPost: false, canDelete: false }

const created = {
  id: 'e1', venueId: 'v1', title: 'TEAM BRIEFING', description: null, location: 'ROOM',
  startsAt: new Date('2026-11-12T18:00:00Z'), endsAt: new Date('2026-11-12T20:00:00Z'),
  allDay: false, attendanceRequired: true, status: 'PUBLISHED',
}

function postReq(body: unknown) {
  return { json: async () => body } as unknown as NextRequest
}

function body(overrides: Record<string, unknown> = {}) {
  return {
    venueId: 'other',
    title: 'Team briefing',
    date: '2026-11-12',
    startTime: '18:00',
    endTime: '20:00',
    attendanceRequired: true,
    allowMaybe: true,
    audiences: [{ kind: 'DEPARTMENT', targetId: 'kitchen' }],
    staffIds: ['b'],
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  getWorkerSession.mockResolvedValue(session)
  workerNoticeAccess.mockResolvedValue(fullAccess)
  validateNoticeTargets.mockResolvedValue(null)
  prisma.venue.findUnique.mockResolvedValue({ noticeResponseVisibility: null })
  prisma.staff.findUnique.mockResolvedValue(mockStaffWithAccess(['team.staff.view']))
  prisma.staff.count.mockResolvedValue(1)
  prisma.staff.findMany.mockResolvedValue([
    { id: 'a', departmentId: 'kitchen', sections: [], positions: [] },
    { id: 'b', departmentId: 'bar', sections: [], positions: [] },
  ])
  prisma.staffEvent.findMany.mockResolvedValue([])
  prisma.staffEvent.create.mockResolvedValue(created)
  prisma.staffEventInvite.findMany.mockResolvedValue([])
  prisma.staffEventInvite.updateMany.mockResolvedValue({ count: 0 })
  prisma.staffEventInvite.upsert.mockResolvedValue({})
  prisma.notice.findUnique.mockResolvedValue(null)
  prisma.notice.create.mockResolvedValue({})
  prisma.notice.update.mockResolvedValue({})
  prisma.$transaction.mockImplementation(async (fn: (tx: typeof prisma) => unknown) => fn(prisma))
})

describe('GET /api/worker/staff-events', () => {
  it('401s without a worker session', async () => {
    getWorkerSession.mockResolvedValue(null)
    expect((await GET()).status).toBe(401)
  })

  it('requires notices.notices.view', async () => {
    workerNoticeAccess.mockResolvedValue({ canView: false, canPost: false, canDelete: false })
    expect((await GET()).status).toBe(403)
    expect(prisma.staffEvent.findMany).not.toHaveBeenCalled()
  })

  it('lists the session venue only and includes RSVP counts for a manager', async () => {
    workerNoticeAccess.mockResolvedValue(viewOnly)
    prisma.staffEvent.findMany.mockResolvedValue([
      {
        ...created,
        allowMaybe: true, requireDeclineReason: false, responseDeadline: null, notes: null,
        reminderSentAt: null,
        audiences: [{ kind: 'DEPARTMENT', targetId: 'kitchen' }],
        invites: [{ response: 'ACCEPTED' }, { response: 'PENDING' }],
      },
    ])
    const data = await (await GET()).json()
    expect(prisma.staffEvent.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ venueId: 'v1', deletedAt: null }),
    }))
    expect(data.canViewResponses).toBe(true) // MANAGER defaults on
    expect(data.events[0].attendance).toMatchObject({ accepted: 1, pending: 1, total: 2 })
  })

  it('strips the RSVP count for STAFF while keeping the event manageable', async () => {
    getWorkerSession.mockResolvedValue({ ...session, role: 'STAFF' })
    prisma.staff.findUnique.mockResolvedValue(mockNoStaffAccess())
    workerNoticeAccess.mockResolvedValue(viewOnly)
    prisma.staffEvent.findMany.mockResolvedValue([
      { ...created, allowMaybe: true, requireDeclineReason: false, responseDeadline: null, notes: null, reminderSentAt: null, audiences: [], invites: [{ response: 'ACCEPTED' }] },
    ])
    const data = await (await GET()).json()
    expect(data.canViewResponses).toBe(false)
    expect(data.events[0].attendance).toBeUndefined()
    expect(data.events[0].inviteCount).toBe(1)
  })
})

describe('POST /api/worker/staff-events', () => {
  it('requires notices.notices.post', async () => {
    workerNoticeAccess.mockResolvedValue(viewOnly)
    const res = await POST(postReq(body()))
    expect(res.status).toBe(403)
    expect(prisma.staffEvent.create).not.toHaveBeenCalled()
  })

  it('forces the session venue, validates targets and publishes with invites plus the notice', async () => {
    const res = await POST(postReq(body()))
    expect(res.status).toBe(201)
    expect(validateNoticeTargets).toHaveBeenCalledWith('v1', null, [{ kind: 'DEPARTMENT', targetId: 'kitchen' }])
    expect(prisma.staffEvent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        venueId: 'v1',
        status: 'PUBLISHED',
        createdById: 'staff1',
        audiences: { create: [{ kind: 'DEPARTMENT', targetId: 'kitchen' }] },
      }),
    }))
    // KITCHEN reaches a; explicit person b is added.
    expect(prisma.staffEventInvite.upsert).toHaveBeenCalledTimes(2)
    expect(prisma.notice.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        staffEventId: 'e1',
        priority: 'IMPORTANT',
        pinned: true,
        requiresAck: false,
      }),
    }))
  })

  it('keeps a draft private: invites stored, no notice sent', async () => {
    prisma.staffEvent.create.mockResolvedValue({ ...created, status: 'DRAFT' })
    const res = await POST(postReq(body({ publish: false })))
    expect(res.status).toBe(201)
    expect(prisma.staffEvent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'DRAFT' }),
    }))
    expect(prisma.staffEventInvite.upsert).toHaveBeenCalledTimes(2)
    expect(prisma.notice.create).not.toHaveBeenCalled()
  })

  it('rejects an audience target that belongs to another venue', async () => {
    validateNoticeTargets.mockResolvedValue('A TARGETED DEPARTMENT DOES NOT BELONG TO THIS VENUE')
    const res = await POST(postReq(body()))
    expect(res.status).toBe(422)
    expect(prisma.staffEvent.create).not.toHaveBeenCalled()
  })

  it('rejects an explicit invitee who is not active staff at the venue', async () => {
    prisma.staff.count.mockResolvedValue(0)
    const res = await POST(postReq(body()))
    expect(res.status).toBe(400)
    expect(prisma.staffEvent.create).not.toHaveBeenCalled()
  })

  it('rejects invalid times', async () => {
    const res = await POST(postReq(body({ endTime: '' })))
    expect(res.status).toBe(400)
    expect(prisma.staffEvent.create).not.toHaveBeenCalled()
  })
})
