import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  prisma: {
    giftCardTemplate: { findFirst: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    $transaction: vi.fn(),
  },
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess: mocks.guardAccess }))

import { PUT } from './route'

const params = { params: { id: 't1' } }

function request(body: unknown, cookie?: string): NextRequest {
  return new NextRequest('http://localhost/api/admin/gift-card-templates/t1', {
    method: 'PUT',
    headers: {
      'content-type': 'application/json',
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue({
    user: { id: 's1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
  })
  mocks.guardAccess.mockResolvedValue(null)
  mocks.prisma.giftCardTemplate.update.mockResolvedValue({ id: 't1', name: 'HOLIDAY' })
  mocks.prisma.giftCardTemplate.updateMany.mockResolvedValue({ count: 0 })
  mocks.prisma.$transaction.mockImplementation(async (fn: (tx: typeof mocks.prisma) => unknown) => fn(mocks.prisma))
})

describe('PUT /api/admin/gift-card-templates/[id] — active venue', () => {
  it('edits a template in a non-home active venue', async () => {
    mocks.prisma.giftCardTemplate.findFirst.mockResolvedValue({
      id: 't1',
      venueId: 'v2',
      filePath: '/tmp/template.pdf',
      fieldMapping: [],
      isActive: false,
    })

    const res = await PUT(
      request({ name: 'HOLIDAY' }, 'admin-active-venue=v2'),
      params,
    )

    expect(res.status).toBe(200)
    expect(mocks.prisma.giftCardTemplate.findFirst).toHaveBeenCalledWith({
      where: { id: 't1', venueId: 'v2', deletedAt: null },
    })
    expect(mocks.prisma.giftCardTemplate.update).toHaveBeenCalledWith({
      where: { id: 't1' },
      data: expect.objectContaining({ name: 'HOLIDAY' }),
    })
  })

  it('refuses a row from another venue with 404', async () => {
    mocks.prisma.giftCardTemplate.findFirst.mockResolvedValue(null)

    const res = await PUT(
      request({ name: 'HOLIDAY' }, 'admin-active-venue=v2'),
      params,
    )

    expect(res.status).toBe(404)
    expect(mocks.prisma.giftCardTemplate.findFirst).toHaveBeenCalledWith({
      where: { id: 't1', venueId: 'v2', deletedAt: null },
    })
    expect(mocks.prisma.giftCardTemplate.update).not.toHaveBeenCalled()
  })

  it('refuses ALL VENUES with 400 VENUE_REQUIRED', async () => {
    const res = await PUT(request({ name: 'HOLIDAY' }, 'admin-active-venue=all'), params)

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({
      error: 'SELECT A VENUE IN THE LEFT PANEL',
      code: 'VENUE_REQUIRED',
    })
    expect(mocks.prisma.giftCardTemplate.findFirst).not.toHaveBeenCalled()
  })
})
