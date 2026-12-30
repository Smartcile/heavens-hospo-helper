import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, bcrypt, encryptSecret, validateStaffVenueAssignments, syncStaffVenueAssignments, auditStaffVenueChanges, staffShareSourceVenueIds, staffVenueAccessWhere, canViewHiddenPay } = vi.hoisted(() => ({
  prisma: {
    staff: { findUnique: vi.fn(), findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn() },
    staffVenue: { deleteMany: vi.fn(), createMany: vi.fn() },
    venue: { findFirst: vi.fn(), findMany: vi.fn() },
    accessRole: { findMany: vi.fn() },
    workerProfile: { findMany: vi.fn() },
    staffAccessRole: { upsert: vi.fn(), updateMany: vi.fn() },
    staffWorkerProfile: { upsert: vi.fn(), updateMany: vi.fn() },
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma)),
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  bcrypt: { hash: vi.fn() },
  encryptSecret: vi.fn(() => 'v1:encrypted'),
  validateStaffVenueAssignments: vi.fn(),
  syncStaffVenueAssignments: vi.fn(),
  auditStaffVenueChanges: vi.fn(),
  staffShareSourceVenueIds: vi.fn(async () => []),
  staffVenueAccessWhere: vi.fn(() => ({})),
  canViewHiddenPay: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('bcryptjs', () => ({ default: bcrypt }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, key: string) =>
    s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && key !== 'team.staff.access' && !key.startsWith('settings.') && key !== 'team.staff.purge' && key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/secret-encryption.server', () => ({ encryptSecret }))
vi.mock('@/lib/pay-visibility.server', () => ({ canViewHiddenPay }))
vi.mock('@/lib/staff-venues.server', () => ({ validateStaffVenueAssignments, syncStaffVenueAssignments, auditStaffVenueChanges, staffShareSourceVenueIds, staffVenueAccessWhere }))

import { GET, POST } from './route'
import { staffHasPermission } from '@/lib/permissions'

function post(body: Record<string, unknown>, cookie?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (cookie) headers.cookie = cookie
  return new NextRequest('http://localhost/api/admin/staff', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })
}

const ADMIN = {
  user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}

const MANAGER = {
  user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(staffHasPermission).mockResolvedValue(true)
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockImplementation(async (session: { user?: { role?: string } } | null, _req: unknown, key: string) => {
    if (!session) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }
    if (key === 'team.staff.access' || key === 'team.staff.purge') {
      return session.user?.role === 'ADMIN' ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }
    }
    return null
  })
  prisma.staff.findFirst.mockResolvedValue(null)
  prisma.staff.create.mockResolvedValue({
    id: 's1',
    pinSet: true,
    staffVenues: [],
    accessRoles: [],
    workerProfileAssignments: [],
  })
  prisma.venue.findFirst.mockResolvedValue({ id: 'v1' })
  prisma.venue.findMany.mockResolvedValue([{ id: 'v2', name: 'TWO', sharingEnabled: true }])
  prisma.accessRole.findMany.mockResolvedValue([{ id: 'r1', venueId: 'v1' }])
  prisma.workerProfile.findMany.mockResolvedValue([{ id: 'wp1', venueId: 'v1' }])
  prisma.staffAccessRole.upsert.mockResolvedValue({})
  prisma.staffAccessRole.updateMany.mockResolvedValue({ count: 0 })
  prisma.staffWorkerProfile.upsert.mockResolvedValue({})
  prisma.staffWorkerProfile.updateMany.mockResolvedValue({ count: 0 })
  bcrypt.hash.mockResolvedValue('hashed-pin')
  validateStaffVenueAssignments.mockResolvedValue({ ok: true, venueIds: ['v2'] })
  syncStaffVenueAssignments.mockResolvedValue({ revoked: 0, granted: 1 })
  canViewHiddenPay.mockResolvedValue(false)
})

