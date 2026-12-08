import { beforeEach, describe, expect, it, vi } from 'vitest'

const { typeFindMany, claimFindMany, venueFindUnique } = vi.hoisted(() => ({
  typeFindMany: vi.fn(),
  claimFindMany: vi.fn(),
  venueFindUnique: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({
  prisma: {
    ftpParkingType: { findMany: typeFindMany },
    ftpClaim: { findMany: claimFindMany },
    venue: { findUnique: venueFindUnique },
  },
}))

import { loadParkingLiveBoard } from './parking-live.server'

// 10:00 UTC on 29 Nov is 23:00 NZDT; the venue day began at 11:00 UTC on the
// 28th.
const NOW = new Date('2026-11-29T10:00:00.000Z')

function typeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 't1',
    name: 'RAYC',
    credentialMode: 'MEMBER',
    isActive: true,
    showOnKiosk: true,
    durationMinutes: 240,
    slotLimit: 2,
    logPlates: true,
    sortOrder: 0,
    availableFrom: null,
    availableUntil: null,
    venue: { timezone: 'Pacific/Auckland' },
    ...overrides,
  }
}

function claimRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'c1',
    typeId: 't1',
    credentialKind: 'MEMBER',
    licensePlate: 'ABC123',
    status: 'CONFIRMED',
    createdAt: new Date('2026-11-29T08:00:00.000Z'),
    validUntil: '14:00',
    message: null,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  typeFindMany.mockResolvedValue([typeRow()])
  claimFindMany.mockResolvedValue([claimRow()])
  venueFindUnique.mockResolvedValue({ timezone: 'America/New_York' })
})

describe('loadParkingLiveBoard', () => {
  it('uses one type query and one claim query, and takes the timezone from the venue relation', async () => {
    const board = await loadParkingLiveBoard({ venueId: 'v1', now: NOW })

    expect(typeFindMany).toHaveBeenCalledTimes(1)
    expect(claimFindMany).toHaveBeenCalledTimes(1)
    // With types, the timezone comes from the type relation: no venue read.
    expect(venueFindUnique).not.toHaveBeenCalled()
    expect(typeFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v1', deletedAt: null },
        select: expect.objectContaining({
          venue: { select: { timezone: true } },
        }),
      }),
    )
    expect(claimFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          venueId: 'v1',
          typeId: { in: ['t1'] },
          deletedAt: null,
          // Earlier of the 4-hour rolling window and venue midnight.
          createdAt: { gte: new Date('2026-11-28T11:00:00.000Z') },
        }),
      }),
    )
    expect(board.timezone).toBe('Pacific/Auckland')
    expect(board.types[0]).toMatchObject({
      id: 't1',
      used: 1,
      slotLimit: 2,
      nextFreeAt: null,
    })
    expect(board.types[0].active[0]).toMatchObject({
      claimId: 'c1',
      plate: 'ABC123',
      validUntil: '14:00',
    })
    expect(board.generatedAt).toBe(NOW.toISOString())
  })

  it('does not query claims when the venue has no types, but still resolves the venue timezone', async () => {
    typeFindMany.mockResolvedValue([])

    const board = await loadParkingLiveBoard({ venueId: 'v1', now: NOW })

    expect(claimFindMany).not.toHaveBeenCalled()
    // One small venue read on the empty path keeps a non-NZ footer correct.
    expect(venueFindUnique).toHaveBeenCalledWith({
      where: { id: 'v1' },
      select: { timezone: true },
    })
    expect(board.timezone).toBe('America/New_York')
    expect(board.types).toEqual([])
    expect(board.totals.types).toBe(0)
  })

  it('never returns a plate string for a logPlates=false type', async () => {
    typeFindMany.mockResolvedValue([typeRow({ logPlates: false })])

    const board = await loadParkingLiveBoard({ venueId: 'v1', now: NOW })

    expect(board.types[0].logPlates).toBe(false)
    expect(board.types[0].active[0].plate).toBeNull()
    expect(JSON.stringify(board)).not.toContain('ABC123')
  })

  it('keeps a retired type only while it has activity today', async () => {
    // 00:30 NZ on the 29th: the one-hour lookback still reaches into the 28th.
    const justAfterMidnight = new Date('2026-11-28T11:30:00.000Z')
    typeFindMany.mockResolvedValue([
      typeRow({ id: 'busy', name: 'BUSY', isActive: false }),
      typeRow({ id: 'idle', name: 'IDLE', isActive: false, sortOrder: 1 }),
      typeRow({ id: 'live', name: 'LIVE', isActive: true, sortOrder: 2 }),
    ])
    claimFindMany.mockResolvedValue([
      claimRow({
        id: 'last-night',
        typeId: 'busy',
        status: 'SLOT_LIMIT',
        licensePlate: null,
        createdAt: new Date('2026-11-28T10:45:00.000Z'),
      }),
    ])

    const board = await loadParkingLiveBoard({ venueId: 'v1', now: justAfterMidnight })

    expect(board.types.map((row) => row.id)).toEqual(['live'])
  })

  it('sorts a busy retired type in after the active types', async () => {
    typeFindMany.mockResolvedValue([
      typeRow({ id: 'retired', name: 'RETIRED', isActive: false, sortOrder: 0 }),
      typeRow({ id: 'live', name: 'LIVE', isActive: true, sortOrder: 1 }),
    ])
    claimFindMany.mockResolvedValue([
      claimRow({ id: 'retired-claim', typeId: 'retired' }),
    ])

    const board = await loadParkingLiveBoard({ venueId: 'v1', now: NOW })

    expect(board.types.map((row) => row.id)).toEqual(['live', 'retired'])
  })
})
