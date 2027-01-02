import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const {
  prisma,
  tx,
  getServerSession,
  guardAccess,
  bcrypt,
  staffShareSourceVenueIds,
  staffVenueAccessWhere,
  canViewHiddenPay,
} = vi.hoisted(() => {
  const tx = {
    staffAccessRole: { upsert: vi.fn(), updateMany: vi.fn() },
    staffWorkerProfile: { upsert: vi.fn(), updateMany: vi.fn() },
  }
  return {
    tx,
    prisma: {
      staff: { findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
      department: { findFirst: vi.fn() },
      position: { findMany: vi.fn() },
      accessRole: { findMany: vi.fn() },
      workerProfile: { findMany: vi.fn() },
      $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
    },
    getServerSession: vi.fn(),
    guardAccess: vi.fn(),
    bcrypt: { hash: vi.fn() },
    staffShareSourceVenueIds: vi.fn(),
    staffVenueAccessWhere: vi.fn(),
    canViewHiddenPay: vi.fn(),
  }
})

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('bcryptjs', () => ({ default: bcrypt }))
vi.mock('@/lib/permissions', () => ({
  staffHasPermission: vi.fn(async () => true),
  guardAccess,
  guardGlobalAccess: vi.fn(async () => null),
  sessionHasPermissionAnywhere: vi.fn(async () => true),
}))
vi.mock('@/lib/pay-visibility.server', () => ({ canViewHiddenPay }))
vi.mock('@/lib/secret-encryption.server', () => ({ encryptSecret: vi.fn(() => 'v1:encrypted') }))
vi.mock('@/lib/section-work.server', () => ({ dismissPendingSectionWorkForGrant: vi.fn() }))
vi.mock('@/lib/staff-venues.server', () => ({
  staffShareSourceVenueIds,
  staffVenueAccessWhere,
  validateStaffVenueAssignments: vi.fn(),
  syncStaffVenueAssignments: vi.fn(),
  auditStaffVenueChanges: vi.fn(),
}))

import { POST } from './route'
import { staffHasPermission } from '@/lib/permissions'

function deniedAccess() {
  return { status: 403, json: async () => ({ error: 'Forbidden' }) }
}

function admin(availableVenueIds = ['v1', 'v2']) {
  return {
    user: {
      id: 'a1',
      name: 'ADMIN',
      email: 'admin@example.com',
      role: 'ADMIN',
      venueId: 'v1',
      availableVenueIds,
    },
  }
}

function manager(availableVenueIds = ['v1']) {
  return { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds } }
}

function post(body: unknown, cookie?: string): NextRequest {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (cookie) headers.cookie = cookie
  return new NextRequest('http://localhost/api/admin/staff/bulk', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })
}

function target(overrides: Record<string, unknown> = {}) {
  return {
    id: 's1',
    firstName: 'JANE',
    lastName: 'SMITH',
    workProfile: 'OPERATIONAL',
    email: 'jane@example.com',
    password: 'hashed-password',
    pin: 'hashed-pin',
    venueId: 'v1',
    isActive: true,
    payHidden: false,
    positions: [],
    staffVenues: [],
    accessRoles: [],
    workerProfileAssignments: [],
    ...overrides,
  }
}

