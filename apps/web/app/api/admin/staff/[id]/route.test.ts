import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const {
  prisma,
  tx,
  getServerSession,
  guardAccess,
  dismissPendingSectionWorkForGrant,
  bcrypt,
  validateStaffVenueAssignments,
  syncStaffVenueAssignments,
  auditStaffVenueChanges,
  staffShareSourceVenueIds,
  staffVenueAccessWhere,
  canViewHiddenPay,
  findStaffBlockers,
} = vi.hoisted(() => {
  const tx = {
    staffSection: { count: vi.fn() },
    staffPosition: { count: vi.fn() },
    staffVenue: { count: vi.fn() },
    staff: { findUnique: vi.fn(), delete: vi.fn() },
    staffPurgeEvent: { create: vi.fn() },
    staffAccessRole: { upsert: vi.fn(), updateMany: vi.fn() },
    staffWorkerProfile: { upsert: vi.fn(), updateMany: vi.fn() },
  }
  return {
    tx,
    prisma: {
      staff: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
      staffVenue: { deleteMany: vi.fn(), createMany: vi.fn() },
      accessRole: { findMany: vi.fn() },
      workerProfile: { findMany: vi.fn() },
      $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
    },
    getServerSession: vi.fn(),
    guardAccess: vi.fn(),
    dismissPendingSectionWorkForGrant: vi.fn(),
    bcrypt: { hash: vi.fn() },
    validateStaffVenueAssignments: vi.fn(),
    syncStaffVenueAssignments: vi.fn(),
    auditStaffVenueChanges: vi.fn(),
    staffShareSourceVenueIds: vi.fn(),
    staffVenueAccessWhere: vi.fn(),
    canViewHiddenPay: vi.fn(),
    findStaffBlockers: vi.fn(),
  }
})

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('bcryptjs', () => ({ default: bcrypt }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/section-work.server', () => ({ dismissPendingSectionWorkForGrant }))
vi.mock('@/lib/secret-encryption.server', () => ({
  encryptSecret: vi.fn(() => 'v1:encrypted'),
}))
vi.mock('@/lib/pay-visibility.server', () => ({ canViewHiddenPay }))
vi.mock('@/lib/staff-venues.server', () => ({
  validateStaffVenueAssignments,
  syncStaffVenueAssignments,
  auditStaffVenueChanges,
  staffShareSourceVenueIds,
  staffVenueAccessWhere,
}))
vi.mock('@/lib/staff-usage.server', () => ({ findStaffBlockers }))

import { GET, PUT, DELETE } from '@/app/api/admin/staff/[id]/route'
import { staffHasPermission } from '@/lib/permissions'

function request(method: string, body?: unknown, cookie?: string): NextRequest {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (cookie) headers.cookie = cookie
  return new NextRequest('http://localhost/api/admin/staff/s1', {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

const params = { params: { id: 's1' } }

const TARGET = {
  id: 's1',
  role: 'STAFF',
  email: null,
  password: null,
  pin: null,
  venueId: 'v1',
  workProfile: 'OPERATIONAL',
  isActive: true,
  payHidden: false,
  positions: [],
  staffVenues: [],
  accessRoles: [],
  workerProfileAssignments: [],
}

function liveRoleAssignment(venueId = 'v1') {
  return {
    venueId,
    roleId: 'r1',
    deletedAt: null,
    role: { deletedAt: null, isActive: true },
  }
}

function deniedAccess() {
  return { status: 403, json: async () => ({ error: 'Forbidden' }) }
}

function manager(availableVenueIds = ['v1']) {
  return { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds } }
}

function admin(availableVenueIds = ['v1', 'v2']) {
  return { user: { id: 'a1', name: 'ADMIN', email: 'admin@example.com', role: 'ADMIN', venueId: 'v1', availableVenueIds } }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(staffHasPermission).mockResolvedValue(true)
  guardAccess.mockImplementation(async (session: { user?: { role?: string } } | null, _req: unknown, key: string) => {
    if (!session) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }
    if (key === 'team.staff.access' || key === 'team.staff.purge') {
      return session.user?.role === 'ADMIN' ? null : deniedAccess()
    }
    return null
  })
  getServerSession.mockResolvedValue(manager())
  prisma.staff.findFirst.mockResolvedValue(TARGET)
  prisma.staff.update.mockResolvedValue({ id: 's1', staffVenues: [], accessRoles: [], workerProfileAssignments: [] })
  prisma.accessRole.findMany.mockResolvedValue([])
  prisma.workerProfile.findMany.mockResolvedValue([])
  tx.staffAccessRole.upsert.mockResolvedValue({})
  tx.staffAccessRole.updateMany.mockResolvedValue({ count: 0 })
  tx.staffWorkerProfile.upsert.mockResolvedValue({})
  tx.staffWorkerProfile.updateMany.mockResolvedValue({ count: 0 })
  bcrypt.hash.mockResolvedValue('hashed-pin')
  dismissPendingSectionWorkForGrant.mockResolvedValue(1)
  validateStaffVenueAssignments.mockResolvedValue({ ok: true, venueIds: ['v2'] })
  syncStaffVenueAssignments.mockResolvedValue({ revoked: 0, granted: 1 })
  staffShareSourceVenueIds.mockResolvedValue(['v1'])
  staffVenueAccessWhere.mockReturnValue({ OR: [{ venueId: { in: ['v1'] } }] })
  canViewHiddenPay.mockResolvedValue(false)
  findStaffBlockers.mockResolvedValue([])
  tx.staffSection.count.mockResolvedValue(0)
  tx.staffPosition.count.mockResolvedValue(0)
  tx.staffVenue.count.mockResolvedValue(0)
  tx.staff.delete.mockResolvedValue({ id: 's1' })
  tx.staffPurgeEvent.create.mockResolvedValue({ id: 'pe1' })
})

describe('PUT /api/admin/staff/[id]', () => {
  it('dismisses a matching PENDING section review when a manager grants it manually', async () => {
    const res = await PUT(request('PUT', { firstName: 'JANE', lastName: 'SMITH', sectionIds: ['sec1'] }), params)
    expect(res.status).toBe(200)
    expect(dismissPendingSectionWorkForGrant).toHaveBeenCalledWith('s1', ['sec1'], 'm1')
  })

  it('does not touch reviews when the sections field is absent', async () => {
    await PUT(request('PUT', { firstName: 'JANE' }), params)
    expect(dismissPendingSectionWorkForGrant).not.toHaveBeenCalled()
  })

  it('rejects a negative weekly hour target', async () => {
    const res = await PUT(request('PUT', { minHoursPerWeek: -1 }), params)
    expect(res.status).toBe(400)
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('stores finite hour targets rounded to two decimals', async () => {
    const res = await PUT(request('PUT', { targetHoursPerWeek: '38.456' }), params)
    expect(res.status).toBe(200)
    expect(prisma.staff.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ targetHoursPerWeek: 38.46 }),
    }))
  })

  it('stores the floor PIN as a hash plus an encrypted copy for the reveal', async () => {
    const res = await PUT(request('PUT', { pin: '1234' }), params)
    expect(res.status).toBe(200)
    expect(prisma.staff.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          pin: 'hashed-pin',
          pinEncrypted: 'v1:encrypted',
        }),
      }),
    )
  })

  it('refuses to edit a staff member outside the manager venues (#317)', async () => {
    prisma.staff.findFirst.mockResolvedValue(null)
    const res = await PUT(request('PUT', { firstName: 'JANE' }), params)
    expect(res.status).toBe(404)
    expect(prisma.staff.update).not.toHaveBeenCalled()
    expect(prisma.staff.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 's1',
          OR: expect.arrayContaining([
            { venueId: { in: ['v1'] } },
          ]),
        }),
      }),
    )
  })

  it('refuses a manager password reset', async () => {
    const res = await PUT(request('PUT', { password: 'supersecret' }), params)
    expect(res.status).toBe(403)
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('refuses a manager changing a staff email', async () => {
    const res = await PUT(request('PUT', { email: 'taken@example.com' }), params)
    expect(res.status).toBe(403)
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('allows an unchanged email from a manager', async () => {
    prisma.staff.findFirst
      .mockResolvedValueOnce({ ...TARGET, email: 'same@example.com' })
      .mockResolvedValueOnce(null)
    const res = await PUT(request('PUT', { email: 'Same@Example.com' }), params)
    expect(res.status).toBe(200)
  })

  it('lets an admin reset a password', async () => {
    getServerSession.mockResolvedValue(admin())
    const res = await PUT(request('PUT', { password: 'supersecret' }), params)
    expect(res.status).toBe(200)
    expect(prisma.staff.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ password: 'hashed-pin' }) }),
    )
  })

  it('refuses a manager changing an access-role holder PIN', async () => {
    prisma.staff.findFirst.mockResolvedValue({
      ...TARGET,
      role: 'MANAGER',
      isActive: true,
      accessRoles: [liveRoleAssignment()],
    })
    const res = await PUT(request('PUT', { pin: '1234' }), params)
    expect(res.status).toBe(403)
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('refuses a manager deactivating an access-role holder', async () => {
    prisma.staff.findFirst.mockResolvedValue({
      ...TARGET,
      role: 'ADMIN',
      isActive: true,
      accessRoles: [liveRoleAssignment()],
    })
    const res = await PUT(request('PUT', { isActive: false }), params)
    expect(res.status).toBe(403)
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('lets an admin change an access-role holder PIN and status', async () => {
    getServerSession.mockResolvedValue(admin())
    prisma.staff.findFirst.mockResolvedValue({
      ...TARGET,
      role: 'MANAGER',
      email: 'holder@example.com',
      password: 'hashed-password',
      isActive: true,
      accessRoles: [liveRoleAssignment()],
    })
    const pinRes = await PUT(request('PUT', { pin: '1234' }), params)
    expect(pinRes.status).toBe(200)
    const statusRes = await PUT(request('PUT', { isActive: false }), params)
    expect(statusRes.status).toBe(200)
  })

  it('refuses an admin moving staff to a venue they cannot access', async () => {
    getServerSession.mockResolvedValue(admin())
    const res = await PUT(request('PUT', { venueId: 'v9' }), params)
    expect(res.status).toBe(403)
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('requires team.staff.access for a manager to change venueIds', async () => {
    const res = await PUT(request('PUT', { venueIds: ['v2'] }), params)
    expect(res.status).toBe(403)
    expect(validateStaffVenueAssignments).not.toHaveBeenCalled()
    expect(prisma.staffVenue.deleteMany).not.toHaveBeenCalled()
  })

  it('validates venueIds for an admin and writes the checked set', async () => {
    getServerSession.mockResolvedValue(admin())
    const res = await PUT(request('PUT', { venueIds: ['v2'] }), params)
    expect(res.status).toBe(200)
    expect(validateStaffVenueAssignments).toHaveBeenCalledWith(
      expect.objectContaining({ requestedVenueIds: ['v2'], homeVenueId: 'v1' }),
    )
    expect(syncStaffVenueAssignments).toHaveBeenCalledWith('s1', ['v2'])
  })

  it('lets an admin set ADMIN_ONLY for a manager and passes the profile to venue validation (#421)', async () => {
    getServerSession.mockResolvedValue(admin())
    prisma.staff.findFirst.mockResolvedValue({ ...TARGET, role: 'MANAGER', workProfile: 'OPERATIONAL' })
    const res = await PUT(request('PUT', { workProfile: 'ADMIN_ONLY', role: 'MANAGER', venueIds: ['v2'] }), params)
    expect(res.status).toBe(200)
    expect(prisma.staff.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ workProfile: 'ADMIN_ONLY' }) }),
    )
    expect(validateStaffVenueAssignments).toHaveBeenCalledWith(
      expect.objectContaining({ workProfile: 'ADMIN_ONLY', requestedVenueIds: ['v2'] }),
    )
  })

  it('allows ADMIN_ONLY independent of the retired Software Role field (#631)', async () => {
    getServerSession.mockResolvedValue(admin())
    prisma.staff.findFirst.mockResolvedValue({ ...TARGET, role: 'MANAGER', workProfile: 'OPERATIONAL' })
    const res = await PUT(request('PUT', { workProfile: 'ADMIN_ONLY', role: 'STAFF' }), params)
    expect(res.status).toBe(200)
    const data = (prisma.staff.update.mock.calls[0][0] as { data: Record<string, unknown> }).data
    expect(data.workProfile).toBe('ADMIN_ONLY')
    expect(data.role).toBeUndefined()
  })

  it('refuses a manager changing the work profile (#421)', async () => {
    const res = await PUT(request('PUT', { workProfile: 'ADMIN_ONLY' }), params)
    expect(res.status).toBe(403)
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('refuses an invalid admin venue grant before writing the staff row', async () => {
    getServerSession.mockResolvedValue(admin())
    validateStaffVenueAssignments.mockResolvedValue({ ok: false, status: 422, error: 'BAD VENUE' })
    const res = await PUT(request('PUT', { firstName: 'JANE', venueIds: ['v2'] }), params)
    expect(res.status).toBe(422)
    expect(prisma.staff.update).not.toHaveBeenCalled()
    expect(prisma.staffVenue.createMany).not.toHaveBeenCalled()
  })

  it('keeps positions and sections for an admin access account (#449 removed)', async () => {
    getServerSession.mockResolvedValue(admin())
    prisma.staff.findFirst.mockResolvedValue({
      ...TARGET,
      role: 'ADMIN',
      email: 'holder@example.com',
      password: 'hashed-password',
      accessRoles: [liveRoleAssignment()],
    })
    const res = await PUT(
      request('PUT', {
        sectionIds: ['sec1', 'sec2'],
        positions: [{ positionId: 'p1', hourlyRate: 30 }],
      }),
      params,
    )
    expect(res.status).toBe(200)
    expect(prisma.staff.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          sections: { deleteMany: {}, create: [{ sectionId: 'sec1' }, { sectionId: 'sec2' }] },
          positions: { deleteMany: {}, create: [{ positionId: 'p1', hourlyRate: 30 }] },
        }),
      }),
    )
    expect(dismissPendingSectionWorkForGrant).toHaveBeenCalledWith('s1', ['sec1', 'sec2'], 'a1')
  })

  it('does not blank existing positions and sections when saving an access account without relation fields (#449 removed)', async () => {
    prisma.staff.findFirst.mockResolvedValue({
      ...TARGET,
      email: 'holder@example.com',
      password: 'hashed-password',
      accessRoles: [liveRoleAssignment()],
    })
    const res = await PUT(request('PUT', { firstName: 'JANE' }), params)
    expect(res.status).toBe(200)
    const data = (prisma.staff.update.mock.calls[0][0] as { data: Record<string, unknown> }).data
    expect(data.sections).toBeUndefined()
    expect(data.positions).toBeUndefined()
    expect(dismissPendingSectionWorkForGrant).not.toHaveBeenCalled()
  })

  it('ignores the retired Software Role field on update (#631)', async () => {
    getServerSession.mockResolvedValue(admin())
    prisma.staff.findFirst.mockResolvedValue({ ...TARGET, role: 'ADMIN' })
    const res = await PUT(request('PUT', { role: 'STAFF' }), params)
    expect(res.status).toBe(200)
    const data = (prisma.staff.update.mock.calls[0][0] as { data: Record<string, unknown> }).data
    expect(data.role).toBeUndefined()
    expect(data.sections).toBeUndefined()
    expect(data.positions).toBeUndefined()
  })

  it('applies explicitly sent positions and sections for an access account (#449 removed)', async () => {
    getServerSession.mockResolvedValue(admin())
    prisma.staff.findFirst.mockResolvedValue({
      ...TARGET,
      role: 'ADMIN',
      email: 'holder@example.com',
      password: 'hashed-password',
      accessRoles: [liveRoleAssignment()],
    })
    const res = await PUT(
      request('PUT', {
        sectionIds: ['sec1'],
        positions: [{ positionId: 'p1', hourlyRate: 20 }],
      }),
      params,
    )
    expect(res.status).toBe(200)
    expect(prisma.staff.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          sections: { deleteMany: {}, create: [{ sectionId: 'sec1' }] },
          positions: { deleteMany: {}, create: [{ positionId: 'p1', hourlyRate: 20 }] },
        }),
      }),
    )
    expect(dismissPendingSectionWorkForGrant).toHaveBeenCalledWith('s1', ['sec1'], 'a1')
  })

  it('keeps the existing positions and sections behaviour for a non-ADMIN role (#449 regression)', async () => {
    prisma.staff.findFirst.mockResolvedValue({ ...TARGET, role: 'STAFF' })
    const res = await PUT(
      request('PUT', {
        sectionIds: ['sec1'],
        positions: [{ positionId: 'p1', hourlyRate: 30 }],
      }),
      params,
    )
    expect(res.status).toBe(200)
    expect(prisma.staff.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          sections: { deleteMany: {}, create: [{ sectionId: 'sec1' }] },
          positions: { deleteMany: {}, create: [{ positionId: 'p1', hourlyRate: 30 }] },
        }),
      }),
    )
    expect(dismissPendingSectionWorkForGrant).toHaveBeenCalledWith('s1', ['sec1'], 'm1')
  })

  it('ignores bulk-only positionsAdd/positionsRemove (PUT keeps full-replace semantics)', async () => {
    const res = await PUT(
      request('PUT', { positionsAdd: ['p9'], positionsRemove: ['p1'] }),
      params,
    )
    expect(res.status).toBe(200)
    const data = (prisma.staff.update.mock.calls[0][0] as { data: Record<string, unknown> }).data
    expect(data.positions).toBeUndefined()
  })

  describe('email clashes (#454)', () => {
    const webTarget = { ...TARGET, role: 'MANAGER', email: 'old@example.com' }
    const clashRow = {
      id: 's9',
      firstName: 'OTHER',
      lastName: 'PERSON',
      venueId: 'v2',
      deletedAt: null,
      venue: { id: 'v2', name: 'TWO' },
    }

    it('409s an admin changing email to a live staff email with existingStaff metadata', async () => {
      getServerSession.mockResolvedValue(admin())
      prisma.staff.findFirst.mockResolvedValueOnce(webTarget).mockResolvedValueOnce(clashRow)
      const res = await PUT(request('PUT', { email: 'taken@example.com' }), params)
      expect(res.status).toBe(409)
      expect(prisma.staff.update).not.toHaveBeenCalled()
      const clashWhere = (prisma.staff.findFirst.mock.calls[1][0] as { where: Record<string, unknown> }).where
      expect(clashWhere).toEqual({ email: 'taken@example.com', NOT: { id: 's1' } })
      const body = await res.json()
      expect(body).toMatchObject({
        code: 'EMAIL_TAKEN',
        existingStaff: { id: 's9', name: 'OTHER PERSON', venueId: 'v2', venueName: 'TWO' },
      })
    })

    it('409s a soft-deleted email clash on update with EMAIL_TAKEN_DELETED and writes nothing', async () => {
      getServerSession.mockResolvedValue(admin())
      prisma.staff.findFirst
        .mockResolvedValueOnce(webTarget)
        .mockResolvedValueOnce({ ...clashRow, deletedAt: new Date('2026-01-01T00:00:00Z') })
      const res = await PUT(request('PUT', { email: 'taken@example.com' }), params)
      expect(res.status).toBe(409)
      expect(prisma.staff.update).not.toHaveBeenCalled()
      const body = await res.json()
      expect(body).toMatchObject({ code: 'EMAIL_TAKEN_DELETED' })
      expect(body.error).toContain('deleted staff member')
      expect(body.existingStaff).toBeUndefined()
    })

    it('converts a P2002 race on update into a 409 instead of a 500', async () => {
      getServerSession.mockResolvedValue(admin())
      prisma.staff.findFirst.mockResolvedValueOnce(webTarget).mockResolvedValueOnce(null)
      prisma.staff.update.mockRejectedValueOnce(
        Object.assign(new Error('Unique constraint failed on the fields: (`email`)'), { code: 'P2002' }),
      )
      const res = await PUT(request('PUT', { email: 'taken@example.com' }), params)
      expect(res.status).toBe(409)
      const body = await res.json()
      expect(body).toMatchObject({ code: 'EMAIL_TAKEN' })
      expect(body.existingStaff).toBeUndefined()
      expect(dismissPendingSectionWorkForGrant).not.toHaveBeenCalled()
    })
  })
})

