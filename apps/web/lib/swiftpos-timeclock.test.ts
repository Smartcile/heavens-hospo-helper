import { describe, it, expect } from 'vitest'
import {
  breakMinutesFromPairs,
  classifyTimeClockReport,
  clockingKey,
  filterFinishedAgainstLocal,
  finishedClockingKeys,
  matchClerkCode,
  buildStaffClerkIndex,
  nonEmptyClockingGuid,
  normaliseClerkCode,
  parseTimeClockReport,
  parseWallClockInstant,
  planTimeClockImport,
  SWIFTPOS_TIMECLOCK_BUILD_UNKNOWN_SUFFIX,
  SWIFTPOS_TIMECLOCK_NOT_AVAILABLE_MESSAGE,
  swiftPosTimeClockAuthMessage,
  swiftPosTimeClockBuildSuffix,
  swiftPosTimeClockFailureMessage,
  validateTimeClockRange,
  workedMinutesFromSpan,
  type ExistingTimeClockImportRow,
  type SwiftPosClockStaffRef,
  type SwiftPosCommittedClockCandidate,
  type SwiftPosFinishedClock,
  type SwiftPosTimeClockReport,
} from '@/lib/swiftpos-timeclock'
import { buildSwiftPosLocationOwnership } from '@/lib/swiftpos-venue-locations'

const TZ = 'Pacific/Auckland'

const STAFF: SwiftPosClockStaffRef[] = [
  { id: 's1', firstName: 'JANE', lastName: 'DOE', swiftPosId: '17' },
  { id: 's2', firstName: 'JOHN', lastName: 'SMITH', swiftPosId: ' 18 ' },
  { id: 's3', firstName: 'DUP', lastName: 'ONE', swiftPosId: '99' },
  { id: 's4', firstName: 'DUP', lastName: 'TWO', swiftPosId: '99' },
  { id: 's5', firstName: 'NO', lastName: 'CODE', swiftPosId: null },
]

function emptyReport(overrides: Partial<SwiftPosTimeClockReport> = {}): SwiftPosTimeClockReport {
  return {
    touchState: 'live',
    touchNote: null,
    salesProvider: 'sqlserver',
    live: [],
    committed: [],
    finished: [],
    truncated: { live: false, committed: false, finished: false },
    finishedSupported: true,
    ...overrides,
  }
}

function committedCandidate(
  overrides: Partial<SwiftPosCommittedClockCandidate> = {},
): SwiftPosCommittedClockCandidate {
  return {
    swiftPosClockId: 'guid-1',
    clockingGuid: 'guid-1',
    vendorId: '9001',
    clerk: '17',
    clerkName: 'JANE DOE',
    staffId: 's1',
    staffName: 'JANE DOE',
    clockIn: new Date('2026-12-15T19:00:00.000Z'),
    clockOut: new Date('2026-12-16T03:30:00.000Z'),
    breaksMinutes: 45,
    note: 'OPEN SHIFT',
    ...overrides,
  }
}

describe('parseTimeClockReport', () => {
  it('parses the camelCase v1 envelope with live + committed rows and break pairs', () => {
    const report = parseTimeClockReport({
      sources: {
        touch: { state: 'live', note: null },
        sales: { provider: 'sqlserver' },
      },
      live: [
        {
          id: 12,
          clockingGuid: 'ABCDEF00-0000-0000-0000-000000000001',
          source: 'live',
          clerk: 17,
          clerkName: 'Jane Doe',
          clockOn: '2026-12-16 08:02:11',
          clockOff: null,
          breaks: [{ start: '2026-12-16 12:00:00', end: null }],
          location: 1,
          locationName: 'MAIN BAR',
          roleId: 2,
          role: 'BARISTA',
          payRate: 24.5,
          shiftNotes: '',
        },
      ],
      committed: [
        {
          id: 9001,
          clockingGuid: 'abcdef00-0000-0000-0000-000000000002',
          source: 'committed',
          clerk: 18,
          clerkName: 'John Smith',
          clockOn: '2026-12-16 07:00:00',
          clockOff: '2026-12-16 15:30:00',
          breaks: [
            { start: '2026-12-16 10:00:00', end: '2026-12-16 10:15:00' },
            { start: null, end: null },
            { start: '2026-12-16 13:00:00', end: '2026-12-16 13:30:00' },
          ],
          location: 2,
          locationName: '',
          roleId: 3,
          role: null,
          payRate: 25,
          shiftNotes: '  BUSY NIGHT  ',
        },
      ],
      truncated: { live: false, committed: true },
    })

    expect(report.touchState).toBe('live')
    expect(report.touchNote).toBeNull()
    expect(report.salesProvider).toBe('sqlserver')
    expect(report.truncated).toEqual({ live: false, committed: true, finished: false })
    expect(report.finished).toEqual([])
    expect(report.finishedSupported).toBe(false)
    expect(report.live).toHaveLength(1)
    expect(report.live[0]).toMatchObject({
      id: '12',
      clockingGuid: 'ABCDEF00-0000-0000-0000-000000000001',
      source: 'live',
      clerk: '17',
      clerkName: 'Jane Doe',
      clockOn: '2026-12-16 08:02:11',
      clockOff: null,
      locationName: 'MAIN BAR',
      role: 'BARISTA',
      payRate: 24.5,
      shiftNotes: null,
    })
    expect(report.live[0].breaks).toEqual([{ start: '2026-12-16 12:00:00', end: null }])
    expect(report.committed[0]).toMatchObject({
      id: '9001',
      source: 'committed',
      clerk: '18',
      clockOff: '2026-12-16 15:30:00',
      shiftNotes: 'BUSY NIGHT',
    })
    expect(report.committed[0].breaks).toEqual([
      { start: '2026-12-16 10:00:00', end: '2026-12-16 10:15:00' },
      { start: '2026-12-16 13:00:00', end: '2026-12-16 13:30:00' },
    ])
  })

  it('tolerates PascalCase fields, flat BreakStart columns and missing source markers', () => {
    const report = parseTimeClockReport({
      Sources: { Touch: { State: 'snapshot', Note: 'live unavailable' } },
      Live: [
        {
          ID: 5,
          ClockingGUID: 'guid-live',
          Clerk: 17,
          Clerk_Name: 'Jane Doe',
          ClockOn: '2026-12-16 08:00:00',
          ClockOff: null,
          BreakStart1: '2026-12-16 12:00:00',
          BreakEnd1: '2026-12-16 12:15:00',
          Location: 1,
          LocationName: 'BAR',
        },
      ],
      Committed: [{ ID: 6, Clerk: 18, ClockOn: '2026-12-16 09:00:00' }],
      Truncated: true,
    })

    expect(report.touchState).toBe('snapshot')
    expect(report.touchNote).toBe('live unavailable')
    expect(report.live[0]).toMatchObject({ id: '5', clockingGuid: 'guid-live', source: 'live' })
    expect(report.live[0].breaks).toEqual([
      { start: '2026-12-16 12:00:00', end: '2026-12-16 12:15:00' },
    ])
    expect(report.committed[0].source).toBe('committed')
    expect(report.truncated).toEqual({ live: true, committed: true, finished: true })
    expect(report.finishedSupported).toBe(false)
  })

  it('derives the touch state from row markers and returns empty on a malformed body', () => {
    const snapshot = parseTimeClockReport({
      live: [{ id: 1, source: 'snapshot', clerk: 1, clockOn: '2026-12-16 08:00:00' }],
    })
    expect(snapshot.touchState).toBe('snapshot')

    const malformed = parseTimeClockReport('not json')
    expect(malformed.touchState).toBe('unknown')
    expect(malformed.live).toEqual([])
    expect(malformed.committed).toEqual([])
    expect(malformed.finished).toEqual([])
    expect(malformed.truncated).toEqual({ live: false, committed: false, finished: false })
    expect(malformed.finishedSupported).toBe(false)
  })

  it('parses the additive `finished` list + truncated.finished (#445) and reports support', () => {
    const report = parseTimeClockReport({
      sources: { touch: { state: 'live' } },
      live: [],
      committed: [],
      finished: [
        {
          id: 51,
          clockingGuid: 'ABCDEF00-0000-0000-0000-000000000051',
          source: 'live',
          clerk: 17,
          clerkName: 'Jane Doe',
          clockOn: '2026-12-16 08:00:00',
          clockOff: '2026-12-16 16:30:00',
          breaks: [{ start: '2026-12-16 12:00:00', end: '2026-12-16 12:30:00' }],
          location: 1,
          locationName: 'MAIN BAR',
          role: 'BARISTA',
          payRate: 24.5,
        },
      ],
      truncated: { live: false, committed: false, finished: true },
    })
    expect(report.finishedSupported).toBe(true)
    expect(report.truncated).toEqual({ live: false, committed: false, finished: true })
    expect(report.finished).toHaveLength(1)
    expect(report.finished[0]).toMatchObject({
      id: '51',
      clockingGuid: 'ABCDEF00-0000-0000-0000-000000000051',
      source: 'live',
      clerk: '17',
      clockOn: '2026-12-16 08:00:00',
      clockOff: '2026-12-16 16:30:00',
      locationName: 'MAIN BAR',
      role: 'BARISTA',
    })
    expect(report.finished[0].breaks).toEqual([
      { start: '2026-12-16 12:00:00', end: '2026-12-16 12:30:00' },
    ])

    const pascal = parseTimeClockReport({
      Sources: { Touch: { State: 'snapshot' } },
      Finished: [
        {
          ID: 52,
          Source: 'snapshot',
          Clerk: 17,
          ClockOn: '2026-12-16 08:00:00',
          ClockOff: '2026-12-16 12:00:00',
        },
      ],
      Truncated: { Finished: true },
    })
    expect(pascal.finishedSupported).toBe(true)
    expect(pascal.finished[0]).toMatchObject({ id: '52', source: 'snapshot' })
    expect(pascal.truncated).toEqual({ live: false, committed: false, finished: true })
  })

  it('treats an absent `finished` field as unsupported with an empty list (#445)', () => {
    const report = parseTimeClockReport({ live: [], committed: [] })
    expect(report.finished).toEqual([])
    expect(report.finishedSupported).toBe(false)
    expect(report.truncated.finished).toBe(false)

    const emptyArray = parseTimeClockReport({ live: [], committed: [], finished: [] })
    expect(emptyArray.finished).toEqual([])
    expect(emptyArray.finishedSupported).toBe(true)
  })
})

