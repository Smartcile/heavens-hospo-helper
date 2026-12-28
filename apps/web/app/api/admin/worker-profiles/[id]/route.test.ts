import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => {
  const prisma = {
    workerProfile: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    workerProfilePermission: {
      upsert: vi.fn(),
      updateMany: vi.fn(),
    },
    staffWorkerProfile: {
      count: vi.fn(),
      findMany: vi.fn(),
    },
    $transaction: vi.fn(),
  }
  return { prisma, getServerSession: vi.fn(), guardAccess: vi.fn(), resolveScopedVenueId: vi.fn() }
})

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess: mocks.guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId: mocks.resolveScopedVenueId }))

import { DELETE, PUT } from './route'
import { staffHasPermission } from '@/lib/permissions'

const ADMIN = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] } }
const MANAGER = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } }

const PROFILE = {
  id: 'p1',
  venueId: 'v1',
  name: 'TASKS ONLY',
  description: 'FLOOR BASICS',
  isActive: true,
  sortOrder: 0,
  deletedAt: null,
  permissions: [{ permissionKey: 'worker.tasks.view' }],
}

const SAVED_ROW = {
  id: 'p1',
  venueId: 'v1',
  name: 'TASKS ONLY',
  description: 'FLOOR BASICS',
  isActive: true,
  sortOrder: 0,
  venue: { id: 'v1', name: 'THE TESTURANT' },
  permissions: [{ permissionKey: 'worker.tasks.view' }],
  _count: { assignments: 1 },
}

function req(method: 'PUT' | 'DELETE', body?: unknown) {
  return new NextRequest('http://localhost/api/admin/worker-profiles/p1', {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}
const params = { params: { id: 'p1' } }

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(staffHasPermission).mockResolvedValue(true)
  mocks.getServerSession.mockResolvedValue(ADMIN)
  mocks.guardAccess.mockResolvedValue(null)
  mocks.resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  mocks.prisma.workerProfile.findUnique.mockResolvedValue(PROFILE)
  mocks.prisma.workerProfile.update.mockResolvedValue({})
  mocks.prisma.workerProfilePermission.upsert.mockResolvedValue({})
  mocks.prisma.workerProfilePermission.updateMany.mockResolvedValue({ count: 0 })
  mocks.prisma.staffWorkerProfile.count.mockResolvedValue(0)
  mocks.prisma.staffWorkerProfile.findMany.mockResolvedValue([])
  mocks.prisma.$transaction.mockImplementation(async (fn: (tx: typeof mocks.prisma) => unknown) =>
    fn(mocks.prisma),
  )
})

