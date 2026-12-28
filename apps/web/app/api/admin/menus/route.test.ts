import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { prisma, getServerSession, guardAccess, liveProductSharesForVenue } = vi.hoisted(() => ({
  prisma: {
    menu: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    menuServingWindow: { deleteMany: vi.fn(), createMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  liveProductSharesForVenue: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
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

import { GET, POST } from './route'

function req(body: unknown) {
  return {
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body,
    nextUrl: new URL('http://localhost/api/admin/menus'),
  } as unknown as NextRequest
}

const SESSION = { user: { id: 'st1', role: 'ADMIN', venueId: 'v1' } }

describe('/api/admin/menus POST servingWindows (#470)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getServerSession.mockResolvedValue(SESSION)
    guardAccess.mockResolvedValue(null)
    prisma.menu.findFirst.mockResolvedValue(null)
    prisma.menu.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      id: 'm1',
      ...data,
    }))
    liveProductSharesForVenue.mockResolvedValue({ live: new Set(), overrides: new Map() })
  })

  it('creates nested MenuServingWindow rows from servingWindows', async () => {
    const res = await POST(
      req({
        name: 'lunch',
        servingWindows: [
          { dayOfWeek: 5, fromTime: '17:00', toTime: null },
          { dayOfWeek: 1, fromTime: '11:30', toTime: '14:30' },
        ],
      }),
    )

    expect(res.status).toBe(201)
    expect(prisma.menu.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        name: 'LUNCH',
        servingWindows: {
          create: [
            { dayOfWeek: 1, fromTime: '11:30', toTime: '14:30' },
            { dayOfWeek: 5, fromTime: '17:00', toTime: null },
          ],
        },
      }),
    })
  })

  it('rejects invalid servingWindows with 400 and creates nothing', async () => {
    const res = await POST(
      req({
        name: 'LUNCH',
        servingWindows: [{ dayOfWeek: 1, fromTime: '14:30', toTime: '11:30' }],
      }),
    )

    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('SERVING TO TIME MUST BE AFTER FROM TIME')
    expect(prisma.menu.create).not.toHaveBeenCalled()
  })

  it('creates no serving window rows when servingWindows is absent', async () => {
    const res = await POST(req({ name: 'LUNCH' }))

    expect(res.status).toBe(201)
    const data = prisma.menu.create.mock.calls[0][0].data
    expect(data).not.toHaveProperty('servingWindows')
  })

  it('revives a soft-deleted menu and replaces its windows only when supplied', async () => {
    prisma.menu.findFirst.mockResolvedValue({ id: 'old1', deletedAt: new Date('2026-01-01') })
    prisma.menu.update.mockResolvedValue({ id: 'old1', name: 'LUNCH' })

    const res = await POST(
      req({
        name: 'LUNCH',
        servingWindows: [{ dayOfWeek: 2, fromTime: '09:00', toTime: '' }],
      }),
    )

    expect(res.status).toBe(201)
    expect(prisma.menu.update).toHaveBeenCalledWith({
      where: { id: 'old1' },
      data: expect.objectContaining({
        servingWindows: {
          deleteMany: {},
          create: [{ dayOfWeek: 2, fromTime: '09:00', toTime: null }],
        },
      }),
    })

    prisma.menu.update.mockClear()
    await POST(req({ name: 'LUNCH' }))
    expect(prisma.menu.update.mock.calls[0][0].data).not.toHaveProperty('servingWindows')
  })

  it('keeps the create guard before any serving window validation', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))

    const res = await POST(req({ name: 'LUNCH', servingWindows: 'bad' }))
    expect(res.status).toBe(403)
    expect(prisma.menu.create).not.toHaveBeenCalled()
  })
})

describe('/api/admin/menus GET attached services (#471)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getServerSession.mockResolvedValue(SESSION)
    guardAccess.mockResolvedValue(null)
    liveProductSharesForVenue.mockResolvedValue({ live: new Set(), overrides: new Map() })
  })

  it('shapes each menu services as [{ id, name }] for live active services', async () => {
    prisma.menu.findMany.mockResolvedValue([
      {
        id: 'm1',
        name: 'LUNCH',
        items: [],
        services: [
          { sortOrder: 0, service: { id: 's2', name: 'DINNER SERVICE', isActive: true, deletedAt: null } },
          { sortOrder: 1, service: { id: 's1', name: 'ALCOVE', isActive: true, deletedAt: null } },
          { sortOrder: 2, service: { id: 's3', name: 'OFF SERVICE', isActive: false, deletedAt: null } },
        ],
      },
    ])

    const res = await GET({
      nextUrl: new URL('http://localhost/api/admin/menus?venueId=v1'),
    } as unknown as NextRequest)

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body[0].services).toEqual([
      { id: 's1', name: 'ALCOVE' },
      { id: 's2', name: 'DINNER SERVICE' },
    ])
  })
})
