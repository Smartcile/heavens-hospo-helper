import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockNoStaffAccess, mockStaffWithAccess } from '@/test-helpers/access'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))

const { prisma, getWorkerSession } = vi.hoisted(() => ({
  prisma: {
    notice: { findFirst: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
  },
  getWorkerSession: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))

import { GET } from './route'

const params = { params: { id: 'n1' } }
const req = {} as Request

beforeEach(() => {
  vi.clearAllMocks()
  getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'v1', role: 'MANAGER' })
  prisma.staff.findUnique.mockResolvedValue(mockStaffWithAccess(['team.staff.view']))
  prisma.notice.findFirst.mockResolvedValue({
    id: 'n1',
    venueId: 'v1',
    departmentId: null,
    title: 'BAR MEETING',
    requiresAck: true,
    deletedAt: null,
    audiences: [{ kind: 'SECTION', targetId: 'bar-top' }],
    recipients: [],
    acks: [{ staffId: 's1', ackedAt: new Date('2026-11-01T08:00:00Z') }],
    venue: { noticeResponseVisibility: null },
  })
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
})

describe('GET /api/worker/notices/[id]/acks', () => {
  it('401s without a worker session', async () => {
    getWorkerSession.mockResolvedValue(null)
    expect((await GET(req, params)).status).toBe(401)
  })

  it('only reads notices in the session venue', async () => {
    prisma.notice.findFirst.mockResolvedValueOnce(null)
    expect((await GET(req, params)).status).toBe(404)
    expect(prisma.notice.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ venueId: 'v1' }) }),
    )
  })

  it('denies a role whose notice-ack visibility is off', async () => {
    getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'v1', role: 'STAFF' })
    prisma.staff.findUnique.mockResolvedValue(mockNoStaffAccess())
    const res = await GET(req, params)
    expect(res.status).toBe(403)
    expect((await res.json()).error).toContain('OFF FOR YOUR ROLE')
  })

  it('lets a manager see the section-targeted applicable people (default on)', async () => {
    const res = await GET(req, params)
    const data = await res.json()
    expect(res.status).toBe(200)
    expect(data.staff.map((s: { id: string }) => s.id)).toEqual(['s1'])
    expect(data).toMatchObject({ applicable: 1, acked: 1, title: 'BAR MEETING' })
  })

  it('lets STAFF see notices acks when the venue switches that role on', async () => {
    getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'v1', role: 'STAFF' })
    prisma.staff.findUnique.mockResolvedValue(mockNoStaffAccess())
    prisma.notice.findFirst.mockResolvedValueOnce({
      ...(await prisma.notice.findFirst()),
      venue: { noticeResponseVisibility: { noticeAcks: { STAFF: true } } },
    })
    expect((await GET(req, params)).status).toBe(200)
  })

  it('keeps ADMIN on even when the setting says otherwise', async () => {
    getWorkerSession.mockResolvedValue({ staffId: 'a1', venueId: 'v1', role: 'ADMIN' })
    prisma.staff.findUnique.mockResolvedValue(mockStaffWithAccess(['settings.system.manage']))
    prisma.notice.findFirst.mockResolvedValueOnce({
      ...(await prisma.notice.findFirst()),
      venue: { noticeResponseVisibility: { noticeAcks: { ADMIN: false } } },
    })
    expect((await GET(req, params)).status).toBe(200)
  })
})
