import { describe, expect, it } from 'vitest'
import {
  buildParkingLiveBoard,
  filterLiveBoardTypes,
  formatLiveClock,
  formatLiveMoment,
  liveClaimQuerySince,
  liveHitWindowStart,
  liveUsagePercent,
  venueStartOfDay,
  type ParkingLiveClaim,
  type ParkingLiveTypeRow,
} from './parking-live'

const TZ = 'Pacific/Auckland'
// 10:00 UTC on 29 Nov is 23:00 NZDT, so the venue day began at 11:00 UTC on
// the 28th.
const NOW = new Date('2026-11-29T10:00:00.000Z')

function type(overrides: Partial<ParkingLiveTypeRow> = {}): ParkingLiveTypeRow {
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
    ...overrides,
  }
}

function claim(overrides: Partial<ParkingLiveClaim> = {}): ParkingLiveClaim {
  return {
    id: 'c1',
    typeId: 't1',
    credentialKind: 'MEMBER',
    licensePlate: 'ABC123',
    status: 'CONFIRMED',
    createdAt: '2026-11-29T08:00:00.000Z',
    ...overrides,
  }
}

describe('venue time windows', () => {
  it('finds the UTC instant the venue day began', () => {
    expect(venueStartOfDay(NOW, TZ).toISOString()).toBe('2026-11-28T11:00:00.000Z')
  })

  it('keeps the last hour across midnight', () => {
    // 11:30 UTC is 00:30 NZ on the 29th, so one hour ago is 23:30 on the 28th.
    const justAfterMidnight = new Date('2026-11-28T11:30:00.000Z')
    expect(liveHitWindowStart(justAfterMidnight, TZ).toISOString()).toBe(
      '2026-11-28T10:30:00.000Z',
    )
    expect(liveHitWindowStart(NOW, TZ).toISOString()).toBe('2026-11-28T11:00:00.000Z')
  })

  it('loads from the widest of the rolling duration, midnight and the hit lookback', () => {
    expect(liveClaimQuerySince(NOW, TZ, 240).toISOString()).toBe('2026-11-28T11:00:00.000Z')
    const justAfterMidnight = new Date('2026-11-28T11:30:00.000Z')
    // The 4-hour rolling window is wider than midnight here, and the last hour
    // already reaches into the previous day.
    expect(liveClaimQuerySince(justAfterMidnight, TZ, 240).toISOString()).toBe(
      '2026-11-28T07:30:00.000Z',
    )
  })
})