describe('POST /api/admin/staff', () => {
  it('stores a new floor PIN as a hash plus an encrypted copy', async () => {
    const res = await POST(
      post({
        firstName: 'Jane',
        lastName: 'Smith',
        venueId: 'v1',
        role: 'STAFF',
        pin: '1234',
      }),
    )

    expect(res.status).toBe(201)
    expect(encryptSecret).toHaveBeenCalledWith('1234')
    expect(prisma.staff.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          pin: 'hashed-pin',
          pinEncrypted: 'v1:encrypted',
        }),
      }),
    )
  })

  it('refuses a manager creating staff in another venue (#317)', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await POST(
      post({ firstName: 'Jane', lastName: 'Smith', venueId: 'v2', role: 'STAFF', pin: '1234' }, 'admin-active-venue=v1'),
    )
    expect(res.status).toBe(403)
    expect(prisma.staff.create).not.toHaveBeenCalled()
  })

  it('lets a manager create staff at their validated active venue', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    prisma.venue.findFirst.mockResolvedValue({ id: 'v2' })
    const res = await POST(
      post({ firstName: 'Jane', lastName: 'Smith', venueId: 'v2', role: 'STAFF', pin: '1234' }, 'admin-active-venue=v2'),
    )
    expect(res.status).toBe(201)
    expect(prisma.staff.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ venueId: 'v2' }) }),
    )
  })

  it('refuses an unknown or inactive venue', async () => {
    prisma.venue.findFirst.mockResolvedValue(null)
    const res = await POST(
      post({ firstName: 'Jane', lastName: 'Smith', venueId: 'v1', role: 'STAFF', pin: '1234' }),
    )
    expect(res.status).toBe(422)
    expect(prisma.staff.create).not.toHaveBeenCalled()
  })

  it('validates admin venue grants before the create', async () => {
    validateStaffVenueAssignments.mockResolvedValue({ ok: false, status: 422, error: 'SHARING OFF' })
    const res = await POST(
      post({ firstName: 'Jane', lastName: 'Smith', venueId: 'v1', role: 'STAFF', pin: '1234', venueIds: ['v2'] }),
    )
    expect(res.status).toBe(422)
    expect(prisma.staff.create).not.toHaveBeenCalled()
    expect(prisma.staffVenue.createMany).not.toHaveBeenCalled()
  })

  it('writes the validated admin venue grants after the create', async () => {
    const res = await POST(
      post({ firstName: 'Jane', lastName: 'Smith', venueId: 'v1', role: 'STAFF', pin: '1234', venueIds: ['v2'] }),
    )
    expect(res.status).toBe(201)
    expect(validateStaffVenueAssignments).toHaveBeenCalledWith(
      expect.objectContaining({ requestedVenueIds: ['v2'], homeVenueId: 'v1' }),
    )
    expect(syncStaffVenueAssignments).toHaveBeenCalledWith('s1', ['v2'])
  })

  it('creates an ADMIN_ONLY access-role account without a PIN and passes the profile to venue validation (#421/#631)', async () => {
    const res = await POST(
      post({
        firstName: 'Bea',
        lastName: 'Admin',
        venueId: 'v1',
        email: 'bea@example.com',
        password: 'supersecret',
        workProfile: 'ADMIN_ONLY',
        venueIds: ['v2'],
        accessRoleByVenue: [{ venueId: 'v1', roleId: 'r1' }],
      }),
    )
    expect(res.status).toBe(201)
    expect(prisma.staff.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          workProfile: 'ADMIN_ONLY',
          pin: null,
        }),
      }),
    )
    const data = (prisma.staff.create.mock.calls[0][0] as { data: Record<string, unknown> }).data
    expect(data.role).toBeUndefined()
    expect(prisma.staffAccessRole.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { staffId_venueId: { staffId: 's1', venueId: 'v1' } },
        create: expect.objectContaining({ roleId: 'r1' }),
      }),
    )
    expect(validateStaffVenueAssignments).toHaveBeenCalledWith(
      expect.objectContaining({ workProfile: 'ADMIN_ONLY', requestedVenueIds: ['v2'] }),
    )
  })

  it('keeps positions and sections for an access-role account (#449 removed)', async () => {
    const res = await POST(
      post({
        firstName: 'Ada',
        lastName: 'Admin',
        venueId: 'v1',
        email: 'ada@example.com',
        password: 'supersecret',
        accessRoleByVenue: [{ venueId: 'v1', roleId: 'r1' }],
        sectionIds: ['sec1'],
        positions: [{ positionId: 'p1', hourlyRate: 30 }],
      }),
    )
    expect(res.status).toBe(201)
    const data = (prisma.staff.create.mock.calls[0][0] as { data: Record<string, unknown> }).data
    expect(data.role).toBeUndefined()
    expect(data.sections).toEqual({ create: [{ sectionId: 'sec1' }] })
    expect(data.positions).toEqual({ create: [{ positionId: 'p1', hourlyRate: 30 }] })
  })

  it('still creates positions and sections for a non-ADMIN staff member (#449 regression)', async () => {
    const res = await POST(
      post({
        firstName: 'Jane',
        lastName: 'Smith',
        venueId: 'v1',
        role: 'STAFF',
        pin: '1234',
        sectionIds: ['sec1'],
        positions: [{ positionId: 'p1', hourlyRate: 30 }],
      }),
    )
    expect(res.status).toBe(201)
    expect(prisma.staff.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          sections: { create: [{ sectionId: 'sec1' }] },
          positions: { create: [{ positionId: 'p1', hourlyRate: 30 }] },
        }),
      }),
    )
  })

  it('allows ADMIN_ONLY independent of the retired Software Role field (#631)', async () => {
    const res = await POST(
      post({
        firstName: 'Bea',
        lastName: 'Admin',
        venueId: 'v1',
        role: 'STAFF',
        pin: '1234',
        workProfile: 'ADMIN_ONLY',
      }),
    )
    expect(res.status).toBe(201)
    const data = (prisma.staff.create.mock.calls[0][0] as { data: Record<string, unknown> }).data
    expect(data.workProfile).toBe('ADMIN_ONLY')
    expect(data.role).toBeUndefined()
  })

  it('refuses a manager creating an ADMIN_ONLY profile (#421)', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })
    const res = await POST(
      post({
        firstName: 'Bea',
        lastName: 'Admin',
        venueId: 'v1',
        role: 'MANAGER',
        email: 'bea@example.com',
        password: 'supersecret',
        workProfile: 'ADMIN_ONLY',
      }),
    )
    expect(res.status).toBe(403)
    expect(prisma.staff.create).not.toHaveBeenCalled()
  })

  describe('email clashes (#454)', () => {
    const clashRow = {
      id: 's9',
      firstName: 'OTHER',
      lastName: 'PERSON',
      venueId: 'v2',
      deletedAt: null,
      venue: { id: 'v2', name: 'TWO' },
    }
    const webCreateBody = {
      firstName: 'Jane',
      lastName: 'Smith',
      venueId: 'v1',
      email: 'taken@example.com',
      password: 'supersecret',
      accessRoleByVenue: [{ venueId: 'v1', roleId: 'r1' }],
    }

    it('409s a live clash, skips create, and gives an ADMIN the existing staff metadata', async () => {
      prisma.staff.findFirst.mockResolvedValue(clashRow)
      const res = await POST(post(webCreateBody))
      expect(res.status).toBe(409)
      expect(prisma.staff.create).not.toHaveBeenCalled()
      // Aligned with the DB constraint: soft-deleted rows are included too.
      expect(prisma.staff.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { email: 'taken@example.com' } }),
      )
      const body = await res.json()
      expect(body).toMatchObject({
        code: 'EMAIL_TAKEN',
        existingStaff: { id: 's9', name: 'OTHER PERSON', venueId: 'v2', venueName: 'TWO' },
      })
      expect(body.error).toContain('existing staff member')
    })

    it('returns only the generic message to a MANAGER (no cross-venue leak)', async () => {
      getServerSession.mockResolvedValue(MANAGER)
      prisma.staff.findFirst.mockResolvedValue(clashRow)
      const res = await POST(
        post(
          { firstName: 'Jane', lastName: 'Smith', venueId: 'v1', role: 'STAFF', pin: '1234', email: 'taken@example.com' },
          'admin-active-venue=v1',
        ),
      )
      expect(res.status).toBe(409)
      expect(prisma.staff.create).not.toHaveBeenCalled()
      const body = await res.json()
      expect(body.error).toContain('existing staff member')
      expect(body.existingStaff).toBeUndefined()
    })

    it('409s a soft-deleted clash with EMAIL_TAKEN_DELETED and never leaks existingStaff', async () => {
      prisma.staff.findFirst.mockResolvedValue({
        ...clashRow,
        firstName: 'OLD',
        lastName: 'STAFF',
        deletedAt: new Date('2026-01-01T00:00:00Z'),
      })
      const res = await POST(post(webCreateBody))
      expect(res.status).toBe(409)
      expect(prisma.staff.create).not.toHaveBeenCalled()
      const body = await res.json()
      expect(body).toMatchObject({ code: 'EMAIL_TAKEN_DELETED' })
      expect(body.error).toContain('deleted staff member')
      expect(body.existingStaff).toBeUndefined()
    })

    it('converts a P2002 race on create into a 409 instead of a 500', async () => {
      prisma.staff.findFirst.mockResolvedValue(null)
      prisma.staff.create.mockRejectedValueOnce(
        Object.assign(new Error('Unique constraint failed on the fields: (`email`)'), { code: 'P2002' }),
      )
      const res = await POST(post({ ...webCreateBody, venueIds: ['v2'] }))
      expect(res.status).toBe(409)
      const body = await res.json()
      expect(body).toMatchObject({ code: 'EMAIL_TAKEN' })
      expect(body.error).toBeTruthy()
      expect(body.existingStaff).toBeUndefined()
      expect(syncStaffVenueAssignments).not.toHaveBeenCalled()
    })
  })
})

