import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { prisma, getServerSession, guardAccess, canAccess } = vi.hoisted(() => ({
  prisma: {
    feedbackItem: { findFirst: vi.fn(), update: vi.fn() },
    staff: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn() },
    customer: { findMany: vi.fn() },
    booking: { findMany: vi.fn() },
    event: { findMany: vi.fn() },
    wooOrder: { findMany: vi.fn() },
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

import { DELETE, GET, PATCH } from './route'
import { staffHasPermission } from '@/lib/permissions'

const ADMIN = {
  user: { id: 'u1', name: 'Admin User', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
}
const MANAGER = {
  user: { id: 'm1', name: 'Manager User', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
}

const params = { params: { id: 'f1' } }
const getReq = () => ({ nextUrl: new URL('http://localhost/api/admin/feedback/f1') }) as unknown as NextRequest
const patchReq = (body: unknown, req: Record<string, unknown> = {}) =>
  ({
    json: async () => body,
    nextUrl: new URL('http://localhost/api/admin/feedback/f1'),
    ...req,
  }) as unknown as NextRequest
const deleteReq = () => ({ nextUrl: new URL('http://localhost/api/admin/feedback/f1') }) as unknown as NextRequest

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
  vi.mocked(staffHasPermission).mockResolvedValue(true)
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  canAccess.mockResolvedValue(true)
  prisma.feedbackItem.findFirst.mockResolvedValue(makeRow())
  prisma.feedbackItem.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
    makeRow(data),
  )
  prisma.staff.findMany.mockResolvedValue([{ id: 's1', firstName: 'Ana', lastName: 'Lee' }])
  prisma.staff.findFirst.mockResolvedValue({ id: 's2', firstName: 'Sam', lastName: 'Lee' })
  prisma.customer.findMany.mockResolvedValue([])
  prisma.booking.findMany.mockResolvedValue([])
  prisma.event.findMany.mockResolvedValue([])
  prisma.wooOrder.findMany.mockResolvedValue([])
})

describe('GET /api/admin/feedback/[id]', () => {
  it('refuses an item at a venue where the caller lacks feedback.inbox.view', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u1', name: 'Admin', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    prisma.feedbackItem.findFirst.mockResolvedValue(makeRow({ venueId: 'v2' }))
    vi.mocked(staffHasPermission).mockImplementation(async (_staffId, venueId) => venueId === 'v1')
    const res = await GET(getReq(), params)
    expect(res.status).toBe(403)
  })

  it('refuses a PATCH at a venue where the caller lacks feedback.inbox.triage', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u1', name: 'Admin', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    prisma.feedbackItem.findFirst.mockResolvedValue(makeRow({ venueId: 'v2' }))
    vi.mocked(staffHasPermission).mockImplementation(async (_staffId, venueId) => venueId === 'v1')
    const res = await PATCH(patchReq({ note: 'follow up' }), params)
    expect(res.status).toBe(403)
    expect(prisma.feedbackItem.update).not.toHaveBeenCalled()
  })

  it('requires a session and view grant', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(getReq(), params)).status).toBe(401)

    getServerSession.mockResolvedValue(ADMIN)
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(getReq(), params)).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'feedback.inbox.view')
  })

  it('returns 404 for a missing item and 403 for another venue', async () => {
    prisma.feedbackItem.findFirst.mockResolvedValue(null)
    expect((await GET(getReq(), params)).status).toBe(404)

    prisma.feedbackItem.findFirst.mockResolvedValue(makeRow({ venueId: 'v2' }))
    getServerSession.mockResolvedValue(MANAGER)
    expect((await GET(getReq(), params)).status).toBe(403)

    getServerSession.mockResolvedValue(ADMIN)
    expect((await GET(getReq(), params)).status).toBe(403)
  })

  it('returns email payload metadata and loads a soft-deleted item for viewing', async () => {
    const deletedAt = new Date('2026-12-02T00:00:00.000Z')
    prisma.feedbackItem.findFirst.mockResolvedValue(
      makeRow({ deletedAt, payload: { subject: 'Great meal', fromEmail: 'jane@example.com' } }),
    )
    const res = await GET(getReq(), params)
    expect(res.status).toBe(200)
    expect(prisma.feedbackItem.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'f1' } }),
    )
    const body = await res.json()
    expect(body.item.deletedAt).toBe(deletedAt.toISOString())
    expect(body.item.payload).toEqual({ subject: 'Great meal', fromEmail: 'jane@example.com' })
  })

  it('loads confirmable link suggestions from contact columns, assignees and permissions', async () => {
    prisma.customer.findMany.mockResolvedValue([
      { id: 'c1', name: 'Jane', email: 'jane@example.com', phone: null, emailKey: 'jane@example.com', phoneKey: null },
    ])
    prisma.booking.findMany.mockResolvedValue([
      {
        id: 'b1',
        date: new Date('2026-12-01T00:00:00.000Z'),
        contactName: 'Jane',
        contactEmail: 'jane@example.com',
        contactPhone: null,
      },
    ])
    prisma.event.findMany.mockResolvedValue([
      {
        id: 'e1',
        name: 'Party',
        eventDate: new Date('2026-12-15T00:00:00.000Z'),
        contactName: 'Jane',
        contactEmail: null,
        contactPhone: '0215551234',
      },
    ])
    prisma.wooOrder.findMany.mockResolvedValue([
      {
        id: 'o1',
        orderNumber: '1001',
        customerName: 'Jane',
        serviceDate: null,
        createdAt: new Date('2026-12-03T00:00:00.000Z'),
        customerEmail: 'jane@example.com',
        customerPhone: null,
      },
    ])
    canAccess.mockImplementation(async (_session: unknown, _req: unknown, key: string) =>
      key !== 'feedback.inbox.respond',
    )

    const res = await GET(getReq(), params)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(prisma.booking.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ venueId: 'v1', deletedAt: null }) }),
    )
    expect(body.suggestions.map((s: { kind: string; id: string }) => `${s.kind}:${s.id}`)).toEqual([
      'CUSTOMER:c1',
      'BOOKING:b1',
      'WOO_ORDER:o1',
    ])
    expect(body.assignees).toEqual([{ id: 's1', name: 'Ana Lee' }])
    expect(body.transitions).toContain('TRIAGED')
    expect(body.permissions).toEqual({
      canTriage: true,
      canRespond: false,
      canManageRequests: true,
    })
    expect(body.item.id).toBe('f1')
  })
})

