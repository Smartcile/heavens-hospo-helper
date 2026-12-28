import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { prisma, getServerSession, guardAccess, canAccess } = vi.hoisted(() => ({
  prisma: {
    reviewRequestTemplate: { findMany: vi.fn(), create: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canAccess: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess, canAccess }))
vi.mock('@/lib/gift-cards', () => ({ issuePremade: vi.fn() }))

import { GET, POST } from './route'

const ADMIN = {
  user: { id: 'u1', name: 'Admin User', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}
const MANAGER = {
  user: { id: 'm1', name: 'Manager User', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
}

function getReq(qs = '', cookie?: string) {
  return new NextRequest(`http://localhost/api/admin/feedback/review-request-templates${qs ? `?${qs}` : ''}`, {
    headers: cookie ? { cookie } : undefined,
  })
}

function postReq(body: unknown, cookie?: string) {
  return new NextRequest('http://localhost/api/admin/feedback/review-request-templates', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
  })
}

const TEMPLATE_ROW = {
  id: 't1',
  venueId: 'v1',
  name: 'THANK YOU EMAIL',
  channel: 'EMAIL',
  subject: 'Thank you for visiting {{venue_name}}',
  body: 'Hi {{customer_name}}, see {{review_url}}',
  isActive: true,
  history: [],
  createdAt: new Date('2026-12-01T00:00:00.000Z'),
  updatedAt: new Date('2026-12-01T00:00:00.000Z'),
  deletedAt: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  canAccess.mockResolvedValue(true)
  prisma.reviewRequestTemplate.findMany.mockResolvedValue([TEMPLATE_ROW])
  prisma.reviewRequestTemplate.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => ({ ...TEMPLATE_ROW, ...data, id: 't-new' }),
  )
})

describe('GET /api/admin/feedback/review-request-templates', () => {
  it('requires a session and the requests.view grant', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(getReq())).status).toBe(401)

    getServerSession.mockResolvedValue(ADMIN)
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(getReq())).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'feedback.requests.view')
  })

  it('locks a MANAGER to their active venue and validates the channel filter', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await GET(getReq('venueId=v2'))
    expect(res.status).toBe(200)
    expect(prisma.reviewRequestTemplate.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ venueId: { in: ['v1'] }, deletedAt: null }),
      }),
    )
    const body = await res.json()
    expect(body.venueId).toBe('v1')
    expect(body.templates[0]).toMatchObject({ id: 't1', channel: 'EMAIL', isActive: true })
    expect(await GET(getReq('channel=SMS'))).toHaveProperty('status', 400)
  })

  it('lets an ADMIN aggregate accessible venues and reports canManage', async () => {
    canAccess.mockImplementation(async (_s: unknown, _r: unknown, key: string) => key === 'feedback.requests.manage')
    const res = await GET(getReq('venueId=all'))
    expect(res.status).toBe(200)
    const where = prisma.reviewRequestTemplate.findMany.mock.calls[0][0].where
    expect(where.venueId).toEqual({ in: ['v1', 'v2'] })
    const body = await res.json()
    expect(body.venueId).toBeNull()
    expect(body.permissions).toEqual({ canManage: true })
    expect(canAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'feedback.requests.manage')
  })
})

describe('POST /api/admin/feedback/review-request-templates', () => {
  it('requires the requests.manage grant', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await POST(postReq({ name: 'X', channel: 'EMAIL', body: 'Hi' }))).status).toBe(401)

    getServerSession.mockResolvedValue(ADMIN)
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await POST(postReq({ name: 'X', channel: 'EMAIL', body: 'Hi' }))
    expect(res.status).toBe(403)
    expect(guardAccess).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), 'feedback.requests.manage')
  })

  it('hard-blocks (422) gating copy, unknown merge fields and SMS', async () => {
    guardAccess.mockResolvedValue(null)
    const gating = await POST(
      postReq({ venueId: 'v1', name: 'BAD', channel: 'EMAIL', body: 'Leave us a 5 star review' }),
    )
    expect(gating.status).toBe(422)
    expect((await gating.json()).error).toContain('BLOCKED')

    const merge = await POST(
      postReq({ venueId: 'v1', name: 'BAD', channel: 'EMAIL', body: 'Hi {{rating}}' }),
    )
    expect(merge.status).toBe(422)
    expect((await merge.json()).error).toContain('UNKNOWN MERGE FIELD')

    const sms = await POST(
      postReq({ venueId: 'v1', name: 'SMS', channel: 'SMS', body: 'Hi' }),
    )
    expect(sms.status).toBe(422)
    expect(prisma.reviewRequestTemplate.create).not.toHaveBeenCalled()
  })

  it('requires a single accessible venue for writes', async () => {
    guardAccess.mockResolvedValue(null)
    const missing = await POST(
      postReq({ name: 'X', channel: 'EMAIL', body: 'Hi {{review_url}}' }, 'admin-active-venue=all'),
    )
    expect(missing.status).toBe(400)
    expect((await missing.json()).code).toBe('VENUE_REQUIRED')

    const forbidden = await POST(
      postReq({ venueId: 'v3', name: 'X', channel: 'EMAIL', body: 'Hi {{review_url}}' }),
    )
    expect(forbidden.status).toBe(403)
    expect(prisma.reviewRequestTemplate.create).not.toHaveBeenCalled()
  })

  it('creates a venue-scoped template with CREATED history', async () => {
    guardAccess.mockResolvedValue(null)
    const res = await POST(
      postReq({
        venueId: 'v2',
        name: 'Thank you email',
        channel: 'email',
        subject: 'Thank you for visiting {{venue_name}}',
        body: 'Hi {{customer_name}}, see {{review_url}}',
      }),
    )
    expect(res.status).toBe(201)
    expect(prisma.reviewRequestTemplate.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        venueId: 'v2',
        name: 'THANK YOU EMAIL',
        channel: 'EMAIL',
        subject: 'Thank you for visiting {{venue_name}}',
        body: 'Hi {{customer_name}}, see {{review_url}}',
        isActive: true,
        history: [expect.objectContaining({ type: 'CREATED', by: 'u1', byName: 'Admin User' })],
      }),
    })
    const body = await res.json()
    expect(body.template).toMatchObject({ id: 't-new', venueId: 'v2', channel: 'EMAIL' })
  })
})
