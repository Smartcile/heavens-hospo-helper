import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { prisma, getServerSession, guardAccess, canAccess } = vi.hoisted(() => ({
  prisma: {
    reviewRequestTemplate: { findFirst: vi.fn(), update: vi.fn() },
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

import { DELETE, GET, PUT } from './route'

const ADMIN = {
  user: { id: 'u1', name: 'Admin User', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
}
const MANAGER = {
  user: { id: 'm1', name: 'Manager User', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
}

const params = { params: { id: 't1' } }

function req(method: string, body?: unknown) {
  return new NextRequest('http://localhost/api/admin/feedback/review-request-templates/t1', {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
}

function makeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 't1',
    venueId: 'v1',
    name: 'THANK YOU',
    channel: 'EMAIL',
    subject: 'Thank you for visiting {{venue_name}}',
    body: 'Hi {{customer_name}}, see {{review_url}}',
    isActive: true,
    history: [],
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
    updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    deletedAt: null,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  canAccess.mockResolvedValue(true)
  prisma.reviewRequestTemplate.findFirst.mockResolvedValue(makeRow())
  prisma.reviewRequestTemplate.update.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => makeRow(data),
  )
})

describe('GET /api/admin/feedback/review-request-templates/[id]', () => {
  it('requires view, returns 404 when missing and 403 for another venue', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(req('GET'), params)).status).toBe(401)

    getServerSession.mockResolvedValue(ADMIN)
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(req('GET'), params)).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'feedback.requests.view')

    guardAccess.mockResolvedValue(null)
    prisma.reviewRequestTemplate.findFirst.mockResolvedValue(null)
    expect((await GET(req('GET'), params)).status).toBe(404)

    prisma.reviewRequestTemplate.findFirst.mockResolvedValue(makeRow({ venueId: 'v2' }))
    getServerSession.mockResolvedValue(MANAGER)
    expect((await GET(req('GET'), params)).status).toBe(403)
  })

  it('returns the template and canManage', async () => {
    const res = await GET(req('GET'), params)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.template).toMatchObject({ id: 't1', name: 'THANK YOU', channel: 'EMAIL' })
    expect(body.permissions).toEqual({ canManage: true })
  })
})

describe('PUT /api/admin/feedback/review-request-templates/[id]', () => {
  it('requires manage, venue scope and a recognised change', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await PUT(req('PUT', { name: 'NEW' }), params)).status).toBe(401)

    getServerSession.mockResolvedValue(ADMIN)
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await PUT(req('PUT', { name: 'NEW' }), params)).status).toBe(403)
    expect(guardAccess).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), 'feedback.requests.manage')

    guardAccess.mockResolvedValue(null)
    expect((await PUT(req('PUT', {}), params)).status).toBe(400)

    prisma.reviewRequestTemplate.findFirst.mockResolvedValue(makeRow({ venueId: 'v2' }))
    getServerSession.mockResolvedValue(MANAGER)
    expect((await PUT(req('PUT', { name: 'NEW' }), params)).status).toBe(403)
    expect(prisma.reviewRequestTemplate.update).not.toHaveBeenCalled()
  })

  it('re-validates merged copy and hard-blocks (422) gating wording', async () => {
    const res = await PUT(req('PUT', { body: 'Leave us a 5 star review' }), params)
    expect(res.status).toBe(422)
    expect((await res.json()).error).toContain('BLOCKED')
    expect(prisma.reviewRequestTemplate.update).not.toHaveBeenCalled()
  })

  it('updates fields, appends UPDATED history and supports deactivation', async () => {
    const res = await PUT(req('PUT', { name: 'New name', isActive: false }), params)
    expect(res.status).toBe(200)
    const data = prisma.reviewRequestTemplate.update.mock.calls[0][0].data
    expect(data).toMatchObject({ name: 'NEW NAME', isActive: false })
    expect(data.history).toEqual([
      expect.objectContaining({ type: 'UPDATED', note: 'UPDATED NAME, DEACTIVATED' }),
    ])
    expect((await res.json()).template.name).toBe('NEW NAME')
  })

  it('treats a no-change PUT as a no-op', async () => {
    const res = await PUT(req('PUT', { name: 'THANK YOU' }), params)
    expect(res.status).toBe(200)
    expect(prisma.reviewRequestTemplate.update).not.toHaveBeenCalled()
  })
})

describe('DELETE /api/admin/feedback/review-request-templates/[id]', () => {
  it('requires manage, venue scope and soft-deletes with history', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await DELETE(req('DELETE'), params)).status).toBe(401)

    getServerSession.mockResolvedValue(ADMIN)
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await DELETE(req('DELETE'), params)).status).toBe(403)

    guardAccess.mockResolvedValue(null)
    prisma.reviewRequestTemplate.findFirst.mockResolvedValue(null)
    expect((await DELETE(req('DELETE'), params)).status).toBe(404)

    prisma.reviewRequestTemplate.findFirst.mockResolvedValue(makeRow())
    const res = await DELETE(req('DELETE'), params)
    expect(res.status).toBe(200)
    const data = prisma.reviewRequestTemplate.update.mock.calls[0][0].data
    expect(data.deletedAt).toBeInstanceOf(Date)
    expect(data.history[0]).toMatchObject({ type: 'DELETED', by: 'u1' })
    expect(await res.json()).toEqual({ ok: true, id: 't1' })
  })
})