describe('PATCH /api/admin/feedback/[id]', () => {
  it('requires a session, valid shape and a recognised change', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await PATCH(patchReq({ note: 'x' }), params)).status).toBe(401)

    getServerSession.mockResolvedValue(ADMIN)
    expect((await PATCH({ json: async () => null } as unknown as NextRequest, params)).status).toBe(400)
    expect((await PATCH(patchReq({}), params)).status).toBe(400)
    expect((await PATCH(patchReq({ status: 'NOPE' }), params)).status).toBe(400)
    expect(prisma.feedbackItem.update).not.toHaveBeenCalled()
  })

  it('separates triage and response permissions', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const triage = await PATCH(patchReq({ note: 'Called guest' }), params)
    expect(triage.status).toBe(403)
    expect(guardAccess).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), 'feedback.inbox.triage')

    const respond = await PATCH(patchReq({ response: 'Thanks for the feedback' }), params)
    expect(respond.status).toBe(403)
    expect(guardAccess).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), 'feedback.inbox.respond')

    guardAccess.mockResolvedValue(null)
    const log = await PATCH(patchReq({ response: 'Thanks for the feedback' }), params)
    expect(log.status).toBe(200)
    // Logging a response updates status to RESPONDED and appends both entries.
    const data = prisma.feedbackItem.update.mock.calls[0][0].data
    expect(data.status).toBe('RESPONDED')
    expect(data.history).toEqual([
      expect.objectContaining({ type: 'STATUS', from: 'NEW', to: 'RESPONDED', by: 'u1', byName: 'Admin User' }),
      expect.objectContaining({ type: 'RESPONSE', note: 'Thanks for the feedback', by: 'u1' }),
    ])
  })

  it('enforces venue scope on writes and returns 404 for missing items', async () => {
    prisma.feedbackItem.findFirst.mockResolvedValue(null)
    expect((await PATCH(patchReq({ note: 'x' }), params)).status).toBe(404)

    prisma.feedbackItem.findFirst.mockResolvedValue(makeRow({ venueId: 'v2' }))
    getServerSession.mockResolvedValue(MANAGER)
    expect((await PATCH(patchReq({ note: 'x' }), params)).status).toBe(403)
    expect(prisma.feedbackItem.update).not.toHaveBeenCalled()
  })

  it('refuses invalid status transitions with 409', async () => {
    prisma.feedbackItem.findFirst.mockResolvedValue(makeRow({ status: 'TRIAGED' }))
    const res = await PATCH(patchReq({ status: 'NEW' }), params)
    expect(res.status).toBe(409)
    expect((await res.json()).error).toContain('CANNOT MOVE FEEDBACK FROM TRIAGED TO NEW')
    expect(prisma.feedbackItem.update).not.toHaveBeenCalled()
  })

  it('allows a valid status transition and treats a same-status patch as a no-op', async () => {
    const res = await PATCH(patchReq({ status: 'TRIAGED' }), params)
    expect(res.status).toBe(200)
    expect(prisma.feedbackItem.update.mock.calls[0][0].data).toMatchObject({ status: 'TRIAGED' })
    expect(prisma.feedbackItem.update.mock.calls[0][0].data.history[0]).toMatchObject({
      type: 'STATUS',
      from: 'NEW',
      to: 'TRIAGED',
    })

    vi.clearAllMocks()
    prisma.feedbackItem.findFirst.mockResolvedValue(makeRow({ status: 'NEW' }))
    const noop = await PATCH(patchReq({ status: 'NEW' }), params)
    expect(noop.status).toBe(200)
    expect(prisma.feedbackItem.update).not.toHaveBeenCalled()
  })

  it('validates and updates assignee, due date, risk flag and notes', async () => {
    const res = await PATCH(
      patchReq({
        assigneeId: 's2',
        dueAt: '2026-12-24',
        riskFlag: true,
        riskReason: 'broken glass',
        note: 'Called the guest',
      }),
      params,
    )
    expect(res.status).toBe(200)
    expect(prisma.staff.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 's2', venueId: 'v1', deletedAt: null }),
      }),
    )
    const data = prisma.feedbackItem.update.mock.calls[0][0].data
    expect(data).toMatchObject({
      assigneeId: 's2',
      dueAt: new Date('2026-12-24T00:00:00.000Z'),
      riskFlag: true,
      riskReason: 'CUSTOMER ALLEGATION - BROKEN GLASS (NOT CONFIRMED)',
    })
    expect(data.history.map((entry: { type: string }) => entry.type)).toEqual([
      'ASSIGNED',
      'DUE',
      'RISK',
      'NOTE',
    ])
    expect(data.history[0]).toMatchObject({ from: 'UNASSIGNED', to: 'Sam Lee' })
    expect(data.history[1]).toMatchObject({ dueAt: '2026-12-24' })
    expect(data.history[3]).toMatchObject({ note: 'Called the guest' })
  })

  it('rejects unknown assignees, bad due dates and empty notes', async () => {
    prisma.staff.findFirst.mockResolvedValue(null)
    expect((await PATCH(patchReq({ assigneeId: 'nope' }), params)).status).toBe(400)

    expect((await PATCH(patchReq({ assigneeId: 123 }), params)).status).toBe(400)
    expect((await PATCH(patchReq({ dueAt: 'never' }), params)).status).toBe(400)
    expect((await PATCH(patchReq({ dueAt: 123 }), params)).status).toBe(400)
    expect((await PATCH(patchReq({ riskFlag: 'yes' }), params)).status).toBe(400)
    expect((await PATCH(patchReq({ note: '   ' }), params)).status).toBe(400)
    expect((await PATCH(patchReq({ response: '   ' }), params)).status).toBe(400)
    expect(prisma.feedbackItem.update).not.toHaveBeenCalled()
  })

  it('clears the risk flag with an unconfirmed-incident history note', async () => {
    prisma.feedbackItem.findFirst.mockResolvedValue(
      makeRow({ riskFlag: true, riskReason: 'CUSTOMER ALLEGATION - ILLNESS (NOT CONFIRMED)' }),
    )
    await PATCH(patchReq({ riskFlag: false }), params)
    const data = prisma.feedbackItem.update.mock.calls[0][0].data
    expect(data).toMatchObject({ riskFlag: false, riskReason: null })
    expect(data.history[0]).toMatchObject({
      type: 'RISK',
      to: 'CLEARED',
      note: 'RISK FLAG CLEARED (NOT A CONFIRMED INCIDENT)',
    })
  })

  it('raises and closes feedback follow-ups in the history log', async () => {
    const raised = await PATCH(
      patchReq({ followUp: { note: 'Call the guest', dueAt: '2026-12-24' } }),
      params,
    )
    expect(raised.status).toBe(200)
    const followEntry = prisma.feedbackItem.update.mock.calls[0][0].data.history[0]
    expect(followEntry).toMatchObject({ type: 'FOLLOW_UP', note: 'Call the guest', dueAt: '2026-12-24' })
    expect(followEntry.followUpId).toEqual(expect.any(String))

    vi.clearAllMocks()
    prisma.feedbackItem.findFirst.mockResolvedValue(
      makeRow({
        history: [
          {
            at: '2026-12-02T00:00:00.000Z',
            type: 'FOLLOW_UP',
            by: 'u1',
            followUpId: 'f-up-1',
            note: 'Call the guest',
            dueAt: '2026-12-05',
          },
        ],
      }),
    )
    prisma.feedbackItem.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
      makeRow(data),
    )
    await PATCH(patchReq({ closeFollowUpId: 'f-up-1' }), params)
    const closeEntry = prisma.feedbackItem.update.mock.calls[0][0].data.history[1]
    expect(closeEntry).toMatchObject({ type: 'FOLLOW_UP_CLOSED', followUpId: 'f-up-1' })
  })

  it('rejects malformed or unknown follow-up operations', async () => {
    expect((await PATCH(patchReq({ followUp: null }), params)).status).toBe(400)
    expect((await PATCH(patchReq({ followUp: { note: ' ' } }), params)).status).toBe(400)
    expect((await PATCH(patchReq({ followUp: { note: 'x', dueAt: 'bad' } }), params)).status).toBe(400)
    expect((await PATCH(patchReq({ closeFollowUpId: 'missing' }), params)).status).toBe(400)
    expect((await PATCH(patchReq({ closeFollowUpId: '' }), params)).status).toBe(400)
    expect(prisma.feedbackItem.update).not.toHaveBeenCalled()
  })

  it('keeps an archived item archived when a response is still recorded', async () => {
    prisma.feedbackItem.findFirst.mockResolvedValue(makeRow({ status: 'ARCHIVED' }))
    const res = await PATCH(patchReq({ response: 'Replied on Google' }), params)
    expect(res.status).toBe(200)
    const data = prisma.feedbackItem.update.mock.calls[0][0].data
    expect(data.status).toBeUndefined()
    expect(data.history).toEqual([expect.objectContaining({ type: 'RESPONSE' })])
  })

  it('restores a soft-deleted item by clearing deletedAt and appending history', async () => {
    const deletedAt = new Date('2026-12-02T00:00:00.000Z')
    prisma.feedbackItem.findFirst.mockResolvedValue(makeRow({ deletedAt }))
    const res = await PATCH(patchReq({ action: 'RESTORE' }), params)
    expect(res.status).toBe(200)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'feedback.inbox.triage')
    expect(prisma.feedbackItem.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'f1' } }))
    const data = prisma.feedbackItem.update.mock.calls[0][0].data
    expect(data.deletedAt).toBeNull()
    expect(data.history).toEqual([
      expect.objectContaining({ type: 'RESTORED', by: 'u1', note: 'RESTORED FROM DELETED' }),
    ])
    const body = await res.json()
    expect(body.item.deletedAt).toBeNull()
  })

  it('validates the restore action and leaves non-deleted items untouched', async () => {
    expect((await PATCH(patchReq({ action: 'ARCHIVE' }), params)).status).toBe(400)
    expect((await PATCH(patchReq({ action: 'RESTORE', note: 'x' }), params)).status).toBe(400)

    prisma.feedbackItem.findFirst.mockResolvedValue(makeRow())
    const noop = await PATCH(patchReq({ action: 'RESTORE' }), params)
    expect(noop.status).toBe(200)
    expect(prisma.feedbackItem.update).not.toHaveBeenCalled()
  })

  it('requires the triage grant to restore and keeps ordinary edits off deleted items', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await PATCH(patchReq({ action: 'RESTORE' }), params)).status).toBe(403)

    guardAccess.mockResolvedValue(null)
    await PATCH(patchReq({ note: 'x' }), params)
    expect(prisma.feedbackItem.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'f1', deletedAt: null } }),
    )
  })
})

describe('DELETE /api/admin/feedback/[id]', () => {
  it('requires the triage grant and venue scope, then soft-deletes with history', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await DELETE(deleteReq(), params)).status).toBe(401)

    getServerSession.mockResolvedValue(ADMIN)
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await DELETE(deleteReq(), params)).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'feedback.inbox.triage')

    guardAccess.mockResolvedValue(null)
    prisma.feedbackItem.findFirst.mockResolvedValue(null)
    expect((await DELETE(deleteReq(), params)).status).toBe(404)

    prisma.feedbackItem.findFirst.mockResolvedValue(makeRow({ venueId: 'v2' }))
    getServerSession.mockResolvedValue(MANAGER)
    expect((await DELETE(deleteReq(), params)).status).toBe(403)

    getServerSession.mockResolvedValue(ADMIN)
    prisma.feedbackItem.findFirst.mockResolvedValue(makeRow())
    const res = await DELETE(deleteReq(), params)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, id: 'f1' })
    const data = prisma.feedbackItem.update.mock.calls[0][0].data
    expect(data.deletedAt).toBeInstanceOf(Date)
    expect(data.history[0]).toMatchObject({ type: 'DELETED', by: 'u1' })
  })
})
