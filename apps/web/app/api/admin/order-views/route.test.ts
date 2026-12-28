import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: { orderView: { findMany: vi.fn(), create: vi.fn() } },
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

import { GET, POST } from './route'

function get(url: string, cookie?: string) {
  const headers: Record<string, string> = {}
  if (cookie) headers.cookie = cookie
  return new NextRequest(`http://localhost${url}`, { headers })
}

function post(body: Record<string, unknown>, cookie?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (cookie) headers.cookie = cookie
  return new NextRequest('http://localhost/api/admin/order-views', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })
}

const MANAGER = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }
const ADMIN = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  prisma.orderView.findMany.mockResolvedValue([])
  prisma.orderView.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'ov1', ...data }))
})

describe('GET /api/admin/order-views', () => {
  it('reads the manager validated active venue (#326)', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await GET(get('/api/admin/order-views?venueId=v1', 'admin-active-venue=v1'))
    expect(res.status).toBe(200)
    expect(prisma.orderView.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ venueId: 'v1' }) }),
    )
  })

  it('refuses a single-venue manager reading another venue', async () => {
    getServerSession.mockResolvedValue({ ...MANAGER, user: { ...MANAGER.user, availableVenueIds: ['v1'] } })
    const res = await GET(get('/api/admin/order-views?venueId=v2', 'admin-active-venue=v1'))
    expect(res.status).toBe(403)
    expect(prisma.orderView.findMany).not.toHaveBeenCalled()
  })

  it('lets an admin read an accessible venue', async () => {
    await GET(get('/api/admin/order-views?venueId=v2'))
    expect(prisma.orderView.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ venueId: 'v2' }) }),
    )
  })
})

describe('POST /api/admin/order-views', () => {
  it('refuses a single-venue manager writing another venue', async () => {
    getServerSession.mockResolvedValue({ ...MANAGER, user: { ...MANAGER.user, availableVenueIds: ['v1'] } })
    const res = await POST(
      post({ venueId: 'v2', name: 'DINNER', viewType: 'SERVICE' }, 'admin-active-venue=v1'),
    )
    expect(res.status).toBe(403)
    expect(prisma.orderView.create).not.toHaveBeenCalled()
  })

  it('writes the manager validated active venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await POST(
      post({ venueId: 'v2', name: 'DINNER', viewType: 'SERVICE' }, 'admin-active-venue=v2'),
    )
    expect(res.status).toBe(201)
    expect(prisma.orderView.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ venueId: 'v2' }) }),
    )
  })

  it('lets an admin write an accessible venue', async () => {
    const res = await POST(post({ venueId: 'v2', name: 'DINNER', viewType: 'SERVICE' }))
    expect(res.status).toBe(201)
    expect(prisma.orderView.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ venueId: 'v2' }) }),
    )
  })
})