describe('GET /api/admin/staff/[id]', () => {
  it('reports whether a PIN is set without returning the hash', async () => {
    prisma.staff.findFirst.mockResolvedValue({
      id: 's1',
      firstName: 'JANE',
      lastName: 'SMITH',
      pin: 'bcrypt-hash',
      sections: [],
      sectionWorkReviews: [],
      positions: [],
      staffVenues: [],
    })

    const res = await GET(new NextRequest('http://localhost/api/admin/staff/s1'), params)
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.pinSet).toBe(true)
    expect(body.pin).toBeUndefined()
    expect(body.workProfile).toBeUndefined()
  })

  it('returns the stored work profile (#421)', async () => {
    prisma.staff.findFirst.mockResolvedValue({
      id: 's1',
      firstName: 'BEA',
      lastName: 'ADMIN',
      role: 'MANAGER',
      workProfile: 'ADMIN_ONLY',
      pin: null,
      sections: [],
      sectionWorkReviews: [],
      positions: [],
      staffVenues: [],
    })
    const res = await GET(new NextRequest('http://localhost/api/admin/staff/s1'), params)
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.workProfile).toBe('ADMIN_ONLY')
  })

  it("returns 404 for another venue's staff member", async () => {
    prisma.staff.findFirst.mockResolvedValue(null)
    const res = await GET(new NextRequest('http://localhost/api/admin/staff/s1'), params)
    expect(res.status).toBe(404)
  })
})