describe('buildParkingLiveBoard', () => {
  it('projects parked cars, the shared slot pool and the next free slot', () => {
    const board = buildParkingLiveBoard({
      timezone: TZ,
      now: NOW,
      types: [type()],
      claims: [
        claim({ id: 'manual', createdAt: '2026-11-29T06:30:00.000Z', status: 'MANUAL_CONFIRMED' }),
        claim({ id: 'confirmed', createdAt: '2026-11-29T08:00:00.000Z' }),
        claim({ id: 'pending', createdAt: '2026-11-29T09:55:00.000Z', status: 'PENDING' }),
        // Expired more than four hours ago.
        claim({ id: 'old', createdAt: '2026-11-29T05:00:00.000Z' }),
        // A stale PENDING reservation is not a parked car.
        claim({ id: 'stale', createdAt: '2026-11-29T09:40:00.000Z', status: 'PENDING' }),
        claim({ id: 'failed', createdAt: '2026-11-29T09:00:00.000Z', status: 'FAILED' }),
        claim({ id: 'captcha', createdAt: '2026-11-29T09:00:00.000Z', status: 'CAPTCHA_BLOCKED' }),
      ],
    })

    expect(board.types).toHaveLength(1)
    const row = board.types[0]
    expect(row).toMatchObject({
      id: 't1',
      used: 3,
      slotLimit: 2,
      remaining: 0,
      full: true,
      windowState: 'ALWAYS',
    })
    // used is over the limit, so the second-oldest session frees a slot.
    expect(row.nextFreeAt).toBe('2026-11-29T12:00:00.000Z')
    expect(row.active.map((car) => car.claimId)).toEqual(['pending', 'confirmed', 'manual'])
    expect(row.active[0]).toMatchObject({ plate: 'ABC123', starting: true })
    expect(row.active[1]).toMatchObject({ starting: false })
    expect(row.active[1].expiresAt).toBe('2026-11-29T12:00:00.000Z')
    expect(board.totals).toMatchObject({
      types: 1,
      parked: 3,
      starting: 1,
      capacity: 2,
      remaining: 0,
      fullTypes: 1,
    })
  })

  it('counts only SLOT_LIMIT and EXHAUSTED as unmet demand, with the last hard message', () => {
    const board = buildParkingLiveBoard({
      timezone: TZ,
      now: NOW,
      types: [type({ slotLimit: null })],
      claims: [
        claim({ id: 'soft', status: 'SLOT_LIMIT', createdAt: '2026-11-29T09:30:00.000Z' }),
        claim({
          id: 'hard-old',
          status: 'EXHAUSTED',
          message: 'OLD MESSAGE',
          createdAt: '2026-11-29T08:00:00.000Z',
        }),
        claim({
          id: 'hard-new',
          status: 'EXHAUSTED',
          message: 'NO SLOTS LEFT',
          createdAt: '2026-11-29T09:45:00.000Z',
        }),
        claim({ id: 'failed', status: 'FAILED', createdAt: '2026-11-29T09:50:00.000Z' }),
        claim({ id: 'captcha', status: 'CAPTCHA_BLOCKED', createdAt: '2026-11-29T09:50:00.000Z' }),
        // Yesterday: still inside the one-query window but not today's demand.
        claim({ id: 'yesterday', status: 'SLOT_LIMIT', createdAt: '2026-11-27T09:00:00.000Z' }),
      ],
    })

    expect(board.types[0].softHitsToday).toBe(1)
    expect(board.types[0].hardHitsToday).toBe(2)
    expect(board.types[0].lastHardLimitMessage).toBe('NO SLOTS LEFT')
    expect(board.totals.softHitsToday).toBe(1)
    expect(board.totals.hardHitsToday).toBe(2)
  })

  it('keeps the last hour of hits across midnight', () => {
    const justAfterMidnight = new Date('2026-11-28T11:30:00.000Z')
    const board = buildParkingLiveBoard({
      timezone: TZ,
      now: justAfterMidnight,
      types: [type()],
      claims: [
        claim({
          id: 'last-night',
          status: 'SLOT_LIMIT',
          createdAt: '2026-11-28T10:45:00.000Z',
        }),
      ],
    })
    expect(board.types[0].softHitsToday).toBe(1)
  })

  it('never leaks a plate string when the type does not log plates', () => {
    const board = buildParkingLiveBoard({
      timezone: TZ,
      now: NOW,
      types: [type({ logPlates: false })],
      claims: [
        claim({ id: 'legacy', licensePlate: 'SECRET', createdAt: '2026-11-29T08:00:00.000Z' }),
      ],
    })

    expect(board.types[0].logPlates).toBe(false)
    expect(board.types[0].active).toHaveLength(1)
    expect(board.types[0].active[0].plate).toBeNull()
    expect(JSON.stringify(board)).not.toContain('SECRET')
  })

  it('does not expose the vendor hard-limit message for a counts-only type', () => {
    const board = buildParkingLiveBoard({
      timezone: TZ,
      now: NOW,
      types: [type({ logPlates: false })],
      claims: [
        claim({
          id: 'exhausted',
          status: 'EXHAUSTED',
          message: 'PLATE SECRET IS ALREADY PARKED',
          licensePlate: null,
          createdAt: '2026-11-29T09:00:00.000Z',
        }),
      ],
    })

    // Counts still register the hard limit, but the vendor text is omitted
    // because it can echo the plate.
    expect(board.types[0].hardHitsToday).toBe(1)
    expect(board.types[0].lastHardLimitMessage).toBeNull()
    expect(JSON.stringify(board)).not.toContain('SECRET')
  })

  it('shows an inactive type only while it has activity today', () => {
    const board = buildParkingLiveBoard({
      timezone: TZ,
      now: NOW,
      types: [
        type({ id: 'active', name: 'RAYC' }),
        type({ id: 'retired-busy', name: 'TRUST', isActive: false }),
        type({ id: 'retired-idle', name: 'OLD', isActive: false }),
      ],
      claims: [
        claim({ id: 'busy', typeId: 'retired-busy', createdAt: '2026-11-29T08:00:00.000Z' }),
      ],
    })

    expect(board.types.map((row) => row.id)).toEqual(['active', 'retired-busy'])
    expect(board.types[1].isActive).toBe(false)
  })

  it('drops an inactive type whose only rows are from before midnight', () => {
    const justAfterMidnight = new Date('2026-11-28T11:30:00.000Z')
    const board = buildParkingLiveBoard({
      timezone: TZ,
      now: justAfterMidnight,
      types: [type({ id: 'retired', isActive: false })],
      claims: [
        claim({
          id: 'last-night',
          typeId: 'retired',
          status: 'SLOT_LIMIT',
          createdAt: '2026-11-28T10:45:00.000Z',
        }),
      ],
    })
    expect(board.types).toHaveLength(0)
  })

  it('keeps a retired type while its car claimed before midnight is still parked', () => {
    // 00:30 NZ on the 29th; the car was claimed at 23:30 on the 28th and its
    // four-hour window has not expired, so the type and car must stay visible.
    const justAfterMidnight = new Date('2026-11-28T11:30:00.000Z')
    const board = buildParkingLiveBoard({
      timezone: TZ,
      now: justAfterMidnight,
      types: [type({ id: 'retired', isActive: false })],
      claims: [
        claim({
          id: 'parked',
          typeId: 'retired',
          createdAt: '2026-11-28T10:30:00.000Z',
        }),
      ],
    })

    expect(board.types).toHaveLength(1)
    expect(board.types[0].isActive).toBe(false)
    expect(board.types[0].active.map((car) => car.claimId)).toEqual(['parked'])
    expect(board.totals.parked).toBe(1)
  })

  it('reports the window state and the latest successful claim', () => {
    const board = buildParkingLiveBoard({
      timezone: TZ,
      now: NOW,
      types: [
        type({
          id: 'event',
          availableFrom: '2026-11-30',
          availableUntil: '2026-11-30',
          slotLimit: 3,
        }),
      ],
      claims: [
        claim({ id: 'ok', typeId: 'event', createdAt: '2026-11-29T08:00:00.000Z' }),
        claim({
          id: 'pending',
          typeId: 'event',
          createdAt: '2026-11-29T09:50:00.000Z',
          status: 'PENDING',
        }),
        claim({
          id: 'failed',
          typeId: 'event',
          createdAt: '2026-11-29T09:55:00.000Z',
          status: 'FAILED',
        }),
      ],
    })

    expect(board.types[0].windowState).toBe('UPCOMING')
    expect(board.types[0].lastClaimAt).toBe('2026-11-29T09:50:00.000Z')
    expect(board.types[0].nextFreeAt).toBeNull()
  })

  it('sorts active types before retired ones, then by sort order', () => {
    const board = buildParkingLiveBoard({
      timezone: TZ,
      now: NOW,
      types: [
        type({ id: 'b', name: 'B', sortOrder: 2 }),
        type({ id: 'retired', name: 'R', isActive: false, sortOrder: 0 }),
        type({ id: 'a', name: 'A', sortOrder: 1 }),
      ],
      claims: [
        claim({ id: 'r', typeId: 'retired', createdAt: '2026-11-29T08:00:00.000Z' }),
      ],
    })
    expect(board.types.map((row) => row.id)).toEqual(['a', 'b', 'retired'])
  })

  it('ignores claims without a type (the 90-minute path has no claim row anyway)', () => {
    const board = buildParkingLiveBoard({
      timezone: TZ,
      now: NOW,
      types: [type()],
      claims: [claim({ id: 'orphan', typeId: null })],
    })
    expect(board.types[0].used).toBe(0)
    expect(board.types[0].active).toHaveLength(0)
  })
})

