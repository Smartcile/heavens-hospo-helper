import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, recordVenueShareEvent } = vi.hoisted(() => ({
  prisma: {
    menuItemVenue: { findUnique: vi.fn(), update: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  recordVenueShareEvent: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-sharing.server', () => ({ recordVenueShareEvent }))

import { DELETE, PATCH } from './route'

const req = (body: unknown = {}) =>
  ({
    headers: new Headers({ 'content-type': 'application/json' }),
    cookies: { get: () => undefined },
    nextUrl: new URL('http://localhost/api/admin/menu-item-venues/mv1'),
    json: async () => body,
  }) as unknown as NextRequest

const SESSION = {
  user: { id: 'u1', name: 'ADMIN', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(SESSION)
  guardAccess.mockResolvedValue(null)
  prisma.menuItemVenue.update.mockResolvedValue({})
  recordVenueShareEvent.mockResolvedValue(undefined)
})

describe('/api/admin/menu-item-venues/[id]', () => {
  it('soft-revokes the share and records the audit (#319)', async () => {
    prisma.menuItemVenue.findUnique.mockResolvedValue({
      id: 'mv1',
      venueId: 'v2',
      deletedAt: null,
      menuItem: { id: 'm1', venueId: 'v1' },
    })

    const res = await DELETE(req(), { params: { id: 'mv1' } })
    expect(res.status).toBe(200)
    expect(prisma.menuItemVenue.update).toHaveBeenCalledWith({
      where: { id: 'mv1' },
      data: { deletedAt: expect.any(Date), isActive: false },
    })
    expect(recordVenueShareEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceVenueId: 'v1',
        targetVenueId: 'v2',
        scope: 'PRODUCTS',
        action: 'REVOKE',
      }),
    )
  })

  it('is idempotent for an already revoked share', async () => {
    prisma.menuItemVenue.findUnique.mockResolvedValue({
      id: 'mv1',
      venueId: 'v2',
      deletedAt: new Date(),
      menuItem: { id: 'm1', venueId: 'v1' },
    })
    const res = await DELETE(req(), { params: { id: 'mv1' } })
    expect(res.status).toBe(200)
    expect(prisma.menuItemVenue.update).not.toHaveBeenCalled()
  })

  it('refuses to revoke a share belonging to another manager venue', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })
    prisma.menuItemVenue.findUnique.mockResolvedValue({
      id: 'mv1',
      venueId: 'v2',
      deletedAt: null,
      menuItem: { id: 'm1', venueId: 'v1' },
    })

    const res = await DELETE(req(), { params: { id: 'mv1' } })
    expect(res.status).toBe(403)
    expect(prisma.menuItemVenue.update).not.toHaveBeenCalled()
  })

  it('rejects a price override on a revoked share', async () => {
    prisma.menuItemVenue.findUnique.mockResolvedValue({
      id: 'mv1',
      venueId: 'v2',
      deletedAt: new Date(),
      menuItem: { id: 'm1', venueId: 'v1' },
    })
    const res = await PATCH(req({ priceOverride: 15 }), { params: { id: 'mv1' } })
    expect(res.status).toBe(409)
  })

  it('rejects a negative or non-numeric price override', async () => {
    prisma.menuItemVenue.findUnique.mockResolvedValue({
      id: 'mv1',
      venueId: 'v2',
      deletedAt: null,
      menuItem: { id: 'm1', venueId: 'v1' },
    })
    const res = await PATCH(req({ priceOverride: -3 }), { params: { id: 'mv1' } })
    expect(res.status).toBe(422)
    expect(prisma.menuItemVenue.update).not.toHaveBeenCalled()
  })

  it('clears a price override with null', async () => {
    prisma.menuItemVenue.findUnique
      .mockResolvedValueOnce({
        id: 'mv1',
        venueId: 'v2',
        deletedAt: null,
        menuItem: { id: 'm1', venueId: 'v1' },
      })
      .mockResolvedValueOnce({ id: 'mv1', menuItem: { id: 'm1', name: 'DISH', price: 12 } })

    const res = await PATCH(req({ priceOverride: null }), { params: { id: 'mv1' } })
    expect(res.status).toBe(200)
    expect(prisma.menuItemVenue.update).toHaveBeenCalledWith({
      where: { id: 'mv1' },
      data: { priceOverride: null },
    })
  })
})