describe('timeclock §5.7 contract verification', () => {
  it('parses the pinned §5.7 example shape (space-separated times, lowercase GUID, sources wrapper)', () => {
    const report = parseTimeClockReport({
      sources: {
        touch: { state: 'live', note: null },
        sales: { provider: 'sqlserver' },
      },
      live: [
        {
          id: 12,
          clockingGuid: '3f0cd2a1-0000-4000-8000-00000000abcd',
          clerk: 17,
          clerkName: 'Jane Doe',
          clockOn: '2026-12-16 08:02:11',
          clockOff: null,
          breaks: [{ start: '2026-12-16 12:05:00', end: null }],
          location: 1,
          locationName: 'Akarana Eatery',
          roleId: 2,
          role: null,
          payRate: 24.5,
          shiftNotes: '',
          source: 'live',
        },
      ],
      committed: [
        {
          id: 9001,
          clockingGuid: '3f0cd2a1-0000-4000-8000-00000000abcd',
          clerk: 17,
          clerkName: 'Jane Doe',
          clockOn: '2026-12-15 08:00:00',
          clockOff: '2026-12-15 16:30:00',
          breaks: [{ start: '2026-12-15 12:00:00', end: '2026-12-15 12:30:00' }],
          location: 1,
          locationName: 'Akarana Eatery',
          roleId: 2,
          role: 'Supervisor',
          payRate: 24.5,
          shiftNotes: '',
          source: 'committed',
        },
      ],
      truncated: { live: false, committed: false },
    })

    expect(report.touchState).toBe('live')
    expect(report.touchNote).toBeNull()
    expect(report.salesProvider).toBe('sqlserver')
    expect(report.truncated).toEqual({ live: false, committed: false, finished: false })
    expect(report.live[0]).toMatchObject({
      id: '12',
      clockingGuid: '3f0cd2a1-0000-4000-8000-00000000abcd',
      source: 'live',
      clerk: '17',
      clerkName: 'Jane Doe',
      clockOn: '2026-12-16 08:02:11',
      clockOff: null,
      location: '1',
      locationName: 'Akarana Eatery',
      roleId: '2',
      role: null,
      payRate: 24.5,
      shiftNotes: null,
    })
    expect(report.live[0].breaks).toEqual([{ start: '2026-12-16 12:05:00', end: null }])
    expect(report.committed[0]).toMatchObject({
      id: '9001',
      clockingGuid: '3f0cd2a1-0000-4000-8000-00000000abcd',
      source: 'committed',
      clerk: '17',
      clockOn: '2026-12-15 08:00:00',
      clockOff: '2026-12-15 16:30:00',
      role: 'Supervisor',
      payRate: 24.5,
      shiftNotes: null,
    })
    expect(report.committed[0].breaks).toEqual([
      { start: '2026-12-15 12:00:00', end: '2026-12-15 12:30:00' },
    ])
  })

  it('tolerates live rows with clockingGuid null and a Touch-unavailable partial 200', () => {
    const noGuid = parseTimeClockReport({
      sources: { touch: { state: 'live', note: null }, sales: { provider: 'sqlserver' } },
      live: [
        {
          id: 13,
          clockingGuid: null,
          clerk: 17,
          clerkName: 'Jane Doe',
          clockOn: '2026-12-16 08:02:11',
          clockOff: null,
          breaks: [],
          source: 'live',
        },
      ],
      committed: [],
      truncated: { live: false, committed: false },
    })
    expect(noGuid.touchState).toBe('live')
    expect(noGuid.live).toHaveLength(1)
    expect(noGuid.live[0]).toMatchObject({ id: '13', clockingGuid: null, source: 'live' })

    const partial = parseTimeClockReport({
      sources: {
        touch: {
          state: 'unavailable',
          note: 'Live Table Tracking is not configured — showing the last mirrored snapshot.',
        },
        sales: { provider: 'sqlserver' },
      },
      live: [],
      committed: [],
      truncated: { live: false, committed: true },
    })
    expect(partial.touchState).toBe('unavailable')
    expect(partial.touchNote).toBe(
      'Live Table Tracking is not configured — showing the last mirrored snapshot.',
    )
    expect(partial.live).toEqual([])
    expect(partial.truncated.committed).toBe(true)
  })
})