describe('PUT /api/admin/worker-profiles/[id]', () => {
  it('refuses the target profile venue without team.staff.access there', async () => {
    vi.mocked(staffHasPermission).mockResolvedValue(false)
    const res = await PUT(req('PUT', { name: 'NEW NAME' }), params)
    expect(res.status).toBe(403)
    expect(mocks.prisma.workerProfile.update).not.toHaveBeenCalled()
  })

  it('requires a session, the grant and venue access', async () => {
    mocks.getServerSession.mockResolvedValueOnce(null)
    expect((await PUT(req('PUT', {}), params)).status).toBe(401)

    mocks.getServerSession.mockResolvedValueOnce(ADMIN)
    mocks.guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await PUT(req('PUT', {}), params)).status).toBe(403)
    expect(mocks.guardAccess).toHaveBeenCalledWith(ADMIN, expect.anything(), 'team.staff.access')

    mocks.resolveScopedVenueId.mockReturnValueOnce({ error: 'FORBIDDEN' })
    expect((await PUT(req('PUT', {}), params)).status).toBe(403)
  })

  it('404s a missing or deleted profile', async () => {
    mocks.prisma.workerProfile.findUnique.mockResolvedValueOnce(null)
    expect((await PUT(req('PUT', {}), params)).status).toBe(404)
    mocks.prisma.workerProfile.findUnique.mockResolvedValueOnce({ ...PROFILE, deletedAt: new Date() })
    expect((await PUT(req('PUT', {}), params)).status).toBe(404)
  })

  it('updates the profile and replaces its permission set', async () => {
    mocks.prisma.workerProfile.findUnique
      .mockResolvedValueOnce(PROFILE)
      .mockResolvedValueOnce(SAVED_ROW)
    const res = await PUT(
      req('PUT', {
        name: 'tasks only',
        description: 'FLOOR BASICS',
        permissionKeys: ['worker.tasks.author'],
      }),
      params,
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.workerProfile.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'p1' },
        data: expect.objectContaining({ name: 'TASKS ONLY' }),
      }),
    )
    expect(mocks.prisma.workerProfilePermission.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { profileId_permissionKey: { profileId: 'p1', permissionKey: 'worker.tasks.view' } },
      }),
    )
    expect(mocks.prisma.workerProfilePermission.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { profileId_permissionKey: { profileId: 'p1', permissionKey: 'worker.tasks.author' } },
      }),
    )
    expect((await res.json()).holderCount).toBe(1)
  })

  it('rejects a rename onto another live profile name', async () => {
    mocks.prisma.workerProfile.findUnique
      .mockResolvedValueOnce(PROFILE)
      .mockResolvedValueOnce({ id: 'p2' })
    const res = await PUT(req('PUT', { name: 'OTHER' }), params)
    expect(res.status).toBe(409)
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('maps a manager to their effective venue only', async () => {
    mocks.getServerSession.mockResolvedValue(MANAGER)
    mocks.resolveScopedVenueId.mockReturnValueOnce({ venueId: 'v2' })
    const res = await PUT(req('PUT', { description: 'X' }), params)
    expect(res.status).toBe(403)
  })
})

describe('DELETE /api/admin/worker-profiles/[id]', () => {
  it('refuses the target profile venue without team.staff.access there', async () => {
    vi.mocked(staffHasPermission).mockResolvedValue(false)
    const res = await DELETE(req('DELETE'), params)
    expect(res.status).toBe(403)
    expect(mocks.prisma.workerProfile.update).not.toHaveBeenCalled()
  })

  it('requires a session and the grant', async () => {
    mocks.getServerSession.mockResolvedValueOnce(null)
    expect((await DELETE(req('DELETE'), params)).status).toBe(401)
    mocks.getServerSession.mockResolvedValueOnce(ADMIN)
    mocks.guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await DELETE(req('DELETE'), params)).status).toBe(403)
  })

  it('refuses to delete a profile that is assigned (409 IN USE)', async () => {
    mocks.prisma.staffWorkerProfile.count.mockResolvedValue(2)
    mocks.prisma.staffWorkerProfile.findMany.mockResolvedValue([
      { staff: { id: 's1', firstName: 'JANE', lastName: 'SMITH' } },
      { staff: { id: 's2', firstName: 'SAM', lastName: 'LEE' } },
    ])
    const res = await DELETE(req('DELETE'), params)
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error: 'IN USE',
      assignedCount: 2,
      staff: [
        { id: 's1', name: 'JANE SMITH' },
        { id: 's2', name: 'SAM LEE' },
      ],
    })
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('soft-deletes the profile and its permissions when unassigned', async () => {
    const res = await DELETE(req('DELETE'), params)
    expect(res.status).toBe(200)
    expect(mocks.prisma.workerProfile.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'p1' },
        data: { deletedAt: expect.any(Date) },
      }),
    )
    expect(mocks.prisma.workerProfilePermission.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { profileId: 'p1', deletedAt: null },
        data: { deletedAt: expect.any(Date) },
      }),
    )
  })

  it('404s a missing profile', async () => {
    mocks.prisma.workerProfile.findUnique.mockResolvedValueOnce(null)
    expect((await DELETE(req('DELETE'), params)).status).toBe(404)
  })
})
