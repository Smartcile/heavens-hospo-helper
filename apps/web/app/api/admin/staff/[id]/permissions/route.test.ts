import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => {
  const prisma = {
    staff: { findUnique: vi.fn(), update: vi.fn() },
    staffPermission: { deleteMany: vi.fn(), createMany: vi.fn() },
    staffAccessRole: { upsert: vi.fn(), updateMany: vi.fn() },
    staffWorkerProfile: { upsert: vi.fn(), updateMany: vi.fn() },
    accessRole: { findMany: vi.fn() },
    workerProfile: { findMany: vi.fn() },
    $transaction: vi.fn(),
  }
  return { prisma, getServerSession: vi.fn() }
})

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))

import { GET, PUT } from './route'

const ADMIN = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] } }
const MANAGER = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } }

const TARGET_MANAGER = {
  id: 's1',
  role: 'MANAGER',
  restricted: false,
  venueId: 'v1',
  staffVenues: [],
}

function getRequest(): NextRequest {
  return new NextRequest('http://localhost/api/admin/staff/s1/permissions')
}

function putRequest(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/admin/staff/s1/permissions', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(ADMIN)
  mocks.prisma.staff.findUnique.mockResolvedValue(TARGET_MANAGER)
  mocks.prisma.staff.update.mockResolvedValue({})
  mocks.prisma.staffPermission.deleteMany.mockResolvedValue({ count: 0 })
  mocks.prisma.staffPermission.createMany.mockResolvedValue({ count: 1 })
  mocks.prisma.staffAccessRole.upsert.mockResolvedValue({})
  mocks.prisma.staffAccessRole.updateMany.mockResolvedValue({ count: 1 })
  mocks.prisma.staffWorkerProfile.upsert.mockResolvedValue({})
  mocks.prisma.staffWorkerProfile.updateMany.mockResolvedValue({ count: 1 })
  mocks.prisma.accessRole.findMany.mockResolvedValue([])
  mocks.prisma.workerProfile.findMany.mockResolvedValue([])
  mocks.prisma.$transaction.mockImplementation(async (fn: (tx: typeof mocks.prisma) => unknown) =>
    fn(mocks.prisma),
  )
})

describe('GET /api/admin/staff/[id]/permissions', () => {
  it('is ADMIN-only', async () => {
    mocks.getServerSession.mockResolvedValueOnce(MANAGER)
    expect((await GET(getRequest(), { params: { id: 's1' } })).status).toBe(403)
  })

  it('returns the live role assignment and the venue roles list', async () => {
    mocks.prisma.staff.findUnique.mockResolvedValue({
      restricted: false,
      workProfile: 'OPERATIONAL',
      venueId: 'v1',
      staffVenues: [],
      permissions: [{ venueId: 'v1', permissionKey: 'team.staff.view' }],
      accessRoles: [
        { venueId: 'v1', roleId: 'r1', role: { deletedAt: null, isActive: true } },
        { venueId: 'v1', roleId: 'r2', role: { deletedAt: new Date(), isActive: true } },
      ],
      positions: [],
    })
    mocks.prisma.accessRole.findMany.mockResolvedValue([
      {
        id: 'r1',
        venueId: 'v1',
        name: 'CALENDAR + PARKING',
        description: null,
        permissions: [
          { permissionKey: 'calendar.calendar.view' },
          { permissionKey: 'performance.parking.view' },
        ],
      },
    ])
    const res = await GET(getRequest(), { params: { id: 's1' } })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.roleByVenue).toEqual([{ venueId: 'v1', roleId: 'r1' }])
    expect(body.roles).toEqual([
      {
        id: 'r1',
        venueId: 'v1',
        name: 'CALENDAR + PARKING',
        description: null,
        permissionKeys: ['calendar.calendar.view', 'performance.parking.view'],
      },
    ])
    expect(body.permissions).toEqual([{ venueId: 'v1', permissionKey: 'team.staff.view' }])
  })

  it('returns worker profiles, the per-venue assignment and the baseline keys (#450)', async () => {
    mocks.prisma.staff.findUnique.mockResolvedValue({
      role: 'STAFF',
      restricted: false,
      workProfile: 'OPERATIONAL',
      venueId: 'v1',
      staffVenues: [],
      permissions: [],
      accessRoles: [],
      workerProfileAssignments: [
        { venueId: 'v1', profileId: 'p1', profile: { deletedAt: null, isActive: true } },
      ],
      positions: [],
    })
    mocks.prisma.workerProfile.findMany.mockResolvedValue([
      {
        id: 'p1',
        venueId: 'v1',
        name: 'TASKS ONLY',
        description: null,
        permissions: [{ permissionKey: 'worker.tasks.view' }],
      },
    ])
    const res = await GET(getRequest(), { params: { id: 's1' } })
    const body = await res.json()
    expect(body.workerProfileByVenue).toEqual([{ venueId: 'v1', profileId: 'p1' }])
    expect(body.workerProfiles).toEqual([
      {
        id: 'p1',
        venueId: 'v1',
        name: 'TASKS ONLY',
        description: null,
        permissionKeys: ['worker.tasks.view'],
      },
    ])
    expect(body.workerBaselineKeysByVenue[0].venueId).toBe('v1')
    expect(body.workerBaselineKeysByVenue[0].keys).toContain('worker.tasks.view')
    expect(body.workerBaselineKeysByVenue[0].keys).not.toContain('worker.tips.view')
  })
})

