import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { getServerSession, guardAccess, prisma } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  prisma: {
    automationChangeSet: { findMany: vi.fn() },
    automationJobRun: { findMany: vi.fn() },
    automationAuditEvent: { findMany: vi.fn() },
  },
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@hospo-ops/db', () => ({ prisma }))

import { GET as getChangeSets } from './route'
import { GET as getRuns } from '../runs/route'
import { GET as getAudit } from '../audit/route'

const getReq = (path: string) => new NextRequest(`http://localhost${path}`)

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } })
  guardAccess.mockResolvedValue(null)
  prisma.automationChangeSet.findMany.mockResolvedValue([])
  prisma.automationJobRun.findMany.mockResolvedValue([])
  prisma.automationAuditEvent.findMany.mockResolvedValue([])
})

describe('automation read routes', () => {
  it('requires the view grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await getChangeSets(getReq('/api/admin/automation/change-sets'))).status).toBe(403)
    expect((await getRuns(getReq('/api/admin/automation/runs'))).status).toBe(403)
    expect((await getAudit(getReq('/api/admin/automation/audit'))).status).toBe(403)
  })

  it('lists change sets for the venue and applies a known status filter', async () => {
    await getChangeSets(getReq('/api/admin/automation/change-sets?venueId=v2&status=PENDING_APPROVAL&jobId=j1'))
    expect(prisma.automationChangeSet.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v2', deletedAt: null, jobId: 'j1', status: 'PENDING_APPROVAL' },
      }),
    )
  })

  it('ignores an unknown status filter', async () => {
    await getChangeSets(getReq('/api/admin/automation/change-sets?status=NONSENSE'))
    const where = prisma.automationChangeSet.findMany.mock.calls[0][0].where
    expect(where).not.toHaveProperty('status')
  })

  it('lists runs filtered by job for the venue', async () => {
    await getRuns(getReq('/api/admin/automation/runs?venueId=v1&jobId=j1'))
    expect(prisma.automationJobRun.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'v1', deletedAt: null, jobId: 'j1' } }),
    )
  })

  it('lists audit events with a clamped limit and relation filter', async () => {
    await getAudit(getReq('/api/admin/automation/audit?changeSetId=cs1&limit=999'))
    expect(prisma.automationAuditEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'v1', changeSetId: 'cs1' }, take: 200 }),
    )
  })
})
