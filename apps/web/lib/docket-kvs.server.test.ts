import { describe, it, expect, vi, beforeEach } from 'vitest'

const mocks = vi.hoisted(() => ({
  prisma: {
    swiftPosDocketLineState: { findMany: vi.fn(), updateMany: vi.fn() },
    swiftPosDocketHold: { findMany: vi.fn(), updateMany: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))

import {
  loadDocketLineStates,
  loadDocketTicketHolds,
  pruneDocketLineStates,
} from '@/lib/docket-kvs.server'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.prisma.swiftPosDocketLineState.findMany.mockResolvedValue([])
  mocks.prisma.swiftPosDocketLineState.updateMany.mockResolvedValue({ count: 0 })
  mocks.prisma.swiftPosDocketHold.findMany.mockResolvedValue([])
  mocks.prisma.swiftPosDocketHold.updateMany.mockResolvedValue({ count: 0 })
  mocks.prisma.staff.findMany.mockResolvedValue([])
})

describe('loadDocketLineStates (#396)', () => {
  it('loads live states for both sources and resolves the actor name', async () => {
    mocks.prisma.swiftPosDocketLineState.findMany.mockResolvedValue([
      {
        source: 'OPEN_TABLE',
        transactionId: '9001',
        lineKey: '1',
        status: 'COOKING',
        statusAt: new Date('2026-12-16T10:00:00.000Z'),
        statusById: 'staff-1',
      },
      {
        source: 'STRAIGHT',
        transactionId: '501',
        lineKey: '2',
        status: 'READY',
        statusAt: new Date('2026-12-16T10:02:00.000Z'),
        statusById: null,
      },
    ])
    mocks.prisma.staff.findMany.mockResolvedValue([
      { id: 'staff-1', firstName: 'JANE', lastName: 'COOK' },
    ])

    const map = await loadDocketLineStates('v1', {
      openTableTransactionIds: ['9001'],
      straightTransactionIds: ['501'],
    })

    expect(mocks.prisma.swiftPosDocketLineState.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          venueId: 'v1',
          deletedAt: null,
          OR: [
            { source: 'OPEN_TABLE', transactionId: { in: ['9001'] } },
            { source: 'STRAIGHT', transactionId: { in: ['501'] } },
          ],
        },
      }),
    )
    expect(mocks.prisma.staff.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ['staff-1'] } } }),
    )
    expect(map.get('OPEN_TABLE:9001:1')).toEqual({
      status: 'COOKING',
      statusAt: '2026-12-16T10:00:00.000Z',
      statusById: 'staff-1',
      statusByName: 'JANE COOK',
      held: false,
      heldAt: null,
      heldById: null,
      heldByName: null,
    })
    expect(map.get('STRAIGHT:501:2')).toEqual({
      status: 'READY',
      statusAt: '2026-12-16T10:02:00.000Z',
      statusById: null,
      statusByName: null,
      held: false,
      heldAt: null,
      heldById: null,
      heldByName: null,
    })
  })

  it('keeps a held PENDING-status row live and resolves the hold attribution (#464)', async () => {
    mocks.prisma.swiftPosDocketLineState.findMany.mockResolvedValue([
      {
        source: 'OPEN_TABLE',
        transactionId: '9001',
        lineKey: '1',
        status: 'PENDING',
        statusAt: null,
        statusById: null,
        heldAt: new Date('2026-12-16T10:05:00.000Z'),
        heldById: 'staff-2',
      },
      {
        source: 'OPEN_TABLE',
        transactionId: '9001',
        lineKey: '2',
        status: 'READY',
        statusAt: new Date('2026-12-16T10:06:00.000Z'),
        statusById: 'staff-1',
        heldAt: new Date('2026-12-16T10:07:00.000Z'),
        heldById: 'staff-2',
      },
    ])
    mocks.prisma.staff.findMany.mockResolvedValue([
      { id: 'staff-1', firstName: 'JANE', lastName: 'COOK' },
      { id: 'staff-2', firstName: 'SAM', lastName: 'CHEF' },
    ])

    const map = await loadDocketLineStates('v1', {
      openTableTransactionIds: ['9001'],
      straightTransactionIds: [],
    })

    // Held row with PENDING status is not dropped as an undone status.
    expect(map.get('OPEN_TABLE:9001:1')).toEqual({
      status: 'PENDING',
      statusAt: null,
      statusById: null,
      statusByName: null,
      held: true,
      heldAt: '2026-12-16T10:05:00.000Z',
      heldById: 'staff-2',
      heldByName: 'SAM CHEF',
    })
    expect(map.get('OPEN_TABLE:9001:2')).toMatchObject({
      status: 'READY',
      statusByName: 'JANE COOK',
      held: true,
      heldByName: 'SAM CHEF',
    })
    expect(mocks.prisma.staff.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ['staff-2', 'staff-1'] } } }),
    )
  })

  it('returns an empty map without querying when there are no tickets', async () => {
    const map = await loadDocketLineStates('v1', {
      openTableTransactionIds: [],
      straightTransactionIds: [],
    })
    expect(map.size).toBe(0)
    expect(mocks.prisma.swiftPosDocketLineState.findMany).not.toHaveBeenCalled()
    expect(mocks.prisma.staff.findMany).not.toHaveBeenCalled()
  })

  it('scopes the OR clauses to the present source and ignores PENDING rows', async () => {
    mocks.prisma.swiftPosDocketLineState.findMany.mockResolvedValue([
      {
        source: 'OPEN_TABLE',
        transactionId: '9001',
        lineKey: '1',
        status: 'PENDING',
        statusAt: null,
        statusById: null,
      },
    ])

    const map = await loadDocketLineStates('v1', {
      openTableTransactionIds: ['9001', '9001', ''],
      straightTransactionIds: [],
    })

    const where = mocks.prisma.swiftPosDocketLineState.findMany.mock.calls[0][0].where
    expect(where.OR).toEqual([{ source: 'OPEN_TABLE', transactionId: { in: ['9001'] } }])
    expect(map.size).toBe(0)
    expect(mocks.prisma.staff.findMany).not.toHaveBeenCalled()
  })
})