describe('PUT /api/admin/staff/[id]/permissions', () => {
  it('is ADMIN-only', async () => {
    mocks.getServerSession.mockResolvedValueOnce(MANAGER)
    expect((await PUT(putRequest({ restricted: true }), { params: { id: 's1' } })).status).toBe(403)
  })

  it('keeps the existing restricted/grants payload working', async () => {
    const res = await PUT(
      putRequest({
        restricted: true,
        grants: [{ venueId: 'v1', keys: ['calendar.calendar.edit'] }],
      }),
      { params: { id: 's1' } },
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.staff.update).toHaveBeenCalledWith({
      where: { id: 's1' },
      data: { restricted: true },
    })
    expect(mocks.prisma.staffPermission.deleteMany).toHaveBeenCalledWith({ where: { staffId: 's1' } })
    expect(mocks.prisma.staffPermission.createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        { staffId: 's1', venueId: 'v1', permissionKey: 'calendar.calendar.edit' },
        { staffId: 's1', venueId: 'v1', permissionKey: 'calendar.calendar.view' },
      ]),
    })
    expect(mocks.prisma.accessRole.findMany).not.toHaveBeenCalled()
    expect(mocks.prisma.staffAccessRole.upsert).not.toHaveBeenCalled()
  })

  it('assigns a custom role per venue and revives a previously deleted assignment', async () => {
    mocks.prisma.accessRole.findMany.mockResolvedValue([{ id: 'r1', venueId: 'v1' }])
    const res = await PUT(
      putRequest({
        restricted: false,
        grants: [],
        roleByVenue: [{ venueId: 'v1', roleId: 'r1' }],
      }),
      { params: { id: 's1' } },
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.accessRole.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ['r1'] }, deletedAt: null, isActive: true },
      }),
    )
    expect(mocks.prisma.staffAccessRole.upsert).toHaveBeenCalledWith({
      where: { staffId_venueId: { staffId: 's1', venueId: 'v1' } },
      create: { staffId: 's1', venueId: 'v1', roleId: 'r1' },
      update: { roleId: 'r1', deletedAt: null },
    })
  })

  it('clears an assigned role by soft-deleting the assignment', async () => {
    const res = await PUT(
      putRequest({ restricted: false, grants: [], roleByVenue: [{ venueId: 'v1', roleId: null }] }),
      { params: { id: 's1' } },
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.staffAccessRole.updateMany).toHaveBeenCalledWith({
      where: { staffId: 's1', venueId: 'v1', deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    })
    expect(mocks.prisma.staffAccessRole.upsert).not.toHaveBeenCalled()
  })

  it('rejects a role that belongs to another venue', async () => {
    mocks.prisma.accessRole.findMany.mockResolvedValue([{ id: 'r1', venueId: 'v2' }])
    const res = await PUT(
      putRequest({ roleByVenue: [{ venueId: 'v1', roleId: 'r1' }] }),
      { params: { id: 's1' } },
    )
    expect(res.status).toBe(422)
    expect((await res.json()).error).toBe('ROLE DOES NOT BELONG TO THIS VENUE')
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('rejects a role at a venue outside the staff member\'s venue scope', async () => {
    const res = await PUT(
      putRequest({ roleByVenue: [{ venueId: 'v9', roleId: 'r1' }] }),
      { params: { id: 's1' } },
    )
    expect(res.status).toBe(422)
    expect((await res.json()).error).toBe("ROLE VENUE IS NOT THIS STAFF MEMBER'S VENUE")
    expect(mocks.prisma.accessRole.findMany).not.toHaveBeenCalled()
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('rejects an unknown or deleted role', async () => {
    mocks.prisma.accessRole.findMany.mockResolvedValue([])
    const res = await PUT(
      putRequest({ roleByVenue: [{ venueId: 'v1', roleId: 'missing' }] }),
      { params: { id: 's1' } },
    )
    expect(res.status).toBe(422)
    expect((await res.json()).error).toBe('UNKNOWN ROLE')
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('rejects assigning a custom role to a floor STAFF account', async () => {
    mocks.prisma.staff.findUnique.mockResolvedValue({ ...TARGET_MANAGER, role: 'STAFF' })
    const res = await PUT(
      putRequest({ roleByVenue: [{ venueId: 'v1', roleId: 'r1' }] }),
      { params: { id: 's1' } },
    )
    expect(res.status).toBe(422)
    expect((await res.json()).error).toBe('CUSTOM ROLES ARE FOR ADMIN / MANAGER ACCOUNTS ONLY')
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('rejects malformed or duplicate role assignment lists', async () => {
    expect(
      (
        await PUT(putRequest({ roleByVenue: 'nope' }), { params: { id: 's1' } })
      ).status,
    ).toBe(422)
    expect(
      (
        await PUT(
          putRequest({
            roleByVenue: [
              { venueId: 'v1', roleId: null },
              { venueId: 'v1', roleId: null },
            ],
          }),
          { params: { id: 's1' } },
        )
      ).status,
    ).toBe(422)
  })

  it('assigns a worker profile per venue and revives a soft-deleted row (#450)', async () => {
    mocks.prisma.workerProfile.findMany.mockResolvedValue([{ id: 'p1', venueId: 'v1' }])
    const res = await PUT(
      putRequest({
        restricted: false,
        grants: [],
        workerProfileByVenue: [{ venueId: 'v1', profileId: 'p1' }],
      }),
      { params: { id: 's1' } },
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.workerProfile.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ['p1'] }, deletedAt: null, isActive: true },
      }),
    )
    expect(mocks.prisma.staffWorkerProfile.upsert).toHaveBeenCalledWith({
      where: { staffId_venueId: { staffId: 's1', venueId: 'v1' } },
      create: { staffId: 's1', venueId: 'v1', profileId: 'p1' },
      update: { profileId: 'p1', deletedAt: null },
    })
  })

  it('clears a worker profile assignment by soft-deleting it (#450)', async () => {
    const res = await PUT(
      putRequest({
        restricted: false,
        grants: [],
        workerProfileByVenue: [{ venueId: 'v1', profileId: null }],
      }),
      { params: { id: 's1' } },
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.staffWorkerProfile.updateMany).toHaveBeenCalledWith({
      where: { staffId: 's1', venueId: 'v1', deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    })
    expect(mocks.prisma.staffWorkerProfile.upsert).not.toHaveBeenCalled()
  })

  it('rejects an unknown worker profile, a foreign venue and malformed lists (#450)', async () => {
    mocks.prisma.workerProfile.findMany.mockResolvedValue([])
    const unknown = await PUT(
      putRequest({ workerProfileByVenue: [{ venueId: 'v1', profileId: 'missing' }] }),
      { params: { id: 's1' } },
    )
    expect(unknown.status).toBe(422)
    expect((await unknown.json()).error).toBe('UNKNOWN PROFILE')
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()

    const outside = await PUT(
      putRequest({ workerProfileByVenue: [{ venueId: 'v9', profileId: 'p1' }] }),
      { params: { id: 's1' } },
    )
    expect(outside.status).toBe(422)
    expect((await outside.json()).error).toBe("PROFILE VENUE IS NOT THIS STAFF MEMBER'S VENUE")

    const malformed = await PUT(putRequest({ workerProfileByVenue: 'nope' }), {
      params: { id: 's1' },
    })
    expect(malformed.status).toBe(422)
  })

  it('rejects a worker profile that belongs to another venue (#450)', async () => {
    mocks.prisma.workerProfile.findMany.mockResolvedValue([{ id: 'p1', venueId: 'v2' }])
    const res = await PUT(
      putRequest({ workerProfileByVenue: [{ venueId: 'v1', profileId: 'p1' }] }),
      { params: { id: 's1' } },
    )
    expect(res.status).toBe(422)
    expect((await res.json()).error).toBe('PROFILE DOES NOT BELONG TO THIS VENUE')
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })
})
