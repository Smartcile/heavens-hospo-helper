import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: {
    feedbackItem: { findFirst: vi.fn(), update: vi.fn() },
    customer: { findFirst: vi.fn() },
    booking: { findFirst: vi.fn() },
    event: { findFirst: vi.fn() },
    wooOrder: { findFirst: vi.fn() },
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

import { POST } from './route'

const ADMIN = {
  user: { id: 'u1', name: 'Admin User', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
}
const MANAGER = {
  user: { id: 'm1', name: 'Manager User', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
}
const params = { params: { id: 'f1' } }
const postReq = (body: unknown) =>
  ({
    json: async () => body,
    nextUrl: new URL('http://localhost/api/admin/feedback/f1/link'),
  }) as unknown as NextRequest

function makeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'f1',
    venueId: 'v1',
    source: 'GOOGLE',
    externalId: null,
    idempotencyKey: 'GOOGLE:h:abc',
    authorLabel: 'Jane',
    authorEmail: 'jane@example.com',
    authorPhone: null,
    rating: 5,
    ratingScale: 5,
    subscores: null,
    body: 'Great view',
    receivedAt: new Date('2026-12-01T00:00:00.000Z'),
    serviceDate: null,
    sourceUrl: null,
    payload: null,
    status: 'NEW',
    riskFlag: false,
    riskReason: null,
    assigneeId: null,
    dueAt: null,
    history: [],
    customerId: null,
    bookingId: null,
    eventId: null,
    wooOrderId: null,
    linkMethod: null,
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
    updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    deletedAt: null,
    assignee: null,
    customer: null,
    booking: null,
    event: null,
    wooOrder: null,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  prisma.feedbackItem.findFirst.mockResolvedValue(makeRow())
  prisma.feedbackItem.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
    makeRow(data),
  )
  prisma.customer.findFirst.mockResolvedValue({ id: 'c1', name: 'Jane Smith' })
  prisma.booking.findFirst.mockResolvedValue({
    id: 'b1',
    date: new Date('2026-12-01T00:00:00.000Z'),
    contactName: 'Jane Smith',
  })
  prisma.event.findFirst.mockResolvedValue({
    id: 'e1',
    name: 'Christmas Party',
    eventDate: new Date('2026-12-15T00:00:00.000Z'),
  })
  prisma.wooOrder.findFirst.mockResolvedValue({ id: 'o1', orderNumber: '1001', customerName: 'Jane Smith' })
})