describe('POST /api/admin/staff access assignments (#631)', () => {
  it('requires email and password for an access role and a PIN for a worker-only account', async () => {
    const noEmail = await POST(
      post({
        firstName: 'Ada',
        lastName: 'Admin',
        venueId: 'v1',
        password: 'supersecret',
        accessRoleByVenue: [{ venueId: 'v1', roleId: 'r1' }],
      }),
    )
    expect(noEmail.status).toBe(400)
    expect(prisma.staff.create).not.toHaveBeenCalled()

    const noPassword = await POST(
      post({
        firstName: 'Ada',
        lastName: 'Admin',
        venueId: 'v1',
        email: 'ada@example.com',
        accessRoleByVenue: [{ venueId: 'v1', roleId: 'r1' }],
      }),
    )
    expect(noPassword.status).toBe(400)
    expect(prisma.staff.create).not.toHaveBeenCalled()

    const noPin = await POST(
      post({
        firstName: 'Floor',
        lastName: 'Staff',
        venueId: 'v1',
        workerProfileByVenue: [{ venueId: 'v1', profileId: 'wp1' }],
      }),
    )
    expect(noPin.status).toBe(400)
    expect(prisma.staff.create).not.toHaveBeenCalled()
  })

  it('validates role/profile ownership and venue scope before creating', async () => {
    prisma.accessRole.findMany.mockResolvedValueOnce([{ id: 'r1', venueId: 'v2' }])
    const wrongVenue = await POST(
      post({
        firstName: 'Ada',
        lastName: 'Admin',
        venueId: 'v1',
        email: 'ada@example.com',
        password: 'supersecret',
        accessRoleByVenue: [{ venueId: 'v1', roleId: 'r1' }],
      }),
    )
    expect(wrongVenue.status).toBe(422)
    expect(prisma.staff.create).not.toHaveBeenCalled()

    const unknown = await POST(
      post({
        firstName: 'Floor',
        lastName: 'Staff',
        venueId: 'v1',
        pin: '1234',
        workerProfileByVenue: [{ venueId: 'v1', profileId: 'missing' }],
      }),
    )
    expect(unknown.status).toBe(422)
    expect(prisma.staff.create).not.toHaveBeenCalled()
  })

  it('writes the live per-venue access-role and worker-profile assignments', async () => {
    const res = await POST(
      post({
        firstName: 'Ada',
        lastName: 'Admin',
        venueId: 'v1',
        email: 'ada@example.com',
        password: 'supersecret',
        accessRoleByVenue: [{ venueId: 'v1', roleId: 'r1' }],
        workerProfileByVenue: [{ venueId: 'v1', profileId: 'wp1' }],
      }),
    )
    expect(res.status).toBe(201)
    expect(prisma.staffAccessRole.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { staffId_venueId: { staffId: 's1', venueId: 'v1' } },
        create: expect.objectContaining({ roleId: 'r1' }),
      }),
    )
    expect(prisma.staffWorkerProfile.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { staffId_venueId: { staffId: 's1', venueId: 'v1' } },
        create: expect.objectContaining({ profileId: 'wp1' }),
      }),
    )
  })
})