describe('shared staff write protection (#423)', () => {
  it('blocks editing shared staff from a receiving venue, allows it when acting at the home venue', async () => {
    getServerSession.mockResolvedValue(manager(['v1']))
    prisma.staff.findFirst.mockResolvedValue({ ...TARGET, venueId: 'v2' })

    const blocked = await PUT(request('PUT', { firstName: 'JANE' }), params)
    expect(blocked.status).toBe(403)
    expect((await blocked.json()).error).toContain('HOME VENUE')
    expect(prisma.staff.update).not.toHaveBeenCalled()

    // Multi-venue sessions also stay protected unless they are acting at the
    // person's home venue.
    getServerSession.mockResolvedValue(admin(['v1', 'v2']))
    const blockedMulti = await PUT(request('PUT', { firstName: 'JANE' }), params)
    expect(blockedMulti.status).toBe(403)
    const allowed = await PUT(
      request('PUT', { firstName: 'JANE' }, 'admin-active-venue=v2'),
      params,
    )
    expect(allowed.status).toBe(200)
    expect(prisma.staff.update).toHaveBeenCalled()
  })

  it('blocks deleting shared staff from a receiving venue, allows it when acting at the home venue', async () => {
    getServerSession.mockResolvedValue(manager(['v1']))
    prisma.staff.findFirst.mockResolvedValue({ ...TARGET, venueId: 'v2' })

    const blocked = await DELETE(request('DELETE'), params)
    expect(blocked.status).toBe(403)
    expect(prisma.staff.update).not.toHaveBeenCalled()

    getServerSession.mockResolvedValue(admin(['v1', 'v2']))
    const blockedMulti = await DELETE(request('DELETE'), params)
    expect(blockedMulti.status).toBe(403)
    const allowed = await DELETE(request('DELETE', undefined, 'admin-active-venue=v2'), params)
    expect(allowed.status).toBe(200)
  })
})

