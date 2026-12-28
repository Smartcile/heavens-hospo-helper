import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => {
  const prisma = {
    accessRole: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    staffAccessRole: { updateMany: vi.fn() },
    $transaction: vi.fn(),
  }
  return { prisma, getServerSession: vi.fn() }
})

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))

import { DELETE, PUT } from './route'
import { staffHasPermission } from '@/lib/permissions'

vi.mock('@/lib/permissions', () => ({
  guardAccess: vi.fn(async (session: { user?: { role?: string } } | null) =>
    session?.user?.role === 'ADMIN'
      ? null
      : { status: session ? 403 : 401, json: async () => ({ error: session ? 'Forbidden' : 'Unauthorized' }) },
  ),
  staffHasPermission: vi.fn(async () => true),
}))

const ADMIN = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] } }
const MANAGER = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } }

const ROLE = {
  id: 'r1',
  venueId: 'v1',
  name: 'CALENDAR + PARKING',
  description: 'DESK TEAM',
  isActive: true,
  sortOrder: 0,
  deletedAt: null,
  permissions: [{ permissionKey: 'calendar.calendar.view' }],
}

const UPDATED_ROW = {
  id: 'r1',
  venueId: 'v1',
  name: 'FRONT DESK',
  description: 'UPDATED',
  isActive: true,
  sortOrder: 0,
  venue: { id: 'v1', name: 'THE TESTURANT' },
  permissions: [{ permissionKey: 'calendar.calendar.view' }, { permissionKey: 'performance.parking.view' }],
  _count: { assignments: 1 },
}

function request(method: 'PUT' | 'DELETE', body?: unknown): NextRequest {
  return new NextRequest('http://localhost/api/admin/access-roles/r1', {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(staffHasPermission).mockResolvedValue(true)
  mocks.getServerSession.mockResolvedValue(ADMIN)
  mocks.prisma.accessRole.findUnique.mockResolvedValue(ROLE)
  mocks.prisma.accessRole.update.mockResolvedValue(UPDATED_ROW)
  mocks.prisma.staffAccessRole.updateMany.mockResolvedValue({ count: 2 })
  mocks.prisma.$transaction.mockImplementation(async (fn: (tx: typeof mocks.prisma) => unknown) =>
    fn(mocks.prisma),
  )
})

describe('PUT /api/admin/access-roles/[id]', () => {
  it('is ADMIN-only and 404s a missing or deleted role', async () => {
    mocks.getServerSession.mockResolvedValueOnce(MANAGER)
    expect((await PUT(request('PUT', { name: 'X' }), { params: { id: 'r1' } })).status).toBe(403)

    mocks.prisma.accessRole.findUnique.mockResolvedValueOnce(null)
    expect((await PUT(request('PUT', { name: 'X' }), { params: { id: 'r1' } })).status).toBe(404)

    mocks.prisma.accessRole.findUnique.mockResolvedValueOnce({ ...ROLE, deletedAt: new Date() })
    expect((await PUT(request('PUT', { name: 'X' }), { params: { id: 'r1' } })).status).toBe(404)
  })

  it('renames the role, replaces its key set and returns the shaped role', async () => {
    mocks.prisma.accessRole.findUnique.mockResolvedValueOnce(ROLE)
    const res = await PUT(
      request('PUT', {
        name: '  front desk ',
        description: ' updated ',
        permissionKeys: ['performance.parking.view', 'bogus.key'],
      }),
      { params: { id: 'r1' } },
    )
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.name).toBe('FRONT DESK')
    expect(body.permissionKeys).toEqual(['calendar.calendar.view', 'performance.parking.view'])
    expect(mocks.prisma.accessRole.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'r1' },
        data: expect.objectContaining({
          name: 'FRONT DESK',
          description: 'updated',
          permissions: {
            deleteMany: {},
            create: [{ permissionKey: 'performance.parking.view' }],
          },
        }),
      }),
    )
  })

  it('rejects a rename that clashes with another role at the venue', async () => {
    mocks.prisma.accessRole.findUnique
      .mockResolvedValueOnce(ROLE)
      .mockResolvedValueOnce({ id: 'r2' })
    const res = await PUT(request('PUT', { name: 'TAKEN' }), { params: { id: 'r1' } })
    expect(res.status).toBe(409)
    expect(mocks.prisma.accessRole.update).not.toHaveBeenCalled()
  })

  it('rejects a blank name', async () => {
    mocks.prisma.accessRole.findUnique.mockResolvedValueOnce(ROLE)
    const res = await PUT(request('PUT', { name: '   ' }), { params: { id: 'r1' } })
    expect(res.status).toBe(422)
    expect((await res.json()).error).toBe('ROLE NAME IS REQUIRED')
  })

  it('cannot grant keys the caller lacks', async () => {
    mocks.prisma.accessRole.findUnique.mockResolvedValueOnce(ROLE)
    vi.mocked(staffHasPermission).mockImplementation(async (_staffId, _venueId, key) => key === 'team.staff.access')
    const res = await PUT(
      request('PUT', { permissionKeys: ['settings.system.manage'] }),
      { params: { id: 'r1' } },
    )
    expect(res.status).toBe(403)
    expect((await res.json()).error).toBe('CANNOT GRANT PERMISSIONS YOU DO NOT HOLD')
    expect(mocks.prisma.accessRole.update).not.toHaveBeenCalled()
  })

  it('refuses a role belonging to a venue the session cannot access', async () => {
    mocks.prisma.accessRole.findUnique.mockResolvedValueOnce({ ...ROLE, venueId: 'v2' })
    const res = await PUT(request('PUT', { name: 'TAKEN' }), { params: { id: 'r1' } })
    expect(res.status).toBe(403)
    expect(mocks.prisma.accessRole.update).not.toHaveBeenCalled()
  })
})

