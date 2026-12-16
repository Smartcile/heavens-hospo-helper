import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))
import { NextRequest } from 'next/server'

const { prisma, getWorkerSession, workerNoticeAccess, validateNoticeTargets } = vi.hoisted(() => ({
  prisma: {
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
    venue: { findUnique: vi.fn() },
    notice: { findMany: vi.fn(), create: vi.fn() },
    department: { findMany: vi.fn() },
    section: { findMany: vi.fn() },
    position: { findMany: vi.fn() },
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

const session = { staffId: 'staff1', venueId: 'v1', firstName: 'ALEX', role: 'STAFF', departmentId: 'bar' }
const plainAccess = { canView: false, canPost: false, canDelete: false }

const getReq = (url = 'http://localhost/api/worker/notices') => new NextRequest(url)

function postReq(body: unknown) {
  return {
    json: async () => body,
  } as unknown as NextRequest
}

beforeEach(() => {
  vi.clearAllMocks()
  getWorkerSession.mockResolvedValue(session)
  workerNoticeAccess.mockResolvedValue(plainAccess)
  validateNoticeTargets.mockResolvedValue(null)
  prisma.staff.findUnique.mockResolvedValue({
    restricted: false,
    departmentId: 'bar',
    sections: [{ sectionId: 'bar-top' }],
    positions: [{ positionId: 'bartender' }],
  })
  prisma.venue.findUnique.mockResolvedValue({ timezone: 'Pacific/Auckland', noticeResponseVisibility: null })
  prisma.notice.findMany.mockResolvedValue([])
  prisma.notice.create.mockResolvedValue({ id: 'n1' })
  prisma.staff.findMany.mockResolvedValue([])
  prisma.department.findMany.mockResolvedValue([])
  prisma.section.findMany.mockResolvedValue([])
  prisma.position.findMany.mockResolvedValue([])
})

describe('GET /api/worker/notices', () => {
  it('401s without a worker session', async () => {
    getWorkerSession.mockResolvedValue(null)
    expect((await GET(getReq())).status).toBe(401)
  })

  it('asks the database for notices addressed to this person', async () => {
    await GET(getReq())
    const where = prisma.notice.findMany.mock.calls[0][0].where
    expect(where.OR).toContainEqual({ recipients: { some: { staffId: 'staff1' } } })
    // A recipient-only notice must not be treated as whole-venue.
    expect(where.OR).toContainEqual({
      AND: [{ audiences: { none: {} } }, { departmentId: null }, { recipients: { none: {} } }],
    })
  })

  it('adds the access flags and effective response visibility without changing delivery', async () => {
    workerNoticeAccess.mockResolvedValue({ canView: true, canPost: true, canDelete: false })
    const body = await (await GET(getReq())).json()
    expect(body).toMatchObject({
      firstName: 'ALEX',
      access: { canView: true, canPost: true, canDelete: false },
      responseVisibility: {
        noticeAcks: { ADMIN: true, MANAGER: true, STAFF: false },
        staffEventRsvps: { ADMIN: true, MANAGER: true, STAFF: false },
      },
      // STAFF defaults off for both response kinds.
      canViewResponses: { noticeAcks: false, staffEventRsvps: false },
    })
  })

  it('returns the notices the database matched (recipient-only included)', async () => {
    prisma.notice.findMany.mockResolvedValue([
      {
        id: 'n1',
        title: 'RE-TRAIN: COFFEE MENU',
        body: 'WHAT CHANGED: NEW RINSE STEP',
        priority: 'IMPORTANT',
        pinned: true,
        requiresAck: true,
        createdAt: new Date('2026-11-01T00:00:00Z'),
        staffEventId: null,
        acks: [],
        staffEvent: null,
      },
    ])

    const body = await (await GET(getReq())).json()
    expect(body.items).toHaveLength(1)
    expect(body.items[0]).toMatchObject({ id: 'n1', requiresAck: true, acked: false })
    expect(body.unackedRequired).toBe(1)
  })

  it('refuses the manage view to a person without a write grant', async () => {
    const res = await GET(getReq('http://localhost/api/worker/notices?manage=1'))
    expect(res.status).toBe(403)
  })

  it('lists every non-event venue notice with audience targets and counts in manage mode', async () => {
    workerNoticeAccess.mockResolvedValue({ canView: true, canPost: true, canDelete: true })
    prisma.notice.findMany.mockResolvedValue([
      {
        id: 'n1',
        title: 'BAR MEETING',
        body: 'FRIDAY 3PM',
        priority: 'INFO',
        pinned: false,
        requiresAck: true,
        isActive: true,
        departmentId: 'bar',
        department: { name: 'BAR' },
        createdAt: new Date('2026-11-01T00:00:00Z'),
        audiences: [{ kind: 'SECTION', targetId: 'bar-top' }],
        recipients: [{ staffId: 's9' }],
        _count: { acks: 1 },
      },
    ])
    prisma.staff.findMany.mockResolvedValue([
      {
        id: 's1',
        firstName: 'ALEX',
        lastName: 'SMITH',
        departmentId: 'bar',
        sections: [{ sectionId: 'bar-top' }],
        positions: [],
      },
      {
        id: 's2',
        firstName: 'BEA',
        lastName: 'JONES',
        departmentId: 'bar',
        sections: [{ sectionId: 'floor' }],
        positions: [],
      },
    ])
    prisma.department.findMany.mockResolvedValue([{ id: 'bar', name: 'BAR' }])
    prisma.section.findMany.mockResolvedValue([{ id: 'bar-top', name: 'BAR TOP' }])
    prisma.position.findMany.mockResolvedValue([{ id: 'bartender', name: 'BARTENDER' }])

    const data = await (await GET(getReq('http://localhost/api/worker/notices?manage=1'))).json()
    expect(prisma.notice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ venueId: 'v1', staffEventId: null }) }),
    )
    expect(data.notices[0]).toMatchObject({
      id: 'n1',
      ackCount: 1,
      applicableCount: 2,
      departmentId: 'bar',
      departmentName: 'BAR',
      recipientCount: 1,
    })
    expect(data.notices[0].audiences).toEqual([{ kind: 'SECTION', targetId: 'bar-top' }])
    expect(data.options).toEqual({
      departments: [{ id: 'bar', name: 'BAR' }],
      sections: [{ id: 'bar-top', name: 'BAR TOP' }],
      positions: [{ id: 'bartender', name: 'BARTENDER' }],
    })
  })
})

