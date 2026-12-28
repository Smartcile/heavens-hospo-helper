import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { getServerSession, guardAccess, resolveScopedVenueId, prisma } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  prisma: {
    deliveryCapture: { findFirst: vi.fn(), updateMany: vi.fn() },
  },
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
vi.mock('@hospo-ops/db', () => ({ prisma }))

import { PATCH } from './route'

function patch(body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/admin/delivery-captures/c1', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const params = { params: { id: 'c1' } }

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } })
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  prisma.deliveryCapture.findFirst.mockResolvedValue({ id: 'c1', status: 'PENDING' })
  prisma.deliveryCapture.updateMany.mockResolvedValue({ count: 1 })
})

describe('PATCH /api/admin/delivery-captures/[id]', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await PATCH(patch({ action: 'DISMISS', reason: 'X' }), params)).status).toBe(401)
  })

  it('needs the compliance deliveries edit grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await PATCH(patch({ action: 'DISMISS', reason: 'X' }), params)
    expect(res.status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'compliance.deliveries.edit')
    expect(prisma.deliveryCapture.findFirst).not.toHaveBeenCalled()
  })

  it('refuses an unknown action', async () => {
    const res = await PATCH(patch({ action: 'COMPLETE' }), params)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('UNKNOWN ACTION')
  })

  it('requires a reason to dismiss', async () => {
    const res = await PATCH(patch({ action: 'DISMISS', reason: '   ' }), params)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('A REASON IS REQUIRED')
    expect(prisma.deliveryCapture.updateMany).not.toHaveBeenCalled()
  })

  it('404s a capture outside the acting venue', async () => {
    prisma.deliveryCapture.findFirst.mockResolvedValue(null)
    const res = await PATCH(patch({ action: 'DISMISS', reason: 'DUPLICATE' }), params)
    expect(res.status).toBe(404)
    expect(prisma.deliveryCapture.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'c1', venueId: 'v1', deletedAt: null } }),
    )
  })

  it('dismisses a PENDING capture with the reviewer + reason', async () => {
    const res = await PATCH(patch({ action: 'DISMISS', reason: '  DUPLICATE LOG ' }), params)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ success: true, status: 'DISMISSED' })
    expect(prisma.deliveryCapture.updateMany).toHaveBeenCalledWith({
      where: { id: 'c1', status: 'PENDING', deletedAt: null },
      data: expect.objectContaining({
        status: 'DISMISSED',
        reviewedById: 'u1',
        reviewedAt: expect.any(Date),
        reviewNote: 'DUPLICATE LOG',
      }),
    })
  })

  it('409s a double review and a lost race', async () => {
    prisma.deliveryCapture.findFirst.mockResolvedValue({ id: 'c1', status: 'DISMISSED' })
    const already = await PATCH(patch({ action: 'DISMISS', reason: 'DUP' }), params)
    expect(already.status).toBe(409)
    expect(prisma.deliveryCapture.updateMany).not.toHaveBeenCalled()

    prisma.deliveryCapture.findFirst.mockResolvedValue({ id: 'c1', status: 'PENDING' })
    prisma.deliveryCapture.updateMany.mockResolvedValue({ count: 0 })
    const raced = await PATCH(patch({ action: 'DISMISS', reason: 'DUP' }), params)
    expect(raced.status).toBe(409)
  })

  it('refuses a cross-venue manager', async () => {
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    const res = await PATCH(patch({ action: 'DISMISS', reason: 'DUP' }), params)
    expect(res.status).toBe(403)
    expect(prisma.deliveryCapture.findFirst).not.toHaveBeenCalled()
  })
})