function liveRoleAssignment(venueId = 'v1', roleId = 'r1', permissionKeys: string[] = []) {
  return {
    venueId,
    roleId,
    role: {
      deletedAt: null,
      isActive: true,
      permissions: permissionKeys.map((permissionKey) => ({ permissionKey })),
    },
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(staffHasPermission).mockResolvedValue(true)
  getServerSession.mockResolvedValue(admin())
  guardAccess.mockImplementation(
    async (session: { user?: { role?: string } } | null, _req: unknown, key: string) => {
      if (!session) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }
      if (key === 'team.staff.access' || key === 'team.staff.purge') {
        return session.user?.role === 'ADMIN' ? null : deniedAccess()
      }
      return null
    },
  )
  staffShareSourceVenueIds.mockResolvedValue(['v1'])
  staffVenueAccessWhere.mockReturnValue({ OR: [{ venueId: { in: ['v1'] } }] })
  canViewHiddenPay.mockResolvedValue(false)
  prisma.staff.findMany.mockResolvedValue([target()])
  prisma.staff.update.mockImplementation(async ({ where }: { where: { id: string } }) => ({
    id: where.id,
    payHidden: false,
    staffVenues: [],
    accessRoles: [],
    workerProfileAssignments: [],
  }))
  prisma.department.findFirst.mockResolvedValue({ id: 'd1' })
  prisma.position.findMany.mockResolvedValue([])
  prisma.accessRole.findMany.mockResolvedValue([])
  prisma.workerProfile.findMany.mockResolvedValue([])
  tx.staffAccessRole.upsert.mockResolvedValue({})
  tx.staffAccessRole.updateMany.mockResolvedValue({ count: 0 })
  tx.staffWorkerProfile.upsert.mockResolvedValue({})
  tx.staffWorkerProfile.updateMany.mockResolvedValue({ count: 0 })
  bcrypt.hash.mockResolvedValue('hashed')
})