describe('parseWallClockInstant', () => {
  it('resolves unzoned NZ wall-clock strings against the venue timezone (NZDT +13)', () => {
    const instant = parseWallClockInstant('2026-12-16 08:02:11', TZ)
    expect(instant?.toISOString()).toBe('2026-12-15T19:02:11.000Z')
  })

  it('handles NZST (+12), ISO T separator and explicit zone offsets', () => {
    expect(parseWallClockInstant('2026-06-15 09:00:00', TZ)?.toISOString()).toBe(
      '2026-06-14T21:00:00.000Z',
    )
    expect(parseWallClockInstant('2026-12-16T08:02', TZ)?.toISOString()).toBe(
      '2026-12-15T19:02:00.000Z',
    )
    expect(parseWallClockInstant('2026-12-16T08:02:11Z', TZ)?.toISOString()).toBe(
      '2026-12-16T08:02:11.000Z',
    )
    expect(parseWallClockInstant('2026-12-16 08:02:11+13:00', TZ)?.toISOString()).toBe(
      '2026-12-15T19:02:11.000Z',
    )
  })

  it('rejects blank, impossible or malformed values', () => {
    expect(parseWallClockInstant('', TZ)).toBeNull()
    expect(parseWallClockInstant(null, TZ)).toBeNull()
    expect(parseWallClockInstant('2026-02-31 08:00:00', TZ)).toBeNull()
    expect(parseWallClockInstant('16/12/2026 08:00', TZ)).toBeNull()
    expect(parseWallClockInstant('2026-12-16 25:00:00', TZ)).toBeNull()
  })
})

describe('break + worked minutes', () => {
  it('sums complete break pairs and ignores open or invalid pairs', () => {
    const minutes = breakMinutesFromPairs(
      [
        { start: '2026-12-16 12:00:00', end: '2026-12-16 12:15:00' },
        { start: '2026-12-16 15:00:00', end: '2026-12-16 15:30:00' },
        { start: '2026-12-16 18:00:00', end: null },
        { start: '2026-12-16 19:00:00', end: '2026-12-16 18:00:00' },
        { start: null, end: null },
      ],
      TZ,
    )
    expect(minutes).toBe(45)
  })

  it('matches the payslip break rule (rest paid, meal unpaid)', () => {
    // 8h shift; a 10m rest break is paid.
    expect(workedMinutesFromSpan(480, 10)).toBe(480)
    // 8h shift; a 30m break is classified as the unpaid meal break.
    expect(workedMinutesFromSpan(480, 30)).toBe(450)
  })
})

describe('clerk matching', () => {
  it('normalises trim/uppercase and reports unmatched and ambiguous codes', () => {
    expect(normaliseClerkCode(' 17 ')).toBe('17')
    expect(normaliseClerkCode(' a1 ')).toBe('A1')
    expect(normaliseClerkCode('')).toBeNull()

    const index = buildStaffClerkIndex(STAFF)
    expect(matchClerkCode(index, ' 17 ')).toMatchObject({ status: 'MATCHED' })
    expect(matchClerkCode(index, '18')).toMatchObject({
      status: 'MATCHED',
      staff: { id: 's2' },
    })
    expect(matchClerkCode(index, '55')).toEqual({ status: 'UNMATCHED' })
    expect(matchClerkCode(index, '99')).toMatchObject({ status: 'AMBIGUOUS' })
    expect(matchClerkCode(index, '99')).toHaveProperty('candidates', [
      expect.objectContaining({ id: 's3' }),
      expect.objectContaining({ id: 's4' }),
    ])
    expect(matchClerkCode(index, null)).toEqual({ status: 'NO_CLERK' })
  })

  it('uses ClockingGUID (lowercased) and falls back to the vendor ID', () => {
    expect(clockingKey({ clockingGuid: 'ABCDEF00-0000-0000-0000-000000000001', id: '12' })).toBe(
      'abcdef00-0000-0000-0000-000000000001',
    )
    expect(clockingKey({ clockingGuid: '00000000-0000-0000-0000-000000000000', id: '9001' })).toBe(
      '9001',
    )
    expect(clockingKey({ clockingGuid: null, id: '9001' })).toBe('9001')
    expect(clockingKey({ clockingGuid: null, id: null })).toBeNull()
    expect(nonEmptyClockingGuid({ clockingGuid: ' ABCDEF00-0000-0000-0000-000000000001 ' })).toBe(
      'abcdef00-0000-0000-0000-000000000001',
    )
    expect(nonEmptyClockingGuid({ clockingGuid: '00000000-0000-0000-0000-000000000000' })).toBeNull()
    expect(nonEmptyClockingGuid({ clockingGuid: null })).toBeNull()
  })
})

