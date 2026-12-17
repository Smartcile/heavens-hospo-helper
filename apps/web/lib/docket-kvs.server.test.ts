import { describe, it, expect, vi, beforeEach } from 'vitest'

const mocks = vi.hoisted(() => ({
  prisma: {
    swiftPosDocketLineState: { findMany: vi.fn(), updateMany: vi.fn() },
    staff: { findMany: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))

import { loadDocketLineStates, pruneDocketLineStates } from '@/lib/docket-kvs.server'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.prisma.swiftPosDocketLineState.findMany.mockResolvedValue([])
  mocks.prisma.swiftPosDocketLineState.updateMany.mockResolvedValue({ count: 0 })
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
    })
    expect(map.get('STRAIGHT:501:2')).toEqual({
      status: 'READY',
      statusAt: '2026-12-16T10:02:00.000Z',
      statusById: null,
      statusByName: null,
    })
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

describe('pruneDocketLineStates (#415 item 4)', () => {
  it('soft-deletes live rows updated more than 7 days ago (never a hard delete)', async () => {
    mocks.prisma.swiftPosDocketLineState.updateMany.mockResolvedValue({ count: 3 })
    const now = new Date('2026-12-16T10:00:00.000Z')

    const result = await pruneDocketLineStates({ now })

    const cutoff = new Date('2026-12-09T10:00:00.000Z')
    expect(mocks.prisma.swiftPosDocketLineState.updateMany).toHaveBeenCalledWith({
      where: { deletedAt: null, updatedAt: { lt: cutoff } },
      data: { deletedAt: now },
    })
    expect(result).toEqual({ pruned: 3, olderThanDays: 7, cutoff })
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