describe('GET /api/admin/staff', () => {
  it('reports pinSet and never returns the PIN hash', async () => {
    prisma.staff.findMany.mockResolvedValue([
      { id: 's1', firstName: 'JANE', lastName: 'SMITH', pin: 'bcrypt-hash', venueId: 'v1' },
      { id: 's2', firstName: 'SAM', lastName: 'WILSON', pin: null, venueId: 'v1' },
    ])

    const res = await GET(new NextRequest('http://localhost/api/admin/staff'))
    const body = await res.json()

    expect(body[0]).toMatchObject({ id: 's1', pinSet: true })
    expect(body[1]).toMatchObject({ id: 's2', pinSet: false })
    expect(body[0].pin).toBeUndefined()
  })

  it('orders by custom sortOrder (nulls last) then first name, and returns sortOrder (#452)', async () => {
    prisma.staff.findMany.mockResolvedValue([
      { id: 's2', firstName: 'ZOE', lastName: 'ADAMS', pin: null, venueId: 'v1', sortOrder: 0 },
      { id: 's1', firstName: 'AMY', lastName: 'SMITH', pin: null, venueId: 'v1', sortOrder: null },
    ])

    const res = await GET(new NextRequest('http://localhost/api/admin/staff'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(prisma.staff.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [
          { sortOrder: { sort: 'asc', nulls: 'last' } },
          { firstName: 'asc' },
          { lastName: 'asc' },
        ],
        select: expect.objectContaining({ sortOrder: true }),
      }),
    )
    expect(body[0]).toMatchObject({ id: 's2', sortOrder: 0 })
    expect(body[1]).toMatchObject({ id: 's1', sortOrder: null })
  })

  it('includes shared staff in a venue-scoped list with home venue + shared flag (#423)', async () => {
    prisma.staff.findMany.mockResolvedValue([
      { id: 's1', firstName: 'HOME', lastName: 'STAFF', pin: null, venueId: 'v1', venue: { id: 'v1', name: 'ONE' } },
      { id: 's2', firstName: 'SHARED', lastName: 'STAFF', pin: null, venueId: 'v2', venue: { id: 'v2', name: 'TWO' } },
    ])

    const res = await GET(new NextRequest('http://localhost/api/admin/staff?venueId=v1'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(staffShareSourceVenueIds).toHaveBeenCalled()
    expect(staffVenueAccessWhere).toHaveBeenCalledWith(['v1'], [])
    expect(body).toEqual([
      expect.objectContaining({ id: 's1', homeVenueId: 'v1', shared: false }),
      expect.objectContaining({ id: 's2', homeVenueId: 'v2', shared: true }),
    ])
  })

  it('defaults to deletedAt null and includes deletedAt in the select (#485)', async () => {
    staffVenueAccessWhere.mockReturnValueOnce({ OR: [{ venueId: { in: ['v1'] } }] })
    prisma.staff.findMany.mockResolvedValue([])

    await GET(new NextRequest('http://localhost/api/admin/staff?venueId=v1'))

    expect(prisma.staff.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { deletedAt: null, OR: [{ venueId: { in: ['v1'] } }] },
        select: expect.objectContaining({ deletedAt: true }),
      }),
    )
  })

  it('lists only soft-deleted staff with ?deleted=1 and keeps the same venue scope (#485)', async () => {
    staffVenueAccessWhere.mockReturnValueOnce({ OR: [{ venueId: { in: ['v1'] } }] })
    prisma.staff.findMany.mockResolvedValue([
      {
        id: 's3',
        firstName: 'OLD',
        lastName: 'STAFF',
        pin: 'bcrypt-hash',
        venueId: 'v1',
        deletedAt: '2026-12-01T00:00:00.000Z',
        venue: { id: 'v1', name: 'ONE' },
      },
    ])

    const res = await GET(new NextRequest('http://localhost/api/admin/staff?venueId=v1&deleted=1'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(staffVenueAccessWhere).toHaveBeenCalledWith(['v1'], [])
    expect(prisma.staff.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { deletedAt: { not: null }, OR: [{ venueId: { in: ['v1'] } }] },
        select: expect.objectContaining({ deletedAt: true }),
      }),
    )
    expect(body[0]).toMatchObject({
      id: 's3',
      deletedAt: '2026-12-01T00:00:00.000Z',
      homeVenueId: 'v1',
      shared: false,
      pinSet: true,
    })
    expect(body[0].pin).toBeUndefined()
  })

  it('manager ?deleted=1 keeps the manager venue scope (#485)', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    staffVenueAccessWhere.mockReturnValueOnce({ OR: [{ venueId: { in: ['v1'] } }] })
    prisma.staff.findMany.mockResolvedValue([])

    await GET(new NextRequest('http://localhost/api/admin/staff?deleted=1'))

    expect(staffVenueAccessWhere).toHaveBeenCalledWith(['v1'], [])
    expect(prisma.staff.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { deletedAt: { not: null }, OR: [{ venueId: { in: ['v1'] } }] },
      }),
    )
  })

  it('admin all-venues ?deleted=1 keeps the demo venue filter (#485)', async () => {
    prisma.staff.findMany.mockResolvedValue([])

    await GET(new NextRequest('http://localhost/api/admin/staff?deleted=1'))

    expect(prisma.staff.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          deletedAt: { not: null },
          venue: { NOT: { isDemo: true, isActive: false } },
        },
      }),
    )
  })

  it('rejects a venueId the session cannot access (#423)', async () => {
    const res = await GET(new NextRequest('http://localhost/api/admin/staff?venueId=v3'))
    expect(res.status).toBe(403)
    expect(prisma.staff.findMany).not.toHaveBeenCalled()

    getServerSession.mockResolvedValue(MANAGER)
    const managerRes = await GET(new NextRequest('http://localhost/api/admin/staff?venueId=v2'))
    expect(managerRes.status).toBe(403)
    expect(prisma.staff.findMany).not.toHaveBeenCalled()
  })
})