describe('POST /api/admin/staff/bulk (#708)', () => {
  it('returns 401 without a session', async () => {
    getServerSession.mockResolvedValue(null)
    const res = await POST(post({ venueId: 'v1', staffIds: ['s1'], isActive: false }))
    expect(res.status).toBe(401)
  })

  it('returns the guard 403 when team.staff.edit is denied', async () => {
    guardAccess.mockImplementation(async (_s: unknown, _r: unknown, key: string) =>
      key === 'team.staff.edit' ? deniedAccess() : null,
    )
    const res = await POST(post({ venueId: 'v1', staffIds: ['s1'], isActive: false }))
    expect(res.status).toBe(403)
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('returns 400 VENUE_REQUIRED under ALL VENUES with no venue in the body', async () => {
    const res = await POST(
      post({ staffIds: ['s1'], isActive: false }, 'admin-active-venue=all'),
    )
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({
      error: 'SELECT A VENUE IN THE LEFT PANEL',
      code: 'VENUE_REQUIRED',
    })
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('returns 403 when team.staff.edit is missing at the acting venue', async () => {
    vi.mocked(staffHasPermission).mockImplementation(
      async (_staffId, _venueId, key) => key !== 'team.staff.edit',
    )
    const res = await POST(post({ venueId: 'v1', staffIds: ['s1'], isActive: false }))
    expect(res.status).toBe(403)
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('rejects forbidden fields such as pay, credentials and contacts', async () => {
    for (const [field, value] of [
      ['hourlyRate', 30],
      ['payHidden', true],
      ['pin', '1234'],
      ['password', 'secret123'],
      ['email', 'a@b.com'],
      ['firstName', 'X'],
      ['sectionIds', []],
      ['venueIds', []],
    ] as const) {
      const res = await POST(
        post({ venueId: 'v1', staffIds: ['s1'], isActive: false, [field]: value }),
      )
      expect(res.status).toBe(422)
      expect((await res.json()).error).toBe(`FIELD NOT ALLOWED IN BULK EDIT: ${field.toUpperCase()}`)
    }
    expect(prisma.staff.findMany).not.toHaveBeenCalled()
  })

  it('validates batch shape before any write', async () => {
    const empty = await POST(post({ venueId: 'v1', staffIds: [], isActive: false }))
    expect(empty.status).toBe(422)
    expect((await empty.json()).error).toBe('SELECT AT LEAST ONE STAFF MEMBER')

    const notArray = await POST(post({ venueId: 'v1', staffIds: 's1', isActive: false }))
    expect(notArray.status).toBe(422)

    const tooMany = await POST(
      post({
        venueId: 'v1',
        staffIds: Array.from({ length: 51 }, (_, i) => `s${i}`),
        isActive: false,
      }),
    )
    expect(tooMany.status).toBe(422)
    expect((await tooMany.json()).error).toBe('TOO MANY STAFF SELECTED (MAX 50)')

    const overlap = await POST(
      post({
        venueId: 'v1',
        staffIds: ['s1'],
        positionsAdd: ['p1'],
        positionsRemove: ['p1'],
      }),
    )
    expect(overlap.status).toBe(422)
    expect((await overlap.json()).error).toBe('A POSITION CANNOT BOTH BE ADDED AND REMOVED')

    const noChanges = await POST(post({ venueId: 'v1', staffIds: ['s1'] }))
    expect(noChanges.status).toBe(422)
    expect((await noChanges.json()).error).toBe('NO CHANGES SELECTED')

    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('dedupes staffIds and applies department, employment type and status', async () => {
    const res = await POST(
      post({
        venueId: 'v1',
        staffIds: ['s1', 's1'],
        departmentId: 'd1',
        employmentType: 'FULL_TIME',
        isActive: false,
      }),
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      ok: true,
      applied: 1,
      failed: 0,
      results: [{ id: 's1', name: 'JANE SMITH', ok: true }],
    })
    expect(prisma.staff.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: { in: ['s1'] } }),
      }),
    )
    expect(prisma.staff.update).toHaveBeenCalledTimes(1)
    const data = (prisma.staff.update.mock.calls[0][0] as { data: Record<string, unknown> }).data
    expect(data).toMatchObject({ departmentId: 'd1', employmentType: 'FULL_TIME', isActive: false })
  })

  it('clears department and employment type with null', async () => {
    prisma.staff.findMany.mockResolvedValue([target({ departmentId: 'd1', employmentType: 'CASUAL' })])
    const res = await POST(
      post({ venueId: 'v1', staffIds: ['s1'], departmentId: null, employmentType: null }),
    )
    expect(res.status).toBe(200)
    const data = (prisma.staff.update.mock.calls[0][0] as { data: Record<string, unknown> }).data
    expect(data).toMatchObject({ departmentId: null, employmentType: null })
  })

  it('rejects invalid employment type, status and profile values', async () => {
    const badEmployment = await POST(
      post({ venueId: 'v1', staffIds: ['s1'], employmentType: 'CONTRACTOR' }),
    )
    expect(badEmployment.status).toBe(422)
    const badStatus = await POST(post({ venueId: 'v1', staffIds: ['s1'], isActive: 'no' }))
    expect(badStatus.status).toBe(422)
    const badProfile = await POST(
      post({ venueId: 'v1', staffIds: ['s1'], workProfile: 'NOPE' }),
    )
    expect(badProfile.status).toBe(422)
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('rejects shared staff per person while saving the others (partial failure)', async () => {
    prisma.staff.findMany.mockResolvedValue([
      target(),
      target({ id: 's2', firstName: 'BEA', lastName: 'HORAN', venueId: 'v2' }),
    ])
    const res = await POST(
      post({ venueId: 'v1', staffIds: ['s1', 's2'], isActive: false }),
    )
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toEqual({
      ok: false,
      applied: 1,
      failed: 1,
      results: [
        { id: 's1', name: 'JANE SMITH', ok: true },
        {
          id: 's2',
          name: 'BEA HORAN',
          ok: false,
          error: 'SHARED STAFF CAN ONLY BE EDITED AT THEIR HOME VENUE',
        },
      ],
    })
    expect(prisma.staff.update).toHaveBeenCalledTimes(1)
  })

  it('reports a missing staff member per person', async () => {
    prisma.staff.findMany.mockResolvedValue([target()])
    const res = await POST(post({ venueId: 'v1', staffIds: ['s1', 'missing'], isActive: false }))
    const body = await res.json()
    expect(body.applied).toBe(1)
    expect(body.results[1]).toEqual({
      id: 'missing',
      name: '',
      ok: false,
      error: 'Not found',
    })
  })

  it('requires team.staff.access for workProfile changes (top-level 403)', async () => {
    getServerSession.mockResolvedValue(manager(['v1']))
    const res = await POST(
      post({ venueId: 'v1', staffIds: ['s1'], workProfile: 'ADMIN_ONLY' }),
    )
    expect(res.status).toBe(403)
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('requires team.staff.access for access role assignment entries (top-level 403)', async () => {
    getServerSession.mockResolvedValue(manager(['v1']))
    const res = await POST(
      post({
        venueId: 'v1',
        staffIds: ['s1'],
        accessRoleByVenue: [{ venueId: 'v1', roleId: 'r1' }],
      }),
    )
    expect(res.status).toBe(403)
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('does not require team.staff.access when the work profile is unchanged or assignment lists are empty', async () => {
    getServerSession.mockResolvedValue(manager(['v1']))
    const unchangedProfile = await POST(
      post({ venueId: 'v1', staffIds: ['s1'], workProfile: 'OPERATIONAL' }),
    )
    expect(unchangedProfile.status).toBe(200)
    expect(prisma.staff.update).toHaveBeenCalledTimes(1)

    const emptyAssignments = await POST(
      post({
        venueId: 'v1',
        staffIds: ['s1'],
        isActive: false,
        accessRoleByVenue: [],
        workerProfileByVenue: [],
      }),
    )
    expect(emptyAssignments.status).toBe(200)
    expect(prisma.staff.update).toHaveBeenCalledTimes(2)
  })

  it('requires team.staff.access to change status on an access-role holder', async () => {
    getServerSession.mockResolvedValue(manager(['v1']))
    prisma.staff.findMany.mockResolvedValue([target({ accessRoles: [liveRoleAssignment()] })])
    const res = await POST(post({ venueId: 'v1', staffIds: ['s1'], isActive: false }))
    expect(res.status).toBe(403)
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('lets a manager change status on a non-access-role holder', async () => {
    getServerSession.mockResolvedValue(manager(['v1']))
    const res = await POST(post({ venueId: 'v1', staffIds: ['s1'], isActive: false }))
    expect(res.status).toBe(200)
    expect(prisma.staff.update).toHaveBeenCalledTimes(1)
  })

  it('applies per-venue access role entries only to members of that venue and reports skippedVenues', async () => {
    prisma.staff.findMany.mockResolvedValue([
      target({ id: 's1', firstName: 'ANN', lastName: 'ADAMS', staffVenues: [{ venueId: 'v2' }] }),
      target({ id: 's2', firstName: 'BEN', lastName: 'BROWN', email: 'ben@example.com' }),
    ])
    prisma.accessRole.findMany.mockResolvedValue([
      { id: 'r1', venueId: 'v1', permissions: [] },
      { id: 'r2', venueId: 'v2', permissions: [] },
    ])
    const res = await POST(
      post({
        venueId: 'v1',
        staffIds: ['s1', 's2'],
        accessRoleByVenue: [
          { venueId: 'v1', roleId: 'r1' },
          { venueId: 'v2', roleId: 'r2' },
        ],
      }),
    )
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toEqual({
      ok: true,
      applied: 2,
      failed: 0,
      results: [
        { id: 's1', name: 'ANN ADAMS', ok: true },
        { id: 's2', name: 'BEN BROWN', ok: true, skippedVenues: ['v2'] },
      ],
    })
    // s1 belongs to v1 + v2; s2 only to v1.
    const upserts = tx.staffAccessRole.upsert.mock.calls.map((call) => call[0])
    expect(upserts).toHaveLength(3)
    expect(
      upserts.some((u) => u.create.staffId === 's2' && u.create.venueId === 'v2'),
    ).toBe(false)
    expect(
      tx.staffWorkerProfile.upsert,
    ).not.toHaveBeenCalled()
  })

  it('skips an assignment venue where the actor lacks team.staff.access and reports it', async () => {
    prisma.staff.findMany.mockResolvedValue([
      target({ id: 's1', staffVenues: [{ venueId: 'v2' }] }),
    ])
    prisma.workerProfile.findMany.mockResolvedValue([{ id: 'wp1', venueId: 'v2' }])
    vi.mocked(staffHasPermission).mockImplementation(
      async (_staffId, venueId, key) =>
        key === 'team.staff.edit' ||
        (key === 'team.staff.access' && venueId === 'v1'),
    )
    const res = await POST(
      post({
        venueId: 'v1',
        staffIds: ['s1'],
        workerProfileByVenue: [{ venueId: 'v2', profileId: 'wp1' }],
      }),
    )
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.results[0]).toEqual({
      id: 's1',
      name: 'JANE SMITH',
      ok: true,
      skippedVenues: ['v2'],
    })
    expect(tx.staffWorkerProfile.upsert).not.toHaveBeenCalled()
  })

  it('refuses to grant permissions the caller does not hold per person', async () => {
    prisma.accessRole.findMany.mockResolvedValueOnce([
      {
        id: 'r1',
        venueId: 'v1',
        permissions: [{ permissionKey: 'settings.system.manage' }],
      },
    ])
    vi.mocked(staffHasPermission).mockImplementation(
      async (_staffId, _venueId, key) =>
        key === 'team.staff.edit' || key === 'team.staff.access',
    )
    const res = await POST(
      post({
        venueId: 'v1',
        staffIds: ['s1'],
        accessRoleByVenue: [{ venueId: 'v1', roleId: 'r1' }],
      }),
    )
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.results[0]).toEqual({
      id: 's1',
      name: 'JANE SMITH',
      ok: false,
      error: 'CANNOT GRANT PERMISSIONS YOU DO NOT HOLD',
    })
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('reports per-person credential failures and still saves the valid people', async () => {
    prisma.staff.findMany.mockResolvedValue([
      target({ id: 's1', firstName: 'NO', lastName: 'EMAIL', email: null }),
      target({ id: 's2', firstName: 'NO', lastName: 'PASSWORD', email: 'np@example.com', password: null }),
      target({ id: 's3', firstName: 'OK', lastName: 'PERSON', email: 'ok@example.com' }),
    ])
    prisma.accessRole.findMany.mockResolvedValue([{ id: 'r1', venueId: 'v1', permissions: [] }])
    const res = await POST(
      post({
        venueId: 'v1',
        staffIds: ['s1', 's2', 's3'],
        accessRoleByVenue: [{ venueId: 'v1', roleId: 'r1' }],
      }),
    )
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toEqual({
      ok: false,
      applied: 1,
      failed: 2,
      results: [
        { id: 's1', name: 'NO EMAIL', ok: false, error: 'Email is required for an access role' },
        {
          id: 's2',
          name: 'NO PASSWORD',
          ok: false,
          error: 'Password is required for an access role',
        },
        { id: 's3', name: 'OK PERSON', ok: true },
      ],
    })
    expect(prisma.staff.update).toHaveBeenCalledTimes(1)
  })

  it('requires a PIN for a worker profile without an access role', async () => {
    prisma.staff.findMany.mockResolvedValue([target({ pin: null })])
    prisma.workerProfile.findMany.mockResolvedValue([{ id: 'wp1', venueId: 'v1' }])
    const res = await POST(
      post({
        venueId: 'v1',
        staffIds: ['s1'],
        workerProfileByVenue: [{ venueId: 'v1', profileId: 'wp1' }],
      }),
    )
    const body = await res.json()
    expect(body.results[0]).toMatchObject({
      id: 's1',
      ok: false,
      error: 'A PIN is required for a worker profile',
    })
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('merges positionsAdd/positionsRemove preserving existing rates and hidden pay', async () => {
    getServerSession.mockResolvedValue(manager(['v1']))
    prisma.staff.findMany.mockResolvedValue([
      target({
        payHidden: true,
        positions: [
          { positionId: 'p1', hourlyRate: 30 },
          { positionId: 'p2', hourlyRate: 25 },
        ],
      }),
    ])
    prisma.position.findMany.mockResolvedValue([
      { id: 'p2', departmentId: null, departmentLinks: [] },
      { id: 'p3', departmentId: null, departmentLinks: [] },
    ])
    const res = await POST(
      post({
        venueId: 'v1',
        staffIds: ['s1'],
        positionsAdd: ['p3'],
        positionsRemove: ['p2'],
      }),
    )
    expect(res.status).toBe(200)
    const data = (prisma.staff.update.mock.calls[0][0] as { data: Record<string, unknown> }).data
    expect(data.positions).toEqual({
      deleteMany: {},
      create: [
        { positionId: 'p1', hourlyRate: 30 },
        { positionId: 'p3', hourlyRate: null },
      ],
    })
    expect(data.hourlyRate).toBeUndefined()
    expect(data.payHidden).toBeUndefined()
  })

  it('validates department and position compatibility before any write', async () => {
    prisma.department.findFirst.mockResolvedValueOnce(null)
    const unknownDept = await POST(
      post({ venueId: 'v1', staffIds: ['s1'], departmentId: 'd9' }),
    )
    expect(unknownDept.status).toBe(422)
    expect((await unknownDept.json()).error).toBe('UNKNOWN DEPARTMENT')

    prisma.position.findMany.mockResolvedValueOnce([
      { id: 'p1', departmentId: null, departmentLinks: [{ departmentId: 'd2' }] },
    ])
    const incompatible = await POST(
      post({
        venueId: 'v1',
        staffIds: ['s1'],
        departmentId: 'd1',
        positionsAdd: ['p1'],
      }),
    )
    expect(incompatible.status).toBe(422)
    expect((await incompatible.json()).error).toBe('POSITION IS NOT IN THE SELECTED DEPARTMENT')

    prisma.position.findMany.mockResolvedValueOnce([])
    const unknownPosition = await POST(
      post({ venueId: 'v1', staffIds: ['s1'], positionsAdd: ['p9'] }),
    )
    expect(unknownPosition.status).toBe(422)
    expect((await unknownPosition.json()).error).toBe('ONE OR MORE POSITIONS ARE UNKNOWN OR INACTIVE')

    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('reports skippedVenues alongside a per-person failure after the applicability filter', async () => {
    prisma.staff.findMany.mockResolvedValue([
      target({ id: 's1', email: null }),
      target({
        id: 's2',
        firstName: 'BEA',
        lastName: 'HORAN',
        email: 'bea@example.com',
        staffVenues: [{ venueId: 'v2' }],
      }),
    ])
    prisma.accessRole.findMany.mockResolvedValue([
      { id: 'r1', venueId: 'v1', permissions: [] },
      { id: 'r2', venueId: 'v2', permissions: [] },
    ])
    const res = await POST(
      post({
        venueId: 'v1',
        staffIds: ['s1', 's2'],
        accessRoleByVenue: [
          { venueId: 'v1', roleId: 'r1' },
          { venueId: 'v2', roleId: 'r2' },
        ],
      }),
    )
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.results[0]).toEqual({
      id: 's1',
      name: 'JANE SMITH',
      ok: false,
      error: 'Email is required for an access role',
      skippedVenues: ['v2'],
    })
    expect(body.results[1]).toEqual({ id: 's2', name: 'BEA HORAN', ok: true })
    expect(prisma.staff.update).toHaveBeenCalledTimes(1)
  })

  it('clears an access role assignment with roleId null', async () => {
    prisma.staff.findMany.mockResolvedValue([
      target({ accessRoles: [liveRoleAssignment()] }),
    ])
    const res = await POST(
      post({
        venueId: 'v1',
        staffIds: ['s1'],
        accessRoleByVenue: [{ venueId: 'v1', roleId: null }],
      }),
    )
    expect(res.status).toBe(200)
    expect(tx.staffAccessRole.updateMany).toHaveBeenCalledWith({
      where: { staffId: 's1', venueId: 'v1', deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    })
  })
})
