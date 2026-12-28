import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: { timeClock: { findUnique: vi.fn(), update: vi.fn() } },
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

import { POST } from './route'

const params = { params: { id: 'tc1' } }

const MANAGER = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } }
const ADMIN = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }

function clock(venueId: string) {
  return {
    id: 'tc1',
    venueId,
    isActive: false,
    deletedAt: null,
  }
}

function post(body: Record<string, unknown>, cookie?: string) {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (cookie) headers.cookie = cookie
  return new NextRequest('http://localhost/api/admin/timeclock/tc1/approve', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  prisma.timeClock.findUnique.mockResolvedValue(clock('v1'))
  prisma.timeClock.update.mockResolvedValue({ id: 'tc1', approvalStatus: 'APPROVED' })
})

describe('POST /api/admin/timeclock/[id]/approve', () => {
  it('refuses a manager approving another venue clock (#326)', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.timeClock.findUnique.mockResolvedValue(clock('v2'))
    const res = await POST(post({ status: 'APPROVED' }, 'admin-active-venue=v1'), params)
    expect(res.status).toBe(403)
    expect(prisma.timeClock.update).not.toHaveBeenCalled()
  })

  it('approves a clock at the manager active venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await POST(post({ status: 'APPROVED' }, 'admin-active-venue=v1'), params)
    expect(res.status).toBe(200)
    expect(prisma.timeClock.update).toHaveBeenCalled()
  })

  it('lets an admin approve an accessible venue clock', async () => {
    prisma.timeClock.findUnique.mockResolvedValue(clock('v2'))
    const res = await POST(post({ status: 'APPROVED' }), params)
    expect(res.status).toBe(200)
  })
})
