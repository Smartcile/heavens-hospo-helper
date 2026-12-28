import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: {
    publicHoliday: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))

import { GET, POST, DELETE } from './route'

const MANAGER = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } }
const ADMIN = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }

function get(query: string, cookie?: string) {
  const headers: Record<string, string> = {}
  if (cookie) headers.cookie = cookie
  return new NextRequest(`http://localhost/api/admin/public-holidays${query}`, { headers })
}

function post(body: Record<string, unknown>, cookie?: string) {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (cookie) headers.cookie = cookie
  return new NextRequest('http://localhost/api/admin/public-holidays', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })
}

function del(query: string, cookie?: string) {
  const headers: Record<string, string> = {}
  if (cookie) headers.cookie = cookie
  return new NextRequest(`http://localhost/api/admin/public-holidays${query}`, {
    method: 'DELETE',
    headers,
  })
}

const DAY = { date: '2026-12-25', name: 'CHRISTMAS DAY' }

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  prisma.publicHoliday.findMany.mockResolvedValue([])
  prisma.publicHoliday.findFirst.mockResolvedValue({ id: 'ph1', venueId: 'v1' })
  prisma.publicHoliday.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'ph1', ...data }))
  prisma.publicHoliday.update.mockResolvedValue({ id: 'ph1' })
})

describe('GET /api/admin/public-holidays', () => {
  it('refuses a manager reading another venue (#326)', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await GET(get('?venueId=v2', 'admin-active-venue=v1'))
    expect(res.status).toBe(403)
    expect(prisma.publicHoliday.findMany).not.toHaveBeenCalled()
  })

  it('reads national rows plus the manager active venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await GET(get('?venueId=v1', 'admin-active-venue=v1'))
    expect(res.status).toBe(200)
    expect(prisma.publicHoliday.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { deletedAt: null, OR: [{ venueId: null }, { venueId: 'v1' }] },
      }),
    )
  })

  it('lets an admin read an accessible venue', async () => {
    const res = await GET(get('?venueId=v2'))
    expect(res.status).toBe(200)
    expect(prisma.publicHoliday.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { deletedAt: null, OR: [{ venueId: null }, { venueId: 'v2' }] },
      }),
    )
  })

  it('refuses an admin venue they cannot access', async () => {
    const res = await GET(get('?venueId=v9'))
    expect(res.status).toBe(403)
    expect(prisma.publicHoliday.findMany).not.toHaveBeenCalled()
  })
})

describe('POST /api/admin/public-holidays', () => {
  it('refuses a manager adding a holiday to another venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await POST(post({ ...DAY, venueId: 'v2' }, 'admin-active-venue=v1'))
    expect(res.status).toBe(403)
    expect(prisma.publicHoliday.create).not.toHaveBeenCalled()
  })

  it('adds a holiday at the manager active venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await POST(post({ ...DAY, venueId: 'v1' }, 'admin-active-venue=v1'))
    expect(res.status).toBe(201)
    expect(prisma.publicHoliday.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ venueId: 'v1' }) }),
    )
  })

  it('refuses a manager creating a national row', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await POST(post({ ...DAY, venueId: null }, 'admin-active-venue=v1'))
    expect(res.status).toBe(403)
    expect(prisma.publicHoliday.create).not.toHaveBeenCalled()
  })

  it('lets an admin create a national row', async () => {
    const res = await POST(post({ ...DAY, venueId: null }))
    expect(res.status).toBe(201)
    expect(prisma.publicHoliday.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ venueId: null }) }),
    )
  })

  it('lets an admin add a holiday to an accessible venue', async () => {
    const res = await POST(post({ ...DAY, venueId: 'v2' }))
    expect(res.status).toBe(201)
    expect(prisma.publicHoliday.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ venueId: 'v2' }) }),
    )
  })

  it('refuses an admin adding to an inaccessible venue', async () => {
    const res = await POST(post({ ...DAY, venueId: 'v9' }))
    expect(res.status).toBe(403)
    expect(prisma.publicHoliday.create).not.toHaveBeenCalled()
  })
})

describe('DELETE /api/admin/public-holidays', () => {
  it('refuses a manager deleting a national row', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.publicHoliday.findFirst.mockResolvedValue({ id: 'ph1', venueId: null })
    const res = await DELETE(del('?id=ph1', 'admin-active-venue=v1'))
    expect(res.status).toBe(403)
    expect(prisma.publicHoliday.update).not.toHaveBeenCalled()
  })

  it('refuses a manager deleting another venue row', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.publicHoliday.findFirst.mockResolvedValue({ id: 'ph1', venueId: 'v2' })
    const res = await DELETE(del('?id=ph1', 'admin-active-venue=v1'))
    expect(res.status).toBe(403)
    expect(prisma.publicHoliday.update).not.toHaveBeenCalled()
  })

  it('deletes a row at the manager active venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await DELETE(del('?id=ph1', 'admin-active-venue=v1'))
    expect(res.status).toBe(200)
    expect(prisma.publicHoliday.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'ph1' }, data: expect.objectContaining({ deletedAt: expect.any(Date) }) }),
    )
  })

  it('lets an admin delete a national row', async () => {
    prisma.publicHoliday.findFirst.mockResolvedValue({ id: 'ph1', venueId: null })
    const res = await DELETE(del('?id=ph1'))
    expect(res.status).toBe(200)
    expect(prisma.publicHoliday.update).toHaveBeenCalled()
  })

  it('lets an admin delete an accessible venue row', async () => {
    prisma.publicHoliday.findFirst.mockResolvedValue({ id: 'ph1', venueId: 'v2' })
    const res = await DELETE(del('?id=ph1'))
    expect(res.status).toBe(200)
  })

  it('refuses an admin deleting an inaccessible venue row', async () => {
    prisma.publicHoliday.findFirst.mockResolvedValue({ id: 'ph1', venueId: 'v9' })
    const res = await DELETE(del('?id=ph1'))
    expect(res.status).toBe(403)
    expect(prisma.publicHoliday.update).not.toHaveBeenCalled()
  })

  it('404s a missing row', async () => {
    prisma.publicHoliday.findFirst.mockResolvedValue(null)
    const res = await DELETE(del('?id=ph1'))
    expect(res.status).toBe(404)
  })
})