describe('POST /api/worker/notices', () => {
  it('requires the post grant', async () => {
    const res = await POST(postReq({ title: 'T', body: 'B' }))
    expect(res.status).toBe(403)
    expect(prisma.notice.create).not.toHaveBeenCalled()
  })

  it('forces the session venue, cleans audiences and checks venue ownership', async () => {
    workerNoticeAccess.mockResolvedValue({ canView: true, canPost: true, canDelete: false })
    const res = await POST(
      postReq({
        venueId: 'other',
        title: '  BAR MEETING  ',
        body: ' FRIDAY  ',
        priority: 'URGENT',
        pinned: true,
        requiresAck: true,
        audiences: [
          { kind: 'SECTION', targetId: 'bar-top' },
          { kind: 'SECTION', targetId: 'bar-top' },
          { kind: 'NOPE', targetId: 'x' },
        ],
      }),
    )
    expect(res.status).toBe(201)
    expect(validateNoticeTargets).toHaveBeenCalledWith('v1', null, [
      { kind: 'SECTION', targetId: 'bar-top' },
    ])
    expect(prisma.notice.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        venueId: 'v1',
        title: 'BAR MEETING',
        body: 'FRIDAY',
        priority: 'URGENT',
        pinned: true,
        requiresAck: true,
        createdById: 'staff1',
        audiences: { create: [{ kind: 'SECTION', targetId: 'bar-top' }] },
      }),
    })
  })

  it('rejects an empty title or body', async () => {
    workerNoticeAccess.mockResolvedValue({ canView: true, canPost: true, canDelete: false })
    expect((await POST(postReq({ title: ' ', body: 'B' }))).status).toBe(400)
    expect((await POST(postReq({ title: 'T', body: '' }))).status).toBe(400)
    expect(prisma.notice.create).not.toHaveBeenCalled()
  })

  it('rejects a target that belongs to another venue', async () => {
    workerNoticeAccess.mockResolvedValue({ canView: true, canPost: true, canDelete: false })
    validateNoticeTargets.mockResolvedValue('A TARGETED SECTION DOES NOT BELONG TO THIS VENUE')
    const res = await POST(
      postReq({ title: 'T', body: 'B', audiences: [{ kind: 'SECTION', targetId: 'elsewhere' }] }),
    )
    expect(res.status).toBe(422)
    expect(prisma.notice.create).not.toHaveBeenCalled()
  })
})
