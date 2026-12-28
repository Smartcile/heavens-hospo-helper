import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { db, getServerSession, guardAccess } = vi.hoisted(() => ({
  db: {
    menuItem: { findFirst: vi.fn(), findMany: vi.fn() },
    recipe: { findMany: vi.fn() },
    inventoryItem: { findMany: vi.fn() },
    unitOfMeasure: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@hospo-ops/db', () => ({ prisma: db }))

import { GET } from './route'

const params = { params: { id: 'p1' } }

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  db.menuItem.findFirst.mockResolvedValue({ id: 'p1', venueId: 'v1' })
  db.menuItem.findMany.mockResolvedValue([
    { id: 'p1', name: 'SET MENU', swiftPosId: 'SET65' },
    { id: 'p2', name: 'FRIES', swiftPosId: 'FRIES' },
  ])
  db.recipe.findMany.mockResolvedValue([{ id: 'r1', name: 'HALF FRY' }])
  db.inventoryItem.findMany.mockResolvedValue([{ id: 'i1', name: 'FLOUR', unit: 'kg' }])
  db.unitOfMeasure.findMany.mockResolvedValue([{ id: 'u1', name: 'G', kind: 'MASS' }])
})

describe('GET /api/admin/menu-items/[id]/options/targets', () => {
  it('returns live venue targets for the component picker without the parent itself', async () => {
    const res = await GET({} as NextRequest, params)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.menuItems).toEqual([{ id: 'p2', name: 'FRIES', swiftPosId: 'FRIES' }])
    expect(body.recipes).toEqual([{ id: 'r1', name: 'HALF FRY' }])
    expect(body.inventoryItems).toEqual([{ id: 'i1', name: 'FLOUR', unit: 'kg' }])
    expect(body.uoms).toEqual([{ id: 'u1', name: 'G', kind: 'MASS' }])
    expect(db.recipe.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'v1', deletedAt: null } }),
    )
  })

  it('is venue-locked for a manager', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'u2', role: 'MANAGER', venueId: 'v2' } })
    const res = await GET({} as NextRequest, params)
    expect(res.status).toBe(403)
  })
})