describe('classifyTimeClockReport', () => {
  const NOW = new Date('2026-12-16T02:00:00.000Z') // 15:00 NZDT
  const baseArgs = { staff: STAFF, timezone: TZ, from: '2026-12-16', to: '2026-12-16', now: NOW }

  it('projects matched live open clocks with elapsed minutes, break state and source marker', () => {
    const report = parseTimeClockReport({
      sources: { touch: { state: 'live' } },
      live: [
        {
          id: 12,
          clockingGuid: 'guid-live',
          source: 'live',
          clerk: 17,
          clerkName: 'Jane Doe',
          clockOn: '2026-12-16 09:00:00', // 2026-12-15T20:00Z => 6h elapsed at NOW
          clockOff: null,
          breaks: [{ start: '2026-12-16 14:00:00', end: null }],
          location: 1,
          locationName: 'MAIN BAR',
          role: 'BARISTA',
        },
        {
          id: 13,
          source: 'snapshot',
          clerk: 18,
          clockOn: '2026-12-16 10:00:00',
          clockOff: null,
          breaks: [],
        },
        // Closed row leaking into live is ignored.
        { id: 14, clerk: 17, clockOn: '2026-12-16 06:00:00', clockOff: '2026-12-16 09:00:00' },
        // Unmatched + ambiguous clerks surface, not dropped.
        { id: 15, clerk: 55, clerkName: 'NEW PERSON', clockOn: '2026-12-16 08:00:00' },
        { id: 16, clerk: 99, clerkName: 'DUP PERSON', clockOn: '2026-12-16 08:00:00' },
      ],
    })

    const out = classifyTimeClockReport({ report, ...baseArgs })
    expect(out.live).toHaveLength(2)
    expect(out.live[0]).toMatchObject({
      staffId: 's1',
      staffName: 'JANE DOE',
      source: 'live',
      clockOn: '2026-12-15T20:00:00.000Z',
      clockOnLocal: '09:00',
      elapsedMinutes: 360,
      breakState: 'ON_BREAK',
      breakSinceLocal: '14:00',
      breaksMinutes: 0,
      payRate: null,
      locationName: 'MAIN BAR',
      role: 'BARISTA',
    })
    expect(out.live[1]).toMatchObject({
      staffId: 's2',
      source: 'snapshot',
      elapsedMinutes: 300,
      breakState: 'WORKING',
    })
    expect(out.unmatchedClerks).toEqual([
      {
        clerk: '55',
        clerkName: 'NEW PERSON',
        sources: ['live'],
        reason: 'UNMATCHED',
        candidateCount: 0,
      },
      {
        clerk: '99',
        clerkName: 'DUP PERSON',
        sources: ['live'],
        reason: 'AMBIGUOUS',
        candidateCount: 2,
      },
    ])
  })

  it('builds committed import candidates in range, keeps open rows pending, and ignores rows outside the local day', () => {
    const report = parseTimeClockReport({
      committed: [
        {
          id: 9001,
          clockingGuid: 'GUID-1',
          clerk: 17,
          clerkName: 'Jane Doe',
          clockOn: '2026-12-16 08:00:00',
          clockOff: '2026-12-16 16:30:00',
          breaks: [
            { start: '2026-12-16 12:00:00', end: '2026-12-16 12:30:00' },
            { start: '2026-12-16 15:00:00', end: '2026-12-16 15:15:00' },
          ],
          shiftNotes: '  note here  ',
          role: 'BARISTA',
          payRate: 26.5,
        },
        {
          // No GUID → fallback to vendor ID. Still open → pending, not imported.
          id: 9002,
          clerk: 18,
          clerkName: 'John Smith',
          clockOn: '2026-12-16 09:00:00',
          clockOff: null,
          breaks: [],
        },
        {
          // Previous local day — excluded by the range.
          id: 9003,
          clockingGuid: 'guid-yesterday',
          clerk: 17,
          clockOn: '2026-12-15 09:00:00',
          clockOff: '2026-12-15 17:00:00',
        },
      ],
    })

    const out = classifyTimeClockReport({ report, ...baseArgs })
    expect(out.committed).toHaveLength(1)
    expect(out.committed[0]).toMatchObject({
      swiftPosClockId: 'guid-1',
      staffId: 's1',
      breaksMinutes: 45,
      note: 'note here',
      // Additive completed-row fields for the live-staff widget (#627).
      role: 'BARISTA',
      payRate: 26.5,
    })
    expect(out.committed[0].clockIn.toISOString()).toBe('2026-12-15T19:00:00.000Z')
    expect(out.committed[0].clockOut?.toISOString()).toBe('2026-12-16T03:30:00.000Z')
    expect(out.pendingCommitted).toEqual([
      {
        swiftPosClockId: '9002',
        clerk: '18',
        clerkName: 'John Smith',
        staffName: 'JOHN SMITH',
        clockIn: '2026-12-15T20:00:00.000Z',
        staffId: 's2',
        role: null,
        location: null,
        locationName: null,
        clockOnLocal: '09:00',
        breaksMinutes: 0,
        breakState: 'WORKING',
        breakSinceLocal: null,
        payRate: null,
      },
    ])
    expect(out.rowsOutsideRange).toBe(1)
  })

  it('projects open committed rows with break pairs, break state, location, role and pay rate (#419)', () => {
    const report = parseTimeClockReport({
      committed: [
        {
          id: 9009,
          clockingGuid: 'guid-open-break',
          clerk: 17,
          clerkName: 'Jane Doe',
          clockOn: '2026-12-16 08:00:00',
          clockOff: null,
          breaks: [
            { start: '2026-12-16 10:00:00', end: '2026-12-16 10:15:00' },
            { start: '2026-12-16 14:00:00', end: null },
          ],
          location: 1,
          locationName: 'MAIN BAR',
          role: 'BARISTA',
          payRate: 24.5,
        },
      ],
    })
    const out = classifyTimeClockReport({ report, ...baseArgs })
    expect(out.committed).toEqual([])
    expect(out.pendingCommitted).toEqual([
      {
        swiftPosClockId: 'guid-open-break',
        clerk: '17',
        clerkName: 'Jane Doe',
        staffName: 'JANE DOE',
        clockIn: '2026-12-15T19:00:00.000Z',
        staffId: 's1',
        role: 'BARISTA',
        location: '1',
        locationName: 'MAIN BAR',
        clockOnLocal: '08:00',
        breaksMinutes: 15,
        breakState: 'ON_BREAK',
        breakSinceLocal: '14:00',
        payRate: 24.5,
      },
    ])
  })

  it('reports a live row with no clerk number instead of dropping it', () => {
    const report = parseTimeClockReport({
      live: [
        {
          id: 21,
          clerkName: 'MYSTERY PERSON',
          clockOn: '2026-12-16 08:00:00',
          clockOff: null,
        },
      ],
    })
    const out = classifyTimeClockReport({ report, ...baseArgs })
    expect(out.live).toEqual([])
    expect(out.unmatchedClerks).toEqual([
      {
        clerk: '',
        clerkName: 'MYSTERY PERSON',
        sources: ['live'],
        reason: 'MISSING_CLERK',
        candidateCount: 0,
      },
    ])
  })

  it('reports unmatched committed clerks, merges sources, and flags invalid rows', () => {
    const report = parseTimeClockReport({
      live: [{ id: 1, clerk: 55, clerkName: 'NEW PERSON', clockOn: '2026-12-16 08:00:00' }],
      committed: [
        { id: 2, clerk: 55, clerkName: 'NEW PERSON', clockOn: '2026-12-16 08:00:00' },
        { id: 3, clerk: 99, clockOn: '2026-12-16 08:00:00' },
        { id: 4, clerk: 17, clockOn: 'not a time' },
        { id: 5, clerk: 17, clockOn: '2026-12-16 08:00:00', clockOff: 'garbage' },
        { id: 6, clockOn: '2026-12-16 08:00:00' },
        { clockingGuid: null, clerk: 17, clockOn: '2026-12-16 08:00:00' },
      ],
    })

    const out = classifyTimeClockReport({ report, ...baseArgs })
    expect(out.committed).toEqual([])
    expect(out.unmatchedClerks).toEqual([
      {
        clerk: '55',
        clerkName: 'NEW PERSON',
        sources: ['live', 'committed'],
        reason: 'UNMATCHED',
        candidateCount: 0,
      },
      {
        clerk: '99',
        clerkName: null,
        sources: ['committed'],
        reason: 'AMBIGUOUS',
        candidateCount: 2,
      },
    ])
    expect(out.invalidCommitted.map((row) => row.reason)).toEqual([
      'MISSING_CLOCK_ON',
      'INVALID_CLOCK_OFF',
      'MISSING_CLERK',
      'MISSING_ID',
    ])
  })

  it('drops ignored clerk codes from unmatched clerks while keeping other unmatched rows (#444)', () => {
    const report = parseTimeClockReport({
      live: [{ id: 1, clerk: 55, clerkName: 'IGNORED PERSON', clockOn: '2026-12-16 08:00:00' }],
      committed: [
        { id: 2, clerk: 55, clerkName: 'IGNORED PERSON', clockOn: '2026-12-16 08:00:00' },
        { id: 3, clerk: 99, clerkName: 'DUP PERSON', clockOn: '2026-12-16 08:00:00' },
      ],
    })
    const out = classifyTimeClockReport({ ...baseArgs, ignoredClerkIds: [' 55 '], report })
    expect(out.unmatchedClerks).toEqual([
      {
        clerk: '99',
        clerkName: 'DUP PERSON',
        sources: ['committed'],
        reason: 'AMBIGUOUS',
        candidateCount: 2,
      },
    ])
  })

  it('keys committed rows by lowercased ClockingGUID with zero-GUID and missing-GUID vendor id fallbacks', () => {
    const report = parseTimeClockReport({
      committed: [
        {
          id: 9001,
          clockingGuid: 'ABCDEF00-0000-0000-0000-000000000001',
          clerk: 17,
          clockOn: '2026-12-16 08:00:00',
          clockOff: '2026-12-16 12:00:00',
        },
        {
          id: 9002,
          clockingGuid: '00000000-0000-0000-0000-000000000000',
          clerk: 17,
          clockOn: '2026-12-16 08:00:00',
          clockOff: '2026-12-16 12:00:00',
        },
        {
          id: 9003,
          clockingGuid: null,
          clerk: 18,
          clockOn: '2026-12-16 08:00:00',
          clockOff: '2026-12-16 12:00:00',
        },
      ],
    })
    const out = classifyTimeClockReport({ report, ...baseArgs })
    expect(out.committed.map((row) => row.swiftPosClockId)).toEqual([
      'abcdef00-0000-0000-0000-000000000001',
      '9002',
      '9003',
    ])
  })

  it('dedupes committed rows by vendor identity, preferring the closed row', () => {
    const report = parseTimeClockReport({
      committed: [
        {
          id: 9001,
          clockingGuid: 'guid-dup',
          clerk: 17,
          clockOn: '2026-12-16 08:00:00',
          clockOff: null,
        },
        {
          id: 9002,
          clockingGuid: 'guid-dup',
          clerk: 17,
          clockOn: '2026-12-16 08:00:00',
          clockOff: '2026-12-16 16:00:00',
        },
      ],
    })
    const out = classifyTimeClockReport({ report, ...baseArgs })
    expect(out.duplicatesDropped).toBe(1)
    expect(out.committed).toHaveLength(1)
    expect(out.committed[0].clockOut?.toISOString()).toBe('2026-12-16T03:00:00.000Z')
  })
})

