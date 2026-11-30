import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma, getWorkerSession } = vi.hoisted(() => ({
  prisma: {
    staff: { findUnique: vi.fn() },
    venue: { findUnique: vi.fn() },
    notice: { findMany: vi.fn() },
  },
  getWorkerSession: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))

import { GET } from './route'

const session = { staffId: 'staff1', venueId: 'v1', firstName: 'ALEX', role: 'STAFF', departmentId: 'bar' }

beforeEach(() => {
  vi.clearAllMocks()
  getWorkerSession.mockResolvedValue(session)
  prisma.staff.findUnique.mockResolvedValue({
    departmentId: 'bar',
    sections: [{ sectionId: 'bar-top' }],
    positions: [{ positionId: 'bartender' }],
  })
  prisma.venue.findUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
  prisma.notice.findMany.mockResolvedValue([])
})

describe('GET /api/worker/notices — per-person notices', () => {
  it('401s without a worker session', async () => {
    getWorkerSession.mockResolvedValue(null)
    expect((await GET()).status).toBe(401)
  })

  it('asks the database for notices addressed to this person', async () => {
    await GET()
    const where = prisma.notice.findMany.mock.calls[0][0].where
    expect(where.OR).toContainEqual({ recipients: { some: { staffId: 'staff1' } } })
    // A recipient-only notice must not be treated as whole-venue.
    expect(where.OR).toContainEqual({
      AND: [{ audiences: { none: {} } }, { departmentId: null }, { recipients: { none: {} } }],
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

    const body = await (await GET()).json()
    expect(body.items).toHaveLength(1)
    expect(body.items[0]).toMatchObject({ id: 'n1', requiresAck: true, acked: false })
    expect(body.unackedRequired).toBe(1)
  })

  it('returns nothing when the person is not a recipient', async () => {
    // A recipient-only notice exists, but it is addressed to somebody else. The
    // route must ask for THIS person: the recipient clause is scoped to the
    // session staff id, and the only clause that ignores department/audiences
    // additionally requires `recipients: none` — so a notice addressed to
    // staff1 cannot be returned for staff2.
    getWorkerSession.mockResolvedValue({ ...session, staffId: 'staff2' })
    await GET()

    const where = prisma.notice.findMany.mock.calls[0][0].where
    expect(where.OR).toContainEqual({ recipients: { some: { staffId: 'staff2' } } })
    expect(where.OR).not.toContainEqual({ recipients: { some: { staffId: 'staff1' } } })
    expect(where.OR).toContainEqual({
      AND: [{ audiences: { none: {} } }, { departmentId: null }, { recipients: { none: {} } }],
    })

    const body = await (await GET()).json()
    expect(body.items).toEqual([])
    expect(body.unackedRequired).toBe(0)
  })
})
