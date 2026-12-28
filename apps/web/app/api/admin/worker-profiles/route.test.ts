import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => {
  const prisma = {
    workerProfile: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
    },
    workerProfilePermission: {
      upsert: vi.fn(),
      updateMany: vi.fn(),
    },
    venue: { findUnique: vi.fn() },
    $transaction: vi.fn(),
  }
  return {
    prisma,
    getServerSession: vi.fn(),
    guardAccess: vi.fn(),
    getAccessibleVenueIds: vi.fn(),
    getManagerVenueId: vi.fn(),
    requireScopedVenueId: vi.fn(),
  }
})

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess: mocks.guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; },
  getAccessibleVenueIds: mocks.getAccessibleVenueIds,
  getManagerVenueId: mocks.getManagerVenueId,
  requireScopedVenueId: mocks.requireScopedVenueId,
}))

import { GET, POST } from './route'
import { staffHasPermission } from '@/lib/permissions'

const ADMIN = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }
const MANAGER = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } }

const PROFILE_ROW = {
  id: 'p1',
  venueId: 'v1',
  name: 'TASKS ONLY',
  description: 'FLOOR BASICS',
  isActive: true,
  sortOrder: 0,
  venue: { id: 'v1', name: 'THE TESTURANT' },
  permissions: [{ permissionKey: 'worker.tasks.view' }],
  _count: { assignments: 2 },
}

function getReq(path = '/api/admin/worker-profiles') {
  return new NextRequest(`http://localhost${path}`)
}
function postReq(body: unknown) {
  return new NextRequest('http://localhost/api/admin/worker-profiles', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(staffHasPermission).mockResolvedValue(true)
  mocks.getServerSession.mockResolvedValue(ADMIN)
  mocks.guardAccess.mockResolvedValue(null)
  mocks.getAccessibleVenueIds.mockReturnValue(['v1', 'v2'])
  mocks.getManagerVenueId.mockReturnValue('v1')
  mocks.requireScopedVenueId.mockReturnValue({ venueId: 'v1' })
  mocks.prisma.workerProfile.findMany.mockResolvedValue([PROFILE_ROW])
  mocks.prisma.workerProfile.findUnique.mockResolvedValue(null)
  mocks.prisma.workerProfile.create.mockResolvedValue({ id: 'p9' })
  mocks.prisma.workerProfile.update.mockResolvedValue({})
  mocks.prisma.workerProfilePermission.upsert.mockResolvedValue({})
  mocks.prisma.workerProfilePermission.updateMany.mockResolvedValue({ count: 0 })
  mocks.prisma.venue.findUnique.mockResolvedValue({ id: 'v1', deletedAt: null })
  mocks.prisma.$transaction.mockImplementation(async (fn: (tx: typeof mocks.prisma) => unknown) =>
    fn(mocks.prisma),
  )
})

describe('GET /api/admin/worker-profiles', () => {
  it('requires a session and the team.staff.access grant', async () => {
    mocks.getServerSession.mockResolvedValueOnce(null)
    expect((await GET(getReq())).status).toBe(401)

    mocks.getServerSession.mockResolvedValueOnce(MANAGER)
    mocks.guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(getReq())).status).toBe(403)
    expect(mocks.guardAccess).toHaveBeenCalledWith(MANAGER, expect.anything(), 'team.staff.access')
    expect(mocks.prisma.workerProfile.findMany).not.toHaveBeenCalled()
  })

  it('lists profiles with venue name, keys and holder counts', async () => {
    const res = await GET(getReq('/api/admin/worker-profiles?venueId=v1'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual([
      {
        id: 'p1',
        venueId: 'v1',
        venueName: 'THE TESTURANT',
        name: 'TASKS ONLY',
        description: 'FLOOR BASICS',
        isActive: true,
        sortOrder: 0,
        permissionKeys: ['worker.tasks.view'],
        holderCount: 2,
      },
    ])
    expect(mocks.prisma.workerProfile.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: { in: ['v1'] }, deletedAt: null } }),
    )
  })

  it('locks managers to their effective venue and rejects a foreign venue query', async () => {
    mocks.getServerSession.mockResolvedValue(MANAGER)
    expect((await GET(getReq('/api/admin/worker-profiles?venueId=v2'))).status).toBe(403)
    const res = await GET(getReq('/api/admin/worker-profiles?venueId=v1'))
    expect(res.status).toBe(200)
    expect(mocks.prisma.workerProfile.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: { in: ['v1'] }, deletedAt: null } }),
    )
  })

  it('lists all accessible venues for an admin with no venue filter', async () => {
    await GET(getReq())
    expect(mocks.prisma.workerProfile.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: { in: ['v1', 'v2'] }, deletedAt: null } }),
    )
  })

  it('rejects an inaccessible admin venue', async () => {
    expect((await GET(getReq('/api/admin/worker-profiles?venueId=v9'))).status).toBe(403)
  })

  it('filters accessible venues by team.staff.access at each venue', async () => {
    vi.mocked(staffHasPermission).mockImplementation(async (_staffId, venueId) => venueId === 'v1')
    const res = await GET(getReq())
    expect(res.status).toBe(200)
    expect(mocks.prisma.workerProfile.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: { in: ['v1'] }, deletedAt: null } }),
    )
  })

  it('rejects a requested venue where the caller lacks team.staff.access', async () => {
    vi.mocked(staffHasPermission).mockImplementation(async (_staffId, venueId) => venueId === 'v1')
    expect((await GET(getReq('/api/admin/worker-profiles?venueId=v2'))).status).toBe(403)
    expect(mocks.prisma.workerProfile.findMany).not.toHaveBeenCalled()
  })

  it('returns 403 when no accessible venue grants team.staff.access', async () => {
    vi.mocked(staffHasPermission).mockResolvedValue(false)
    expect((await GET(getReq())).status).toBe(403)
    expect(mocks.prisma.workerProfile.findMany).not.toHaveBeenCalled()
  })
})