describe('finished Touch clocks awaiting commit (#445)', () => {
  const NOW = new Date('2026-12-16T02:00:00.000Z') // 15:00 NZDT
  const baseArgs = { staff: STAFF, timezone: TZ, from: '2026-12-16', to: '2026-12-16', now: NOW }

  it('classifies matched finished rows with overnight overlap, worked minutes, source and location', () => {
    const report = parseTimeClockReport({
      sources: { touch: { state: 'live' } },
      finished: [
        {
          // Overnight: clocked on yesterday 22:00, off today 06:30 → overlaps today.
          id: 51,
          clockingGuid: 'GUID-FIN-OVERNIGHT',
          clerk: 17,
          clerkName: 'Jane Doe',
          clockOn: '2026-12-15 22:00:00',
          clockOff: '2026-12-16 06:30:00',
          breaks: [{ start: '2026-12-16 02:00:00', end: '2026-12-16 02:30:00' }],
          location: 1,
          locationName: 'MAIN BAR',
          role: 'BARISTA',
          payRate: 23.75,
        },
        {
          // Entirely yesterday — outside the selected day.
          id: 52,
          clockingGuid: 'GUID-FIN-YESTERDAY',
          clerk: 17,
          clockOn: '2026-12-15 08:00:00',
          clockOff: '2026-12-15 16:00:00',
        },
        {
          // Snapshot row from today.
          id: 53,
          clockingGuid: 'GUID-FIN-TODAY',
          source: 'snapshot',
          clerk: 18,
          clerkName: 'John Smith',
          clockOn: '2026-12-16 09:00:00',
          clockOff: '2026-12-16 12:00:00',
          breaks: [],
        },
        {
          // Still open — cannot be a finished row.
          id: 54,
          clerk: 17,
          clockOn: '2026-12-16 13:00:00',
          clockOff: null,
        },
      ],
    })
    const out = classifyTimeClockReport({ report, ...baseArgs })
    expect(out.finishedSupported).toBe(true)
    expect(out.finished).toHaveLength(2)
    // Sorted newest clock-off first.
    expect(out.finished.map((row) => row.id)).toEqual(['53', '51'])
    expect(out.finished[0]).toMatchObject({
      staffId: 's2',
      staffName: 'JOHN SMITH',
      source: 'snapshot',
      clockOnLocal: '09:00',
      clockOffLocal: '12:00',
      workedMinutes: 180,
      noGuid: false,
    })
    expect(out.finished[1]).toMatchObject({
      staffId: 's1',
      staffName: 'JANE DOE',
      source: 'live',
      clerk: '17',
      clerkName: 'Jane Doe',
      clockOn: '2026-12-15T09:00:00.000Z',
      clockOff: '2026-12-15T17:30:00.000Z',
      clockOnLocal: '22:00',
      clockOffLocal: '06:30',
      breaksMinutes: 30,
      workedMinutes: workedMinutesFromSpan(510, 30),
      location: '1',
      locationName: 'MAIN BAR',
      role: 'BARISTA',
      payRate: 23.75,
      noGuid: false,
    })
    // Finished rows are display-only: never import candidates.
    expect(out.committed).toEqual([])
    expect(out.pendingCommitted).toEqual([])
  })

  it('keeps a shift that overlaps a multi-day range only on its clock-on or clock-off day', () => {
    const report = parseTimeClockReport({
      finished: [
        {
          id: 61,
          clockingGuid: 'GUID-ONLY-ON',
          clerk: 17,
          clockOn: '2026-12-16 22:00:00',
          clockOff: '2026-12-17 06:00:00',
        },
        {
          id: 62,
          clockingGuid: 'GUID-ONLY-OFF',
          clerk: 18,
          clockOn: '2026-12-15 22:00:00',
          clockOff: '2026-12-16 06:00:00',
        },
        {
          id: 63,
          clockingGuid: 'GUID-OUTSIDE',
          clerk: 17,
          clockOn: '2026-12-14 22:00:00',
          clockOff: '2026-12-15 06:00:00',
        },
      ],
    })
    const out = classifyTimeClockReport({ report, ...baseArgs })
    expect(out.finished.map((row) => row.id).sort()).toEqual(['61', '62'])
  })

  it('dedupes finished rows by ClockingGUID against committed rows, falls back to clerk + clockOn without a GUID, and never compares Touch id', () => {
    const report = parseTimeClockReport({
      committed: [
        {
          id: 9000,
          clockingGuid: 'GUID-DUP',
          clerk: 17,
          clockOn: '2026-12-16 08:00:00',
          clockOff: '2026-12-16 12:00:00',
        },
        {
          // Open committed row, no GUID: clockOn 09:00 for clerk 18.
          id: 9003,
          clerk: 18,
          clockOn: '2026-12-16 09:00:00',
          clockOff: null,
        },
        {
          // Committed row without a GUID whose vendor id (9001) is reused as a
          // Touch id below — the two ids come from different databases.
          id: 9001,
          clerk: 17,
          clockOn: '2026-12-16 06:00:00',
          clockOff: '2026-12-16 07:00:00',
        },
      ],
      finished: [
        {
          // Same GUID as committed (case-insensitive) → dropped.
          id: 55,
          clockingGuid: 'guid-dup',
          clerk: 17,
          clockOn: '2026-12-16 08:00:00',
          clockOff: '2026-12-16 12:00:00',
        },
        {
          // Touch id 9001 collides with the committed vendor id 9001 but is a
          // different clerk/time → kept and flagged `noGuid`.
          id: 9001,
          clockingGuid: null,
          clerk: 18,
          clockOn: '2026-12-16 10:00:00',
          clockOff: '2026-12-16 14:00:00',
        },
        {
          // Zero GUID → treated as no GUID; clerk + clockOn matches the open
          // committed row at 09:00 → dropped.
          id: 9004,
          clockingGuid: '00000000-0000-0000-0000-000000000000',
          clerk: 18,
          clockOn: '2026-12-16 09:00:00',
          clockOff: '2026-12-16 13:00:00',
        },
        {
          id: 9005,
          clockingGuid: 'GUID-FIN-UNIQUE',
          clerk: 17,
          clockOn: '2026-12-16 07:00:00',
          clockOff: '2026-12-16 11:00:00',
        },
      ],
    })
    const out = classifyTimeClockReport({ report, ...baseArgs })
    expect(out.finished.map((row) => row.id)).toEqual(['9001', '9005'])
    expect(out.finished[0].noGuid).toBe(true)
    expect(out.finished[1].noGuid).toBe(false)
    // Deduped finished rows never enter the committed import candidates.
    expect(out.committed.map((row) => row.swiftPosClockId)).toEqual(['guid-dup', '9001'])
    expect(out.pendingCommitted.map((row) => row.swiftPosClockId)).toEqual(['9003'])
  })

  it('reports finished unmatched / ambiguous / missing-clerk rows and merges the FINISHED source', () => {
    const report = parseTimeClockReport({
      live: [{ id: 1, clerk: 55, clerkName: 'NEW PERSON', clockOn: '2026-12-16 08:00:00' }],
      finished: [
        {
          id: 71,
          clerk: 55,
          clerkName: 'NEW PERSON',
          clockOn: '2026-12-16 08:00:00',
          clockOff: '2026-12-16 12:00:00',
        },
        {
          id: 72,
          clerk: 99,
          clerkName: 'DUP PERSON',
          clockOn: '2026-12-16 08:00:00',
          clockOff: '2026-12-16 12:00:00',
        },
        {
          id: 73,
          clerkName: 'MYSTERY PERSON',
          clockOn: '2026-12-16 08:00:00',
          clockOff: '2026-12-16 12:00:00',
        },
      ],
    })
    const out = classifyTimeClockReport({ report, ...baseArgs })
    expect(out.finished).toEqual([])
    expect(out.unmatchedClerks).toEqual([
      {
        clerk: '',
        clerkName: 'MYSTERY PERSON',
        sources: ['finished'],
        reason: 'MISSING_CLERK',
        candidateCount: 0,
      },
      {
        clerk: '55',
        clerkName: 'NEW PERSON',
        sources: ['live', 'finished'],
        reason: 'UNMATCHED',
        candidateCount: 0,
      },
      {
        clerk: '99',
        clerkName: 'DUP PERSON',
        sources: ['finished'],
        reason: 'AMBIGUOUS',
        candidateCount: 2,
      },
    ])

    const ignored = classifyTimeClockReport({ ...baseArgs, ignoredClerkIds: ['55'], report })
    expect(ignored.unmatchedClerks.map((row) => row.clerk)).toEqual(['', '99'])
  })

  it('mirrors finishedSupported=false and an empty list on older vendor builds', () => {
    const report = parseTimeClockReport({ live: [], committed: [] })
    const out = classifyTimeClockReport({ report, ...baseArgs })
    expect(out.finishedSupported).toBe(false)
    expect(out.finished).toEqual([])
  })

  it('filters finished rows against existing local TimeClock keys by GUID only', () => {
    const rows: SwiftPosFinishedClock[] = [
      {
        id: '51',
        clockingGuid: 'GUID-LOCAL',
        source: 'live',
        clerk: '17',
        clerkName: 'Jane Doe',
        staffId: 's1',
        staffName: 'JANE DOE',
        clockOn: '2026-12-15T19:00:00.000Z',
        clockOff: '2026-12-16T03:00:00.000Z',
        clockOnLocal: '08:00',
        clockOffLocal: '16:00',
        breaksMinutes: 0,
        workedMinutes: 480,
        location: null,
        locationName: null,
        role: null,
        roleId: null,
        noGuid: false,
      },
      {
        id: '9001',
        clockingGuid: null,
        source: 'live',
        clerk: '18',
        clerkName: null,
        staffId: 's2',
        staffName: 'JOHN SMITH',
        clockOn: '2026-12-15T20:00:00.000Z',
        clockOff: '2026-12-16T04:00:00.000Z',
        clockOnLocal: '09:00',
        clockOffLocal: '17:00',
        breaksMinutes: 0,
        workedMinutes: 480,
        location: null,
        locationName: null,
        role: null,
        roleId: null,
        noGuid: true,
      },
      {
        id: '777',
        clockingGuid: '00000000-0000-0000-0000-000000000000',
        source: 'snapshot',
        clerk: '18',
        clerkName: null,
        staffId: 's2',
        staffName: 'JOHN SMITH',
        clockOn: '2026-12-15T21:00:00.000Z',
        clockOff: '2026-12-16T05:00:00.000Z',
        clockOnLocal: '10:00',
        clockOffLocal: '18:00',
        breaksMinutes: 0,
        workedMinutes: 480,
        location: null,
        locationName: null,
        role: null,
        roleId: null,
        noGuid: true,
      },
    ]
    expect(finishedClockingKeys(rows)).toEqual(['guid-local'])
    expect(filterFinishedAgainstLocal(rows, []).map((row) => row.id)).toEqual(['51', '9001', '777'])
    expect(filterFinishedAgainstLocal(rows, [' guid-local ']).map((row) => row.id)).toEqual([
      '9001',
      '777',
    ])
    // A local key that happens to equal a Touch id must never suppress a row.
    expect(filterFinishedAgainstLocal(rows, ['9001', '777']).map((row) => row.id)).toEqual([
      '51',
      '9001',
      '777',
    ])
  })
})

