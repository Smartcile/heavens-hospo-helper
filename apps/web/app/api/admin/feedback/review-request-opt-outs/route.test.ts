import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { prisma, getServerSession, guardAccess, canAccess } = vi.hoisted(() => ({
  prisma: {
    reviewRequestOptOut: { findMany: vi.fn(), upsert: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    customer: { findFirst: vi.fn() },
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

import { DELETE, GET, POST } from './route'

const ADMIN = {
  user: { id: 'u1', name: 'Admin User', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}
const MANAGER = {
  user: { id: 'm1', name: 'Manager User', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
}

function getReq(qs = '') {
  return new NextRequest(`http://localhost/api/admin/feedback/review-request-opt-outs${qs ? `?${qs}` : ''}`)
}

function sendReq(method: 'POST' | 'DELETE', body?: unknown, cookie?: string) {
  return new NextRequest('http://localhost/api/admin/feedback/review-request-opt-outs', {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
}

function optOutRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'o1',
    venueId: 'v1',
    recipientKey: 'email:jane@example.com',
    customerId: 'c1',
    reason: 'ASKED',
    createdById: 'u1',
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
    updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    deletedAt: null,
    customer: { id: 'c1', name: 'Jane Doe' },
    createdBy: { id: 'u1', firstName: 'Admin', lastName: 'User' },
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  canAccess.mockResolvedValue(true)
  prisma.reviewRequestOptOut.findMany.mockResolvedValue([optOutRow()])
  prisma.reviewRequestOptOut.upsert.mockImplementation(
    async ({ create, where }: { create: Record<string, unknown>; where: { venueId_recipientKey: { recipientKey: string } } }) =>
      optOutRow({ ...create, id: 'o-new', recipientKey: where.venueId_recipientKey.recipientKey }),
  )
  prisma.reviewRequestOptOut.findFirst.mockResolvedValue({ id: 'o1', venueId: 'v1' })
  prisma.reviewRequestOptOut.update.mockResolvedValue(optOutRow())
  prisma.customer.findFirst.mockResolvedValue({
    id: 'c1',
    email: 'Jane@Example.com',
    phone: '+64 21 555 1234',
  })
})

describe('GET /api/admin/feedback/review-request-opt-outs', () => {
  it('requires view, locks a MANAGER to their venue and returns opt-outs + canManage', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(getReq())).status).toBe(401)

    getServerSession.mockResolvedValue(MANAGER)
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(getReq())).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'feedback.requests.view')

    guardAccess.mockResolvedValue(null)
    const res = await GET(getReq('venueId=v2'))
    expect(res.status).toBe(200)
    expect(prisma.reviewRequestOptOut.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: { in: ['v1'] }, deletedAt: null } }),
    )
    const body = await res.json()
    expect(body.optOuts[0]).toMatchObject({
      id: 'o1',
      recipientKey: 'email:jane@example.com',
      customerName: 'Jane Doe',
    })
    expect(body.permissions).toEqual({ canManage: true })
  })

  it('lets an ADMIN aggregate accessible venues', async () => {
    await GET(getReq('venueId=all'))
    expect(prisma.reviewRequestOptOut.findMany.mock.calls[0][0].where.venueId).toEqual({
      in: ['v1', 'v2'],
    })
  })
})

