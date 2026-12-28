import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, tx, getServerSession, guardAccess } = vi.hoisted(() => {
  const tx = {
    service: { update: vi.fn() },
    serviceSlot: { deleteMany: vi.fn(), createMany: vi.fn() },
    serviceException: { deleteMany: vi.fn(), createMany: vi.fn() },
    serviceMenu: { findMany: vi.fn(), update: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
  }
  return {
    prisma: {
      service: { findUnique: vi.fn(), update: vi.fn() },
      menu: { findMany: vi.fn() },
      $transaction: vi.fn(),
    },
    tx,
    getServerSession: vi.fn(),
    guardAccess: vi.fn(),
  }
})

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/furniture-server', () => ({ jsonOrNull: (v: unknown) => v ?? null }))

import { GET, PUT } from './route'

const ADMIN = { user: { id: 'st1', role: 'ADMIN', venueId: 'v1' } }
const MANAGER = { user: { id: 'st2', role: 'MANAGER', venueId: 'v2' } }
const PARAMS = { params: { id: 'svc1' } }

function putReq(body: unknown) {
  return {
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body,
  } as unknown as NextRequest
}

const BASE_BODY = { name: 'FRIDAY MENU', slots: [], exceptions: [] }

describe('/api/admin/services/[id] menus (#471)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getServerSession.mockResolvedValue(ADMIN)
    guardAccess.mockResolvedValue(null)
    prisma.service.findUnique.mockResolvedValue({
      id: 'svc1',
      venueId: 'v1',
      deletedAt: null,
    })
    prisma.$transaction.mockImplementation(async (arg: unknown) => {
      if (typeof arg === 'function') {
        return (arg as (client: typeof tx) => Promise<unknown>)(tx)
      }
      return Promise.all(arg as Promise<unknown>[])
    })
    tx.service.update.mockResolvedValue({ id: 'svc1', name: 'FRIDAY MENU' })
    tx.serviceMenu.findMany.mockResolvedValue([])
  })

  it('replaces the set, creating new links and reviving a soft-deleted one', async () => {
    prisma.menu.findMany.mockResolvedValue([{ id: 'm1' }, { id: 'm2' }])
    tx.serviceMenu.findMany.mockResolvedValue([
      { id: 'sm2', menuId: 'm2', deletedAt: new Date('2026-12-01') },
      { id: 'sm-old', menuId: 'old-menu' },
    ])

    const res = await PUT(putReq({ ...BASE_BODY, menuIds: ['m1', 'm2'] }), PARAMS)

    expect(res.status).toBe(200)
    expect(prisma.menu.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['m1', 'm2'] }, venueId: 'v1', deletedAt: null },
      select: { id: true },
    })
    expect(tx.serviceMenu.create).toHaveBeenCalledWith({
      data: { serviceId: 'svc1', menuId: 'm1', sortOrder: 0 },
    })
    // Re-adding a previously removed menu revives the same junction row.
    expect(tx.serviceMenu.update).toHaveBeenCalledWith({
      where: { id: 'sm2' },
      data: { deletedAt: null, sortOrder: 1 },
    })
    expect(tx.serviceMenu.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['sm-old'] }, deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    })
  })

  it('leaves attached menus untouched when menuIds is omitted', async () => {
    const res = await PUT(putReq(BASE_BODY), PARAMS)

    expect(res.status).toBe(200)
    expect(prisma.menu.findMany).not.toHaveBeenCalled()
    expect(tx.serviceMenu.findMany).not.toHaveBeenCalled()
    expect(tx.serviceMenu.create).not.toHaveBeenCalled()
    expect(tx.serviceMenu.update).not.toHaveBeenCalled()
    expect(tx.serviceMenu.updateMany).not.toHaveBeenCalled()
  })

  it('clears the set when menuIds is an empty array', async () => {
    tx.serviceMenu.findMany.mockResolvedValue([{ id: 'sm1', menuId: 'm1' }])

    const res = await PUT(putReq({ ...BASE_BODY, menuIds: [] }), PARAMS)

    expect(res.status).toBe(200)
    expect(prisma.menu.findMany).not.toHaveBeenCalled()
    expect(tx.serviceMenu.create).not.toHaveBeenCalled()
    expect(tx.serviceMenu.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['sm1'] }, deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    })
  })

  it('rejects an unknown or foreign-venue menu with 400 and writes nothing', async () => {
    prisma.menu.findMany.mockResolvedValue([{ id: 'm1' }])

    const res = await PUT(putReq({ ...BASE_BODY, menuIds: ['m1', 'm2'] }), PARAMS)

    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('MENUS MUST BELONG TO THE SERVICE VENUE')
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('rejects junk menuIds with 400 before any query', async () => {
    const res = await PUT(putReq({ ...BASE_BODY, menuIds: ['m1', 42] }), PARAMS)

    expect(res.status).toBe(400)
    expect(prisma.menu.findMany).not.toHaveBeenCalled()
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('locks a MANAGER to their own venue (403)', async () => {
    getServerSession.mockResolvedValue(MANAGER)

    const res = await PUT(putReq({ ...BASE_BODY, menuIds: ['m1'] }), PARAMS)

    expect(res.status).toBe(403)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('GET returns attached live menus as [{ id, name }] ordered by menu sortOrder', async () => {
    prisma.service.findUnique
      .mockReset()
      .mockResolvedValueOnce({ id: 'svc1', venueId: 'v1', deletedAt: null })
      .mockResolvedValueOnce({
        id: 'svc1',
        name: 'FRIDAY MENU',
        slots: [],
        exceptions: [],
        menus: [
          {
            sortOrder: 0,
            deletedAt: null,
            menu: { id: 'm2', name: 'DINNER', sortOrder: 2, deletedAt: null },
          },
          {
            sortOrder: 1,
            deletedAt: null,
            menu: { id: 'm1', name: 'LUNCH', sortOrder: 1, deletedAt: null },
          },
        ],
      })

    const res = await GET({} as NextRequest, PARAMS)

    expect(res.status).toBe(200)
    expect((await res.json()).menus).toEqual([
      { id: 'm1', name: 'LUNCH' },
      { id: 'm2', name: 'DINNER' },
    ])
  })
})