describe('planTimeClockImport', () => {
  const existing = (overrides: Partial<ExistingTimeClockImportRow> = {}): ExistingTimeClockImportRow => ({
    id: 'local-1',
    swiftPosClockId: 'guid-1',
    approvalStatus: 'PENDING',
    deletedAt: null,
    clockOut: new Date('2026-12-16T03:30:00.000Z'),
    breaksMinutes: 45,
    note: 'OPEN SHIFT',
    isActive: false,
    ...overrides,
  })

  it('creates new rows, updates changed PENDING rows and leaves identical rows unchanged', () => {
    const candidate = committedCandidate()
    const created = planTimeClockImport([candidate], [])
    expect(created).toMatchObject({ creates: [candidate], updates: [], unchanged: 0, skipped: [] })

    const unchanged = planTimeClockImport([candidate], [existing()])
    expect(unchanged).toMatchObject({ creates: [], updates: [], unchanged: 1, skipped: [] })

    const changed = planTimeClockImport(
      [committedCandidate({ clockOut: null, note: 'STILL HERE', breaksMinutes: 20 })],
      [existing()],
    )
    expect(changed.unchanged).toBe(0)
    expect(changed.updates).toEqual([
      {
        existingId: 'local-1',
        swiftPosClockId: 'guid-1',
        data: {
          clockOut: null,
          isActive: true,
          breaksMinutes: 20,
          note: 'STILL HERE',
        },
      },
    ])
  })

  it('never overwrites APPROVED / REJECTED / soft-deleted rows — skips and reports them', () => {
    const candidate = committedCandidate()
    for (const [approvalStatus, deletedAt, reason] of [
      ['APPROVED', null, 'APPROVED'],
      ['REJECTED', null, 'REJECTED'],
      ['PENDING', new Date('2026-12-16T00:00:00.000Z'), 'DELETED'],
    ] as const) {
      const plan = planTimeClockImport([candidate], [existing({ approvalStatus, deletedAt })])
      expect(plan.creates).toEqual([])
      expect(plan.updates).toEqual([])
      expect(plan.skipped).toEqual([
        {
          swiftPosClockId: 'guid-1',
          clerk: '17',
          clerkName: 'JANE DOE',
          staffName: 'JANE DOE',
          reason,
        },
      ])
    }
  })

  it('ignores duplicate candidate keys within one payload', () => {
    const plan = planTimeClockImport([committedCandidate(), committedCandidate()], [])
    expect(plan.creates).toHaveLength(1)
  })

  it('skips manager-edited PENDING rows instead of reverting the edit', () => {
    const plan = planTimeClockImport(
      [committedCandidate({ note: 'VENDOR NOTE', breaksMinutes: 60 })],
      [existing({ edited: true })],
    )
    expect(plan.updates).toEqual([])
    expect(plan.unchanged).toBe(0)
    expect(plan.skipped).toEqual([
      {
        swiftPosClockId: 'guid-1',
        clerk: '17',
        clerkName: 'JANE DOE',
        staffName: 'JANE DOE',
        reason: 'EDITED',
      },
    ])
  })
})

