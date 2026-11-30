import { describe, it, expect } from 'vitest'
import { dueJobs, localParts, type CronState } from './internal-cron'

const TZ = 'Pacific/Auckland'

// 2026-07-15 14:00 UTC = 2026-07-16 02:00 NZST (winter, UTC+12)
const UTC_1400 = new Date('2026-07-15T14:00:00Z')
// 2026-07-15 15:00 UTC = 2026-07-16 03:00 NZST
const UTC_1500 = new Date('2026-07-15T15:00:00Z')
// 2026-07-15 16:00 UTC = 2026-07-16 04:00 NZST
const UTC_1600 = new Date('2026-07-15T16:00:00Z')
// 2026-07-15 17:00 UTC = 2026-07-16 05:00 NZST
const UTC_1700 = new Date('2026-07-15T17:00:00Z')

function state(overrides: Partial<CronState> = {}): CronState {
  return {
    lastExpiryScanDate: null,
    lastSwiftPosHealthDate: null,
    lastParkingHealthDate: null,
    ...overrides,
  }
}

describe('localParts', () => {
  it('converts UTC to the venue-local date and hour', () => {
    expect(localParts(UTC_1500, TZ)).toEqual({ dateKey: '2026-07-16', hour: 3 })
  })

  it('handles midnight as hour 0', () => {
    const midnight = new Date('2026-07-15T12:00:00Z') // 00:00 NZST on the 16th
    expect(localParts(midnight, TZ)).toEqual({ dateKey: '2026-07-16', hour: 0 })
  })
})

describe('dueJobs — expiry scan', () => {
  it('is NOT due before 03:00 local time', () => {
    expect(dueJobs(state(), UTC_1400, TZ).expiryScan).toBe(false) // 02:00 local
  })

  it('is due at 03:00 local time when not yet run today', () => {
    expect(dueJobs(state(), UTC_1500, TZ).expiryScan).toBe(true) // 03:00 local
  })

  it('is NOT due again on the same local date', () => {
    expect(dueJobs(state({ lastExpiryScanDate: '2026-07-16' }), UTC_1500, TZ).expiryScan).toBe(false)
  })

  it('is due again the next local day', () => {
    expect(dueJobs(state({ lastExpiryScanDate: '2026-07-15' }), UTC_1500, TZ).expiryScan).toBe(true)
  })
})

describe('dueJobs — SwiftPOS health', () => {
  it('is NOT due before 04:00 local time', () => {
    expect(dueJobs(state(), UTC_1500, TZ).swiftPosHealth).toBe(false) // 03:00 local
  })

  it('is due at 04:00 local time when not yet run today', () => {
    expect(dueJobs(state(), UTC_1600, TZ).swiftPosHealth).toBe(true) // 04:00 local
  })

  it('is NOT due again on the same local date', () => {
    expect(dueJobs(state({ lastSwiftPosHealthDate: '2026-07-16' }), UTC_1600, TZ).swiftPosHealth).toBe(false)
  })

  it('is due again the next local day', () => {
    expect(dueJobs(state({ lastSwiftPosHealthDate: '2026-07-15' }), UTC_1600, TZ).swiftPosHealth).toBe(true)
  })
})

describe('dueJobs — parking health', () => {
  it('is NOT due before 05:00 local time', () => {
    expect(dueJobs(state(), UTC_1500, TZ).parkingHealth).toBe(false) // 03:00 local
  })

  it('is due at 05:00 local time when not yet run today', () => {
    expect(dueJobs(state(), UTC_1700, TZ).parkingHealth).toBe(true) // 05:00 local
  })

  it('is NOT due again on the same local date', () => {
    expect(dueJobs(state({ lastParkingHealthDate: '2026-07-16' }), UTC_1700, TZ).parkingHealth).toBe(false)
  })

  it('is due again the next local day', () => {
    expect(dueJobs(state({ lastParkingHealthDate: '2026-07-15' }), UTC_1700, TZ).parkingHealth).toBe(true)
  })
})
