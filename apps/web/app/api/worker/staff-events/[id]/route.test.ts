import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockNoStaffAccess, mockStaffWithAccess } from '@/test-helpers/access'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))

const { prisma, getWorkerSession, workerNoticeAccess, validateNoticeTargets } = vi.hoisted(() => ({
  prisma: {
    staff: { findUnique: vi.fn(), count: vi.fn(), findMany: vi.fn() },
    staffEvent: { findFirst: vi.fn(), update: vi.fn() },
    staffEventInvite: { findMany: vi.fn(), updateMany: vi.fn(), upsert: vi.fn() },
    notice: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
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

import { DELETE, GET, PUT } from './route'

const params = { params: { id: 'e1' } }
const getReq = (manage = false) => new Request(`http://localhost/api/worker/staff-events/e1${manage ? '?manage=1' : ''}`)
const putReq = (body: unknown) => ({ json: async () => body } as unknown as Request)
const fullAccess = { canView: true, canPost: true, canDelete: true }
const viewOnly = { canView: true, canPost: false, canDelete: false }

function event(overrides: Record<string, unknown> = {}) {
  return {
    id: 'e1', venueId: 'v1', status: 'PUBLISHED', title: 'TEAM BRIEFING', description: 'Monthly briefing',
    location: 'FUNCTION ROOM', startsAt: new Date('2026-11-12T18:00:00Z'), endsAt: new Date('2026-11-12T20:00:00Z'),
    allDay: false, attendanceRequired: true, allowMaybe: true, requireDeclineReason: false,
    responseDeadline: null, notes: null, reminderSentAt: null,
    createdBy: { firstName: 'ADA', lastName: 'MANAGER' },
    venue: { timezone: 'Pacific/Auckland', noticeResponseVisibility: null },
    invites: [
      { id: 'i1', staffId: 's1', response: 'PENDING', respondedAt: null, reason: null, reminderSentAt: null, deletedAt: null },
      { id: 'i2', staffId: 's2', response: 'ACCEPTED', respondedAt: new Date('2026-11-01T00:00:00Z'), reason: null, reminderSentAt: null, deletedAt: null },
    ],
    ...overrides,
  }
}

function manageEvent(overrides: Record<string, unknown> = {}) {
  return {
    ...event(),
    audiences: [{ kind: 'DEPARTMENT', targetId: 'kitchen' }],
    venue: { name: 'THE EATERY', timezone: 'Pacific/Auckland', noticeResponseVisibility: null },
    invites: [
      {
        id: 'i1', staffId: 's1', response: 'DECLINED', respondedAt: new Date('2026-11-01T00:00:00Z'),
        reason: 'SICK', reminderSentAt: null,
        staff: {
          id: 's1', firstName: 'ALEX', lastName: 'SMITH',
          department: { name: 'BAR' },
          positions: [{ position: { name: 'BARTENDER' } }],
        },
      },
    ],
    ...overrides,
  }
}

function body(overrides: Record<string, unknown> = {}) {
  return {
    title: 'TEAM BRIEFING',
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

const updated = {
  id: 'e1', venueId: 'v1', title: 'TEAM BRIEFING', description: null, location: 'ROOM',
  startsAt: new Date('2026-11-12T18:00:00Z'), endsAt: new Date('2026-11-12T20:00:00Z'),
  allDay: false, attendanceRequired: true, status: 'PUBLISHED',
}

beforeEach(() => {
  vi.clearAllMocks()
  getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'v1', role: 'STAFF' })
  prisma.staff.findUnique.mockResolvedValue(mockNoStaffAccess())
  workerNoticeAccess.mockResolvedValue(fullAccess)
  validateNoticeTargets.mockResolvedValue(null)
  prisma.staff.count.mockResolvedValue(1)
  prisma.staff.findMany.mockResolvedValue([
    { id: 'a', departmentId: 'kitchen', sections: [], positions: [] },
    { id: 'b', departmentId: 'bar', sections: [], positions: [] },
  ])
  prisma.staffEvent.findFirst.mockResolvedValue(event())
  prisma.staffEvent.update.mockResolvedValue(updated)
  prisma.staffEventInvite.findMany.mockResolvedValue([])
  prisma.staffEventInvite.updateMany.mockResolvedValue({ count: 0 })
  prisma.staffEventInvite.upsert.mockResolvedValue({})
  prisma.notice.findUnique.mockResolvedValue(null)
  prisma.notice.create.mockResolvedValue({})
  prisma.notice.update.mockResolvedValue({})
  prisma.notice.updateMany.mockResolvedValue({ count: 1 })
  prisma.$transaction.mockImplementation(async (fn: (tx: typeof prisma) => unknown) => fn(prisma))
})

describe('GET /api/worker/staff-events/[id] — invitee view', () => {
  it('requires a worker session', async () => {
    getWorkerSession.mockResolvedValueOnce(null)
    const res = await GET(getReq(), params)
    expect(res.status).toBe(401)
  })

  it('only reads PUBLISHED events in the worker venue', async () => {
    await GET(getReq(), params)
    expect(prisma.staffEvent.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'e1', venueId: 'v1', status: 'PUBLISHED' }),
    }))
  })

  it('hides a draft even if someone has its UUID', async () => {
    prisma.staffEvent.findFirst.mockResolvedValueOnce(null)
    const res = await GET(getReq(), params)
    expect(res.status).toBe(404)
  })

  it('refuses a person without a live invite', async () => {
    prisma.staffEvent.findFirst.mockResolvedValueOnce({ ...event(), invites: [] })
    const res = await GET(getReq(), params)
    expect(res.status).toBe(404)
  })

  it('returns the explicit deadline and the effective close time separately', async () => {
    const res = await GET(getReq(), params)
    const data = await res.json()
    expect(res.status).toBe(200)
    expect(data.responseDeadline).toBeNull()
    expect(data.responseClosesAt).toBe('2026-11-12T20:00:00.000Z')
    expect(data.response).toBe('PENDING')
    expect(data.icsUrl).toBe('/api/worker/staff-events/e1/ics')
  })

  it('hides the RSVP summary from STAFF by default', async () => {
    const data = await (await GET(getReq(), params)).json()
    expect(data.canViewResponses).toBe(false)
    expect(data.attendance).toBeUndefined()
  })

  it('includes the RSVP summary for MANAGER by default', async () => {
    getWorkerSession.mockResolvedValue({ staffId: 'm1', venueId: 'v1', role: 'MANAGER' })
    prisma.staff.findUnique.mockResolvedValue(mockStaffWithAccess(['team.staff.view']))
    prisma.staffEvent.findFirst.mockResolvedValueOnce({
      ...event(),
      invites: [
        ...event().invites,
        { id: 'i3', staffId: 'm1', response: 'ACCEPTED', respondedAt: null, reason: null, reminderSentAt: null, deletedAt: null },
      ],
    })
    const data = await (await GET(getReq(), params)).json()
    expect(data.canViewResponses).toBe(true)
    expect(data.attendance).toMatchObject({ accepted: 2, pending: 1, total: 3 })
  })

  it('includes the summary for STAFF when the venue switches that role on', async () => {
    prisma.staffEvent.findFirst.mockResolvedValueOnce({
      ...event(),
      venue: { timezone: 'Pacific/Auckland', noticeResponseVisibility: { staffEventRsvps: { STAFF: true } } },
    })
    const data = await (await GET(getReq(), params)).json()
    expect(data.canViewResponses).toBe(true)
    expect(data.attendance).toMatchObject({ accepted: 1, pending: 1, total: 2 })
  })
})

