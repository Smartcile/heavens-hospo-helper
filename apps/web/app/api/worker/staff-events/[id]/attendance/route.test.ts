import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockNoStaffAccess, mockStaffWithAccess } from '@/test-helpers/access'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))

const { prisma, getWorkerSession } = vi.hoisted(() => ({
  prisma: { staffEvent: { findFirst: vi.fn() }, staff: { findUnique: vi.fn() } },
  getWorkerSession: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))

import { GET } from './route'

const params = { params: { id: 'e1' } }
const req = {} as Request

function event(overrides: Record<string, unknown> = {}) {
  return {
    id: 'e1',
    venueId: 'v1',
    title: 'TEAM BRIEFING',
    status: 'PUBLISHED',
    venue: { noticeResponseVisibility: null, timezone: 'Pacific/Auckland' },
    invites: [
      {
        id: 'i1',
        staffId: 's1',
        response: 'DECLINED',
        reason: 'SICK',
        respondedAt: new Date('2026-11-01T00:00:00Z'),
        reminderSentAt: null,
        staff: {
          id: 's1',
          firstName: 'ALEX',
          lastName: 'SMITH',
          department: { name: 'BAR' },
          positions: [{ position: { name: 'BARTENDER' } }],
        },
      },
      {
        id: 'i2',
        staffId: 's2',
        response: 'ACCEPTED',
        reason: null,
        respondedAt: new Date('2026-11-02T00:00:00Z'),
        reminderSentAt: null,
        staff: {
          id: 's2',
          firstName: 'BEA',
          lastName: 'JONES',
          department: { name: 'KITCHEN' },
          positions: [],
        },
      },
    ],
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  getWorkerSession.mockResolvedValue({ staffId: 'm1', venueId: 'v1', role: 'MANAGER' })
  prisma.staff.findUnique.mockResolvedValue(mockStaffWithAccess(['team.staff.view']))
  prisma.staffEvent.findFirst.mockResolvedValue(event())
})

describe('GET /api/worker/staff-events/[id]/attendance', () => {
  it('401s without a worker session', async () => {
    getWorkerSession.mockResolvedValue(null)
    expect((await GET(req, params)).status).toBe(401)
  })

  it('only reads a PUBLISHED event in the session venue', async () => {
    prisma.staffEvent.findFirst.mockResolvedValueOnce(null)
    expect((await GET(req, params)).status).toBe(404)
    expect(prisma.staffEvent.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'e1', venueId: 'v1', status: 'PUBLISHED' }),
      }),
    )
  })

  it('denies a role whose RSVP visibility is off', async () => {
    getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'v1', role: 'STAFF' })
    prisma.staff.findUnique.mockResolvedValue(mockNoStaffAccess())
    prisma.staffEvent.findFirst.mockResolvedValueOnce({
      ...event(),
      venue: { noticeResponseVisibility: { staffEventRsvps: { STAFF: false } } },
    })
    const res = await GET(req, params)
    expect(res.status).toBe(403)
  })

  it('lets a manager read the summary and per-person declines with reasons', async () => {
    const res = await GET(req, params)
    const data = await res.json()
    expect(res.status).toBe(200)
    expect(data.attendance).toMatchObject({ accepted: 1, declined: 1, pending: 0, total: 2 })
    expect(data.invites[0]).toMatchObject({
      staffName: 'ALEX SMITH',
      departmentName: 'BAR',
      positionNames: ['BARTENDER'],
      response: 'DECLINED',
      reason: 'SICK',
    })
  })

  it('returns the venue timezone so respondedAt can render in venue time', async () => {
    const data = await (await GET(req, params)).json()
    expect(data.venueTimezone).toBe('Pacific/Auckland')
    const select = prisma.staffEvent.findFirst.mock.calls[0][0].include.venue.select
    expect(select).toMatchObject({ timezone: true })
  })

  it('lets STAFF read RSVPs when the venue switches that role on', async () => {
    getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'v1', role: 'STAFF' })
    prisma.staff.findUnique.mockResolvedValue(mockNoStaffAccess())
    prisma.staffEvent.findFirst.mockResolvedValueOnce({
      ...event(),
      venue: { noticeResponseVisibility: { staffEventRsvps: { STAFF: true } } },
    })
    expect((await GET(req, params)).status).toBe(200)
  })
})