describe('filterLiveBoardTypes', () => {
  const board = buildParkingLiveBoard({
    timezone: TZ,
    now: NOW,
    types: [
      type({ id: 't1', name: 'RAYC' }),
      type({ id: 't2', name: 'TRUST', sortOrder: 1 }),
    ],
    claims: [
      claim({ id: 'c1', typeId: 't1', licensePlate: 'ABC123', createdAt: '2026-11-29T08:00:00.000Z' }),
      claim({ id: 'c2', typeId: 't2', licensePlate: 'XYZ789', createdAt: '2026-11-29T08:00:00.000Z' }),
    ],
  })

  it('narrows cars by plate and hides cards with no match', () => {
    const filtered = filterLiveBoardTypes(board.types, { query: 'abc' })
    expect(filtered).toHaveLength(1)
    expect(filtered[0].id).toBe('t1')
    expect(filtered[0].active.map((car) => car.plate)).toEqual(['ABC123'])
  })

  it('keeps an empty selected type when only the type chip is active', () => {
    const filtered = filterLiveBoardTypes(board.types, { typeId: 't2' })
    expect(filtered).toHaveLength(1)
    expect(filtered[0].id).toBe('t2')
    expect(filterLiveBoardTypes(board.types, { typeId: 't2', query: 'nope' })).toEqual([])
  })
})

describe('display helpers', () => {
  it('formats venue-local clock and moment labels', () => {
    expect(formatLiveClock('2026-11-29T09:00:00.000Z', TZ)).toBe('22:00')
    expect(formatLiveMoment('2026-11-29T09:00:00.000Z', TZ)).toBe('29-11 22:00')
    expect(formatLiveClock(null, TZ)).toBe('')
    expect(formatLiveMoment('not-a-date', TZ)).toBe('')
  })

  it('clamps the usage bar and leaves an unlimited type without one', () => {
    expect(liveUsagePercent(2, 5)).toBe(40)
    expect(liveUsagePercent(5, 5)).toBe(100)
    expect(liveUsagePercent(7, 5)).toBe(100)
    expect(liveUsagePercent(1, null)).toBeNull()
  })
})