describe('loadDocketTicketHolds (#464)', () => {
  it('loads live ticket holds keyed by source:transactionId and resolves the holder', async () => {
    mocks.prisma.swiftPosDocketHold.findMany.mockResolvedValue([
      {
        source: 'OPEN_TABLE',
        transactionId: '9001',
        heldAt: new Date('2026-12-16T10:05:00.000Z'),
        heldById: 'staff-2',
      },
    ])
    mocks.prisma.staff.findMany.mockResolvedValue([
      { id: 'staff-2', firstName: 'SAM', lastName: 'CHEF' },
    ])

    const map = await loadDocketTicketHolds('v1', {
      openTableTransactionIds: ['9001'],
      straightTransactionIds: ['501'],
    })

    expect(mocks.prisma.swiftPosDocketHold.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          venueId: 'v1',
          deletedAt: null,
          OR: [
            { source: 'OPEN_TABLE', transactionId: { in: ['9001'] } },
            { source: 'STRAIGHT', transactionId: { in: ['501'] } },
          ],
        },
      }),
    )
    expect(map.get('OPEN_TABLE:9001')).toEqual({
      heldAt: '2026-12-16T10:05:00.000Z',
      heldById: 'staff-2',
      heldByName: 'SAM CHEF',
    })
  })

  it('returns an empty map without querying when there are no tickets', async () => {
    const map = await loadDocketTicketHolds('v1', {
      openTableTransactionIds: [],
      straightTransactionIds: [],
    })
    expect(map.size).toBe(0)
    expect(mocks.prisma.swiftPosDocketHold.findMany).not.toHaveBeenCalled()
    expect(mocks.prisma.staff.findMany).not.toHaveBeenCalled()
  })
})

describe('pruneDocketLineStates (#415 item 4)', () => {
  it('soft-deletes live rows updated more than 7 days ago (never a hard delete)', async () => {
    mocks.prisma.swiftPosDocketLineState.updateMany.mockResolvedValue({ count: 3 })
    mocks.prisma.swiftPosDocketHold.updateMany.mockResolvedValue({ count: 2 })
    const now = new Date('2026-12-16T10:00:00.000Z')

    const result = await pruneDocketLineStates({ now })

    const cutoff = new Date('2026-12-09T10:00:00.000Z')
    expect(mocks.prisma.swiftPosDocketLineState.updateMany).toHaveBeenCalledWith({
      where: { deletedAt: null, updatedAt: { lt: cutoff } },
      data: { deletedAt: now },
    })
    expect(mocks.prisma.swiftPosDocketHold.updateMany).toHaveBeenCalledWith({
      where: { deletedAt: null, updatedAt: { lt: cutoff } },
      data: { deletedAt: now },
    })
    expect(result).toEqual({ pruned: 3, holdsPruned: 2, olderThanDays: 7, cutoff })
  })

  it('honours a custom olderThanDays and clamps invalid values', async () => {
    const now = new Date('2026-12-16T10:00:00.000Z')
    const custom = await pruneDocketLineStates({ olderThanDays: 10, now })
    expect(custom.olderThanDays).toBe(10)
    expect(custom.cutoff).toEqual(new Date('2026-12-06T10:00:00.000Z'))

    const clamped = await pruneDocketLineStates({ olderThanDays: 0, now })
    expect(clamped.olderThanDays).toBe(1)
  })
})
