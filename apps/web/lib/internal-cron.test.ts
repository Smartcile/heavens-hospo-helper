import { describe, it, expect } from 'vitest'
import { claimPipelineSlot, dueJobs, localParts, type CronState } from './internal-cron'

const TZ = 'Pacific/Auckland'

// 2026-07-15 14:00 UTC = 2026-07-16 02:00 NZST (winter, UTC+12)
const UTC_1400 = new Date('2026-07-15T14:00:00Z')
// 2026-07-15 15:00 UTC = 2026-07-16 03:00 NZST
const UTC_1500 = new Date('2026-07-15T15:00:00Z')
// 2026-07-15 16:00 UTC = 2026-07-16 04:00 NZST
const UTC_1600 = new Date('2026-07-15T16:00:00Z')
// 2026-07-15 17:00 UTC = 2026-07-16 05:00 NZST
const UTC_1700 = new Date('2026-07-15T17:00:00Z')
// 2026-07-15 18:00 UTC = 2026-07-16 06:00 NZST
const UTC_1800 = new Date('2026-07-15T18:00:00Z')
// 2026-07-15 19:00 UTC = 2026-07-16 07:00 NZST
const UTC_1900 = new Date('2026-07-15T19:00:00Z')

function state(overrides: Partial<CronState> = {}): CronState {
  return {
    lastExpiryScanDate: null,
    lastSwiftPosHealthDate: null,
    lastParkingHealthDate: null,
    lastClaimPipelineSlot: null,
    lastWeatherSyncHour: null,
    lastIvvySyncDate: null,
    lastSwiftPosStaffSyncDate: null,
    lastDocketPruneDate: null,
    lastFeedbackSyncDate: null,
    ...overrides,
  }
}

