import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => {
  const prisma = {
    accessRole: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
    },
    accessRolePermission: {
      deleteMany: vi.fn(),
      createMany: vi.fn(),
    },
    venue: { findUnique: vi.fn() },
    $transaction: vi.fn(),
  }
  return { prisma, getServerSession: vi.fn() }
})

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))

import { GET, POST } from './route'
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

const ROLE_ROW = {
  id: 'r1',
  venueId: 'v1',
  name: 'CALENDAR + PARKING',
  description: 'DESK TEAM',
  isActive: true,
  sortOrder: 0,
  venue: { id: 'v1', name: 'THE TESTURANT' },
  permissions: [{ permissionKey: 'calendar.calendar.view' }, { permissionKey: 'performance.parking.view' }],
  _count: { assignments: 2 },
}

function request(path: string, body?: unknown): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(staffHasPermission).mockResolvedValue(true)
  mocks.getServerSession.mockResolvedValue(ADMIN)
  mocks.prisma.accessRole.findMany.mockResolvedValue([])
  mocks.prisma.accessRole.findUnique.mockResolvedValue(null)
  mocks.prisma.accessRole.create.mockResolvedValue(ROLE_ROW)
  mocks.prisma.accessRole.update.mockResolvedValue(ROLE_ROW)
  mocks.prisma.accessRolePermission.deleteMany.mockResolvedValue({ count: 0 })
  mocks.prisma.accessRolePermission.createMany.mockResolvedValue({ count: 1 })
  mocks.prisma.venue.findUnique.mockResolvedValue({ id: 'v1', deletedAt: null })
  mocks.prisma.$transaction.mockImplementation(async (fn: (tx: typeof mocks.prisma) => unknown) =>
    fn(mocks.prisma),
  )
})

describe('GET /api/admin/access-roles', () => {
  it('is ADMIN-only', async () => {
    mocks.getServerSession.mockResolvedValueOnce(null)
    expect((await GET(request('/api/admin/access-roles'))).status).toBe(401)
    mocks.getServerSession.mockResolvedValueOnce(MANAGER)
    expect((await GET(request('/api/admin/access-roles'))).status).toBe(403)
    expect(mocks.prisma.accessRole.findMany).not.toHaveBeenCalled()
  })

  it('lists live roles with permission keys, venue name and holder counts', async () => {
    mocks.prisma.accessRole.findMany.mockResolvedValue([ROLE_ROW])
    const res = await GET(request('/api/admin/access-roles?venueId=v1'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual([
      {
        id: 'r1',
        venueId: 'v1',
        venueName: 'THE TESTURANT',
        name: 'CALENDAR + PARKING',
        description: 'DESK TEAM',
        isActive: true,
        sortOrder: 0,
        permissionKeys: ['calendar.calendar.view', 'performance.parking.view'],
        holderCount: 2,
      },
    ])
    expect(mocks.prisma.accessRole.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { deletedAt: null, venueId: 'v1' } }),
    )
  })

  it('scopes to the only accessible venue when no venueId is supplied', async () => {
    await GET(request('/api/admin/access-roles'))
    expect(mocks.prisma.accessRole.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { deletedAt: null, venueId: 'v1' } }),
    )
  })

  it('lists all accessible venues for a multi-venue session and rejects inaccessible venueId', async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    await GET(request('/api/admin/access-roles'))
    expect(mocks.prisma.accessRole.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { deletedAt: null, venueId: { in: ['v1', 'v2'] } } }),
    )
    mocks.prisma.accessRole.findMany.mockClear()
    const res = await GET(request('/api/admin/access-roles?venueId=v3'))
    expect(res.status).toBe(403)
    expect(mocks.prisma.accessRole.findMany).not.toHaveBeenCalled()
  })

  it('rejects a venueId the session cannot access', async () => {
    const res = await GET(request('/api/admin/access-roles?venueId=v2'))
    expect(res.status).toBe(403)
    expect(mocks.prisma.accessRole.findMany).not.toHaveBeenCalled()
  })
})