describe('hidden pay on the staff list (#453)', () => {
  const hiddenRow = {
    id: 's1',
    firstName: 'HIDDEN',
    lastName: 'PAY',
    pin: null,
    venueId: 'v1',
    hourlyRate: 30,
    payHidden: true,
    positions: [
      { positionId: 'p1', hourlyRate: 28, position: { id: 'p1', name: 'BARISTA', hourlyRate: 25 } },
    ],
  }

  it('strips a hidden person\'s rate and overrides for an unauthorised viewer', async () => {
    prisma.staff.findMany.mockResolvedValue([hiddenRow])
    canViewHiddenPay.mockResolvedValue(false)

    const res = await GET(new NextRequest('http://localhost/api/admin/staff'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body[0]).toMatchObject({
      id: 's1',
      hourlyRate: null,
      payHidden: true,
      canViewHiddenPay: false,
    })
    expect(body[0].positions[0]).toMatchObject({ positionId: 'p1', hourlyRate: null })
    // Role default configuration stays visible.
    expect(body[0].positions[0].position.hourlyRate).toBe(25)
  })

  it('returns the real rates to ADMIN or a hidden-pay grant holder', async () => {
    prisma.staff.findMany.mockResolvedValue([hiddenRow])
    canViewHiddenPay.mockResolvedValue(true)

    const res = await GET(new NextRequest('http://localhost/api/admin/staff'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body[0]).toMatchObject({
      id: 's1',
      hourlyRate: 30,
      payHidden: true,
      canViewHiddenPay: true,
    })
    expect(body[0].positions[0].hourlyRate).toBe(28)
  })

  it('gates setting payHidden on create and defaults it false', async () => {
    const createBody = {
      firstName: 'Jane',
      lastName: 'Smith',
      venueId: 'v1',
      role: 'STAFF',
      pin: '1234',
    }
    canViewHiddenPay.mockResolvedValue(false)
    const denied = await POST(post({ ...createBody, payHidden: true }))
    expect(denied.status).toBe(403)
    expect(prisma.staff.create).not.toHaveBeenCalled()

    const res = await POST(post(createBody))
    expect(res.status).toBe(201)
    expect(prisma.staff.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ payHidden: false }),
      }),
    )
  })

  it('lets an authorised viewer create with payHidden true', async () => {
    canViewHiddenPay.mockResolvedValue(true)
    const res = await POST(
      post({
        firstName: 'Jane',
        lastName: 'Smith',
        venueId: 'v1',
        role: 'STAFF',
        pin: '1234',
        payHidden: true,
      }),
    )
    expect(res.status).toBe(201)
    expect(prisma.staff.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ payHidden: true }) }),
    )
  })
})

