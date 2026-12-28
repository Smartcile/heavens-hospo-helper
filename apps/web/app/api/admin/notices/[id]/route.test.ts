import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: {
    notice: { findUnique: vi.fn(), update: vi.fn() },
    calendarNotification: { update: vi.fn() },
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

import { DELETE, PUT } from './route'

const params = { params: { id: 'notice-1' } }
const req = () => ({ nextUrl: new URL('http://localhost'), json: async () => ({ title: 'X' }) } as unknown as NextRequest)

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  prisma.notice.findUnique.mockResolvedValue({
    id: 'notice-1',
    venueId: 'v1',
    deletedAt: null,
    calendarNotification: { id: 'cal-1', deletedAt: null },
  })
  prisma.$transaction.mockImplementation(async (arg: unknown) => Promise.all(arg as Promise<unknown>[]))
})

describe('PUT /api/admin/notices/[id] — linked calendar notice', () => {
  it('refuses a generic edit with 409 MANAGE IN CALENDAR', async () => {
    const res = await PUT(req(), params)
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'MANAGE IN CALENDAR' })
    expect(prisma.notice.update).not.toHaveBeenCalled()
  })

  it('still edits an ordinary notice', async () => {
    prisma.notice.findUnique.mockResolvedValue({
      id: 'notice-1',
      venueId: 'v1',
      deletedAt: null,
      calendarNotification: null,
    })
    prisma.notice.update.mockResolvedValue({ id: 'notice-1' })
    const res = await PUT(req(), params)
    expect(res.status).toBe(200)
  })

  it('refuses a row from another venue', async () => {
    prisma.notice.findUnique.mockResolvedValue({
      id: 'notice-1',
      venueId: 'v2',
      deletedAt: null,
      calendarNotification: null,
    })
    const res = await PUT(req(), params)
    expect(res.status).toBe(403)
    expect(prisma.notice.update).not.toHaveBeenCalled()
  })
})

describe('DELETE /api/admin/notices/[id] — linked calendar notice', () => {
  it('soft-deletes the notice and its calendar wrapper', async () => {
    prisma.notice.update.mockResolvedValue({})
    prisma.calendarNotification.update.mockResolvedValue({})
    const res = await DELETE(req(), params)
    expect(res.status).toBe(200)
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(prisma.notice.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { deletedAt: expect.any(Date), isActive: false } }),
    )
    expect(prisma.calendarNotification.update).toHaveBeenCalledWith({
      where: { id: 'cal-1' },
      data: { deletedAt: expect.any(Date) },
    })
  })

  it('does not touch a wrapper that is already deleted', async () => {
    prisma.notice.findUnique.mockResolvedValue({
      id: 'notice-1',
      venueId: 'v1',
      deletedAt: null,
      calendarNotification: { id: 'cal-1', deletedAt: new Date() },
    })
    prisma.notice.update.mockResolvedValue({})
    await DELETE(req(), params)
    expect(prisma.calendarNotification.update).not.toHaveBeenCalled()
  })

  it('refuses a row from another venue', async () => {
    prisma.notice.findUnique.mockResolvedValue({
      id: 'notice-1',
      venueId: 'v2',
      deletedAt: null,
      calendarNotification: null,
    })
    const res = await DELETE(req(), params)
    expect(res.status).toBe(403)
    expect(prisma.notice.update).not.toHaveBeenCalled()
  })
})