describe('GET /api/worker/staff-events/[id]?manage=1', () => {
  it('requires notices.notices.view', async () => {
    workerNoticeAccess.mockResolvedValue({ canView: false, canPost: false, canDelete: false })
    const res = await GET(getReq(true), params)
    expect(res.status).toBe(403)
    expect(prisma.staffEvent.findFirst).not.toHaveBeenCalled()
  })

  it('only reads events in the session venue (cross-venue is 404)', async () => {
    prisma.staffEvent.findFirst.mockResolvedValueOnce(null)
    const res = await GET(getReq(true), params)
    expect(res.status).toBe(404)
    expect(prisma.staffEvent.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'e1', venueId: 'v1' }),
    }))
  })

  it('returns invitee identities but strips answers when the role may not see RSVPs', async () => {
    workerNoticeAccess.mockResolvedValue(viewOnly)
    prisma.staffEvent.findFirst.mockResolvedValueOnce(manageEvent())
    const data = await (await GET(getReq(true), params)).json()
    expect(data.invites[0]).toMatchObject({ staffId: 's1', staffName: 'ALEX SMITH', departmentName: 'BAR' })
    expect(data.invites[0].response).toBeUndefined()
    expect(data.invites[0].reason).toBeUndefined()
    expect(data.attendance).toBeUndefined()
    expect(data.canViewResponses).toBe(false)
  })

  it('includes answers when the venue lets STAFF see RSVPs', async () => {
    workerNoticeAccess.mockResolvedValue(viewOnly)
    prisma.staffEvent.findFirst.mockResolvedValueOnce(manageEvent({
      venue: { name: 'THE EATERY', timezone: 'Pacific/Auckland', noticeResponseVisibility: { staffEventRsvps: { STAFF: true } } },
    }))
    const data = await (await GET(getReq(true), params)).json()
    expect(data.invites[0]).toMatchObject({ staffName: 'ALEX SMITH', response: 'DECLINED', reason: 'SICK' })
    expect(data.attendance).toMatchObject({ declined: 1, total: 1 })
  })
})

