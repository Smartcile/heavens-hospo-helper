import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { getServerSession, guardAccess, prisma, tx } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  prisma: {
    automationJob: { findMany: vi.fn() },
    $transaction: vi.fn(),
  },
  tx: {
    automationJob: { create: vi.fn(), update: vi.fn() },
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

import { GET, POST } from './route'

const postReq = (body: unknown) => ({ json: async () => body } as unknown as NextRequest)
const getReq = (query = '') => new NextRequest(`http://localhost/api/admin/automation/jobs${query}`)

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } })
  guardAccess.mockResolvedValue(null)
  prisma.automationJob.findMany.mockResolvedValue([])
  prisma.$transaction.mockImplementation(async (fn: (client: typeof tx) => unknown) => fn(tx))
  tx.automationJob.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: 'job1',
    ...data,
  }))
  tx.automationAuditEvent.create.mockResolvedValue({ id: 'a1' })
})

describe('GET /api/admin/automation/jobs', () => {
  it('requires the view grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await GET(getReq())
    expect(res.status).toBe(403)
    expect(prisma.automationJob.findMany).not.toHaveBeenCalled()
  })

  it('lists live jobs for the requested accessible venue', async () => {
    const res = await GET(getReq('?venueId=v2'))
    expect(res.status).toBe(200)
    expect(prisma.automationJob.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'v2', deletedAt: null } }),
    )
  })

  it('locks a manager to their own venue', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'MANAGER', venueId: 'v1' } })
    await GET(getReq('?venueId=v2'))
    expect(prisma.automationJob.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'v1', deletedAt: null } }),
    )
  })

  it('rejects an inaccessible admin venue', async () => {
    const res = await GET(getReq('?venueId=v9'))
    expect(res.status).toBe(400)
  })
})

describe('POST /api/admin/automation/jobs', () => {
  it('requires the create grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await POST(postReq({ name: 'BIDFOOD INVOICES' }))
    expect(res.status).toBe(403)
    expect(tx.automationJob.create).not.toHaveBeenCalled()
  })

  it('rejects a blank name', async () => {
    const res = await POST(postReq({ name: '   ' }))
    expect(res.status).toBe(400)
  })

  it('creates a DRAFT job and audits only allow-listed fields', async () => {
    const res = await POST(
      postReq({
        venueId: 'v1',
        name: 'BIDFOOD INVOICES',
        description: 'MONTHLY CAPTURE',
        scope: { from: '2026-11-01', to: '2026-11-30' },
        secretRef: 'vaultwarden://item/x',
        credential: 'hunter2',
      }),
    )
    expect(res.status).toBe(201)
    expect(tx.automationJob.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        venueId: 'v1',
        name: 'BIDFOOD INVOICES',
        description: 'MONTHLY CAPTURE',
        status: 'DRAFT',
        scope: { from: '2026-11-01', to: '2026-11-30' },
        createdById: 'u1',
      }),
    })
    const stored = tx.automationJob.create.mock.calls[0][0].data
    expect(stored).not.toHaveProperty('secretRef')
    expect(stored).not.toHaveProperty('credential')
    expect(tx.automationAuditEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'JOB_CREATED', jobId: 'job1', actorId: 'u1' }),
    })
  })

  it('rejects an invalid status instead of coercing it', async () => {
    const res = await POST(postReq({ name: 'JOB', status: 'HACKED' }))
    expect(res.status).toBe(400)
    expect(tx.automationJob.create).not.toHaveBeenCalled()
  })

  it('rejects a scope that tries to carry a credential or arbitrary JSON', async () => {
    const secret = await POST(
      postReq({ name: 'JOB', scope: { from: '2026-11-01', credential: 'vaultwarden://item/x' } }),
    )
    expect(secret.status).toBe(400)
    expect(tx.automationJob.create).not.toHaveBeenCalled()

    const nested = await POST(
      postReq({ name: 'JOB', scope: { from: '2026-11-01', session: { token: 'abc' } } }),
    )
    expect(nested.status).toBe(400)
    expect(tx.automationJob.create).not.toHaveBeenCalled()
  })

  it('rejects invalid or reversed scope dates', async () => {
    const invalid = await POST(postReq({ name: 'JOB', scope: { from: '2026-13-01' } }))
    expect(invalid.status).toBe(400)
    expect(tx.automationJob.create).not.toHaveBeenCalled()

    const reversed = await POST(
      postReq({ name: 'JOB', scope: { from: '2026-12-01', to: '2026-11-01' } }),
    )
    expect(reversed.status).toBe(400)
    expect(tx.automationJob.create).not.toHaveBeenCalled()
  })
})