describe('POST /api/admin/feedback/[id]/link', () => {
  it('requires a session, triage grant and valid body', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await POST(postReq({ customerId: 'c1' }), params)).status).toBe(401)

    getServerSession.mockResolvedValue(ADMIN)
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await POST(postReq({ customerId: 'c1' }), params)).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'feedback.inbox.triage')

    guardAccess.mockResolvedValue(null)
    expect((await POST({ json: async () => null } as unknown as NextRequest, params)).status).toBe(400)
    expect((await POST(postReq({}), params)).status).toBe(400)
    expect((await POST(postReq({ customerId: 'c1', method: 'NAME' }), params)).status).toBe(400)
    expect((await POST(postReq({ customerId: 123 }), params)).status).toBe(400)
  })

  it('returns 404/403 for missing items and other venues', async () => {
    prisma.feedbackItem.findFirst.mockResolvedValue(null)
    expect((await POST(postReq({ customerId: 'c1' }), params)).status).toBe(404)

    prisma.feedbackItem.findFirst.mockResolvedValue(makeRow({ venueId: 'v2' }))
    getServerSession.mockResolvedValue(MANAGER)
    expect((await POST(postReq({ customerId: 'c1' }), params)).status).toBe(403)

    getServerSession.mockResolvedValue(ADMIN)
    expect((await POST(postReq({ customerId: 'c1' }), params)).status).toBe(403)
  })

  it('confirms a customer link after re-validating the target in the same venue', async () => {
    const res = await POST(postReq({ customerId: 'c1', method: 'EMAIL' }), params)
    expect(res.status).toBe(200)
    expect(prisma.customer.findFirst).toHaveBeenCalledWith({
      where: { id: 'c1', venueId: 'v1', deletedAt: null },
      select: { id: true, name: true },
    })
    const data = prisma.feedbackItem.update.mock.calls[0][0].data
    expect(data).toMatchObject({ customerId: 'c1', linkMethod: 'EMAIL' })
    expect(data.history).toEqual([
      expect.objectContaining({ type: 'LINK', note: 'LINKED CUSTOMER: Jane Smith', by: 'u1' }),
    ])
    const body = await res.json()
    expect(body.item.customerId).toBe('c1')
  })

  it('rejects targets that do not exist in this venue', async () => {
    prisma.customer.findFirst.mockResolvedValue(null)
    const customer = await POST(postReq({ customerId: 'c-other-venue' }), params)
    expect(customer.status).toBe(400)
    expect((await customer.json()).error).toBe('UNKNOWN CUSTOMER FOR THIS VENUE')

    prisma.booking.findFirst.mockResolvedValue(null)
    expect((await POST(postReq({ bookingId: 'b-other' }), params)).status).toBe(400)

    prisma.event.findFirst.mockResolvedValue(null)
    expect((await POST(postReq({ eventId: 'e-other' }), params)).status).toBe(400)

    prisma.wooOrder.findFirst.mockResolvedValue(null)
    expect((await POST(postReq({ wooOrderId: 'o-other' }), params)).status).toBe(400)
    expect(prisma.feedbackItem.update).not.toHaveBeenCalled()
  })

  it('confirms booking, event and order links with venue-scoped labels', async () => {
    await POST(
      postReq({ bookingId: 'b1', eventId: 'e1', wooOrderId: 'o1', method: 'MANUAL' }),
      params,
    )
    expect(prisma.booking.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: 'b1', venueId: 'v1', deletedAt: null }) }),
    )
    expect(prisma.event.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: 'e1', venueId: 'v1', deletedAt: null }) }),
    )
    expect(prisma.wooOrder.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: 'o1', venueId: 'v1', deletedAt: null }) }),
    )
    const data = prisma.feedbackItem.update.mock.calls[0][0].data
    expect(data).toMatchObject({ bookingId: 'b1', eventId: 'e1', wooOrderId: 'o1', linkMethod: 'MANUAL' })
    expect(data.history.map((entry: { note: string }) => entry.note)).toEqual([
      'LINKED BOOKING: 2026-12-01 - Jane Smith',
      'LINKED EVENT: Christmas Party - 2026-12-15',
      'LINKED WOO ORDER: #1001 - Jane Smith',
    ])
  })

  it('clears a link and its method when the last link is removed', async () => {
    prisma.feedbackItem.findFirst.mockResolvedValue(
      makeRow({ customerId: 'c1', linkMethod: 'EMAIL', customer: { id: 'c1', name: 'Jane' } }),
    )
    const res = await POST(postReq({ customerId: null }), params)
    expect(res.status).toBe(200)
    const data = prisma.feedbackItem.update.mock.calls[0][0].data
    expect(data).toMatchObject({ customerId: null, linkMethod: null })
    expect(data.history).toEqual([expect.objectContaining({ type: 'LINK', note: 'UNLINKED CUSTOMER' })])
  })

  it('updates only the method when a confirmed target is unchanged, and skips pure no-ops', async () => {
    prisma.feedbackItem.findFirst.mockResolvedValue(makeRow({ customerId: 'c1', linkMethod: 'EMAIL' }))
    const changed = await POST(postReq({ customerId: 'c1', method: 'PHONE' }), params)
    expect(changed.status).toBe(200)
    expect(prisma.feedbackItem.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ linkMethod: 'PHONE' }) }),
    )

    vi.clearAllMocks()
    prisma.feedbackItem.findFirst.mockResolvedValue(makeRow({ customerId: 'c1', linkMethod: 'EMAIL' }))
    const noop = await POST(postReq({ customerId: 'c1' }), params)
    expect(noop.status).toBe(200)
    expect(prisma.feedbackItem.update).not.toHaveBeenCalled()
  })
})
