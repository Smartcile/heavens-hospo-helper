import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { NextRequest } from 'next/server'
import { PATCH } from '@/app/api/admin/swiftpos/dockets/status/route'
import { DOCKET_LINE_KEY_MAX_LENGTH, DOCKET_TRANSACTION_ID_MAX_LENGTH } from '@/lib/swiftpos-dockets'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    venue: { findUnique: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
    staffPermission: { findUnique: vi.fn() },
    swiftPosDocketLineState: {
      findUnique: vi.fn(),
      update: vi.fn(),
      upsert: vi.fn(),
    },
    swiftPosDocketHold: {
      findUnique: vi.fn(),
      update: vi.fn(),
      upsert: vi.fn(),
    },
  },
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))

function session(role: 'ADMIN' | 'MANAGER', homeVenueId: string, availableVenueIds: string[]) {
  return {
    user: {
      id: 'staff-1',
      role,
      venueId: homeVenueId,
      availableVenueIds,
    },
  }
}

function request(
  path: string,
  body: unknown,
  cookies?: Record<string, string>,
): NextRequest {
  return {
    nextUrl: new URL(`http://localhost${path}`),
    cookies: {
      get: (name: string) => (cookies?.[name] ? { value: cookies[name] } : undefined),
    },
    json: async () => body,
  } as unknown as NextRequest
}

const url = '/api/admin/swiftpos/dockets/status'
const validBody = {
  venueId: 'A',
  source: 'OPEN_TABLE',
  transactionId: 9001,
  lineKey: 1,
  status: 'READY',
}

beforeEach(() => {
  vi.clearAllMocks()
  globalThis.fetch = vi.fn() as unknown as typeof fetch
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
  mocks.prisma.venue.findUnique.mockResolvedValue({ id: 'A' })
  mocks.prisma.staff.findUnique.mockResolvedValue({
    role: 'MANAGER',
    restricted: true,
    permissions: [
      { permissionKey: 'orders.orders.view' },
      { permissionKey: 'orders.orders.status' },
    ],
    accessRoles: [],
  })
  mocks.prisma.staff.findMany.mockResolvedValue([
    { id: 'staff-1', firstName: 'JANE', lastName: 'COOK' },
  ])
  mocks.prisma.swiftPosDocketLineState.findUnique.mockResolvedValue(null)
  mocks.prisma.swiftPosDocketLineState.update.mockResolvedValue({ id: 'row-1' })
  mocks.prisma.swiftPosDocketLineState.upsert.mockResolvedValue({
    status: 'READY',
    statusAt: new Date('2026-12-16T10:00:00.000Z'),
  })
  mocks.prisma.swiftPosDocketHold.findUnique.mockResolvedValue(null)
  mocks.prisma.swiftPosDocketHold.update.mockResolvedValue({ id: 'hold-1' })
  mocks.prisma.swiftPosDocketHold.upsert.mockResolvedValue({
    heldAt: new Date('2026-12-16T10:00:00.000Z'),
    heldById: 'staff-1',
  })
})

