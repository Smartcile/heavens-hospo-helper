import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: {
    staff: { findUnique: vi.fn(), count: vi.fn(), findMany: vi.fn() },
    staffEvent: { findFirst: vi.fn(), update: vi.fn() },
    staffEventInvite: { findMany: vi.fn(), updateMany: vi.fn(), upsert: vi.fn() },
    notice: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    $transaction: vi.fn(),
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

import { DELETE, GET, PUT } from './route'

const params = { params: { id: 'e1' } }
const req = (body: unknown) => ({ json: async () => body } as unknown as NextRequest)

const existing = {
  id: 'e1', venueId: 'v1', status: 'DRAFT', title: 'TEAM BRIEFING',
  audiences: [{ kind: 'DEPARTMENT', targetId: 'kitchen' }],
}

const updated = {
  id: 'e1', venueId: 'v1', title: 'TEAM BRIEFING', description: null, location: 'ROOM',
  startsAt: new Date('2026-11-12T18:00:00Z'), endsAt: new Date('2026-11-12T20:00:00Z'),
  allDay: false, attendanceRequired: true, status: 'DRAFT',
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

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  prisma.staff.count.mockResolvedValue(1)
  prisma.staff.findMany.mockResolvedValue([
    { id: 'a', departmentId: 'kitchen', sections: [], positions: [] },
    { id: 'b', departmentId: 'bar', sections: [], positions: [] },
  ])
  prisma.staffEvent.findFirst.mockResolvedValue(existing)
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

describe('GET /api/admin/staff-events/[id]', () => {
  it('returns every invite with live roles and the venue timezone', async () => {
    prisma.staffEvent.findFirst.mockResolvedValue({
      ...existing,
      description: null,
      location: 'FUNCTION ROOM',
      startsAt: new Date('2026-11-12T18:00:00Z'),
      endsAt: new Date('2026-11-12T20:00:00Z'),
      allDay: false,
      attendanceRequired: true,
      allowMaybe: true,
      requireDeclineReason: false,
      responseDeadline: null,
      notes: null,
      status: 'PUBLISHED',
      reminderSentAt: null,
      createdBy: { firstName: 'ADA', lastName: 'MANAGER' },
      venue: { name: 'THE EATERY', timezone: 'Pacific/Auckland' },
      invites: [
        {
          id: 'i1',
          staffId: 's1',
          response: 'ACCEPTED',
          respondedAt: new Date('2026-11-01T00:00:00Z'),
          reason: null,
          reminderSentAt: null,
          staff: {
            id: 's1',
            firstName: 'JANE',
            lastName: 'DOE',
            department: { name: 'KITCHEN' },
            positions: [{ position: { name: 'CHEF' } }, { position: { name: 'BARISTA' } }],
          },
        },
      ],
    })
    const res = await GET({} as NextRequest, params)
    const data = await res.json()
    expect(res.status).toBe(200)
    expect(data.venueTimezone).toBe('Pacific/Auckland')
    expect(data.organiserName).toBe('ADA MANAGER')
    expect(data.invites[0]).toMatchObject({
      staffName: 'JANE DOE',
      departmentName: 'KITCHEN',
      positionNames: ['CHEF', 'BARISTA'],
      response: 'ACCEPTED',
    })
    expect(data.attendance).toMatchObject({ accepted: 1, total: 1 })
  })

  it('only selects live positions (a purged Position is filtered out)', async () => {
    prisma.staffEvent.findFirst.mockResolvedValue({
      ...existing,
      startsAt: new Date('2026-11-12T18:00:00Z'),
      endsAt: null,
      allDay: false,
      attendanceRequired: true,
      allowMaybe: false,
      requireDeclineReason: false,
      responseDeadline: null,
      status: 'DRAFT',
      reminderSentAt: null,
      description: null,
      location: null,
      notes: null,
      createdBy: null,
      venue: { name: 'THE EATERY', timezone: 'Pacific/Auckland' },
      invites: [],
    })
    const res = await GET({} as NextRequest, params)
    expect(res.status).toBe(200)
    const include = prisma.staffEvent.findFirst.mock.calls[0][0].include
    expect(include.invites.include.staff.select.positions).toMatchObject({
      where: { position: { deletedAt: null } },
    })
  })

  it('blocks a manager from another venue', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'MANAGER', venueId: 'vm' } })
    const res = await GET({} as NextRequest, params)
    expect(res.status).toBe(403)
  })
})

describe('PUT /api/admin/staff-events/[id]', () => {
  it('re-materialises invites on a DRAFT but sends no notice', async () => {
    const res = await PUT(req(body()), params)
    expect(res.status).toBe(200)
    // Audience KITCHEN reaches a; specific person b is added.
    expect(prisma.staffEventInvite.upsert).toHaveBeenCalledTimes(2)
    expect(prisma.notice.create).not.toHaveBeenCalled()
    expect(prisma.notice.update).not.toHaveBeenCalled()
  })

  it('updates the notice for a PUBLISHED event', async () => {
    prisma.staffEvent.findFirst.mockResolvedValue({ ...existing, status: 'PUBLISHED' })
    prisma.staffEvent.update.mockResolvedValue({ ...updated, status: 'PUBLISHED' })
    await PUT(req(body()), params)
    expect(prisma.staffEventInvite.upsert).toHaveBeenCalledTimes(2)
    expect(prisma.notice.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ staffEventId: 'e1', requiresAck: false }),
    }))
  })

  it('retains responded invitees but retires pending people when explicit is cleared', async () => {
    prisma.staffEventInvite.findMany.mockResolvedValue([
      { staffId: 'a', response: 'ACCEPTED' },
      { staffId: 'b', response: 'PENDING' },
    ])
    const res = await PUT(req(body({ audiences: [{ kind: 'SECTION', targetId: 'nowhere' }], staffIds: [] })), params)
    expect(res.status).toBe(200)
    // Nobody matches the new audience and explicit is an intentional [].
    expect(prisma.staffEventInvite.upsert).not.toHaveBeenCalled()
    expect(prisma.staffEventInvite.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ response: 'PENDING', staffId: { notIn: ['__none__'] } }),
    }))
  })

  it('falls back to the whole venue when every specific person is cleared on an audience-less event', async () => {
    prisma.staffEvent.findFirst.mockResolvedValue({ ...existing, audiences: [] })
    prisma.staffEvent.update.mockResolvedValue({ ...updated, status: 'DRAFT' })
    await PUT(req(body({ audiences: [], staffIds: [] })), params)
    expect(prisma.staffEventInvite.upsert).toHaveBeenCalledTimes(2)
  })

  it('rejects an invitee who is not active staff at the venue', async () => {
    prisma.staff.count.mockResolvedValue(0)
    const res = await PUT(req(body()), params)
    expect(res.status).toBe(400)
    expect(prisma.staffEvent.update).not.toHaveBeenCalled()
  })
})

describe('DELETE /api/admin/staff-events/[id]', () => {
  it('soft-deletes the event, its notice and its invites', async () => {
    const res = await DELETE({} as NextRequest, params)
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

  it('blocks a manager from another venue', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'MANAGER', venueId: 'vm' } })
    const res = await DELETE({} as NextRequest, params)
    expect(res.status).toBe(403)
  })
})