describe('POST /api/admin/access-roles', () => {
  it('is ADMIN-only', async () => {
    mocks.getServerSession.mockResolvedValue(MANAGER)
    const res = await POST(request('/api/admin/access-roles', { venueId: 'v1', name: 'X' }))
    expect(res.status).toBe(403)
  })

  it('requires an accessible known venue and a name', async () => {
    expect((await POST(request('/api/admin/access-roles', { name: 'X' }))).status).toBe(400)

    // Inaccessible venue is forbidden before any write/lookup.
    expect((await POST(request('/api/admin/access-roles', { venueId: 'v2', name: 'X' }))).status).toBe(403)

    mocks.prisma.venue.findUnique.mockResolvedValueOnce(null)
    expect((await POST(request('/api/admin/access-roles', { venueId: 'v1', name: 'X' }))).status).toBe(400)

    const missingName = await POST(request('/api/admin/access-roles', { venueId: 'v1' }))
    expect(missingName.status).toBe(422)
    expect((await missingName.json()).error).toBe('ROLE NAME IS REQUIRED')
  })

  it('cannot mint permission keys the caller does not hold', async () => {
    vi.mocked(staffHasPermission).mockImplementation(async (_staffId, _venueId, key) => key === 'team.staff.access')
    const res = await POST(
      request('/api/admin/access-roles', {
        venueId: 'v1',
        name: 'BAD',
        permissionKeys: ['settings.system.manage'],
      }),
    )
    expect(res.status).toBe(403)
    expect((await res.json()).error).toBe('CANNOT GRANT PERMISSIONS YOU DO NOT HOLD')
    expect(mocks.prisma.accessRole.create).not.toHaveBeenCalled()
  })

  it('allows any key set for a caller holding settings.system.manage', async () => {
    vi.mocked(staffHasPermission).mockImplementation(
      async (_staffId, _venueId, key) => key === 'team.staff.access' || key === 'settings.system.manage',
    )
    const res = await POST(
      request('/api/admin/access-roles', {
        venueId: 'v1',
        name: 'OWNER 2',
        permissionKeys: ['settings.system.manage'],
      }),
    )
    expect(res.status).toBe(201)
    expect(mocks.prisma.accessRole.create).toHaveBeenCalled()
  })

  it('normalises the name, drops unknown keys and brings implied views along', async () => {
    mocks.prisma.accessRole.findUnique.mockResolvedValue(null)
    mocks.prisma.accessRole.create.mockResolvedValue(ROLE_ROW)
    const res = await POST(
      request('/api/admin/access-roles', {
        venueId: 'v1',
        name: '  calendar + parking ',
        description: ' desk ',
        permissionKeys: ['calendar.calendar.edit', 'performance.parking.view', 'bogus.key'],
      }),
    )
    expect(res.status).toBe(201)
    expect(mocks.prisma.accessRole.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          venueId: 'v1',
          name: 'CALENDAR + PARKING',
          description: 'desk',
          permissions: {
            create: expect.arrayContaining([
              { permissionKey: 'calendar.calendar.edit' },
              { permissionKey: 'calendar.calendar.view' },
              { permissionKey: 'performance.parking.view' },
            ]),
          },
        }),
      }),
    )
    const createData = mocks.prisma.accessRole.create.mock.calls[0][0].data
    expect(createData.permissions.create).toHaveLength(3)
  })

  it('returns 409 for a live duplicate name', async () => {
    mocks.prisma.accessRole.findUnique.mockResolvedValue({ id: 'r0', deletedAt: null })
    const res = await POST(request('/api/admin/access-roles', { venueId: 'v1', name: 'DESK' }))
    expect(res.status).toBe(409)
    expect(mocks.prisma.accessRole.create).not.toHaveBeenCalled()
  })

  it('revives a soft-deleted role with the same name instead of failing', async () => {
    mocks.prisma.accessRole.findUnique
      .mockResolvedValueOnce({ id: 'r0', deletedAt: new Date() })
      .mockResolvedValueOnce(ROLE_ROW)
    const res = await POST(
      request('/api/admin/access-roles', {
        venueId: 'v1',
        name: 'DESK',
        permissionKeys: ['calendar.calendar.view'],
      }),
    )
    expect(res.status).toBe(201)
    expect(mocks.prisma.accessRole.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'r0' },
        data: expect.objectContaining({ name: 'DESK', deletedAt: null, isActive: true }),
      }),
    )
    expect(mocks.prisma.accessRolePermission.deleteMany).toHaveBeenCalledWith({ where: { roleId: 'r0' } })
    expect(mocks.prisma.accessRolePermission.createMany).toHaveBeenCalledWith({
      data: [{ roleId: 'r0', permissionKey: 'calendar.calendar.view' }],
    })
    expect(mocks.prisma.accessRole.create).not.toHaveBeenCalled()
  })
})