describe('POST /api/admin/worker-profiles', () => {
  it('refuses a target venue where the caller lacks team.staff.access', async () => {
    mocks.requireScopedVenueId.mockReturnValue({ venueId: 'v2' })
    vi.mocked(staffHasPermission).mockImplementation(async (_staffId, venueId) => venueId === 'v1')
    const res = await POST(postReq({ venueId: 'v2', name: 'NEW PROFILE' }))
    expect(res.status).toBe(403)
    expect(mocks.prisma.workerProfile.create).not.toHaveBeenCalled()
  })

  it('checks the session and guard', async () => {
    mocks.getServerSession.mockResolvedValueOnce(null)
    expect((await POST(postReq({}))).status).toBe(401)
    mocks.getServerSession.mockResolvedValueOnce(ADMIN)
    mocks.guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await POST(postReq({ venueId: 'v1', name: 'X' }))).status).toBe(403)
  })

  it('requires a venue and a name', async () => {
    expect((await POST(postReq({ name: 'X' }))).status).toBe(400)
    const missingName = await POST(postReq({ venueId: 'v1' }))
    expect(missingName.status).toBe(422)
    expect((await missingName.json()).error).toBe('PROFILE NAME IS REQUIRED')
  })

  it('rejects an unknown venue and a duplicate live name', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValueOnce(null)
    expect((await POST(postReq({ venueId: 'v1', name: 'X' }))).status).toBe(400)

    mocks.prisma.workerProfile.findUnique.mockResolvedValue({ id: 'p0', deletedAt: null })
    expect((await POST(postReq({ venueId: 'v1', name: 'TASKS ONLY' }))).status).toBe(409)
  })

  it('normalises the name, drops unknown keys and brings implied views along', async () => {
    mocks.prisma.workerProfile.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(PROFILE_ROW)
    const res = await POST(
      postReq({
        venueId: 'v1',
        name: ' tasks only ',
        description: ' floor basics ',
        permissionKeys: ['worker.tasks.author', 'bogus.key'],
      }),
    )
    expect(res.status).toBe(201)
    expect(mocks.prisma.workerProfile.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          venueId: 'v1',
          name: 'TASKS ONLY',
          description: 'floor basics',
        }),
      }),
    )
    const profileId = mocks.prisma.workerProfile.create.mock.calls[0][0].data
    expect(profileId.name).toBe('TASKS ONLY')
    expect(mocks.prisma.workerProfilePermission.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { profileId_permissionKey: { profileId: 'p9', permissionKey: 'worker.tasks.view' } },
      }),
    )
    expect(mocks.prisma.workerProfilePermission.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { profileId_permissionKey: { profileId: 'p9', permissionKey: 'worker.tasks.author' } },
      }),
    )
    expect(mocks.prisma.workerProfilePermission.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ profileId: 'p9' }),
      }),
    )
  })

  it('revives a soft-deleted profile with the same name instead of failing', async () => {
    mocks.prisma.workerProfile.findUnique
      .mockResolvedValueOnce({ id: 'p0', deletedAt: new Date() })
      .mockResolvedValueOnce(PROFILE_ROW)
    const res = await POST(
      postReq({
        venueId: 'v1',
        name: 'TASKS ONLY',
        permissionKeys: ['worker.tasks.view'],
      }),
    )
    expect(res.status).toBe(201)
    expect(mocks.prisma.workerProfile.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'p0' },
        data: expect.objectContaining({ name: 'TASKS ONLY', deletedAt: null, isActive: true }),
      }),
    )
    expect(mocks.prisma.workerProfile.create).not.toHaveBeenCalled()
  })
})