describe('localParts', () => {
  it('converts UTC to the venue-local date, hour and minute', () => {
    expect(localParts(UTC_1500, TZ)).toEqual({
      dateKey: '2026-07-16',
      hour: 3,
      minute: 0,
    })
  })

  it('handles midnight as hour 0', () => {
    const midnight = new Date('2026-07-15T12:00:00Z') // 00:00 NZST on the 16th
    expect(localParts(midnight, TZ)).toEqual({
      dateKey: '2026-07-16',
      hour: 0,
      minute: 0,
    })
  })

  it('carries the venue-local minute', () => {
    expect(localParts(new Date('2026-07-15T14:25:00Z'), TZ)).toEqual({
      dateKey: '2026-07-16',
      hour: 2,
      minute: 25,
    })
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

describe('dueJobs — weather sync', () => {
  // 2026-07-15 14:25 UTC = 2026-07-16 02:25 NZST — every hour is valid, not
  // just the daily 03:00–05:00 window.
  const UTC_1425 = new Date('2026-07-15T14:25:00Z')

  it('is due in any hour when that hour has not run yet', () => {
    expect(dueJobs(state(), UTC_1425, TZ).weatherSync).toBe(true)
  })

  it('is NOT due twice in the same venue-local hour', () => {
    expect(
      dueJobs(state({ lastWeatherSyncHour: '2026-07-16-02' }), UTC_1425, TZ).weatherSync,
    ).toBe(false)
  })

  it('is due again in the next hour', () => {
    expect(
      dueJobs(state({ lastWeatherSyncHour: '2026-07-16-01' }), UTC_1425, TZ).weatherSync,
    ).toBe(true)
  })

  it('is due in a new local day even at the same hour number', () => {
    expect(
      dueJobs(state({ lastWeatherSyncHour: '2026-07-15-02' }), UTC_1425, TZ).weatherSync,
    ).toBe(true)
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

describe('dueJobs — FTP claim pipeline', () => {
  const UTC_1425 = new Date('2026-07-15T14:25:00Z') // 02:25 local

  it('is due when the current 5-minute slot has not run yet', () => {
    expect(dueJobs(state(), UTC_1425, TZ).claimPipeline).toBe(true)
  })

  it('is NOT due twice in the same 5-minute slot', () => {
    expect(
      dueJobs(
        state({ lastClaimPipelineSlot: '2026-07-16-02-25' }),
        UTC_1425,
        TZ,
      ).claimPipeline,
    ).toBe(false)
  })

  it('is due again in the next 5-minute slot', () => {
    expect(
      dueJobs(
        state({ lastClaimPipelineSlot: '2026-07-16-02-20' }),
        UTC_1425,
        TZ,
      ).claimPipeline,
    ).toBe(true)
  })

  it('is due in a new local day even at the same slot', () => {
    expect(
      dueJobs(
        state({ lastClaimPipelineSlot: '2026-07-15-02-25' }),
        UTC_1425,
        TZ,
      ).claimPipeline,
    ).toBe(true)
  })
})

describe('claimPipelineSlot', () => {
  it('rounds the minute down to the 5-minute bucket', () => {
    expect(claimPipelineSlot(new Date('2026-07-15T14:25:00Z'), TZ)).toBe(
      '2026-07-16-02-25',
    )
    expect(claimPipelineSlot(new Date('2026-07-15T14:29:59Z'), TZ)).toBe(
      '2026-07-16-02-25',
    )
    expect(claimPipelineSlot(new Date('2026-07-15T14:30:00Z'), TZ)).toBe(
      '2026-07-16-02-30',
    )
  })
})

describe('dueJobs — iVvy sync', () => {
  it('is NOT due before 06:00 local time', () => {
    expect(dueJobs(state(), UTC_1700, TZ).ivvySync).toBe(false) // 05:00 local
  })

  it('is due at 06:00 local time when not yet run today', () => {
    expect(dueJobs(state(), UTC_1800, TZ).ivvySync).toBe(true) // 06:00 local
  })

  it('is NOT due again on the same local date', () => {
    expect(dueJobs(state({ lastIvvySyncDate: '2026-07-16' }), UTC_1800, TZ).ivvySync).toBe(false)
  })

  it('is due again the next local day', () => {
    expect(dueJobs(state({ lastIvvySyncDate: '2026-07-15' }), UTC_1800, TZ).ivvySync).toBe(true)
  })
})

describe('dueJobs — SwiftPOS staff sync', () => {
  it('is NOT due before 07:00 local time', () => {
    expect(dueJobs(state(), UTC_1800, TZ).swiftPosStaffSync).toBe(false) // 06:00 local
  })

  it('is due at 07:00 local time when not yet run today', () => {
    expect(dueJobs(state(), UTC_1900, TZ).swiftPosStaffSync).toBe(true) // 07:00 local
  })

  it('is NOT due again on the same local date', () => {
    expect(
      dueJobs(state({ lastSwiftPosStaffSyncDate: '2026-07-16' }), UTC_1900, TZ)
        .swiftPosStaffSync,
    ).toBe(false)
  })

  it('is due again the next local day', () => {
    expect(
      dueJobs(state({ lastSwiftPosStaffSyncDate: '2026-07-15' }), UTC_1900, TZ)
        .swiftPosStaffSync,
    ).toBe(true)
  })
})

describe('dueJobs — docket line state prune (#415)', () => {
  // 2026-07-15 20:00 UTC = 2026-07-16 08:00 NZST
  const UTC_2000 = new Date('2026-07-15T20:00:00Z')

  it('is NOT due before 08:00 local time', () => {
    expect(dueJobs(state(), UTC_1900, TZ).docketPrune).toBe(false) // 07:00 local
  })

  it('is due at 08:00 local time when not yet run today', () => {
    expect(dueJobs(state(), UTC_2000, TZ).docketPrune).toBe(true) // 08:00 local
  })

  it('is NOT due again on the same local date', () => {
    expect(
      dueJobs(state({ lastDocketPruneDate: '2026-07-16' }), UTC_2000, TZ).docketPrune,
    ).toBe(false)
  })

  it('is due again the next local day', () => {
    expect(
      dueJobs(state({ lastDocketPruneDate: '2026-07-15' }), UTC_2000, TZ).docketPrune,
    ).toBe(true)
  })
})

describe('dueJobs — feedback source sync (#539)', () => {
  // 2026-07-15 21:00 UTC = 2026-07-16 09:00 NZST
  const UTC_2000 = new Date('2026-07-15T20:00:00Z') // 08:00 local
  const UTC_2100 = new Date('2026-07-15T21:00:00Z')

  it('is NOT due before 09:00 local time', () => {
    expect(dueJobs(state(), UTC_2000, TZ).feedbackSync).toBe(false) // 08:00 local
  })

  it('is due at 09:00 local time when not yet run today', () => {
    expect(dueJobs(state(), UTC_2100, TZ).feedbackSync).toBe(true) // 09:00 local
  })

  it('is NOT due again on the same local date', () => {
    expect(
      dueJobs(state({ lastFeedbackSyncDate: '2026-07-16' }), UTC_2100, TZ).feedbackSync,
    ).toBe(false)
  })

  it('is due again the next local day', () => {
    expect(
      dueJobs(state({ lastFeedbackSyncDate: '2026-07-15' }), UTC_2100, TZ).feedbackSync,
    ).toBe(true)
  })
})