describe('POST /api/admin/feedback/review-request-opt-outs', () => {
  it('requires manage, valid body, valid email and a contact or customer', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await POST(sendReq('POST', { venueId: 'v1', email: 'jane@example.com' }))).status).toBe(401)

    getServerSession.mockResolvedValue(ADMIN)
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await POST(sendReq('POST', { venueId: 'v1', email: 'jane@example.com' }))).status).toBe(403)
    expect(guardAccess).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      'feedback.requests.manage',
    )

    guardAccess.mockResolvedValue(null)
    expect((await POST(sendReq('POST', { venueId: 'v1', email: 'bad' }))).status).toBe(422)
    expect((await POST(sendReq('POST', { venueId: 'v1' }))).status).toBe(422)
    expect(prisma.reviewRequestOptOut.upsert).not.toHaveBeenCalled()

    const required = await POST(sendReq('POST', { email: 'jane@example.com' }, 'admin-active-venue=all'))
    expect(required.status).toBe(400)
    expect((await required.json()).code).toBe('VENUE_REQUIRED')
  })

  it('normalises email + phone into venue-scoped keys and revives soft-deleted rows', async () => {
    const res = await POST(
      sendReq('POST', {
        venueId: 'v1',
        email: 'Jane@Example.com',
        phone: '+64 21 555 1234',
        reason: 'Asked not to be contacted',
      }),
    )
    expect(res.status).toBe(201)
    expect(prisma.reviewRequestOptOut.upsert).toHaveBeenCalledTimes(2)
    expect(prisma.reviewRequestOptOut.upsert).toHaveBeenNthCalledWith(1, {
      where: {
        venueId_recipientKey: { venueId: 'v1', recipientKey: 'email:jane@example.com' },
      },
      create: {
        venueId: 'v1',
        recipientKey: 'email:jane@example.com',
        customerId: null,
        reason: 'Asked not to be contacted',
        createdById: 'u1',
        deletedAt: null,
      },
      update: {
        deletedAt: null,
        customerId: null,
        reason: 'Asked not to be contacted',
        createdById: 'u1',
      },
      include: {
        customer: { select: { id: true, name: true } },
        createdBy: { select: { id: true, firstName: true, lastName: true } },
      },
    })
    expect(prisma.reviewRequestOptOut.upsert).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: { venueId_recipientKey: { venueId: 'v1', recipientKey: 'phone:0215551234' } },
      }),
    )
    const body = await res.json()
    expect(body.optOuts.map((o: { recipientKey: string }) => o.recipientKey)).toEqual([
      'email:jane@example.com',
      'phone:0215551234',
    ])
  })

  it('derives keys from a same-venue customer and accepts an explicit recipientKey', async () => {
    const byCustomer = await POST(sendReq('POST', { venueId: 'v1', customerId: 'c1' }))
    expect(byCustomer.status).toBe(201)
    expect(prisma.customer.findFirst).toHaveBeenCalledWith({
      where: { id: 'c1', venueId: 'v1', deletedAt: null },
      select: { id: true, email: true, phone: true },
    })
    expect(prisma.reviewRequestOptOut.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId_recipientKey: { venueId: 'v1', recipientKey: 'email:jane@example.com' } },
        create: expect.objectContaining({ customerId: 'c1' }),
      }),
    )

    prisma.customer.findFirst.mockResolvedValue(null)
    expect((await POST(sendReq('POST', { venueId: 'v1', customerId: 'missing' }))).status).toBe(404)

    vi.clearAllMocks()
    getServerSession.mockResolvedValue(ADMIN)
    guardAccess.mockResolvedValue(null)
    prisma.reviewRequestOptOut.upsert.mockImplementation(async ({ create }: { create: Record<string, unknown> }) =>
      optOutRow({ ...create }),
    )
    const explicit = await POST(
      sendReq('POST', { venueId: 'v1', recipientKey: 'phone:0215559999' }),
    )
    expect(explicit.status).toBe(201)
    expect(prisma.reviewRequestOptOut.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId_recipientKey: { venueId: 'v1', recipientKey: 'phone:0215559999' } },
      }),
    )
  })
})

describe('DELETE /api/admin/feedback/review-request-opt-outs', () => {
  it('requires manage, an id or key, and venue scope', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await DELETE(sendReq('DELETE', { id: 'o1' }))).status).toBe(401)

    getServerSession.mockResolvedValue(ADMIN)
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await DELETE(sendReq('DELETE', { id: 'o1' }))).status).toBe(403)

    guardAccess.mockResolvedValue(null)
    expect((await DELETE(sendReq('DELETE', {}))).status).toBe(400)

    prisma.reviewRequestOptOut.findFirst.mockResolvedValue(null)
    expect((await DELETE(sendReq('DELETE', { id: 'missing' }))).status).toBe(404)

    prisma.reviewRequestOptOut.findFirst.mockResolvedValue({ id: 'o1', venueId: 'v2' })
    getServerSession.mockResolvedValue(MANAGER)
    expect((await DELETE(sendReq('DELETE', { id: 'o1' }))).status).toBe(403)
    expect(prisma.reviewRequestOptOut.update).not.toHaveBeenCalled()
  })

  it('soft-deletes by id and by venue + recipientKey', async () => {
    const byId = await DELETE(sendReq('DELETE', { id: 'o1' }))
    expect(byId.status).toBe(200)
    expect(await byId.json()).toEqual({ ok: true, id: 'o1' })
    expect(prisma.reviewRequestOptOut.update).toHaveBeenCalledWith({
      where: { id: 'o1' },
      data: { deletedAt: expect.any(Date) },
    })

    vi.clearAllMocks()
    getServerSession.mockResolvedValue(ADMIN)
    guardAccess.mockResolvedValue(null)
    prisma.reviewRequestOptOut.findFirst.mockResolvedValue({ id: 'o2', venueId: 'v1' })
    prisma.reviewRequestOptOut.update.mockResolvedValue({})
    const byKey = await DELETE(
      sendReq('DELETE', { venueId: 'v1', recipientKey: 'phone:0215551234' }),
    )
    expect(byKey.status).toBe(200)
    expect(prisma.reviewRequestOptOut.findFirst).toHaveBeenCalledWith({
      where: { venueId: 'v1', recipientKey: 'phone:0215551234', deletedAt: null },
      select: { id: true, venueId: true },
    })
    expect(prisma.reviewRequestOptOut.update).toHaveBeenCalledWith({
      where: { id: 'o2' },
      data: { deletedAt: expect.any(Date) },
    })
  })
})
