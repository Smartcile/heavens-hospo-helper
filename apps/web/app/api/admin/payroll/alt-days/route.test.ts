import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: { alternativeDay: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() } },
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

import { GET, PATCH } from './route'

const MANAGER = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } }
const ADMIN = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }

function get(query: string, cookie?: string) {
  const headers: Record<string, string> = {}
  if (cookie) headers.cookie = cookie
  return new NextRequest(`http://localhost/api/admin/payroll/alt-days${query}`, { headers })
}

function patch(body: Record<string, unknown>, cookie?: string) {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (cookie) headers.cookie = cookie
  return new NextRequest('http://localhost/api/admin/payroll/alt-days', {
    method: 'PATCH',
    headers,
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  prisma.alternativeDay.findMany.mockResolvedValue([])
  prisma.alternativeDay.findUnique.mockResolvedValue({
    id: 'ad1',
    venueId: 'v1',
    deletedAt: null,
    takenOn: null,
  })
  prisma.alternativeDay.update.mockResolvedValue({ id: 'ad1', takenOn: new Date('2026-12-15T00:00:00Z') })
})

describe('GET /api/admin/payroll/alt-days', () => {
  it('refuses a manager listing another venue (#326)', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await GET(get('?venueId=v2', 'admin-active-venue=v1'))
    expect(res.status).toBe(403)
    expect(prisma.alternativeDay.findMany).not.toHaveBeenCalled()
  })

  it('lists the manager active venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await GET(get('?venueId=v1', 'admin-active-venue=v1'))
    expect(res.status).toBe(200)
    expect(prisma.alternativeDay.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ venueId: 'v1' }) }),
    )
  })

  it('lets an admin list an accessible venue', async () => {
    const res = await GET(get('?venueId=v2'))
    expect(res.status).toBe(200)
    expect(prisma.alternativeDay.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ venueId: 'v2' }) }),
    )
  })
})

describe('PATCH /api/admin/payroll/alt-days', () => {
  it('refuses a manager marking another venue day taken', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.alternativeDay.findUnique.mockResolvedValue({ id: 'ad1', venueId: 'v2', deletedAt: null })
    const res = await PATCH(patch({ id: 'ad1', takenOn: '2026-12-15' }, 'admin-active-venue=v1'))
    expect(res.status).toBe(403)
    expect(prisma.alternativeDay.update).not.toHaveBeenCalled()
  })

  it('marks a day at the manager active venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await PATCH(patch({ id: 'ad1', takenOn: '2026-12-15' }, 'admin-active-venue=v1'))
    expect(res.status).toBe(200)
    expect(prisma.alternativeDay.update).toHaveBeenCalled()
  })

  it('lets an admin mark an accessible venue day', async () => {
    prisma.alternativeDay.findUnique.mockResolvedValue({ id: 'ad1', venueId: 'v2', deletedAt: null })
    const res = await PATCH(patch({ id: 'ad1', takenOn: '2026-12-15' }))
    expect(res.status).toBe(200)
  })
})