describe('staff contact details (#665)', () => {
  const contactRow = {
    id: 's1',
    firstName: 'JANE',
    lastName: 'SMITH',
    pin: null,
    venueId: 'v1',
    phone: '021 555 0100',
    contactEmail: 'staff@example.com',
    address: '12 TEST ST',
    emergencyContactName: 'SAM PLACEHOLDER',
    emergencyContactPhone: '021 555 0101',
    emergencyContactRelationship: 'PARTNER',
  }
  const CONTACT_KEYS = [
    'phone',
    'contactEmail',
    'address',
    'emergencyContactName',
    'emergencyContactPhone',
    'emergencyContactRelationship',
  ] as const
  const createBody = {
    firstName: 'Jane',
    lastName: 'Smith',
    venueId: 'v1',
    role: 'STAFF',
    pin: '1234',
  }

  it('GET includes contact fields only with team.staff.contacts', async () => {
    prisma.staff.findMany.mockResolvedValue([contactRow])
    const allowedRes = await GET(new NextRequest('http://localhost/api/admin/staff?venueId=v1'))
    const allowedBody = await allowedRes.json()
    expect(allowedRes.status).toBe(200)
    expect(allowedBody[0]).toMatchObject({
      phone: '021 555 0100',
      contactEmail: 'staff@example.com',
      address: '12 TEST ST',
      emergencyContactName: 'SAM PLACEHOLDER',
      emergencyContactPhone: '021 555 0101',
      emergencyContactRelationship: 'PARTNER',
    })

    vi.mocked(staffHasPermission).mockImplementation(
      async (_staffId, _venueId, key) => key !== 'team.staff.contacts',
    )
    const deniedRes = await GET(new NextRequest('http://localhost/api/admin/staff?venueId=v1'))
    const deniedBody = await deniedRes.json()
    expect(deniedRes.status).toBe(200)
    expect(deniedBody[0]).toMatchObject({ id: 's1', firstName: 'JANE' })
    for (const key of CONTACT_KEYS) expect(deniedBody[0]).not.toHaveProperty(key)
  })

  it('GET gates an explicit venueId on that venue and per-row home venue otherwise', async () => {
    vi.mocked(staffHasPermission).mockImplementation(async (_staffId, venueId, key) =>
      key === 'team.staff.contacts' ? venueId === 'v1' : true,
    )
    // Explicit venueId v1: a shared person whose home venue is v2 still gets
    // contacts because the gate is the requested venue v1.
    prisma.staff.findMany.mockResolvedValue([{ ...contactRow, venueId: 'v2' }])
    const explicitRes = await GET(new NextRequest('http://localhost/api/admin/staff?venueId=v1'))
    const explicitBody = await explicitRes.json()
    expect(explicitBody[0]).toMatchObject({ phone: '021 555 0100' })

    // No venueId: each row is gated on its own home venue.
    prisma.staff.findMany.mockResolvedValue([
      contactRow,
      { ...contactRow, id: 's2', venueId: 'v2', firstName: 'BEA' },
    ])
    const listRes = await GET(new NextRequest('http://localhost/api/admin/staff'))
    const listBody = await listRes.json()
    expect(listBody[0]).toMatchObject({ id: 's1', phone: '021 555 0100' })
    expect(listBody[1]).toMatchObject({ id: 's2' })
    for (const key of CONTACT_KEYS) expect(listBody[1]).not.toHaveProperty(key)
  })

  it('POST stores validated contact fields with team.staff.contacts and keeps email separate', async () => {
    const res = await POST(
      post({
        ...createBody,
        email: 'Login@Example.com',
        contactEmail: ' Staff@Example.com ',
        phone: ' 021 555 0100 ',
        address: ' 12 Test St ',
        emergencyContactName: ' Sam Placeholder ',
        emergencyContactPhone: ' 021 555 0101 ',
        emergencyContactRelationship: ' Partner ',
      }),
    )
    expect(res.status).toBe(201)
    const data = (prisma.staff.create.mock.calls[0][0] as { data: Record<string, unknown> }).data
    expect(data).toMatchObject({
      email: 'login@example.com',
      contactEmail: 'staff@example.com',
      phone: '021 555 0100',
      address: '12 Test St',
      emergencyContactName: 'Sam Placeholder',
      emergencyContactPhone: '021 555 0101',
      emergencyContactRelationship: 'Partner',
    })
  })

  it('POST 403s contact fields without team.staff.contacts and creates nothing', async () => {
    vi.mocked(staffHasPermission).mockImplementation(
      async (_staffId, _venueId, key) => key !== 'team.staff.contacts',
    )
    const res = await POST(post({ ...createBody, phone: '021 555 0100' }))
    expect(res.status).toBe(403)
    expect(prisma.staff.create).not.toHaveBeenCalled()
  })

  it('POST 422s invalid contact fields and clears blanks to null', async () => {
    const badPhone = await POST(post({ ...createBody, phone: 'call me' }))
    expect(badPhone.status).toBe(422)
    expect((await badPhone.json()).error).toBe('PHONE NUMBER IS INVALID')
    expect(prisma.staff.create).not.toHaveBeenCalled()

    const badEmail = await POST(post({ ...createBody, contactEmail: 'not-an-email' }))
    expect(badEmail.status).toBe(422)
    expect(prisma.staff.create).not.toHaveBeenCalled()

    const cleared = await POST(post({ ...createBody, phone: '', contactEmail: '', address: '' }))
    expect(cleared.status).toBe(201)
    const data = (prisma.staff.create.mock.calls[0][0] as { data: Record<string, unknown> }).data
    expect(data).toMatchObject({ phone: null, contactEmail: null, address: null })
  })

  it('POST strips contact fields from the response without team.staff.contacts', async () => {
    vi.mocked(staffHasPermission).mockImplementation(
      async (_staffId, _venueId, key) => key !== 'team.staff.contacts',
    )
    prisma.staff.create.mockResolvedValueOnce({
      id: 's1',
      pinSet: true,
      staffVenues: [],
      accessRoles: [],
      workerProfileAssignments: [],
      phone: '021 555 0100',
      contactEmail: 'staff@example.com',
    })
    const res = await POST(post(createBody))
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body).not.toHaveProperty('phone')
    expect(body).not.toHaveProperty('contactEmail')
  })
})

