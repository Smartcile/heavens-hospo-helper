import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: { payrollSettings: { findUnique: vi.fn(), upsert: vi.fn() } },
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

import { GET, PUT } from './route'

function put(body: Record<string, unknown>, cookie?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (cookie) headers.cookie = cookie
  return new NextRequest('http://localhost/api/admin/payroll/settings', {
    method: 'PUT',
    headers,
    body: JSON.stringify(body),
  })
}

function get(url: string, cookie?: string) {
  const headers: Record<string, string> = {}
  if (cookie) headers.cookie = cookie
  return new NextRequest(`http://localhost${url}`, { headers })
}

const MANAGER = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }
const ADMIN = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  prisma.payrollSettings.findUnique.mockResolvedValue(null)
  prisma.payrollSettings.upsert.mockImplementation(async ({ where, create }: { where: { venueId: string }; create: Record<string, unknown> }) => ({ id: 'ps1', ...create, ...where }))
})

describe('PUT /api/admin/payroll/settings', () => {
  it('refuses a single-venue manager writing another venue (#326)', async () => {
    getServerSession.mockResolvedValue({ ...MANAGER, user: { ...MANAGER.user, availableVenueIds: ['v1'] } })
    const res = await PUT(put({ venueId: 'v2', minimumWage: 30 }, 'admin-active-venue=v1'))
    expect(res.status).toBe(403)
    expect(prisma.payrollSettings.upsert).not.toHaveBeenCalled()
  })

  it('writes the manager validated active venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await PUT(put({ venueId: 'v2', minimumWage: 30 }, 'admin-active-venue=v2'))
    expect(res.status).toBe(200)
    expect(prisma.payrollSettings.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'v2' } }),
    )
  })

  it('lets an admin write an accessible venue', async () => {
    const res = await PUT(put({ venueId: 'v2', minimumWage: 30 }))
    expect(res.status).toBe(200)
    expect(prisma.payrollSettings.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'v2' } }),
    )
  })

  it('refuses an admin venue they cannot access', async () => {
    const res = await PUT(put({ venueId: 'v9', minimumWage: 30 }))
    expect(res.status).toBe(403)
    expect(prisma.payrollSettings.upsert).not.toHaveBeenCalled()
  })
})

describe('GET /api/admin/payroll/settings', () => {
  it('reads the manager validated active venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await GET(get('/api/admin/payroll/settings?venueId=v1', 'admin-active-venue=v1'))
    expect(res.status).toBe(200)
    expect(prisma.payrollSettings.findUnique).toHaveBeenCalledWith({ where: { venueId: 'v1' } })
  })

  it('refuses a single-venue manager reading another venue', async () => {
    getServerSession.mockResolvedValue({ ...MANAGER, user: { ...MANAGER.user, availableVenueIds: ['v1'] } })
    const res = await GET(get('/api/admin/payroll/settings?venueId=v2', 'admin-active-venue=v1'))
    expect(res.status).toBe(403)
    expect(prisma.payrollSettings.findUnique).not.toHaveBeenCalled()
  })
})
