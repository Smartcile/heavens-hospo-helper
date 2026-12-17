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
    staff: { delete: vi.fn() },
    staffPurgeEvent: { create: vi.fn() },
  }
  return {
    tx,
    prisma: {
      staff: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
      staffVenue: { deleteMany: vi.fn(), createMany: vi.fn() },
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
vi.mock('@/lib/permissions', () => ({ guardAccess }))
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

function request(method: string, body?: unknown): NextRequest {
  return new NextRequest('http://localhost/api/admin/staff/s1', {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

const params = { params: { id: 's1' } }

const TARGET = { id: 's1', role: 'STAFF', email: null, venueId: 'v1' }

function manager(availableVenueIds = ['v1']) {
  return { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds } }
}

function admin(availableVenueIds = ['v1', 'v2']) {
  return { user: { id: 'a1', name: 'ADMIN', email: 'admin@example.com', role: 'ADMIN', venueId: 'v1', availableVenueIds } }
}

beforeEach(() => {
  vi.clearAllMocks()
  guardAccess.mockResolvedValue(null)
  getServerSession.mockResolvedValue(manager())
  prisma.staff.findFirst.mockResolvedValue(TARGET)
  prisma.staff.update.mockResolvedValue({ id: 's1' })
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

  it('refuses a manager changing an admin/manager PIN', async () => {
    prisma.staff.findFirst.mockResolvedValue({ ...TARGET, role: 'MANAGER', isActive: true })
    const res = await PUT(request('PUT', { pin: '1234' }), params)
    expect(res.status).toBe(403)
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('refuses a manager deactivating an admin/manager', async () => {
    prisma.staff.findFirst.mockResolvedValue({ ...TARGET, role: 'ADMIN', isActive: true })
    const res = await PUT(request('PUT', { isActive: false }), params)
    expect(res.status).toBe(403)
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('lets an admin change a manager PIN and status', async () => {
    getServerSession.mockResolvedValue(admin())
    prisma.staff.findFirst.mockResolvedValue({ ...TARGET, role: 'MANAGER', isActive: true })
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

  it('ignores venueIds from a manager (no venue grants)', async () => {
    const res = await PUT(request('PUT', { venueIds: ['v2'] }), params)
    expect(res.status).toBe(200)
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

  it('422s ADMIN_ONLY + STAFF and a role change to STAFF while ADMIN_ONLY (#421)', async () => {
    getServerSession.mockResolvedValue(admin())
    prisma.staff.findFirst.mockResolvedValue({ ...TARGET, role: 'MANAGER', workProfile: 'OPERATIONAL' })
    const badProfile = await PUT(request('PUT', { workProfile: 'ADMIN_ONLY', role: 'STAFF' }), params)
    expect(badProfile.status).toBe(422)
    expect(prisma.staff.update).not.toHaveBeenCalled()

    prisma.staff.findFirst.mockResolvedValue({ ...TARGET, role: 'MANAGER', workProfile: 'ADMIN_ONLY' })
    const badRole = await PUT(request('PUT', { role: 'STAFF' }), params)
    expect(badRole.status).toBe(422)
    expect(prisma.staff.update).not.toHaveBeenCalled()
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

  it('clears positions and sections when promoting staff to ADMIN, ignoring incoming relations (#449)', async () => {
    getServerSession.mockResolvedValue(admin())
    prisma.staff.findFirst.mockResolvedValue({ ...TARGET, role: 'STAFF' })
    const res = await PUT(
      request('PUT', {
        role: 'ADMIN',
        sectionIds: ['sec1', 'sec2'],
        positions: [{ positionId: 'p1', hourlyRate: 30 }],
      }),
      params,
    )
    expect(res.status).toBe(200)
    expect(prisma.staff.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          role: 'ADMIN',
          sections: { deleteMany: {}, create: [] },
          positions: { deleteMany: {}, create: [] },
        }),
      }),
    )
    expect(dismissPendingSectionWorkForGrant).not.toHaveBeenCalled()
  })

  it('clears legacy positions and sections when saving an existing ADMIN without relation fields (#449)', async () => {
    prisma.staff.findFirst.mockResolvedValue({ ...TARGET, role: 'ADMIN' })
    const res = await PUT(request('PUT', { firstName: 'JANE' }), params)
    expect(res.status).toBe(200)
    expect(prisma.staff.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          sections: { deleteMany: {}, create: [] },
          positions: { deleteMany: {}, create: [] },
        }),
      }),
    )
    expect(dismissPendingSectionWorkForGrant).not.toHaveBeenCalled()
  })

  it('starts an ADMIN moved back to STAFF with no relation changes when none are sent (#449)', async () => {
    getServerSession.mockResolvedValue(admin())
    prisma.staff.findFirst.mockResolvedValue({ ...TARGET, role: 'ADMIN' })
    const res = await PUT(request('PUT', { role: 'STAFF' }), params)
    expect(res.status).toBe(200)
    const data = (prisma.staff.update.mock.calls[0][0] as { data: Record<string, unknown> }).data
    expect(data.role).toBe('STAFF')
    expect(data.sections).toBeUndefined()
    expect(data.positions).toBeUndefined()
  })

  it('applies explicitly sent positions and sections when an ADMIN becomes a MANAGER (#449)', async () => {
    getServerSession.mockResolvedValue(admin())
    prisma.staff.findFirst.mockResolvedValue({ ...TARGET, role: 'ADMIN' })
    const res = await PUT(
      request('PUT', {
        role: 'MANAGER',
        sectionIds: ['sec1'],
        positions: [{ positionId: 'p1', hourlyRate: 20 }],
      }),
      params,
    )
    expect(res.status).toBe(200)
    expect(prisma.staff.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          role: 'MANAGER',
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
  it('blocks a receiving-venue manager editing shared staff, allows the home venue and ADMIN', async () => {
    getServerSession.mockResolvedValue(manager(['v1', 'v2']))
    prisma.staff.findFirst.mockResolvedValue({ ...TARGET, venueId: 'v2' })

    const blocked = await PUT(request('PUT', { firstName: 'JANE' }), params)
    expect(blocked.status).toBe(403)
    expect((await blocked.json()).error).toContain('HOME VENUE')
    expect(prisma.staff.update).not.toHaveBeenCalled()

    getServerSession.mockResolvedValue(admin(['v1', 'v2']))
    const allowed = await PUT(request('PUT', { firstName: 'JANE' }), params)
    expect(allowed.status).toBe(200)
    expect(prisma.staff.update).toHaveBeenCalled()
  })

  it('blocks a receiving-venue manager deleting shared staff, allows ADMIN', async () => {
    getServerSession.mockResolvedValue(manager(['v1', 'v2']))
    prisma.staff.findFirst.mockResolvedValue({ ...TARGET, venueId: 'v2' })

    const blocked = await DELETE(request('DELETE'), params)
    expect(blocked.status).toBe(403)
    expect(prisma.staff.update).not.toHaveBeenCalled()

    getServerSession.mockResolvedValue(admin(['v1', 'v2']))
    const allowed = await DELETE(request('DELETE'), params)
    expect(allowed.status).toBe(200)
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

  it('refuses to delete an admin from a manager session', async () => {
    prisma.staff.findFirst.mockResolvedValue({ id: 's1', role: 'ADMIN', venueId: 'v1' })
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