describe('DELETE /api/admin/access-roles/[id]', () => {
  it('is ADMIN-only', async () => {
    mocks.getServerSession.mockResolvedValue(MANAGER)
    expect((await DELETE(request('DELETE'), { params: { id: 'r1' } })).status).toBe(403)
  })

  it('404s a missing role', async () => {
    mocks.prisma.accessRole.findUnique.mockResolvedValueOnce(null)
    expect((await DELETE(request('DELETE'), { params: { id: 'r1' } })).status).toBe(404)
  })

  it('refuses to delete a role with permissions the caller lacks', async () => {
    mocks.prisma.accessRole.findUnique.mockResolvedValueOnce({
      ...ROLE,
      permissions: [{ permissionKey: 'settings.system.manage' }],
    })
    vi.mocked(staffHasPermission).mockImplementation(async (_staffId, _venueId, key) => key === 'team.staff.access')
    const res = await DELETE(request('DELETE'), { params: { id: 'r1' } })
    expect(res.status).toBe(403)
    expect(mocks.prisma.accessRole.update).not.toHaveBeenCalled()
    expect(mocks.prisma.staffAccessRole.updateMany).not.toHaveBeenCalled()
  })

  it('refuses to delete a role at an inaccessible venue', async () => {
    mocks.prisma.accessRole.findUnique.mockResolvedValueOnce({ ...ROLE, venueId: 'v2' })
    const res = await DELETE(request('DELETE'), { params: { id: 'r1' } })
    expect(res.status).toBe(403)
    expect(mocks.prisma.accessRole.update).not.toHaveBeenCalled()
  })

  it('soft-deletes the role and its live staff assignments (no hard delete)', async () => {
    const res = await DELETE(request('DELETE'), { params: { id: 'r1' } })
    expect(res.status).toBe(200)
    expect(mocks.prisma.accessRole.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'r1' },
        data: { deletedAt: expect.any(Date) },
      }),
    )
    expect(mocks.prisma.staffAccessRole.updateMany).toHaveBeenCalledWith({
      where: { roleId: 'r1', deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    })
    expect(mocks.prisma.accessRole).not.toHaveProperty('delete')
  })
})
