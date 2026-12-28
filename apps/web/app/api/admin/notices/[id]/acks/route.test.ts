import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: {
    notice: { findUnique: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))

import { GET } from './route'

const req = {} as never
const params = { params: { id: 'n1' } }

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
  })
  guardAccess.mockResolvedValue(null)
  prisma.notice.findUnique.mockResolvedValue({
    id: 'n1',
    venueId: 'v1',
    departmentId: null,
    title: 'BAR MEETING',
    requiresAck: true,
    deletedAt: null,
    audiences: [{ kind: 'SECTION', targetId: 'bar-top' }],
    recipients: [],
    acks: [{ staffId: 's1', ackedAt: new Date('2026-11-01T08:00:00Z') }],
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

describe('GET /api/admin/notices/[id]/acks', () => {
  it('401s without a session', async () => {
    getServerSession.mockResolvedValueOnce(null)
    expect((await GET(req, params)).status).toBe(401)
  })

  it('lists only the SECTION audience, so the modal agrees with READ n/m', async () => {
    const res = await GET(req, params)
    const data = await res.json()
    expect(res.status).toBe(200)
    expect(data.staff.map((s: { id: string }) => s.id)).toEqual(['s1'])
    expect(data).toMatchObject({ applicable: 1, acked: 1 })
    expect(data.staff[0]).toMatchObject({ name: 'ALEX SMITH', acked: true })
  })

  it('includes POSITION audiences too', async () => {
    prisma.notice.findUnique.mockResolvedValueOnce({
      ...(await prisma.notice.findUnique()),
      audiences: [{ kind: 'POSITION', targetId: 'chef' }],
    })
    prisma.staff.findMany.mockResolvedValueOnce([
      {
        id: 's3',
        firstName: 'CAM',
        lastName: 'LEE',
        departmentId: 'kitchen',
        sections: [],
        positions: [{ positionId: 'chef' }],
      },
    ])
    const data = await (await GET(req, params)).json()
    expect(data.staff.map((s: { id: string }) => s.id)).toEqual(['s3'])
  })

  it('404s a deleted notice and 403s another venue', async () => {
    prisma.notice.findUnique.mockResolvedValueOnce(null)
    expect((await GET(req, params)).status).toBe(404)

    prisma.notice.findUnique.mockResolvedValueOnce({
      ...(await prisma.notice.findUnique()),
      venueId: 'v2',
    })
    expect((await GET(req, params)).status).toBe(403)
  })
})