describe('PATCH /api/admin/swiftpos/dockets/status', () => {
  it('returns 401 without a session', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    const res = await PATCH(request(url, validBody))
    expect(res.status).toBe(401)
    expect(mocks.prisma.swiftPosDocketLineState.upsert).not.toHaveBeenCalled()
  })

  it('requires orders.orders.status for a restricted manager', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A']))
    mocks.prisma.staff.findUnique.mockResolvedValue({
      role: 'MANAGER',
      restricted: true,
      permissions: [],
      accessRoles: [],
    })

    const res = await PATCH(request(url, validBody))
    expect(res.status).toBe(403)
    expect(mocks.prisma.staff.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'staff-1' },
        select: expect.objectContaining({
          permissions: expect.objectContaining({
            where: expect.objectContaining({ venueId: 'A', deletedAt: null }),
          }),
        }),
      }),
    )
    expect(mocks.prisma.swiftPosDocketLineState.upsert).not.toHaveBeenCalled()
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('validates source, ids, key caps and status', async () => {
    const cases: Array<{ body: Record<string, unknown>; message: string }> = [
      { body: { ...validBody, source: 'NOPE' }, message: 'UNKNOWN DOCKET SOURCE' },
      { body: { ...validBody, transactionId: '' }, message: 'MISSING TRANSACTION ID' },
      {
        body: { ...validBody, transactionId: 'x'.repeat(DOCKET_TRANSACTION_ID_MAX_LENGTH + 1) },
        message: `TRANSACTION ID TOO LONG (MAX ${DOCKET_TRANSACTION_ID_MAX_LENGTH} CHARACTERS)`,
      },
      { body: { ...validBody, lineKey: '  ' }, message: 'MISSING LINE KEY' },
      {
        body: { ...validBody, lineKey: 'y'.repeat(DOCKET_LINE_KEY_MAX_LENGTH + 1) },
        message: `LINE KEY TOO LONG (MAX ${DOCKET_LINE_KEY_MAX_LENGTH} CHARACTERS)`,
      },
      { body: { ...validBody, status: 'BURNED' }, message: 'UNKNOWN KITCHEN STATUS' },
    ]
    for (const entry of cases) {
      const res = await PATCH(request(url, entry.body))
      expect(res.status).toBe(400)
      expect((await res.json()).error).toBe(entry.message)
    }
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
    expect(mocks.prisma.swiftPosDocketLineState.upsert).not.toHaveBeenCalled()
  })

  it('accepts boundary-length ids after trimming and rejects one character more', async () => {
    const transactionId = 't'.repeat(DOCKET_TRANSACTION_ID_MAX_LENGTH)
    const lineKey = 'l'.repeat(DOCKET_LINE_KEY_MAX_LENGTH)

    const ok = await PATCH(
      request(url, {
        ...validBody,
        transactionId: `  ${transactionId}  `,
        lineKey: ` ${lineKey} `,
      }),
    )
    expect(ok.status).toBe(200)
    expect(mocks.prisma.swiftPosDocketLineState.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          venueId_source_transactionId_lineKey: {
            venueId: 'A',
            source: 'OPEN_TABLE',
            transactionId,
            lineKey,
          },
        },
      }),
    )

    const tooLongTxn = await PATCH(
      request(url, { ...validBody, transactionId: `${transactionId}x` }),
    )
    expect(tooLongTxn.status).toBe(400)
    const tooLongLine = await PATCH(
      request(url, { ...validBody, lineKey: `${lineKey}x` }),
    )
    expect(tooLongLine.status).toBe(400)
  })

  it('upserts (revives) a line state with who/when and never calls the vendor', async () => {
    const res = await PATCH(request(url, validBody))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toEqual({
      source: 'OPEN_TABLE',
      transactionId: '9001',
      lineKey: '1',
      status: 'READY',
      statusAt: '2026-12-16T10:00:00.000Z',
      byName: 'JANE COOK',
    })
    expect(mocks.prisma.swiftPosDocketLineState.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          venueId_source_transactionId_lineKey: {
            venueId: 'A',
            source: 'OPEN_TABLE',
            transactionId: '9001',
            lineKey: '1',
          },
        },
        create: expect.objectContaining({
          venueId: 'A',
          source: 'OPEN_TABLE',
          transactionId: '9001',
          lineKey: '1',
          status: 'READY',
          statusById: 'staff-1',
        }),
        update: expect.objectContaining({
          status: 'READY',
          statusById: 'staff-1',
          deletedAt: null,
        }),
      }),
    )
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('revives a soft-deleted row and converts numeric ids to strings', async () => {
    mocks.prisma.swiftPosDocketLineState.findUnique.mockResolvedValue({
      id: 'row-1',
      status: 'PENDING',
      statusAt: null,
      statusById: null,
      deletedAt: new Date('2026-12-16T09:00:00.000Z'),
    })
    mocks.prisma.swiftPosDocketLineState.upsert.mockResolvedValue({
      status: 'COOKING',
      statusAt: new Date('2026-12-16T10:05:00.000Z'),
    })

    const res = await PATCH(
      request(url, {
        venueId: 'A',
        source: 'STRAIGHT',
        transactionId: 9123456789,
        lineKey: 7,
        status: 'COOKING',
      }),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toMatchObject({
      source: 'STRAIGHT',
      transactionId: '9123456789',
      lineKey: '7',
      status: 'COOKING',
      byName: 'JANE COOK',
    })
    expect(mocks.prisma.swiftPosDocketLineState.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          venueId_source_transactionId_lineKey: {
            venueId: 'A',
            source: 'STRAIGHT',
            transactionId: '9123456789',
            lineKey: '7',
          },
        },
        update: expect.objectContaining({ deletedAt: null }),
      }),
    )
  })

  it('keeps the existing timestamp/actor on a same-status repeat (no-op)', async () => {
    mocks.prisma.swiftPosDocketLineState.findUnique.mockResolvedValue({
      id: 'row-1',
      status: 'READY',
      statusAt: new Date('2026-12-16T09:30:00.000Z'),
      statusById: 'staff-2',
      deletedAt: null,
    })
    mocks.prisma.staff.findMany.mockResolvedValue([
      { id: 'staff-2', firstName: 'SAM', lastName: 'CHEF' },
    ])

    const res = await PATCH(request(url, validBody))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toMatchObject({
      status: 'READY',
      statusAt: '2026-12-16T09:30:00.000Z',
      byName: 'SAM CHEF',
    })
    expect(mocks.prisma.swiftPosDocketLineState.upsert).not.toHaveBeenCalled()
    expect(mocks.prisma.swiftPosDocketLineState.update).not.toHaveBeenCalled()
  })

  it('soft-deletes a live row when PENDING undoes the status', async () => {
    mocks.prisma.swiftPosDocketLineState.findUnique.mockResolvedValue({
      id: 'row-1',
      status: 'COOKING',
      statusAt: new Date('2026-12-16T09:30:00.000Z'),
      statusById: 'staff-1',
      deletedAt: null,
    })

    const res = await PATCH(
      request(url, { ...validBody, source: 'STRAIGHT', status: 'PENDING' }),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toMatchObject({ status: 'PENDING', statusAt: null, byName: null })
    expect(mocks.prisma.swiftPosDocketLineState.update).toHaveBeenCalledWith({
      where: { id: 'row-1' },
      data: {
        status: 'PENDING',
        statusAt: null,
        statusById: null,
        deletedAt: expect.any(Date),
      },
    })
    expect(mocks.prisma.swiftPosDocketLineState.upsert).not.toHaveBeenCalled()
  })

  it('treats PENDING with no live row as a no-op', async () => {
    const res = await PATCH(request(url, { ...validBody, status: 'PENDING' }))
    expect(res.status).toBe(200)
    expect((await res.json()).status).toBe('PENDING')
    expect(mocks.prisma.swiftPosDocketLineState.update).not.toHaveBeenCalled()
    expect(mocks.prisma.swiftPosDocketLineState.upsert).not.toHaveBeenCalled()
  })

  it('scopes the venue (manager cannot write another venue; admin venue must be accessible)', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A', 'B']))
    const wrong = await PATCH(
      request(url, { ...validBody, venueId: 'B' }, { 'admin-active-venue': 'A' }),
    )
    expect(wrong.status).toBe(403)
    expect(mocks.prisma.swiftPosDocketLineState.upsert).not.toHaveBeenCalled()

    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A']))
    const inaccessible = await PATCH(request(url, { ...validBody, venueId: 'C' }))
    expect(inaccessible.status).toBe(403)
    expect(mocks.prisma.swiftPosDocketLineState.upsert).not.toHaveBeenCalled()
  })

  it('uses the manager active venue when it matches the body venue', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A', 'B']))
    mocks.prisma.venue.findUnique.mockResolvedValue({ id: 'B' })

    const res = await PATCH(
      request(url, { ...validBody, venueId: 'B' }, { 'admin-active-venue': 'B' }),
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.venue.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'B' } }),
    )
    expect(mocks.prisma.swiftPosDocketLineState.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          venueId_source_transactionId_lineKey: expect.objectContaining({ venueId: 'B' }),
        },
      }),
    )
  })

  it('returns 404 when the venue does not exist', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(null)
    const res = await PATCH(request(url, validBody))
    expect(res.status).toBe(404)
    expect(mocks.prisma.swiftPosDocketLineState.findUnique).not.toHaveBeenCalled()
  })

  it('retries a concurrent-create P2002 upsert once as an update and returns 200 (#415)', async () => {
    mocks.prisma.swiftPosDocketLineState.upsert.mockRejectedValueOnce(
      Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }),
    )
    mocks.prisma.swiftPosDocketLineState.update.mockResolvedValueOnce({
      status: 'READY',
      statusAt: new Date('2026-12-16T10:00:00.000Z'),
    })

    const res = await PATCH(request(url, validBody))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toEqual({
      source: 'OPEN_TABLE',
      transactionId: '9001',
      lineKey: '1',
      status: 'READY',
      statusAt: '2026-12-16T10:00:00.000Z',
      byName: 'JANE COOK',
    })
    expect(mocks.prisma.swiftPosDocketLineState.update).toHaveBeenCalledWith({
      where: {
        venueId_source_transactionId_lineKey: {
          venueId: 'A',
          source: 'OPEN_TABLE',
          transactionId: '9001',
          lineKey: '1',
        },
      },
      data: expect.objectContaining({
        status: 'READY',
        statusById: 'staff-1',
        deletedAt: null,
      }),
      select: { status: true, statusAt: true },
    })
  })

  it('returns 409 when the P2002 retry-as-update also fails (#415)', async () => {
    mocks.prisma.swiftPosDocketLineState.upsert.mockRejectedValueOnce(
      Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }),
    )
    mocks.prisma.swiftPosDocketLineState.update.mockRejectedValueOnce(new Error('retry failed'))

    const res = await PATCH(request(url, validBody))
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(body.error).toBe('STATUS CHANGED — TRY AGAIN')
    expect(res.headers.get('cache-control')).toContain('no-store')
  })

  it('does not swallow a non-P2002 upsert failure', async () => {
    mocks.prisma.swiftPosDocketLineState.upsert.mockRejectedValueOnce(new Error('db down'))

    await expect(PATCH(request(url, validBody))).rejects.toThrow('db down')
    expect(mocks.prisma.swiftPosDocketLineState.update).not.toHaveBeenCalled()
  })
})

