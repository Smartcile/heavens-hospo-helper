import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => {
  const tx = {
    notice: { update: vi.fn() },
    calendarNotification: { update: vi.fn() },
  }
  const prisma = {
    $transaction: vi.fn(),
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
    department: { count: vi.fn() },
    section: { count: vi.fn() },
    position: { count: vi.fn() },
    calendarNotification: { findFirst: vi.fn(), update: vi.fn() },
    notice: { update: vi.fn() },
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

import { DELETE, PUT } from './route'

const params = { params: { id: 'cal-1' } }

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

function session(role: 'ADMIN' | 'MANAGER', homeVenueId: string, availableVenueIds: string[] = [homeVenueId]) {
  return { user: { id: 'staff-1', role, venueId: homeVenueId, availableVenueIds } }
}

function request(body: unknown, cookies?: Record<string, string>): NextRequest {
  return {
    nextUrl: new URL('http://localhost/api/admin/calendar-notifications/cal-1'),
    cookies: {
      get: (name: string) => (cookies?.[name] ? { value: cookies[name] } : undefined),
    },
    json: async () => body,
  } as unknown as NextRequest
}

const existing = (overrides: Record<string, unknown> = {}) => ({
  id: 'cal-1',
  venueId: 'v1',
  noticeId: 'notice-1',
  visibility: 'EVERYONE',
  notice: { deletedAt: null },
  ...overrides,
})

const body = (overrides: Record<string, unknown> = {}) => ({
  kind: 'NOTICE',
  title: 'UPDATED',
  body: 'UPDATED BODY',
  date: '2026-11-12',
  startTime: '09:00',
  endTime: '17:00',
  visibility: 'EVERYONE',
  audiences: [],
  staffIds: [],
  ...overrides,
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'v1'))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.prisma.calendarNotification.findFirst.mockResolvedValue(existing())
  mocks.prisma.staff.findMany.mockResolvedValue([
    { id: 'admin', accessRoles: tierAccess('ADMIN'), departmentId: 'bar', sections: [], positions: [] },
    { id: 'mgr', accessRoles: tierAccess('MANAGER'), departmentId: 'bar', sections: [], positions: [] },
    { id: 'floor', accessRoles: tierAccess('STAFF'), departmentId: 'bar', sections: [], positions: [] },
  ])
  mocks.prisma.department.count.mockResolvedValue(1)
  mocks.tx.notice.update.mockResolvedValue({})
  mocks.tx.calendarNotification.update.mockResolvedValue({})
  mocks.prisma.$transaction.mockImplementation(
    async (arg: unknown) =>
      typeof arg === 'function'
        ? (arg as (tx: typeof mocks.tx) => Promise<unknown>)(mocks.tx)
        : Promise.all(arg as Promise<unknown>[]),
  )
})

describe('PUT /api/admin/calendar-notifications/[id]', () => {
  it('updates the linked notice and wrapper together', async () => {
    const res = await PUT(request(body()), params)
    expect(res.status).toBe(200)
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(mocks.tx.notice.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'notice-1' },
        data: expect.objectContaining({
          title: 'UPDATED',
          audiences: { deleteMany: {}, create: [] },
          recipients: { deleteMany: {}, create: [] },
        }),
      }),
    )
    expect(mocks.tx.calendarNotification.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'cal-1' } }),
    )
  })

  it('404s a missing or deleted notification', async () => {
    mocks.prisma.calendarNotification.findFirst.mockResolvedValue(null)
    expect((await PUT(request(body()), params)).status).toBe(404)

    mocks.prisma.calendarNotification.findFirst.mockResolvedValue(
      existing({ notice: { deletedAt: new Date() } }),
    )
    expect((await PUT(request(body()), params)).status).toBe(404)
  })

  it('does not let a manager edit an ADMIN-only row', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1'))
    mocks.prisma.calendarNotification.findFirst.mockResolvedValue(existing({ visibility: 'ADMIN' }))
    expect((await PUT(request(body()), params)).status).toBe(403)
  })

  it('does not let a manager promote a row to ADMIN-only', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1'))
    expect((await PUT(request(body({ visibility: 'ADMIN' })), params)).status).toBe(403)
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('preserves a MANAGERS prefill of explicit people without widening it', async () => {
    mocks.prisma.calendarNotification.findFirst.mockResolvedValue(
      existing({ visibility: 'MANAGERS' }),
    )
    // The form prefills resolved recipientIds as specific people and sends no
    // audiences. Re-saving must not add every other manager.
    const res = await PUT(
      request(body({ visibility: 'MANAGERS', audiences: [], staffIds: ['mgr'] })),
      params,
    )
    expect(res.status).toBe(200)
    const data = mocks.tx.notice.update.mock.calls[0][0].data
    expect(data.audiences).toEqual({ deleteMany: {}, create: [] })
    expect(data.recipients).toEqual({
      deleteMany: {},
      create: [{ staffId: 'mgr' }],
    })
  })
})

describe('DELETE /api/admin/calendar-notifications/[id]', () => {
  it('soft-deletes the wrapper and the linked notice', async () => {
    const res = await DELETE(request({}), params)
    expect(res.status).toBe(200)
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.calendarNotification.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'cal-1' }, data: { deletedAt: expect.any(Date) } }),
    )
    expect(mocks.prisma.notice.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'notice-1' },
        data: { deletedAt: expect.any(Date), isActive: false },
      }),
    )
  })

  it('404s a missing notification', async () => {
    mocks.prisma.calendarNotification.findFirst.mockResolvedValue(null)
    expect((await DELETE(request({}), params)).status).toBe(404)
  })
})
