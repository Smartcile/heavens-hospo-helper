import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, staffShareSourceVenueIds, staffVenueAccessWhere } = vi.hoisted(() => ({
  prisma: {
    staff: { findFirst: vi.fn(), update: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  staffShareSourceVenueIds: vi.fn(),
  staffVenueAccessWhere: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess }))
vi.mock('@/lib/staff-venues.server', () => ({ staffShareSourceVenueIds, staffVenueAccessWhere }))

import { POST } from './route'

const params = { params: { id: 's1' } }

const ADMIN = {
  user: { id: 'a1', name: 'ADMIN', email: 'admin@example.com', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}
const MANAGER = {
  user: { id: 'm1', name: 'MANAGER', email: 'm@example.com', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}
const DELETED_TARGET = {
  id: 's1',
  role: 'STAFF',
  venueId: 'v1',
  deletedAt: new Date('2026-12-01T00:00:00Z'),
}

function restoreReq(cookie?: string) {
  const headers: Record<string, string> = {}
  if (cookie) headers.cookie = cookie
  return new NextRequest('http://localhost/api/admin/staff/s1/restore', {
    method: 'POST',
    headers,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  staffShareSourceVenueIds.mockResolvedValue(['v1'])
  staffVenueAccessWhere.mockReturnValue({ OR: [{ venueId: { in: ['v1', 'v2'] } }] })
  prisma.staff.findFirst.mockResolvedValue(DELETED_TARGET)
  prisma.staff.update.mockResolvedValue({ id: 's1' })
})

describe('POST /api/admin/staff/[id]/restore (#485)', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    const res = await POST(restoreReq(), params)
    expect(res.status).toBe(401)
    expect(prisma.staff.findFirst).not.toHaveBeenCalled()
  })

  it('guards team.staff.edit', async () => {
    guardAccess.mockResolvedValue(new Response(null, { status: 403 }))
    const res = await POST(restoreReq(), params)
    expect(res.status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'team.staff.edit')
    expect(prisma.staff.findFirst).not.toHaveBeenCalled()
  })

  it('404s a missing or out-of-scope staff member and looks up without the deletedAt filter', async () => {
    prisma.staff.findFirst.mockResolvedValue(null)
    const res = await POST(restoreReq(), params)
    expect(res.status).toBe(404)
    expect(prisma.staff.update).not.toHaveBeenCalled()
    const where = (prisma.staff.findFirst.mock.calls[0][0] as { where: Record<string, unknown> }).where
    expect(where.id).toBe('s1')
    expect(where).not.toHaveProperty('deletedAt')
    expect(where).toMatchObject({ OR: [{ venueId: { in: ['v1', 'v2'] } }] })
  })

  it('409s when the staff member is not deleted', async () => {
    prisma.staff.findFirst.mockResolvedValue({ ...DELETED_TARGET, deletedAt: null })
    const res = await POST(restoreReq(), params)
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe('STAFF MEMBER IS NOT DELETED')
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('refuses a manager restoring an ADMIN or MANAGER', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    for (const role of ['ADMIN', 'MANAGER']) {
      prisma.staff.findFirst.mockResolvedValueOnce({ ...DELETED_TARGET, role })
      const res = await POST(restoreReq(), params)
      expect(res.status).toBe(403)
      expect((await res.json()).error).toBe('ONLY AN ADMIN CAN RESTORE AN ADMIN OR MANAGER')
    }
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('refuses a manager restoring shared staff from a receiving venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.staff.findFirst.mockResolvedValue({ ...DELETED_TARGET, venueId: 'v2' })
    const res = await POST(restoreReq(), params)
    expect(res.status).toBe(403)
    expect((await res.json()).error).toBe('SHARED STAFF CAN ONLY BE RESTORED AT THEIR HOME VENUE OR BY AN ADMIN')
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('restores a manager-home STAFF member with deletedAt null only (stays inactive)', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await POST(restoreReq(), params)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(prisma.staff.update).toHaveBeenCalledWith({
      where: { id: 's1' },
      data: { deletedAt: null },
    })
    const data = (prisma.staff.update.mock.calls[0][0] as { data: Record<string, unknown> }).data
    expect(data).not.toHaveProperty('isActive')
  })

  it('lets an ADMIN restore any role or venue', async () => {
    getServerSession.mockResolvedValue(ADMIN)
    prisma.staff.findFirst.mockResolvedValue({ ...DELETED_TARGET, role: 'ADMIN', venueId: 'v2' })
    const res = await POST(restoreReq(), params)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(prisma.staff.update).toHaveBeenCalledWith({
      where: { id: 's1' },
      data: { deletedAt: null },
    })
  })
})