describe('PUT /api/worker/staff-events/[id]', () => {
  it('requires notices.notices.post', async () => {
    workerNoticeAccess.mockResolvedValue(viewOnly)
    const res = await PUT(putReq(body()) as never, params)
    expect(res.status).toBe(403)
    expect(prisma.staffEvent.update).not.toHaveBeenCalled()
  })

  it('only edits an event in the session venue (cross-venue is 404)', async () => {
    prisma.staffEvent.findFirst.mockResolvedValueOnce(null)
    const res = await PUT(putReq(body()) as never, params)
    expect(res.status).toBe(404)
    expect(prisma.staffEvent.update).not.toHaveBeenCalled()
  })

  it('re-materialises invites and syncs the notice for a published event', async () => {
    prisma.staffEvent.findFirst.mockResolvedValueOnce({
      id: 'e1', venueId: 'v1', status: 'PUBLISHED',
      audiences: [{ kind: 'DEPARTMENT', targetId: 'kitchen' }],
    })
    const res = await PUT(putReq(body()) as never, params)
    expect(res.status).toBe(200)
    // KITCHEN reaches a; specific person b is added.
    expect(prisma.staffEventInvite.upsert).toHaveBeenCalledTimes(2)
    expect(prisma.notice.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ staffEventId: 'e1', requiresAck: false }),
    }))
  })

  it('keeps the existing audiences when the body omits them', async () => {
    prisma.staffEvent.findFirst.mockResolvedValueOnce({
      id: 'e1', venueId: 'v1', status: 'DRAFT',
      audiences: [{ kind: 'SECTION', targetId: 'bar-top' }],
    })
    const { audiences, ...rest } = body()
    void audiences
    await PUT(putReq(rest) as never, params)
    expect(validateNoticeTargets).not.toHaveBeenCalled()
    expect(prisma.staffEvent.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ audiences: undefined }),
    }))
  })

  it('derives the specific people from existing rows when staffIds is omitted', async () => {
    // The editor omits `staffIds` until the manage detail lands, so the route
    // must keep the existing invitees instead of widening to the whole venue.
    prisma.staffEvent.findFirst.mockResolvedValueOnce({
      id: 'e1', venueId: 'v1', status: 'DRAFT', audiences: [],
    })
    prisma.staffEventInvite.findMany.mockResolvedValue([{ staffId: 'b', response: 'PENDING' }])
    const { staffIds, audiences, ...rest } = body()
    void staffIds
    void audiences

    await PUT(putReq(rest) as never, params)

    // Derived explicit ['b'] => only b is upserted (a is not added).
    expect(prisma.staffEventInvite.upsert).toHaveBeenCalledTimes(1)
    expect(prisma.staffEventInvite.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { staffEventId_staffId: { staffEventId: 'e1', staffId: 'b' } },
    }))
  })

  it('rejects an audience target from another venue', async () => {
    prisma.staffEvent.findFirst.mockResolvedValueOnce({
      id: 'e1', venueId: 'v1', status: 'DRAFT', audiences: [],
    })
    validateNoticeTargets.mockResolvedValue('A TARGETED DEPARTMENT DOES NOT BELONG TO THIS VENUE')
    const res = await PUT(putReq(body()) as never, params)
    expect(res.status).toBe(422)
    expect(prisma.staffEvent.update).not.toHaveBeenCalled()
  })

  it('rejects an invitee who is not active staff at the venue', async () => {
    prisma.staffEvent.findFirst.mockResolvedValueOnce({
      id: 'e1', venueId: 'v1', status: 'DRAFT', audiences: [],
    })
    prisma.staff.count.mockResolvedValue(0)
    const res = await PUT(putReq(body()) as never, params)
    expect(res.status).toBe(400)
    expect(prisma.staffEvent.update).not.toHaveBeenCalled()
  })
})

describe('DELETE /api/worker/staff-events/[id]', () => {
  it('requires notices.notices.delete', async () => {
    workerNoticeAccess.mockResolvedValue(viewOnly)
    const res = await DELETE({} as never, params)
    expect(res.status).toBe(403)
  })

  it('only deletes an event in the session venue (cross-venue is 404)', async () => {
    prisma.staffEvent.findFirst.mockResolvedValueOnce(null)
    const res = await DELETE({} as never, params)
    expect(res.status).toBe(404)
    expect(prisma.staffEvent.update).not.toHaveBeenCalled()
  })

  it('soft-deletes the event, its linked notice and every invite', async () => {
    const res = await DELETE({} as never, params)
    expect(res.status).toBe(200)
    expect(prisma.staffEvent.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'e1' },
      data: expect.objectContaining({ deletedAt: expect.any(Date), status: 'CANCELLED' }),
    }))
    expect(prisma.notice.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { staffEventId: 'e1', deletedAt: null },
      data: expect.objectContaining({ deletedAt: expect.any(Date), isActive: false }),
    }))
    expect(prisma.staffEventInvite.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { staffEventId: 'e1', deletedAt: null },
      data: expect.objectContaining({ deletedAt: expect.any(Date) }),
    }))
  })
})