describe('validateTimeClockRange', () => {
  it('defaults blank bounds to the venue day and rejects malformed or reversed ranges', () => {
    expect(validateTimeClockRange(null, '', '2026-12-16')).toEqual({
      ok: true,
      from: '2026-12-16',
      to: '2026-12-16',
    })
    expect(validateTimeClockRange('2026-12-01', '2026-12-16', '2026-12-16')).toEqual({
      ok: true,
      from: '2026-12-01',
      to: '2026-12-16',
    })
    expect(validateTimeClockRange('2026-12-32', '2026-12-16', '2026-12-16').ok).toBe(false)
    expect(validateTimeClockRange('2026-12-17', '2026-12-16', '2026-12-16')).toEqual({
      ok: false,
      error: 'FROM MUST NOT BE AFTER TO',
    })
  })

  it('caps the range at 366 inclusive days', () => {
    expect(validateTimeClockRange('2026-01-01', '2027-01-01', '2026-12-16').ok).toBe(true)
    expect(validateTimeClockRange('2026-01-01', '2027-01-02', '2026-12-16')).toEqual({
      ok: false,
      error: 'DATE RANGE TOO WIDE — MAX 366 DAYS',
    })
  })
})

describe('swiftPosTimeClockAuthMessage (#427)', () => {
  it('maps each vendor auth code to distinct operator copy', () => {
    expect(swiftPosTimeClockAuthMessage('SCOPE_DENIED')).toBe(
      'TOKEN NOT ALLOWED FOR TIME CLOCK — CHECK ITS SCOPE (SCOPE_DENIED)',
    )
    expect(swiftPosTimeClockAuthMessage('AUTH_INVALID')).toBe(
      'TIME CLOCK REJECTED THE SWIFTPOS TOKEN — CHECK OR ROTATE IT (AUTH_INVALID)',
    )
    expect(swiftPosTimeClockAuthMessage('AUTH_REQUIRED')).toBe(
      'TIME CLOCK REQUIRES A SWIFTPOS TOKEN — SET IT IN SETTINGS → SWIFT POS (AUTH_REQUIRED)',
    )
  })

  it('falls back to the shared generic token message for null / unknown codes', () => {
    expect(swiftPosTimeClockAuthMessage(null)).toBe('AUTH FAILED — CHECK THE SWIFTPOS TOKEN')
    expect(swiftPosTimeClockAuthMessage(undefined)).toBe('AUTH FAILED — CHECK THE SWIFTPOS TOKEN')
    expect(
      swiftPosTimeClockAuthMessage('SOMETHING_ELSE' as Parameters<typeof swiftPosTimeClockAuthMessage>[0]),
    ).toBe('AUTH FAILED — CHECK THE SWIFTPOS TOKEN')
  })
})

describe('build-aware timeclock failure copy (#435)', () => {
  it('appends the running build to NOT_AVAILABLE and SCOPE_DENIED copy', () => {
    expect(swiftPosTimeClockBuildSuffix('v2.2.1')).toBe('— BUILD V2.2.1')
    expect(swiftPosTimeClockFailureMessage('NOT_AVAILABLE', 'v2.2.1')).toBe(
      `${SWIFTPOS_TIMECLOCK_NOT_AVAILABLE_MESSAGE} — BUILD V2.2.1`,
    )
    expect(swiftPosTimeClockFailureMessage('SCOPE_DENIED', 'v2.2.1')).toBe(
      'TOKEN NOT ALLOWED FOR TIME CLOCK — CHECK ITS SCOPE (SCOPE_DENIED) — BUILD V2.2.1',
    )
  })

  it('uses the stale-build hint when the build is unknown', () => {
    expect(swiftPosTimeClockBuildSuffix(null)).toBe(
      '— SWIFTDOSNET BUILD UNKNOWN (CHECK v2.2.1 OR NEWER)',
    )
    expect(SWIFTPOS_TIMECLOCK_BUILD_UNKNOWN_SUFFIX).toBe(
      '— SWIFTDOSNET BUILD UNKNOWN (CHECK v2.2.1 OR NEWER)',
    )
    for (const unknown of [undefined, null, '', '   ']) {
      expect(swiftPosTimeClockFailureMessage('NOT_AVAILABLE', unknown)).toBe(
        'SWIFTPOS TIME CLOCK IS NOT AVAILABLE ON THIS SWIFTDOSNET BUILD — SWIFTDOSNET BUILD UNKNOWN (CHECK v2.2.1 OR NEWER)',
      )
      expect(swiftPosTimeClockFailureMessage('SCOPE_DENIED', unknown)).toBe(
        'TOKEN NOT ALLOWED FOR TIME CLOCK — CHECK ITS SCOPE (SCOPE_DENIED) — SWIFTDOSNET BUILD UNKNOWN (CHECK v2.2.1 OR NEWER)',
      )
    }
  })

  it('keeps AUTH_INVALID / AUTH_REQUIRED / unknown copy unchanged', () => {
    expect(swiftPosTimeClockFailureMessage('AUTH_INVALID', 'v2.2.1')).toBe(
      'TIME CLOCK REJECTED THE SWIFTPOS TOKEN — CHECK OR ROTATE IT (AUTH_INVALID)',
    )
    expect(swiftPosTimeClockFailureMessage('AUTH_REQUIRED', 'v2.2.1')).toBe(
      'TIME CLOCK REQUIRES A SWIFTPOS TOKEN — SET IT IN SETTINGS → SWIFT POS (AUTH_REQUIRED)',
    )
    expect(swiftPosTimeClockFailureMessage(null, 'v2.2.1')).toBe(
      'AUTH FAILED — CHECK THE SWIFTPOS TOKEN',
    )
  })

  it('sanitises and bounds the build text in the suffix', () => {
    expect(swiftPosTimeClockBuildSuffix('  v2.2.1\t beta  ')).toBe('— BUILD V2.2.1 BETA')
    expect(swiftPosTimeClockBuildSuffix('x'.repeat(200))).toBe(`— BUILD ${'X'.repeat(80)}`)
  })
})