describe('PATCH /api/admin/swiftpos/dockets/status — holds (#464)', () => {
  const lineHoldBody = {
    venueId: 'A',
    action: 'HOLD',
    target: 'LINE',
    source: 'OPEN_TABLE',
    transactionId: 9001,
    lineKey: 1,
  }
  const ticketHoldBody = {
    venueId: 'A',
    action: 'HOLD',
    target: 'TICKET',
    source: 'STRAIGHT',
    transactionId: 501,
  }
  const heldAtIso = '2026-12-16T10:00:00.000Z'

  it('HOLD on a LINE upserts a hold-only row and never writes the status fields', async () => {
    mocks.prisma.swiftPosDocketLineState.findUnique.mockResolvedValue({
      id: 'row-1',
      status: 'READY',
      heldAt: null,
      heldById: null,
      deletedAt: null,
    })
    mocks.prisma.swiftPosDocketLineState.upsert.mockResolvedValue({
      heldAt: new Date(heldAtIso),
      heldById: 'staff-1',
    })

    const res = await PATCH(request(url, lineHoldBody))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(body).toEqual({
      action: 'HOLD',
      target: 'LINE',
      source: 'OPEN_TABLE',
      transactionId: '9001',
      lineKey: '1',
      held: true,
      heldAt: heldAtIso,
      byName: 'JANE COOK',
    })
    expect(mocks.prisma.swiftPosDocketLineState.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          venueId_source_transactionId_lineKey: {
            venueId: 'A',
            source: 'OPEN_TABLE',
            transactionId: '9001',
            lineKey: '1',
          },
        },
        create: expect.objectContaining({
          venueId: 'A',
          source: 'OPEN_TABLE',
          transactionId: '9001',
          lineKey: '1',
          status: 'PENDING',
          heldById: 'staff-1',
        }),
        update: expect.objectContaining({ heldById: 'staff-1', deletedAt: null }),
      }),
    )
    const updateArg =
      mocks.prisma.swiftPosDocketLineState.upsert.mock.calls.at(-1)?.[0]?.update
    expect(updateArg).not.toHaveProperty('status')
    expect(updateArg).not.toHaveProperty('statusAt')
    expect(updateArg).not.toHaveProperty('statusById')
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('HOLD on an already-held LINE is a no-op that keeps the original stamp and actor', async () => {
    mocks.prisma.swiftPosDocketLineState.findUnique.mockResolvedValue({
      id: 'row-1',
      status: 'PENDING',
      heldAt: new Date('2026-12-16T09:30:00.000Z'),
      heldById: 'staff-2',
      deletedAt: null,
    })
    mocks.prisma.staff.findMany.mockResolvedValue([
      { id: 'staff-2', firstName: 'SAM', lastName: 'CHEF' },
    ])

    const res = await PATCH(request(url, lineHoldBody))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      action: 'HOLD',
      held: true,
      heldAt: '2026-12-16T09:30:00.000Z',
      byName: 'SAM CHEF',
    })
    expect(mocks.prisma.swiftPosDocketLineState.upsert).not.toHaveBeenCalled()
    expect(mocks.prisma.swiftPosDocketLineState.update).not.toHaveBeenCalled()
  })

  it('UNHOLD on a LINE with an active status clears only the hold fields', async () => {
    mocks.prisma.swiftPosDocketLineState.findUnique.mockResolvedValue({
      id: 'row-1',
      status: 'READY',
      heldAt: new Date(heldAtIso),
      heldById: 'staff-1',
      deletedAt: null,
    })

    const res = await PATCH(request(url, { ...lineHoldBody, action: 'UNHOLD' }))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      action: 'UNHOLD',
      target: 'LINE',
      lineKey: '1',
      held: false,
      heldAt: null,
      byName: null,
    })
    expect(mocks.prisma.swiftPosDocketLineState.update).toHaveBeenCalledWith({
      where: { id: 'row-1' },
      data: { heldAt: null, heldById: null },
    })
    expect(mocks.prisma.swiftPosDocketLineState.update).toHaveBeenCalledTimes(1)
  })

  it('UNHOLD on a hold-only (PENDING status) LINE soft-deletes the row', async () => {
    mocks.prisma.swiftPosDocketLineState.findUnique.mockResolvedValue({
      id: 'row-1',
      status: 'PENDING',
      heldAt: new Date(heldAtIso),
      heldById: 'staff-1',
      deletedAt: null,
    })

    const res = await PATCH(request(url, { ...lineHoldBody, action: 'UNHOLD' }))
    expect(res.status).toBe(200)
    expect(mocks.prisma.swiftPosDocketLineState.update).toHaveBeenCalledWith({
      where: { id: 'row-1' },
      data: { heldAt: null, heldById: null, deletedAt: expect.any(Date) },
    })
  })

  it('UNHOLD with no live hold is a no-op', async () => {
    const res = await PATCH(request(url, { ...lineHoldBody, action: 'UNHOLD' }))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ held: false, heldAt: null, byName: null })
    expect(mocks.prisma.swiftPosDocketLineState.update).not.toHaveBeenCalled()
    expect(mocks.prisma.swiftPosDocketLineState.upsert).not.toHaveBeenCalled()
  })

  it('PENDING status undo on a held line keeps the row live with PENDING status', async () => {
    mocks.prisma.swiftPosDocketLineState.findUnique.mockResolvedValue({
      id: 'row-1',
      status: 'COOKING',
      statusAt: new Date('2026-12-16T09:30:00.000Z'),
      statusById: 'staff-1',
      heldAt: new Date(heldAtIso),
      deletedAt: null,
    })

    const res = await PATCH(request(url, { ...validBody, status: 'PENDING' }))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ status: 'PENDING', statusAt: null, byName: null })
    expect(mocks.prisma.swiftPosDocketLineState.update).toHaveBeenCalledWith({
      where: { id: 'row-1' },
      data: { status: 'PENDING', statusAt: null, statusById: null },
    })
    expect(mocks.prisma.swiftPosDocketLineState.upsert).not.toHaveBeenCalled()
  })

  it('a status write keeps the hold fields untouched (update never clears heldAt)', async () => {
    mocks.prisma.swiftPosDocketLineState.findUnique.mockResolvedValue({
      id: 'row-1',
      status: 'COOKING',
      statusAt: new Date('2026-12-16T09:30:00.000Z'),
      statusById: 'staff-1',
      heldAt: new Date(heldAtIso),
      deletedAt: null,
    })

    const res = await PATCH(request(url, validBody))
    expect(res.status).toBe(200)
    const updateArg =
      mocks.prisma.swiftPosDocketLineState.upsert.mock.calls.at(-1)?.[0]?.update
    expect(updateArg).not.toHaveProperty('heldAt')
    expect(updateArg).not.toHaveProperty('heldById')
  })

  it('HOLD on a TICKET upserts a SwiftPosDocketHold row', async () => {
    const res = await PATCH(request(url, ticketHoldBody))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      action: 'HOLD',
      target: 'TICKET',
      source: 'STRAIGHT',
      transactionId: '501',
      held: true,
      heldAt: heldAtIso,
      byName: 'JANE COOK',
    })
    expect(mocks.prisma.swiftPosDocketHold.upsert).toHaveBeenCalledWith({
      where: {
        venueId_source_transactionId: {
          venueId: 'A',
          source: 'STRAIGHT',
          transactionId: '501',
        },
      },
      create: expect.objectContaining({
        venueId: 'A',
        source: 'STRAIGHT',
        transactionId: '501',
        heldById: 'staff-1',
      }),
      update: expect.objectContaining({ heldById: 'staff-1', deletedAt: null }),
      select: { heldAt: true, heldById: true },
    })
    expect(mocks.prisma.swiftPosDocketLineState.upsert).not.toHaveBeenCalled()
  })

  it('HOLD on an already-held TICKET is a no-op that keeps the original stamp', async () => {
    mocks.prisma.swiftPosDocketHold.findUnique.mockResolvedValue({
      id: 'hold-1',
      heldAt: new Date('2026-12-16T09:30:00.000Z'),
      heldById: 'staff-2',
      deletedAt: null,
    })
    mocks.prisma.staff.findMany.mockResolvedValue([
      { id: 'staff-2', firstName: 'SAM', lastName: 'CHEF' },
    ])

    const res = await PATCH(request(url, ticketHoldBody))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      held: true,
      heldAt: '2026-12-16T09:30:00.000Z',
      byName: 'SAM CHEF',
    })
    expect(mocks.prisma.swiftPosDocketHold.upsert).not.toHaveBeenCalled()
    expect(mocks.prisma.swiftPosDocketHold.update).not.toHaveBeenCalled()
  })

  it('UNHOLD on a TICKET soft-deletes the live hold row; no live row is a no-op', async () => {
    mocks.prisma.swiftPosDocketHold.findUnique.mockResolvedValue({
      id: 'hold-1',
      heldAt: new Date(heldAtIso),
      heldById: 'staff-1',
      deletedAt: null,
    })
    const res = await PATCH(request(url, { ...ticketHoldBody, action: 'UNHOLD' }))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ action: 'UNHOLD', held: false, heldAt: null })
    expect(mocks.prisma.swiftPosDocketHold.update).toHaveBeenCalledWith({
      where: { id: 'hold-1' },
      data: { deletedAt: expect.any(Date) },
    })

    mocks.prisma.swiftPosDocketHold.update.mockClear()
    mocks.prisma.swiftPosDocketHold.findUnique.mockResolvedValue(null)
    const noop = await PATCH(request(url, { ...ticketHoldBody, action: 'UNHOLD' }))
    expect(noop.status).toBe(200)
    expect(await noop.json()).toMatchObject({ held: false, heldAt: null, byName: null })
    expect(mocks.prisma.swiftPosDocketHold.update).not.toHaveBeenCalled()
  })

  it('validates target, line key and action before touching the database', async () => {
    const cases: Array<{ body: Record<string, unknown>; message: string }> = [
      { body: { ...lineHoldBody, action: 'FLIP' }, message: 'UNKNOWN DOCKET ACTION' },
      { body: { ...lineHoldBody, target: 'TABLE' }, message: 'UNKNOWN HOLD TARGET' },
      { body: { ...lineHoldBody, target: undefined }, message: 'UNKNOWN HOLD TARGET' },
      { body: { ...lineHoldBody, lineKey: '  ' }, message: 'MISSING LINE KEY' },
      {
        body: { ...lineHoldBody, lineKey: 'y'.repeat(DOCKET_LINE_KEY_MAX_LENGTH + 1) },
        message: `LINE KEY TOO LONG (MAX ${DOCKET_LINE_KEY_MAX_LENGTH} CHARACTERS)`,
      },
    ]
    for (const entry of cases) {
      const res = await PATCH(request(url, entry.body))
      expect(res.status).toBe(400)
      expect((await res.json()).error).toBe(entry.message)
    }
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
    expect(mocks.prisma.swiftPosDocketLineState.upsert).not.toHaveBeenCalled()
    expect(mocks.prisma.swiftPosDocketHold.upsert).not.toHaveBeenCalled()
  })

  it('requires orders.orders.status and scopes the venue for hold actions too', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A']))
    mocks.prisma.staff.findUnique.mockResolvedValue({
      role: 'MANAGER',
      restricted: true,
      permissions: [{ permissionKey: 'orders.orders.view' }],
      accessRoles: [],
    })
    const denied = await PATCH(request(url, lineHoldBody))
    expect(denied.status).toBe(403)
    expect(mocks.prisma.swiftPosDocketHold.upsert).not.toHaveBeenCalled()

    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A', 'B']))
    const wrongVenue = await PATCH(
      request(url, { ...lineHoldBody, venueId: 'B' }, { 'admin-active-venue': 'A' }),
    )
    expect(wrongVenue.status).toBe(403)
    expect(mocks.prisma.swiftPosDocketLineState.upsert).not.toHaveBeenCalled()
  })

  it('retries a concurrent-create P2002 hold upsert once as an update, else 409', async () => {
    mocks.prisma.swiftPosDocketLineState.upsert.mockRejectedValueOnce(
      Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }),
    )
    mocks.prisma.swiftPosDocketLineState.update.mockResolvedValueOnce({
      heldAt: new Date(heldAtIso),
      heldById: 'staff-1',
    })
    const retried = await PATCH(request(url, lineHoldBody))
    expect(retried.status).toBe(200)
    expect(await retried.json()).toMatchObject({ held: true, heldAt: heldAtIso })

    mocks.prisma.swiftPosDocketHold.upsert.mockRejectedValueOnce(
      Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }),
    )
    mocks.prisma.swiftPosDocketHold.update.mockRejectedValueOnce(new Error('retry failed'))
    const failed = await PATCH(request(url, ticketHoldBody))
    expect(failed.status).toBe(409)
    expect((await failed.json()).error).toBe('HOLD CHANGED — TRY AGAIN')
  })
})
