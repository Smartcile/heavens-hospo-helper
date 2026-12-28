import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { getServerSession, guardAccess, prisma, tx } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  prisma: {
    automationJob: { findFirst: vi.fn() },
    $transaction: vi.fn(),
  },
  tx: {
    automationJob: { update: vi.fn() },
    automationAuditEvent: { create: vi.fn() },
  },
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@hospo-ops/db', () => ({ prisma, Prisma: { DbNull: 'DbNull' } }))

import { GET, PUT } from './route'

const postReq = (body: unknown) => ({ json: async () => body } as unknown as NextRequest)
const getReq = () => new NextRequest('http://localhost/api/admin/automation/jobs/job1')
const params = { params: { id: 'job1' } }

const EXISTING = {
  id: 'job1',
  venueId: 'v1',
  name: 'BIDFOOD INVOICES',
  description: null,
  status: 'DRAFT',
  scope: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] } })
  guardAccess.mockResolvedValue(null)
  prisma.automationJob.findFirst.mockResolvedValue(EXISTING)
  prisma.$transaction.mockImplementation(async (fn: (client: typeof tx) => unknown) => fn(tx))
  tx.automationJob.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    ...EXISTING,
    ...data,
  }))
  tx.automationAuditEvent.create.mockResolvedValue({ id: 'a1' })
})

describe('GET /api/admin/automation/jobs/[id]', () => {
  it('returns a venue-scoped job with runs and change sets', async () => {
    await GET(getReq(), params)
    expect(prisma.automationJob.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'job1', venueId: 'v1', deletedAt: null } }),
    )
  })

  it('404s a job outside the venue', async () => {
    prisma.automationJob.findFirst.mockResolvedValue(null)
    const res = await GET(getReq(), params)
    expect(res.status).toBe(404)
  })

  it('requires the view grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await GET(getReq(), params)
    expect(res.status).toBe(403)
  })
})

describe('PUT /api/admin/automation/jobs/[id]', () => {
  it('requires the create grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await PUT(postReq({ name: 'NEW NAME' }), params)
    expect(res.status).toBe(403)
    expect(tx.automationJob.update).not.toHaveBeenCalled()
  })

  it('updates allow-listed fields and writes a before/after audit event', async () => {
    const res = await PUT(
      postReq({ name: 'NEW NAME', status: 'ACTIVE', scope: { from: '2026-12-01' }, secretRef: 'x' }),
      params,
    )
    expect(res.status).toBe(200)
    expect(tx.automationJob.update).toHaveBeenCalledWith({
      where: { id: 'job1' },
      data: { name: 'NEW NAME', status: 'ACTIVE', scope: { from: '2026-12-01', to: null } },
    })
    expect(tx.automationAuditEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'JOB_UPDATED',
        beforeJson: expect.objectContaining({ name: 'BIDFOOD INVOICES' }),
        afterJson: expect.objectContaining({ name: 'NEW NAME', status: 'ACTIVE' }),
      }),
    })
  })

  it('rejects an invalid status', async () => {
    const res = await PUT(postReq({ status: 'BOGUS' }), params)
    expect(res.status).toBe(400)
    expect(tx.automationJob.update).not.toHaveBeenCalled()
  })

  it('404s a job outside the venue', async () => {
    prisma.automationJob.findFirst.mockResolvedValue(null)
    const res = await PUT(postReq({ name: 'NEW NAME' }), params)
    expect(res.status).toBe(404)
  })
})