describe('classifyTimeClockReport — shared-family location ownership (#483)', () => {
  const sharedScope = () => ({
    mode: 'SHARED' as const,
    ownVenueId: 'venue-a',
    ownership: buildSwiftPosLocationOwnership([
      { id: 'venue-a', name: 'EATERY', swiftPosLocationIds: ['1'] },
      { id: 'venue-b', name: 'EVENTS UPSTAIRS', swiftPosLocationIds: ['2'] },
    ]),
  })

  it('filters live/committed/finished rows BEFORE clerk matching and reports OTHER locations', () => {
    const report = parseTimeClockReport({
      sources: { touch: { state: 'live' } },
      live: [
        // Location 2 belongs to venue B — skipped even though the clerk matches
        // and even if the clerk is unmatched (never unmatched-clerk noise here).
        {
          id: 10,
          clockingGuid: 'GUID-LIVE-OTHER',
          clerk: 17,
          clockOn: '2026-12-16 08:00:00',
          location: 2,
          locationName: 'UPSTAIRS',
        },
        {
          id: 11,
          clerk: 55,
          clerkName: 'OUTSIDE PERSON',
          clockOn: '2026-12-16 08:00:00',
          location: 2,
        },
        {
          id: 12,
          clockingGuid: 'GUID-LIVE-OWN',
          clerk: 17,
          clockOn: '2026-12-16 09:00:00',
          location: 1,
          locationName: 'MAIN BAR',
        },
      ],
      committed: [
        {
          id: 9001,
          clockingGuid: 'GUID-COM-OWN',
          clerk: 17,
          clockOn: '2026-12-16 08:00:00',
          clockOff: '2026-12-16 12:00:00',
          location: 1,
          locationName: 'MAIN BAR',
        },
        {
          id: 9002,
          clockingGuid: 'GUID-COM-OTHER',
          clerk: 18,
          clockOn: '2026-12-16 08:00:00',
          clockOff: '2026-12-16 12:00:00',
          location: 2,
        },
      ],
      finished: [
        {
          id: 50,
          clockingGuid: 'GUID-FIN-OWN',
          clerk: 18,
          clockOn: '2026-12-16 08:00:00',
          clockOff: '2026-12-16 10:00:00',
          location: 1,
        },
        {
          id: 51,
          clockingGuid: 'GUID-FIN-OTHER',
          clerk: 18,
          clockOn: '2026-12-16 08:00:00',
          clockOff: '2026-12-16 10:00:00',
          location: 2,
        },
      ],
    })

    const result = classifyTimeClockReport({
      report,
      staff: STAFF,
      timezone: TZ,
      from: '2026-12-16',
      to: '2026-12-16',
      now: new Date('2026-12-16T02:00:00.000Z'),
      locationScope: sharedScope(),
    })

    expect(result.live.map((row) => row.id)).toEqual(['12'])
    expect(result.committed.map((row) => row.swiftPosClockId)).toEqual(['guid-com-own'])
    expect(result.committed[0]).toMatchObject({
      location: '1',
      locationName: 'MAIN BAR',
    })
    expect(result.finished.map((row) => row.id)).toEqual(['50'])
    // Neither an out-of-location matched clerk nor an out-of-location unknown
    // clerk reaches unmatchedClerks.
    expect(result.unmatchedClerks).toEqual([])
    expect(result.outOfLocation.count).toBe(4)
    expect(result.outOfLocation.groups).toHaveLength(1)
    expect(result.outOfLocation.groups[0]).toMatchObject({
      location: '2',
      locationName: 'UPSTAIRS',
      verdict: 'OTHER',
      venueId: 'venue-b',
      venueName: 'EVENTS UPSTAIRS',
      count: 4,
    })
    expect(result.outOfLocation.groups[0].samples.length).toBeLessThanOrEqual(5)
    expect(result.outOfLocation.groups[0].samples[0]).toMatchObject({
      clerk: '17',
      clockOn: '08:00',
      source: 'live',
    })
    expect(result.unmappedLocation).toEqual({ count: 0, groups: [] })
  })

  it('skips UNMAPPED and NO_LOCATION rows into unmappedLocation (never imported or matched)', () => {
    const report = parseTimeClockReport({
      committed: [
        {
          id: 9001,
          clockingGuid: 'GUID-UNMAPPED',
          clerk: 17,
          clockOn: '2026-12-16 08:00:00',
          clockOff: '2026-12-16 12:00:00',
          location: 9,
        },
        {
          id: 9002,
          clockingGuid: 'GUID-NOLOC',
          clerk: 17,
          clockOn: '2026-12-16 08:00:00',
          clockOff: '2026-12-16 12:00:00',
        },
      ],
      live: [
        { id: 10, clerk: 17, clockOn: '2026-12-16 08:00:00', location: 9 },
      ],
    })
    const result = classifyTimeClockReport({
      report,
      staff: STAFF,
      timezone: TZ,
      from: '2026-12-16',
      to: '2026-12-16',
      now: new Date('2026-12-16T02:00:00.000Z'),
      locationScope: sharedScope(),
    })
    expect(result.live).toEqual([])
    expect(result.committed).toEqual([])
    expect(result.unmatchedClerks).toEqual([])
    expect(result.unmappedLocation.count).toBe(3)
    expect(result.unmappedLocation.groups.map((group) => group.verdict).sort()).toEqual([
      'NO_LOCATION',
      'UNMAPPED',
    ])
    expect(result.outOfLocation.count).toBe(0)
  })

  it('treats a location claimed by two venues as AMBIGUOUS and skips it', () => {
    const report = parseTimeClockReport({
      live: [
        {
          id: 10,
          clockingGuid: 'GUID-CONFLICT',
          clerk: 17,
          clockOn: '2026-12-16 08:00:00',
          location: 2,
        },
      ],
    })
    const scope = {
      mode: 'SHARED' as const,
      ownVenueId: 'venue-a',
      ownership: buildSwiftPosLocationOwnership([
        { id: 'venue-a', name: 'EATERY', swiftPosLocationIds: ['2'] },
        { id: 'venue-b', name: 'EVENTS', swiftPosLocationIds: ['2'] },
      ]),
    }
    const result = classifyTimeClockReport({
      report,
      staff: STAFF,
      timezone: TZ,
      from: '2026-12-16',
      to: '2026-12-16',
      now: new Date('2026-12-16T02:00:00.000Z'),
      locationScope: scope,
    })
    expect(result.live).toEqual([])
    expect(result.outOfLocation.count).toBe(1)
    expect(result.outOfLocation.groups[0]).toMatchObject({
      verdict: 'AMBIGUOUS',
      venueNames: ['EATERY', 'EVENTS'],
    })
  })

  it('SINGLE mode / omitted locationScope behaves exactly as before', () => {
    const report = parseTimeClockReport({
      live: [
        { id: 10, clerk: 17, clockOn: '2026-12-16 08:00:00', location: 2 },
        { id: 11, clerk: 18, clockOn: '2026-12-16 09:00:00' },
      ],
    })
    const baseArgs = {
      report,
      staff: STAFF,
      timezone: TZ,
      from: '2026-12-16',
      to: '2026-12-16',
      now: new Date('2026-12-16T02:00:00.000Z'),
    }
    const plain = classifyTimeClockReport(baseArgs)
    const single = classifyTimeClockReport({
      ...baseArgs,
      locationScope: { mode: 'SINGLE', ownVenueId: 'venue-a', ownership: buildSwiftPosLocationOwnership([]) },
    })
    expect(plain.live).toHaveLength(2)
    expect(single.live).toHaveLength(2)
    expect(single.outOfLocation.count).toBe(0)
    expect(single.unmappedLocation.count).toBe(0)
  })
})