describe('access-role grant escalation guard', () => {
  const body = {
    firstName: 'Owner',
    lastName: 'Two',
    venueId: 'v1',
    email: 'owner2@example.com',
    password: 'supersecret',
    accessRoleByVenue: [{ venueId: 'v1', roleId: 'r1' }],
  }

  it('refuses to assign a role carrying keys the caller does not hold', async () => {
    prisma.accessRole.findMany.mockResolvedValueOnce([
      {
        id: 'r1',
        venueId: 'v1',
        permissions: [{ permissionKey: 'settings.system.manage' }],
      },
    ])
    vi.mocked(staffHasPermission).mockImplementation(
      async (_staffId, _venueId, key) =>
        key === 'team.staff.access' || key === 'team.staff.create',
    )
    const res = await POST(post(body))
    expect(res.status).toBe(403)
    expect((await res.json()).error).toBe('CANNOT GRANT PERMISSIONS YOU DO NOT HOLD')
    expect(prisma.staff.create).not.toHaveBeenCalled()
  })

  it('allows assigning system keys when the caller holds settings.system.manage', async () => {
    prisma.accessRole.findMany.mockResolvedValueOnce([
      {
        id: 'r1',
        venueId: 'v1',
        permissions: [{ permissionKey: 'settings.system.manage' }],
      },
    ])
    vi.mocked(staffHasPermission).mockImplementation(
      async (_staffId, _venueId, key) =>
        key === 'team.staff.access' ||
        key === 'team.staff.create' ||
        key === 'settings.system.manage',
    )
    const res = await POST(post(body))
    expect(res.status).toBe(201)
    expect(prisma.staff.create).toHaveBeenCalled()
  })
})