describe('access-role escalation guards (#631)', () => {
  const ownerTarget = {
    ...TARGET,
    email: 'owner@example.com',
    password: 'old-hash',
    accessRoles: [
      {
        venueId: 'v1',
        roleId: 'r1',
        deletedAt: null,
        role: {
          deletedAt: null,
          isActive: true,
          permissions: [{ permissionKey: 'settings.system.manage' }],
        },
      },
    ],
  }

  it('refuses to assign a role carrying keys the caller does not hold', async () => {
    getServerSession.mockResolvedValue(admin(['v1']))
    prisma.accessRole.findMany.mockResolvedValueOnce([
      {
        id: 'r1',
        venueId: 'v1',
        permissions: [{ permissionKey: 'settings.system.manage' }],
      },
    ])
    vi.mocked(staffHasPermission).mockImplementation(
      async (_staffId, _venueId, key) =>
        key === 'team.staff.access' || key === 'team.staff.edit',
    )
    const res = await PUT(
      request('PUT', { accessRoleByVenue: [{ venueId: 'v1', roleId: 'r1' }] }),
      params,
    )
    expect(res.status).toBe(403)
    expect((await res.json()).error).toBe('CANNOT GRANT PERMISSIONS YOU DO NOT HOLD')
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('refuses to reset the password of an account holding system permissions the caller lacks', async () => {
    getServerSession.mockResolvedValue(admin(['v1']))
    prisma.staff.findFirst.mockResolvedValue(ownerTarget)
    vi.mocked(staffHasPermission).mockImplementation(
      async (_staffId, _venueId, key) =>
        key === 'team.staff.access' || key === 'team.staff.edit',
    )
    const res = await PUT(request('PUT', { password: 'attacker-password' }), params)
    expect(res.status).toBe(403)
    expect((await res.json()).error).toBe(
      'CANNOT CHANGE CREDENTIALS FOR AN ACCOUNT WITH PERMISSIONS YOU DO NOT HOLD',
    )
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('allows credential changes when the caller holds settings.system.manage', async () => {
    getServerSession.mockResolvedValue(admin(['v1']))
    prisma.staff.findFirst.mockResolvedValue(ownerTarget)
    vi.mocked(staffHasPermission).mockImplementation(
      async (_staffId, _venueId, key) =>
        key === 'team.staff.access' ||
        key === 'team.staff.edit' ||
        key === 'settings.system.manage',
    )
    const res = await PUT(request('PUT', { password: 'new-password-123' }), params)
    expect(res.status).toBe(200)
    expect(prisma.staff.update).toHaveBeenCalled()
  })

  it('refuses an isActive change on an account holding keys the caller lacks', async () => {
    getServerSession.mockResolvedValue(admin(['v1']))
    prisma.staff.findFirst.mockResolvedValue(ownerTarget)
    vi.mocked(staffHasPermission).mockImplementation(
      async (_staffId, _venueId, key) =>
        key === 'team.staff.access' || key === 'team.staff.edit',
    )
    const res = await PUT(request('PUT', { isActive: false }), params)
    expect(res.status).toBe(403)
    expect((await res.json()).error).toBe(
      'CANNOT CHANGE ACCESS FOR AN ACCOUNT WITH PERMISSIONS YOU DO NOT HOLD',
    )
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('refuses a workProfile change on an account holding keys the caller lacks', async () => {
    getServerSession.mockResolvedValue(admin(['v1']))
    prisma.staff.findFirst.mockResolvedValue(ownerTarget)
    vi.mocked(staffHasPermission).mockImplementation(
      async (_staffId, _venueId, key) =>
        key === 'team.staff.access' || key === 'team.staff.edit',
    )
    const res = await PUT(request('PUT', { workProfile: 'ADMIN_ONLY' }), params)
    expect(res.status).toBe(403)
    expect((await res.json()).error).toBe(
      'CANNOT CHANGE ACCESS FOR AN ACCOUNT WITH PERMISSIONS YOU DO NOT HOLD',
    )
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('refuses adding a shared venue where the caller lacks team.staff.access', async () => {
    getServerSession.mockResolvedValue(admin(['v1', 'v2']))
    vi.mocked(staffHasPermission).mockImplementation(
      async (_staffId, venueId, key) =>
        key === 'team.staff.edit' || (key === 'team.staff.access' && venueId === 'v1'),
    )
    const res = await PUT(request('PUT', { venueIds: ['v2'] }), params)
    expect(res.status).toBe(403)
    expect(prisma.staff.update).not.toHaveBeenCalled()
    expect(syncStaffVenueAssignments).not.toHaveBeenCalled()
  })

  it('refuses assigning a worker profile at a venue where the caller lacks team.staff.access', async () => {
    getServerSession.mockResolvedValue(admin(['v1', 'v2']))
    prisma.staff.findFirst.mockResolvedValue({
      ...TARGET,
      staffVenues: [{ venueId: 'v2' }],
    })
    prisma.workerProfile.findMany.mockResolvedValueOnce([{ id: 'wp1', venueId: 'v2' }])
    vi.mocked(staffHasPermission).mockImplementation(
      async (_staffId, venueId, key) =>
        key === 'team.staff.edit' || (key === 'team.staff.access' && venueId === 'v1'),
    )
    const res = await PUT(
      request('PUT', { workerProfileByVenue: [{ venueId: 'v2', profileId: 'wp1' }] }),
      params,
    )
    expect(res.status).toBe(403)
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('requires team.staff.access at the target home venue for credential changes', async () => {
    getServerSession.mockResolvedValue({
      user: {
        id: 'a1',
        name: 'ADMIN',
        email: 'admin@example.com',
        role: 'ADMIN',
        venueId: 'v2',
        availableVenueIds: ['v1', 'v2'],
      },
    })
    prisma.staff.findFirst.mockResolvedValue({ ...TARGET, venueId: 'v2' })
    vi.mocked(staffHasPermission).mockImplementation(
      async (_staffId, venueId, key) =>
        key === 'team.staff.edit' || (key === 'team.staff.access' && venueId === 'v1'),
    )
    const res = await PUT(request('PUT', { password: 'new-password-123' }), params)
    expect(res.status).toBe(403)
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('allows resending an unchanged role assignment without holding its keys', async () => {
    getServerSession.mockResolvedValue(admin(['v1']))
    prisma.staff.findFirst.mockResolvedValue(ownerTarget)
    prisma.accessRole.findMany.mockResolvedValueOnce([
      {
        id: 'r1',
        venueId: 'v1',
        permissions: [{ permissionKey: 'settings.system.manage' }],
      },
    ])
    vi.mocked(staffHasPermission).mockImplementation(
      async (_staffId, _venueId, key) =>
        key === 'team.staff.access' || key === 'team.staff.edit',
    )
    const res = await PUT(
      request('PUT', { accessRoleByVenue: [{ venueId: 'v1', roleId: 'r1' }] }),
      params,
    )
    expect(res.status).toBe(200)
    expect(prisma.staff.update).toHaveBeenCalled()
  })
})

describe('DELETE access-role key guard (#631)', () => {
  const roleHolder = {
    id: 's1',
    venueId: 'v1',
    accessRoles: [
      {
        venueId: 'v1',
        roleId: 'r1',
        deletedAt: null,
        role: {
          deletedAt: null,
          isActive: true,
          permissions: [{ permissionKey: 'settings.system.manage' }],
        },
      },
    ],
  }

  it('refuses soft-delete when the caller lacks the target role keys', async () => {
    getServerSession.mockResolvedValue(admin(['v1']))
    prisma.staff.findFirst.mockResolvedValue(roleHolder)
    vi.mocked(staffHasPermission).mockImplementation(
      async (_staffId, _venueId, key) =>
        key === 'team.staff.access' ||
        key === 'team.staff.delete' ||
        key === 'team.staff.edit',
    )
    const res = await DELETE(request('DELETE'), params)
    expect(res.status).toBe(403)
    expect((await res.json()).error).toBe(
      'CANNOT DELETE AN ACCOUNT WITH PERMISSIONS YOU DO NOT HOLD',
    )
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('requires team.staff.access at the target venue to delete an access account', async () => {
    getServerSession.mockResolvedValue(admin(['v1']))
    prisma.staff.findFirst.mockResolvedValue(roleHolder)
    vi.mocked(staffHasPermission).mockImplementation(
      async (_staffId, _venueId, key) =>
        key === 'team.staff.delete' || key === 'team.staff.edit',
    )
    const res = await DELETE(request('DELETE'), params)
    expect(res.status).toBe(403)
    expect((await res.json()).error).toBe('ONLY AN ACCESS MANAGER CAN DELETE AN ACCESS ACCOUNT')
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('allows soft-delete when the caller holds settings.system.manage', async () => {
    getServerSession.mockResolvedValue(admin(['v1']))
    prisma.staff.findFirst.mockResolvedValue(roleHolder)
    vi.mocked(staffHasPermission).mockImplementation(
      async (_staffId, _venueId, key) =>
        key === 'team.staff.access' ||
        key === 'team.staff.delete' ||
        key === 'team.staff.edit' ||
        key === 'settings.system.manage',
    )
    const res = await DELETE(request('DELETE'), params)
    expect(res.status).toBe(200)
    expect(prisma.staff.update).toHaveBeenCalled()
  })
})

describe('DELETE /api/admin/staff/[id]', () => {
  it('soft-deletes a staff member in the manager venue', async () => {
    const res = await DELETE(request('DELETE'), params)
    expect(res.status).toBe(200)
    expect(prisma.staff.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 's1' } }),
    )
  })

  it('refuses to delete an access-role holder from a manager session without team.staff.access', async () => {
    prisma.staff.findFirst.mockResolvedValue({
      id: 's1',
      role: 'ADMIN',
      venueId: 'v1',
      accessRoles: [{ deletedAt: null, role: { deletedAt: null, isActive: true } }],
    })
    const res = await DELETE(request('DELETE'), params)
    expect(res.status).toBe(403)
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it("returns 404 for another venue's staff member", async () => {
    prisma.staff.findFirst.mockResolvedValue(null)
    const res = await DELETE(request('DELETE'), params)
    expect(res.status).toBe(404)
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })
})

describe('DELETE /api/admin/staff/[id]?permanent=1 (#485)', () => {
  const DELETED_TARGET = {
    id: 's1',
    firstName: 'JANE',
    lastName: 'SMITH',
    email: 'jane@example.com',
    role: 'STAFF',
    venueId: 'v1',
    deletedAt: new Date('2026-12-01T00:00:00Z'),
  }

  function permanentReq() {
    return new NextRequest('http://localhost/api/admin/staff/s1?permanent=1', { method: 'DELETE' })
  }

  it('refuses a non-ADMIN before any blocker or delete call', async () => {
    const res = await DELETE(permanentReq(), params)
    expect(res.status).toBe(403)
    expect(prisma.staff.findFirst).not.toHaveBeenCalled()
    expect(findStaffBlockers).not.toHaveBeenCalled()
    expect(tx.staff.delete).not.toHaveBeenCalled()
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('refuses a live target with SOFT-DELETE THIS STAFF MEMBER FIRST and no blocker call', async () => {
    getServerSession.mockResolvedValue(admin())
    prisma.staff.findFirst.mockResolvedValue({ ...DELETED_TARGET, deletedAt: null })

    const res = await DELETE(permanentReq(), params)
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(body.error).toBe('SOFT-DELETE THIS STAFF MEMBER FIRST')
    expect(findStaffBlockers).not.toHaveBeenCalled()
    expect(tx.staff.delete).not.toHaveBeenCalled()
    expect(prisma.staff.update).not.toHaveBeenCalled()
    const where = (prisma.staff.findFirst.mock.calls[0][0] as { where: Record<string, unknown> }).where
    expect(where.id).toBe('s1')
    expect(where).not.toHaveProperty('deletedAt')
  })

  it('returns 409 IN USE with blockers and removes nothing', async () => {
    getServerSession.mockResolvedValue(admin())
    prisma.staff.findFirst.mockResolvedValue(DELETED_TARGET)
    const blockers = [
      { kind: 'SHIFTS', count: 2, label: 'Has 2 shift records', href: '/admin/team?tab=roster' },
    ]
    findStaffBlockers.mockResolvedValue(blockers)

    const res = await DELETE(permanentReq(), params)
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(body).toEqual({ error: 'IN USE', blockers })
    expect(findStaffBlockers).toHaveBeenCalledWith('s1')
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(tx.staff.delete).not.toHaveBeenCalled()
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('hard-deletes a clean soft-deleted row and writes the StaffPurgeEvent audit in one transaction', async () => {
    getServerSession.mockResolvedValue(admin())
    prisma.staff.findFirst.mockResolvedValue(DELETED_TARGET)
    tx.staffSection.count.mockResolvedValue(1)
    tx.staffPosition.count.mockResolvedValue(2)
    tx.staffVenue.count.mockResolvedValue(3)

    const res = await DELETE(permanentReq(), params)

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(findStaffBlockers).toHaveBeenCalledWith('s1')
    expect(prisma.$transaction).toHaveBeenCalled()
    expect(tx.staff.delete).toHaveBeenCalledWith({ where: { id: 's1' } })
    expect(prisma.staff.update).not.toHaveBeenCalled()
    expect(tx.staffPurgeEvent.create).toHaveBeenCalledWith({
      data: {
        venueId: 'v1',
        staffId: 's1',
        staffName: 'JANE SMITH',
        staffEmail: 'jane@example.com',
        staffRole: 'STAFF',
        actorId: 'a1',
        actorName: 'ADMIN',
        removed: { staffSections: 1, staffPositions: 2, staffVenues: 3 },
      },
    })
  })

  it('converts a P2003 race into 409 IN USE instead of a 500', async () => {
    getServerSession.mockResolvedValue(admin())
    prisma.staff.findFirst.mockResolvedValue(DELETED_TARGET)
    tx.staff.delete.mockRejectedValueOnce(
      Object.assign(new Error('Foreign key constraint violated'), { code: 'P2003' }),
    )

    const res = await DELETE(permanentReq(), params)

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'IN USE', blockers: [] })
    expect(tx.staffPurgeEvent.create).not.toHaveBeenCalled()
  })
})

describe('hidden pay on GET/PUT staff detail (#453)', () => {
  const hiddenDetail = {
    id: 's1',
    firstName: 'HIDDEN',
    lastName: 'PAY',
    email: null,
    role: 'STAFF',
    workProfile: 'OPERATIONAL',
    venueId: 'v1',
    departmentId: null,
    isActive: true,
    hourlyRate: 30,
    payHidden: true,
    employmentType: 'FULL_TIME',
    outcomeReasonPolicy: 'INHERIT',
    minHoursPerWeek: null,
    wantedHoursPerWeek: null,
    targetHoursPerWeek: null,
    taxCode: null,
    kiwiSaverRate: null,
    studentLoan: false,
    swiftPosId: null,
    employeeNumber: null,
    myHrId: null,
    loadedReportsId: null,
    pin: null,
    sections: [],
    sectionWorkReviews: [],
    positions: [{ positionId: 'p1', hourlyRate: 28 }],
    staffVenues: [],
  }

  it('strips hidden rates for an unauthorised viewer on GET', async () => {
    prisma.staff.findFirst.mockResolvedValue(hiddenDetail)
    canViewHiddenPay.mockResolvedValue(false)
    const res = await GET(new NextRequest('http://localhost/api/admin/staff/s1'), params)
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body).toMatchObject({ hourlyRate: null, payHidden: true, canViewHiddenPay: false })
    expect(body.positions[0].hourlyRate).toBeNull()
  })

  it('returns hidden rates for ADMIN or a hidden-pay viewer on GET', async () => {
    prisma.staff.findFirst.mockResolvedValue(hiddenDetail)
    canViewHiddenPay.mockResolvedValue(true)
    const res = await GET(new NextRequest('http://localhost/api/admin/staff/s1'), params)
    const body = await res.json()
    expect(body).toMatchObject({ hourlyRate: 30, payHidden: true, canViewHiddenPay: true })
    expect(body.positions[0].hourlyRate).toBe(28)
  })

  it('preserves stored hidden rates when an unauthorised editor saves other fields', async () => {
    prisma.staff.findFirst.mockResolvedValue({
      ...TARGET,
      payHidden: true,
      positions: [{ positionId: 'p1', hourlyRate: 30 }],
    })
    canViewHiddenPay.mockResolvedValue(false)
    const res = await PUT(
      request('PUT', {
        firstName: 'JANE',
        hourlyRate: null,
        positions: [
          { positionId: 'p1', hourlyRate: null },
          { positionId: 'p2', hourlyRate: 25 },
        ],
      }),
      params,
    )
    expect(res.status).toBe(200)
    const data = (prisma.staff.update.mock.calls[0][0] as { data: Record<string, unknown> }).data
    expect(data.hourlyRate).toBeUndefined()
    expect(data.positions).toEqual({
      deleteMany: {},
      create: [
        { positionId: 'p1', hourlyRate: 30 },
        { positionId: 'p2', hourlyRate: null },
      ],
    })
    expect(data.payHidden).toBeUndefined()
  })

  it('refuses a payHidden toggle from a non-ADMIN without the hidden-pay grant', async () => {
    prisma.staff.findFirst.mockResolvedValue({ ...TARGET, payHidden: false })
    canViewHiddenPay.mockResolvedValue(false)
    const denied = await PUT(request('PUT', { payHidden: true }), params)
    expect(denied.status).toBe(403)
    expect(prisma.staff.update).not.toHaveBeenCalled()

    prisma.staff.findFirst.mockResolvedValue({ ...TARGET, payHidden: true })
    const deniedClear = await PUT(request('PUT', { payHidden: false }), params)
    expect(deniedClear.status).toBe(403)
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('lets an authorised viewer toggle payHidden and set rates', async () => {
    prisma.staff.findFirst.mockResolvedValue({
      ...TARGET,
      payHidden: false,
      positions: [{ positionId: 'p1', hourlyRate: 30 }],
    })
    canViewHiddenPay.mockResolvedValue(true)
    const res = await PUT(
      request('PUT', {
        payHidden: true,
        hourlyRate: 35,
        positions: [{ positionId: 'p1', hourlyRate: 33 }],
      }),
      params,
    )
    expect(res.status).toBe(200)
    const data = (prisma.staff.update.mock.calls[0][0] as { data: Record<string, unknown> }).data
    expect(data.payHidden).toBe(true)
    expect(data.hourlyRate).toBe(35)
    expect(data.positions).toEqual({
      deleteMany: {},
      create: [{ positionId: 'p1', hourlyRate: 33 }],
    })
  })
})

describe('staff contact details (#665)', () => {
  const contactTarget = {
    ...TARGET,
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

  it('GET returns contact fields and flags for a permitted viewer', async () => {
    prisma.staff.findFirst.mockResolvedValue({
      ...contactTarget,
      sections: [],
      sectionWorkReviews: [],
      positions: [],
      staffVenues: [],
      accessRoles: [],
      workerProfileAssignments: [],
      pin: null,
    })
    const res = await GET(new NextRequest('http://localhost/api/admin/staff/s1'), params)
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body).toMatchObject({
      phone: '021 555 0100',
      contactEmail: 'staff@example.com',
      address: '12 TEST ST',
      emergencyContactName: 'SAM PLACEHOLDER',
      emergencyContactPhone: '021 555 0101',
      emergencyContactRelationship: 'PARTNER',
      canViewContacts: true,
      canEditContacts: true,
    })
  })

  it('GET reports view-only contacts (no edit key) and strips fields without contacts', async () => {
    prisma.staff.findFirst.mockResolvedValue({
      ...contactTarget,
      sections: [],
      sectionWorkReviews: [],
      positions: [],
      staffVenues: [],
      accessRoles: [],
      workerProfileAssignments: [],
      pin: null,
    })
    vi.mocked(staffHasPermission).mockImplementation(
      async (_staffId, _venueId, key) =>
        key === 'team.staff.view' || key === 'team.staff.contacts',
    )
    const viewOnly = await GET(new NextRequest('http://localhost/api/admin/staff/s1'), params)
    const viewBody = await viewOnly.json()
    expect(viewBody).toMatchObject({
      phone: '021 555 0100',
      canViewContacts: true,
      canEditContacts: false,
    })

    vi.mocked(staffHasPermission).mockImplementation(
      async (_staffId, _venueId, key) => key === 'team.staff.view' || key === 'team.staff.edit',
    )
    const denied = await GET(new NextRequest('http://localhost/api/admin/staff/s1'), params)
    const deniedBody = await denied.json()
    expect(denied.status).toBe(200)
    expect(deniedBody).toMatchObject({ canViewContacts: false, canEditContacts: false })
    for (const key of CONTACT_KEYS) expect(deniedBody).not.toHaveProperty(key)
  })

  it('PUT requires team.staff.contacts to write contact fields', async () => {
    vi.mocked(staffHasPermission).mockImplementation(
      async (_staffId, _venueId, key) => key === 'team.staff.edit',
    )
    const res = await PUT(request('PUT', { phone: '021 555 0100' }), params)
    expect(res.status).toBe(403)
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('PUT writes validated fields, clears with "", leaves omitted fields untouched and keeps email separate', async () => {
    const res = await PUT(
      request('PUT', {
        phone: ' 021 555 0100 ',
        contactEmail: ' Staff@Example.com ',
        address: ' 12 Test St ',
        emergencyContactName: ' Sam Placeholder ',
        emergencyContactPhone: ' 021 555 0101 ',
        emergencyContactRelationship: ' Partner ',
      }),
      params,
    )
    expect(res.status).toBe(200)
    const data = (prisma.staff.update.mock.calls[0][0] as { data: Record<string, unknown> }).data
    expect(data).toMatchObject({
      phone: '021 555 0100',
      contactEmail: 'staff@example.com',
      address: '12 Test St',
      emergencyContactName: 'Sam Placeholder',
      emergencyContactPhone: '021 555 0101',
      emergencyContactRelationship: 'Partner',
    })
    // The unique login email is never touched by contactEmail.
    expect(data).not.toHaveProperty('email')

    prisma.staff.update.mockClear()
    await PUT(request('PUT', { firstName: 'JANE' }), params)
    const untouched = (prisma.staff.update.mock.calls[0][0] as { data: Record<string, unknown> }).data
    for (const key of CONTACT_KEYS) expect(untouched).not.toHaveProperty(key)

    prisma.staff.update.mockClear()
    await PUT(request('PUT', { phone: '', contactEmail: '', address: '' }), params)
    const cleared = (prisma.staff.update.mock.calls[0][0] as { data: Record<string, unknown> }).data
    expect(cleared).toMatchObject({ phone: null, contactEmail: null, address: null })
  })

  it('PUT 422s invalid contact fields without writing', async () => {
    const badPhone = await PUT(request('PUT', { phone: 'call me' }), params)
    expect(badPhone.status).toBe(422)
    expect((await badPhone.json()).error).toBe('PHONE NUMBER IS INVALID')
    expect(prisma.staff.update).not.toHaveBeenCalled()

    const badEmail = await PUT(request('PUT', { contactEmail: 'nope' }), params)
    expect(badEmail.status).toBe(422)
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('PUT strips contact fields from the response without team.staff.contacts', async () => {
    vi.mocked(staffHasPermission).mockImplementation(
      async (_staffId, _venueId, key) => key === 'team.staff.edit',
    )
    prisma.staff.update.mockResolvedValue({
      id: 's1',
      phone: '021 555 0100',
      contactEmail: 'staff@example.com',
      staffVenues: [],
      accessRoles: [],
      workerProfileAssignments: [],
    })
    const res = await PUT(request('PUT', { firstName: 'JANE' }), params)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).not.toHaveProperty('phone')
    expect(body).not.toHaveProperty('contactEmail')
  })
})

describe('PUT /api/admin/staff/[id] access assignments (#631)', () => {
  it('writes per-venue access-role and worker-profile assignments', async () => {
    getServerSession.mockResolvedValue(admin())
    prisma.accessRole.findMany.mockResolvedValue([{ id: 'r1', venueId: 'v1' }])
    prisma.workerProfile.findMany.mockResolvedValue([{ id: 'wp1', venueId: 'v1' }])
    prisma.staff.findFirst.mockResolvedValue({
      ...TARGET,
      email: 'holder@example.com',
      password: 'hashed-password',
    })
    const res = await PUT(
      request('PUT', {
        accessRoleByVenue: [{ venueId: 'v1', roleId: 'r1' }],
        workerProfileByVenue: [{ venueId: 'v1', profileId: 'wp1' }],
      }),
      params,
    )
    expect(res.status).toBe(200)
    expect(tx.staffAccessRole.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { staffId_venueId: { staffId: 's1', venueId: 'v1' } },
        create: expect.objectContaining({ roleId: 'r1' }),
      }),
    )
    expect(tx.staffWorkerProfile.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { staffId_venueId: { staffId: 's1', venueId: 'v1' } },
        create: expect.objectContaining({ profileId: 'wp1' }),
      }),
    )
  })

  it('rejects an access-role assignment for a venue the staff member does not belong to', async () => {
    getServerSession.mockResolvedValue(admin())
    const res = await PUT(
      request('PUT', { accessRoleByVenue: [{ venueId: 'v2', roleId: 'r1' }] }),
      params,
    )
    expect(res.status).toBe(422)
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('requires team.staff.access for access changes and derives credential requirements from final state', async () => {
    const res = await PUT(
      request('PUT', { accessRoleByVenue: [{ venueId: 'v1', roleId: 'r1' }] }),
      params,
    )
    expect(res.status).toBe(403)
    expect(prisma.staff.update).not.toHaveBeenCalled()

    getServerSession.mockResolvedValue(admin())
    prisma.workerProfile.findMany.mockResolvedValue([{ id: 'wp1', venueId: 'v1' }])
    prisma.accessRole.findMany.mockResolvedValue([{ id: 'r1', venueId: 'v1' }])
    const noPin = await PUT(
      request('PUT', { workerProfileByVenue: [{ venueId: 'v1', profileId: 'wp1' }] }),
      params,
    )
    expect(noPin.status).toBe(400)
    expect(prisma.staff.update).not.toHaveBeenCalled()

    const noEmail = await PUT(
      request('PUT', {
        accessRoleByVenue: [{ venueId: 'v1', roleId: 'r1' }],
        workerProfileByVenue: [{ venueId: 'v1', profileId: 'wp1' }],
      }),
      params,
    )
    expect(noEmail.status).toBe(400)
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('clears an assignment by soft-deleting the row', async () => {
    getServerSession.mockResolvedValue(admin())
    prisma.staff.findFirst.mockResolvedValue({
      ...TARGET,
      email: 'holder@example.com',
      password: 'hashed-password',
      accessRoles: [liveRoleAssignment()],
    })
    const res = await PUT(
      request('PUT', {
        accessRoleByVenue: [{ venueId: 'v1', roleId: null }],
        workerProfileByVenue: [{ venueId: 'v1', profileId: null }],
      }),
      params,
    )
    expect(res.status).toBe(200)
    expect(tx.staffAccessRole.updateMany).toHaveBeenCalledWith({
      where: { staffId: 's1', venueId: 'v1', deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    })
    expect(tx.staffWorkerProfile.updateMany).toHaveBeenCalledWith({
      where: { staffId: 's1', venueId: 'v1', deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    })
  })
})
