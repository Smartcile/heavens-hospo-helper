import { describe, it, expect } from 'vitest'
import {
  breakMinutesFromPairs,
  classifyTimeClockReport,
  clockingKey,
  matchClerkCode,
  buildStaffClerkIndex,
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
  type SwiftPosTimeClockReport,
} from '@/lib/swiftpos-timeclock'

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
    truncated: { live: false, committed: false },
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
    expect(report.truncated).toEqual({ live: false, committed: true })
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
    expect(report.truncated).toEqual({ live: true, committed: true })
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
