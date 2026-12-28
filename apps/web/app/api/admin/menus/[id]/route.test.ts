import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, tx, getServerSession, guardAccess, liveProductSharesForVenue } = vi.hoisted(() => {
  const tx = {
    menu: { update: vi.fn() },
    menuGroup: { findMany: vi.fn(), update: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
    menuMenuItem: { findMany: vi.fn(), update: vi.fn(), create: vi.fn(), deleteMany: vi.fn() },
    menuServingWindow: { deleteMany: vi.fn(), createMany: vi.fn() },
  }
  return {
    prisma: {
      menu: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
      $transaction: vi.fn(),
    },
    tx,
    getServerSession: vi.fn(),
    guardAccess: vi.fn(),
    liveProductSharesForVenue: vi.fn(),
  }
})

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma, Prisma: { DbNull: null } }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/menu-lines.server', () => ({
  menuInclude: {},
  shapeMenuLine: (l: unknown) => l,
  filterVisibleMenuItems: (items: unknown[]) => items,
}))
vi.mock('@/lib/venue-sharing.server', () => ({ liveProductSharesForVenue }))

import { PUT } from './route'

function req(body: unknown) {
  return {
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body,
  } as unknown as NextRequest
}

const SESSION = { user: { id: 'st1', role: 'ADMIN', venueId: 'v1' } }
const PARAMS = { params: { id: 'm1' } }

describe('/api/admin/menus/[id] PUT servingWindows (#470)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getServerSession.mockResolvedValue(SESSION)
    guardAccess.mockResolvedValue(null)
    prisma.menu.findFirst.mockResolvedValue({
      id: 'm1',
      venueId: 'v1',
      minPax: null,
      maxPax: null,
    })
    prisma.menu.findUnique.mockResolvedValue({ id: 'm1', venueId: 'v1', items: [], servingWindows: [] })
    prisma.$transaction.mockImplementation(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx))
    liveProductSharesForVenue.mockResolvedValue({ live: new Set(), overrides: new Map() })
  })

  it('replaces serving windows even when groups and items are omitted', async () => {
    const res = await PUT(
      req({
        servingWindows: [
          { dayOfWeek: 1, fromTime: '11:30', toTime: '14:30' },
          { dayOfWeek: 2, fromTime: '11:30', toTime: null },
        ],
      }),
      PARAMS,
    )

    expect(res.status).toBe(200)
    expect(tx.menu.update).not.toHaveBeenCalled()
    expect(tx.menuServingWindow.deleteMany).toHaveBeenCalledWith({ where: { menuId: 'm1' } })
    expect(tx.menuServingWindow.createMany).toHaveBeenCalledWith({
      data: [
        { menuId: 'm1', dayOfWeek: 1, fromTime: '11:30', toTime: '14:30' },
        { menuId: 'm1', dayOfWeek: 2, fromTime: '11:30', toTime: null },
      ],
    })
  })

  it('leaves serving windows untouched when the field is omitted', async () => {
    const res = await PUT(req({ name: 'NEW NAME' }), PARAMS)

    expect(res.status).toBe(200)
    expect(tx.menuServingWindow.deleteMany).not.toHaveBeenCalled()
    expect(tx.menuServingWindow.createMany).not.toHaveBeenCalled()
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prisma.menu.update).toHaveBeenCalledWith({
      where: { id: 'm1' },
      data: { name: 'NEW NAME' },
    })
  })

  it('clears serving windows when an empty array is sent', async () => {
    const res = await PUT(req({ servingWindows: [] }), PARAMS)

    expect(res.status).toBe(200)
    expect(tx.menuServingWindow.deleteMany).toHaveBeenCalledWith({ where: { menuId: 'm1' } })
    expect(tx.menuServingWindow.createMany).not.toHaveBeenCalled()
  })

  it('rejects invalid serving windows with 400 and writes nothing', async () => {
    const res = await PUT(
      req({ servingWindows: [{ dayOfWeek: 9, fromTime: '09:00', toTime: '10:00' }] }),
      PARAMS,
    )

    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('SERVING DAY MUST BE 0–6 (SUN–SAT)')
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })
})
