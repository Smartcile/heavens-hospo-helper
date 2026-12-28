import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { getServerSession, guardAccess, prisma } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  prisma: {
    automationChangeSet: { findFirst: vi.fn() },
  },
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@hospo-ops/db', () => ({ prisma }))

import { GET } from './route'

const req = (query = '') => new NextRequest(`http://localhost/api/admin/automation/change-sets/cs1${query}`)
const params = { params: { id: 'cs1' } }

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
  })
  guardAccess.mockResolvedValue(null)
  prisma.automationChangeSet.findFirst.mockResolvedValue({ id: 'cs1', title: 'INVOICE INV-1' })
})

describe('GET /api/admin/automation/change-sets/[id]', () => {
  it('returns 401 without a session', async () => {
    getServerSession.mockResolvedValue(null)
    const res = await GET(req(), params)
    expect(res.status).toBe(401)
    expect(prisma.automationChangeSet.findFirst).not.toHaveBeenCalled()
  })

  it('requires the view grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await GET(req(), params)
    expect(res.status).toBe(403)
  })

  it('404s a change set outside the venue', async () => {
    prisma.automationChangeSet.findFirst.mockResolvedValue(null)
    const res = await GET(req('?venueId=v2'), params)
    expect(res.status).toBe(404)
  })

  it('locks a manager to their own venue and scopes the lookup', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'MANAGER', venueId: 'v1' } })
    await GET(req('?venueId=v2'), params)
    expect(prisma.automationChangeSet.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'cs1', venueId: 'v1', deletedAt: null } }),
    )
  })

  it('lets an admin read an accessible venue', async () => {
    await GET(req('?venueId=v2'), params)
    expect(prisma.automationChangeSet.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'cs1', venueId: 'v2', deletedAt: null } }),
    )
  })

  it('rejects an inaccessible admin venue', async () => {
    const res = await GET(req('?venueId=v9'), params)
    expect(res.status).toBe(400)
    expect(prisma.automationChangeSet.findFirst).not.toHaveBeenCalled()
  })
})
