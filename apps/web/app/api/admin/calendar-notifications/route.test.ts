import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => {
  const tx = {
    notice: { create: vi.fn(), update: vi.fn() },
    calendarNotification: { create: vi.fn(), update: vi.fn() },
  }
  const prisma = {
    $transaction: vi.fn(),
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
    department: { count: vi.fn() },
    section: { count: vi.fn() },
    position: { count: vi.fn() },
    calendarNotification: { findFirst: vi.fn() },
  }
  return { tx, prisma, getServerSession: vi.fn(), guardAccess: vi.fn() }
})

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess: mocks.guardAccess }))

import { POST } from './route'

function session(role: 'ADMIN' | 'MANAGER', homeVenueId: string, availableVenueIds: string[] = [homeVenueId]) {
  return {
    user: {
      id: 'staff-1',
      role,
      venueId: homeVenueId,
      availableVenueIds,
      systemAccess: role === 'ADMIN',
    },
  }
}

function request(body: unknown, cookies?: Record<string, string>): NextRequest {
  return {
    nextUrl: new URL('http://localhost/api/admin/calendar-notifications'),
    cookies: {
      get: (name: string) => (cookies?.[name] ? { value: cookies[name] } : undefined),
    },
    json: async () => body,
  } as unknown as NextRequest
}

const body = (overrides: Record<string, unknown> = {}) => ({
  venueId: 'v1',
  kind: 'ACCESS_CLOSURE',
  title: 'ROAD CLOSURE',
  body: 'USE THE SIDE ENTRANCE',
  priority: 'IMPORTANT',
  date: '2026-11-12',
  startTime: '09:00',
  endTime: '17:00',
  visibility: 'EVERYONE',
  audiences: [],
  staffIds: [],
  ...overrides,
})

function tierAccess(tier: 'ADMIN' | 'MANAGER' | 'STAFF') {
  if (tier === 'STAFF') return []
  return [
    {
      deletedAt: null,
      role: {
        deletedAt: null,
        isActive: true,
        permissions: [
          { permissionKey: tier === 'ADMIN' ? 'settings.system.manage' : 'team.roster.view' },
        ],
      },
    },
  ]
}

const STAFF = [
  {
    id: 'admin',
    departmentId: 'bar',
    sections: [],
    positions: [],
    accessRoles: tierAccess('ADMIN'),
  },
  {
    id: 'mgr',
    departmentId: 'bar',
    sections: [],
    positions: [],
    accessRoles: tierAccess('MANAGER'),
  },
  {
    id: 'floor',
    departmentId: 'bar',
    sections: [],
    positions: [],
    accessRoles: tierAccess('STAFF'),
  },
]

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'v1'))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.prisma.staff.findMany.mockResolvedValue(STAFF)
  mocks.prisma.department.count.mockResolvedValue(1)
  mocks.prisma.section.count.mockResolvedValue(1)
  mocks.prisma.position.count.mockResolvedValue(1)
  mocks.tx.notice.create.mockResolvedValue({ id: 'notice-1' })
  mocks.tx.calendarNotification.create.mockResolvedValue({ id: 'cal-1', noticeId: 'notice-1' })
  mocks.prisma.$transaction.mockImplementation(
    async (arg: unknown) =>
      typeof arg === 'function'
        ? (arg as (tx: typeof mocks.tx) => Promise<unknown>)(mocks.tx)
        : Promise.all(arg as Promise<unknown>[]),
  )
})

describe('POST /api/admin/calendar-notifications', () => {
  it('requires a session and the notify grant', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect((await POST(request(body()))).status).toBe(401)

    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1'))
    const denied = { status: 403 }
    mocks.guardAccess.mockResolvedValue(denied)
    expect((await POST(request(body()))).status).toBe(403)
  })

  it('creates the Notice and wrapper in one transaction (EVERYONE keeps targeting)', async () => {
    const res = await POST(
      request(
        body({
          audiences: [{ kind: 'DEPARTMENT', targetId: 'bar' }],
          staffIds: ['floor'],
        }),
      ),
    )
    const data = await res.json()

    expect(res.status).toBe(201)
    expect(data).toEqual({ id: 'cal-1', noticeId: 'notice-1' })
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(mocks.tx.notice.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          venueId: 'v1',
          title: 'ROAD CLOSURE',
          startsAt: null,
          endsAt: new Date('2026-11-12T17:00:00.000Z'),
          audiences: { create: [{ kind: 'DEPARTMENT', targetId: 'bar' }] },
          recipients: { create: [{ staffId: 'floor' }] },
        }),
      }),
    )
    expect(mocks.tx.calendarNotification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          venueId: 'v1',
          noticeId: 'notice-1',
          kind: 'ACCESS_CLOSURE',
          visibility: 'EVERYONE',
        }),
      }),
    )
  })

  it('rejects an ADMIN-only notification from a manager', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1'))
    const res = await POST(request(body({ visibility: 'ADMIN' })))
    expect(res.status).toBe(403)
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('writes recipients and NO audiences for MANAGERS visibility', async () => {
    const res = await POST(
      request(
        body({
          visibility: 'MANAGERS',
          audiences: [{ kind: 'DEPARTMENT', targetId: 'bar' }],
          staffIds: [],
        }),
      ),
    )
    expect(res.status).toBe(201)

    const noticeData = mocks.tx.notice.create.mock.calls[0][0].data
    expect(noticeData.audiences).toBeUndefined()
    expect(noticeData.recipients).toEqual({
      create: [{ staffId: 'admin' }, { staffId: 'mgr' }],
    })
  })

  it('writes a recipient only for EVERYONE + specific people (no whole-venue audience)', async () => {
    const res = await POST(request(body({ staffIds: ['floor'], audiences: [] })))
    expect(res.status).toBe(201)
    const noticeData = mocks.tx.notice.create.mock.calls[0][0].data
    expect(noticeData.audiences).toBeUndefined()
    expect(noticeData.recipients).toEqual({ create: [{ staffId: 'floor' }] })
  })

  it('rejects an empty MANAGERS or ADMIN target with 422', async () => {
    mocks.prisma.staff.findMany.mockResolvedValue([
      { id: 'floor', departmentId: 'bar', sections: [], positions: [], accessRoles: tierAccess('STAFF') },
    ])
    const managers = await POST(
      request(body({ visibility: 'MANAGERS', audiences: [], staffIds: [] })),
    )
    expect(managers.status).toBe(422)

    mocks.prisma.staff.findMany.mockResolvedValue([
      { id: 'mgr', departmentId: 'bar', sections: [], positions: [], accessRoles: tierAccess('MANAGER') },
    ])
    const admins = await POST(
      request(body({ visibility: 'ADMIN', audiences: [], staffIds: [] })),
    )
    expect(admins.status).toBe(422)
    expect(mocks.tx.notice.create).not.toHaveBeenCalled()
  })

  it('rejects an explicit person who is not active at the venue', async () => {
    const res = await POST(request(body({ staffIds: ['ghost'] })))
    expect(res.status).toBe(422)
    const data = await res.json()
    expect(data.error).toContain('NOT ACTIVE STAFF')
    expect(mocks.tx.notice.create).not.toHaveBeenCalled()
  })

  it('locks a manager to their active venue', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1', ['v1', 'v2']))
    const res = await POST(
      request(body({ venueId: 'v2' }), { 'admin-active-venue': 'v2' }),
    )
    expect(res.status).toBe(201)
    expect(mocks.tx.calendarNotification.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ venueId: 'v2' }) }),
    )
  })
})
