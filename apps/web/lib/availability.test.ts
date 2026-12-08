import { describe, it, expect } from 'vitest'
import {
  addWindow,
  addWorkingWindow,
  applyTimeOffToDraft,
  approvalLockFields,
  autoComplement,
  availabilityMeta,
  availabilitySignature,
  availabilitySnapshot,
  availabilityState,
  AVAILABILITY_WEEKDAYS,
  canWorkerEditDate,
  clampAvailabilityScope,
  conflictsWithShift,
  cutoffDeadlineKey,
  DEFAULT_AVAILABILITY_PRESETS,
  DEFAULT_AVAILABILITY_PRESET_SECTIONS,
  describeAvailabilityCutoff,
  describeFreeWindows,
  describeSeriesEnd,
  describeSkippedDates,
  describeWindows,
  entryWindows,
  formatWindow,
  freeTimeCoversDay,
  freeWindows,
  freeWindowsFrom,
  fromMinutes,
  initialStatus,
  isCasual,
  isDateLocked,
  isEntryLocked,
  isFreeAt,
  isPastCutoff,
  isPastDate,
  isQuarterTime,
  isValidAvailabilityTime,
  isValidWindowEnd,
  MAX_AVAILABILITY_PRESETS_TOTAL,
  MAX_AVAILABILITY_PRESET_SECTIONS,
  minutesOfTime,
  needsApproval,
  normaliseWindows,
  occurrencesForRepeat,
  parseAvailabilityCutoff,
  presetIsApplied,
  presetWindow,
  quarterHourEndOptions,
  quarterHourOptions,
  removeWindow,
  repeatWeekly,
  requestCutoffState,
  requestRemovesTimeOff,
  requestTargetDates,
  resolveAvailabilityPresets,
  restoreSnapshot,
  sameAvailability,
  seriesEndDateKey,
  SERIES_HORIZON_WEEKS,
  shouldCapturePrevious,
  TIME_OFF_BLOCKS_ERROR,
  timeOffBlocksTime,
  togglePresetWindow,
  WORKER_EDIT_SCOPES,
  snapWindow,
  spliceWindow,
  statusMeta,
  summariseSeries,
  trimRequestTargets,
  weeksForSeries,
  windowsAreNormalised,
  windowsArePartition,
  windowsOverlap,
  type AvailabilityEntry,
  type AvailabilityWindow,
} from '@/lib/availability'

const w = (type: 'AVAILABLE' | 'UNAVAILABLE', startTime: string, endTime: string): AvailabilityWindow =>
  ({ type, startTime, endTime })

function entry(over: Partial<AvailabilityEntry> = {}): AvailabilityEntry {
  return {
    date: '2026-10-15',
    type: 'UNAVAILABLE',
    isAllDay: true,
    startTime: null,
    endTime: null,
    windows: [],
    status: 'APPROVED',
    timeOff: false,
    notes: null,
    reason: null,
    reviewNote: null,
    seriesId: null,
    seriesEndDate: null,
    lockedAt: null,
    lockedById: null,
    lockedReason: null,
    declinedAt: null,
    ...over,
  } as AvailabilityEntry
}

describe('approvalLockFields', () => {
  it('locks on APPROVE and never on DECLINE', () => {
    const at = new Date('2026-10-20T01:00:00.000Z')
    expect(approvalLockFields(true, 'admin1', at)).toEqual({
      lockedAt: at, lockedById: 'admin1', lockedReason: null,
    })
    expect(approvalLockFields(false, 'admin1', at)).toEqual({})
  })
})

describe('requestTargetDates', () => {
  it('merges, dedupes and sorts write and remove dates', () => {
    expect(requestTargetDates({ writeDates: ['2026-10-15', '2026-10-01'], removeDates: ['2026-10-15'] }))
      .toEqual(['2026-10-01', '2026-10-15'])
    expect(requestTargetDates({ writeDates: null, removeDates: ['2026-10-02'] })).toEqual(['2026-10-02'])
    expect(requestTargetDates(null)).toEqual([])
    expect(requestTargetDates(undefined)).toEqual([])
  })
})

describe('previous-state snapshots (#250)', () => {
  it('round-trips an APPROVED windowed day', () => {
    const snapshot = availabilitySnapshot({
      type: 'UNAVAILABLE',
      isAllDay: false,
      timeOff: true,
      windows: [w('AVAILABLE', '09:00', '17:00'), w('UNAVAILABLE', '17:00', '24:00')],
    })
    expect(snapshot).toEqual({
      status: 'APPROVED',
      type: 'UNAVAILABLE',
      isAllDay: false,
      timeOff: true,
      windows: [w('AVAILABLE', '09:00', '17:00'), w('UNAVAILABLE', '17:00', '24:00')],
    })
    // A JSON round-trip (what the DB actually stores) restores identically.
    expect(restoreSnapshot(JSON.parse(JSON.stringify(snapshot)))).toEqual(snapshot)
  })

  it('snapshots a legacy single-window row through the normaliser', () => {
    const snapshot = availabilitySnapshot({
      type: 'UNAVAILABLE',
      isAllDay: false,
      startTime: '09:00',
      endTime: '17:00',
      timeOff: false,
    })
    expect(snapshot.windows).toEqual([w('UNAVAILABLE', '09:00', '17:00')])
  })

  it('restores an all-day APPROVED day', () => {
    expect(restoreSnapshot({
      status: 'APPROVED', type: 'AVAILABLE', isAllDay: true, windows: [], timeOff: false,
    })).toEqual({ status: 'APPROVED', type: 'AVAILABLE', isAllDay: true, windows: [], timeOff: false })
  })

  it('never restores a PENDING / DECLINED proposal or malformed data', () => {
    const good = { status: 'APPROVED', type: 'AVAILABLE', isAllDay: true, windows: [], timeOff: false }
    expect(restoreSnapshot({ ...good, status: 'PENDING' })).toBeNull()
    expect(restoreSnapshot({ ...good, status: 'DECLINED' })).toBeNull()
    expect(restoreSnapshot({ ...good, status: 'NONSENSE' })).toBeNull()
    expect(restoreSnapshot({ ...good, type: 'HOLIDAY' })).toBeNull()
    expect(restoreSnapshot({ ...good, isAllDay: 'yes' })).toBeNull()
    expect(restoreSnapshot({ ...good, timeOff: 1 })).toBeNull()
    expect(restoreSnapshot({ status: 'APPROVED', type: 'AVAILABLE', isAllDay: false, windows: [], timeOff: false })).toBeNull()
    expect(restoreSnapshot({ status: 'APPROVED', type: 'AVAILABLE', isAllDay: false, windows: [{ type: 'NOPE' }], timeOff: false })).toBeNull()
    expect(restoreSnapshot(null)).toBeNull()
    expect(restoreSnapshot(undefined)).toBeNull()
    expect(restoreSnapshot('APPROVED')).toBeNull()
    expect(restoreSnapshot([])).toBeNull()
  })

  it('captures only an existing APPROVED row', () => {
    expect(shouldCapturePrevious({ status: 'APPROVED' })).toBe(true)
    expect(shouldCapturePrevious({ status: 'PENDING' })).toBe(false)
    expect(shouldCapturePrevious({ status: 'DECLINED' })).toBe(false)
    expect(shouldCapturePrevious(null)).toBe(false)
    expect(shouldCapturePrevious(undefined)).toBe(false)
  })
})

describe('availabilitySignature / sameAvailability', () => {
  it('treats an all-day AVAILABLE day and a full-day windowed AVAILABLE day as equal', () => {
    const allDay = { isAllDay: true, type: 'AVAILABLE' as const, windows: [], timeOff: false }
    const fullDay = {
      isAllDay: false,
      type: 'AVAILABLE' as const,
      windows: [w('AVAILABLE', '00:00', '24:00')],
      timeOff: false,
    }
    expect(availabilitySignature(allDay)).toBe(availabilitySignature(fullDay))
    expect(sameAvailability(allDay, fullDay)).toBe(true)
  })

  it('normalises legacy partial segments against the auto-complement', () => {
    const legacy = {
      isAllDay: false,
      type: 'UNAVAILABLE' as const,
      windows: [w('AVAILABLE', '09:00', '17:00')],
      timeOff: false,
    }
    const complemented = {
      isAllDay: false,
      type: 'UNAVAILABLE' as const,
      windows: [
        w('UNAVAILABLE', '00:00', '09:00'),
        w('AVAILABLE', '09:00', '17:00'),
        w('UNAVAILABLE', '17:00', '24:00'),
      ],
      timeOff: false,
    }
    expect(sameAvailability(legacy, complemented)).toBe(true)
  })

  it('ignores the window order and merges adjacent same-type segments', () => {
    const split = {
      isAllDay: false,
      type: 'AVAILABLE' as const,
      windows: [w('AVAILABLE', '09:00', '12:00'), w('AVAILABLE', '12:00', '17:00')],
      timeOff: false,
    }
    const whole = {
      isAllDay: false,
      type: 'AVAILABLE' as const,
      windows: [w('AVAILABLE', '09:00', '17:00')],
      timeOff: false,
    }
    expect(sameAvailability(split, whole)).toBe(true)
  })

  it('treats a time-off flip as a change', () => {
    const base = { isAllDay: true, type: 'UNAVAILABLE' as const, windows: [], timeOff: false }
    expect(sameAvailability(base, { ...base, timeOff: true })).toBe(false)
  })

  it('keeps PREFERRED distinct from AVAILABLE', () => {
    const available = { isAllDay: true, type: 'AVAILABLE' as const, windows: [], timeOff: false }
    const preferred = { isAllDay: true, type: 'PREFERRED' as const, windows: [], timeOff: false }
    expect(availabilitySignature(preferred)).not.toBe(availabilitySignature(available))
    expect(sameAvailability(available, preferred)).toBe(false)
  })

  it('treats different windows and a different all-day state as changes', () => {
    const morning = {
      isAllDay: false,
      type: 'AVAILABLE' as const,
      windows: [w('AVAILABLE', '09:00', '12:00')],
      timeOff: false,
    }
    const afternoon = {
      isAllDay: false,
      type: 'AVAILABLE' as const,
      windows: [w('AVAILABLE', '13:00', '17:00')],
      timeOff: false,
    }
    const allDayOn = { isAllDay: true, type: 'AVAILABLE' as const, windows: [], timeOff: false }
    const allDayOff = { isAllDay: true, type: 'UNAVAILABLE' as const, windows: [], timeOff: false }
    expect(sameAvailability(morning, afternoon)).toBe(false)
    expect(sameAvailability(allDayOn, allDayOff)).toBe(false)
  })

  it('reports a change when there is no current entry', () => {
    const next = { isAllDay: true, type: 'AVAILABLE' as const, windows: [], timeOff: false }
    expect(sameAvailability(null, next)).toBe(false)
    expect(sameAvailability(undefined, next)).toBe(false)
  })

  it('ignores notes — a comment never makes a save look changed', () => {
    const current = { isAllDay: true, type: 'UNAVAILABLE' as const, windows: [], timeOff: false, notes: 'OLD' }
    const next = { isAllDay: true, type: 'UNAVAILABLE' as const, windows: [], timeOff: false, notes: 'NEW' }
    expect(sameAvailability(current, next)).toBe(true)
  })
})

describe('trimRequestTargets', () => {
  it('supersedes a request whose every target is covered', () => {
    const out = trimRequestTargets({ writeDates: ['2026-10-15', '2026-10-22'], removeDates: [] }, ['2026-10-15', '2026-10-22', '2026-10-29'])
    expect(out.superseded).toBe(true)
    expect(out.payload).toBeNull()
  })

  it('trims a partially covered request to the remaining write and remove dates', () => {
    const out = trimRequestTargets(
      { writeDates: ['2026-10-15', '2026-10-22'], removeDates: ['2026-10-15', '2026-11-01'] },
      ['2026-10-15'],
    )
    expect(out).toMatchObject({ superseded: false, changed: true })
    expect(out.payload?.writeDates).toEqual(['2026-10-22'])
    expect(out.payload?.removeDates).toEqual(['2026-11-01'])
  })

  it('leaves a request with no overlapping target untouched', () => {
    const payload = { writeDates: ['2026-11-05'], removeDates: [] }
    const out = trimRequestTargets(payload, ['2026-10-15'])
    expect(out).toMatchObject({ superseded: false, changed: false })
    expect(out.payload?.writeDates).toEqual(['2026-11-05'])
    expect(out.payload?.removeDates).toEqual([])
  })

  it('supersedes a request that carries no plan dates', () => {
    const out = trimRequestTargets({}, ['2026-10-15'])
    expect(out.superseded).toBe(true)
    expect(out.payload).toBeNull()
  })
})

describe('isEntryLocked', () => {
  it('treats a day-level lock timestamp as locked and a missing lock as unlocked', () => {
    expect(isEntryLocked(entry({ lockedAt: '2026-10-20T01:00:00.000Z', lockedById: 'm1' }))).toBe(true)
    expect(isEntryLocked(entry({ lockedAt: null }))).toBe(false)
    expect(isEntryLocked(null)).toBe(false)
    expect(isEntryLocked(undefined)).toBe(false)
  })
})

describe('isCasual', () => {
  it('detects casual regardless of case', () => {
    expect(isCasual('CASUAL')).toBe(true)
    expect(isCasual('casual')).toBe(true)
    expect(isCasual('CASUAL ')).toBe(true)
    expect(isCasual('PART_TIME')).toBe(false)
    expect(isCasual(null)).toBe(false)
    expect(isCasual(undefined)).toBe(false)
  })
})

describe('availabilityState', () => {
  it('maps an absent entry to DEFAULT', () => {
    expect(availabilityState(undefined)).toBe('DEFAULT')
    expect(availabilityState(null)).toBe('DEFAULT')
  })

  it('passes an all-day entry through, treating PREFERRED as AVAILABLE', () => {
    expect(availabilityState({ type: 'UNAVAILABLE', isAllDay: true })).toBe('UNAVAILABLE')
    expect(availabilityState({ type: 'AVAILABLE', isAllDay: true })).toBe('AVAILABLE')
    expect(availabilityState({ type: 'PREFERRED', isAllDay: true })).toBe('AVAILABLE')
  })

  it('judges windowed entries by their free time, not by "any blocked window"', () => {
    // Free all day.
    expect(availabilityState({ isAllDay: false, windows: [w('AVAILABLE', '00:00', '24:00')] })).toBe('AVAILABLE')
    // Free part of the day — morning only must not read as blanket UNAVAILABLE.
    expect(availabilityState({ isAllDay: false, windows: [w('AVAILABLE', '07:00', '15:00'), w('UNAVAILABLE', '15:00', '24:00')] })).toBe('PARTIAL')
    // A block-out leaves the rest of the day free.
    expect(availabilityState({ isAllDay: false, windows: [w('UNAVAILABLE', '12:00', '24:00')] })).toBe('PARTIAL')
    // Blocked all day.
    expect(availabilityState({ isAllDay: false, windows: [w('UNAVAILABLE', '00:00', '24:00')] })).toBe('UNAVAILABLE')
    expect(availabilityState({ isAllDay: false, windows: [] })).toBe('DEFAULT')
  })

  it('a DECLINED request is not in force', () => {
    expect(availabilityState({ type: 'UNAVAILABLE', isAllDay: true, status: 'DECLINED' })).toBe('DEFAULT')
  })
})

describe('freeWindows / freeWindowsFrom / describeFreeWindows', () => {
  it('frees exactly the AVAILABLE windows on a partition day', () => {
    expect(freeWindows({ isAllDay: false, windows: [w('AVAILABLE', '07:00', '12:00'), w('UNAVAILABLE', '12:00', '24:00')] }))
      .toEqual([w('AVAILABLE', '07:00', '12:00')])
  })

  it('frees the whole day minus the blocked windows on a block-out day', () => {
    expect(freeWindows({ isAllDay: false, windows: [w('UNAVAILABLE', '12:00', '17:00')] }))
      .toEqual([w('AVAILABLE', '00:00', '12:00'), w('AVAILABLE', '17:00', '24:00')])
  })

  it('reports no free time for a fully blocked day', () => {
    expect(freeWindows({ isAllDay: false, windows: [w('UNAVAILABLE', '00:00', '24:00')] })).toEqual([])
    expect(freeWindows({ type: 'UNAVAILABLE', isAllDay: true })).toEqual([])
  })

  it('clips to the current time for today', () => {
    const morning = { isAllDay: false, windows: [w('AVAILABLE', '07:00', '12:00'), w('UNAVAILABLE', '12:00', '24:00')] }
    expect(freeWindowsFrom(morning, 9 * 60)).toEqual([w('AVAILABLE', '09:00', '12:00')])
    expect(freeWindowsFrom(morning, 14 * 60)).toEqual([])
    expect(isFreeAt(morning, 9 * 60)).toBe(true)
    expect(isFreeAt(morning, 14 * 60)).toBe(false)
    expect(describeFreeWindows(morning, 9 * 60)).toBe('FREE 09:00–12:00')
    expect(describeFreeWindows(morning, 14 * 60)).toBe('NO FREE TIME')
  })

  it('summarises free windows in one line', () => {
    expect(describeFreeWindows({ type: 'AVAILABLE', isAllDay: true })).toBe('FREE ALL DAY')
    expect(describeFreeWindows({ isAllDay: false, windows: [w('AVAILABLE', '07:00', '12:00'), w('UNAVAILABLE', '12:00', '24:00')] })).toBe('FREE 07:00–12:00')
    expect(describeFreeWindows({ isAllDay: false, windows: [w('UNAVAILABLE', '12:00', '14:00')] })).toBe('FREE 00:00–12:00 +1')
  })
})

describe('time off blocks time (#266)', () => {
  it('detects a fully free day (all-day free, all-AVAILABLE windows, no windows)', () => {
    expect(freeTimeCoversDay({ type: 'AVAILABLE', isAllDay: true })).toBe(true)
    expect(freeTimeCoversDay({ isAllDay: false, windows: [w('AVAILABLE', '00:00', '24:00')] })).toBe(true)
    expect(freeTimeCoversDay({ isAllDay: false, windows: [] })).toBe(true)
    expect(freeTimeCoversDay({ isAllDay: false, windows: [w('AVAILABLE', '09:00', '17:00')] })).toBe(false)
    expect(freeTimeCoversDay({ type: 'UNAVAILABLE', isAllDay: true })).toBe(false)
  })

  it('requires a time-off day to block at least some time', () => {
    expect(timeOffBlocksTime({ type: 'AVAILABLE', isAllDay: true })).toBe(true)
    expect(timeOffBlocksTime({ type: 'AVAILABLE', isAllDay: true, timeOff: true })).toBe(false)
    expect(timeOffBlocksTime({ isAllDay: false, timeOff: true, windows: [w('AVAILABLE', '00:00', '24:00')] })).toBe(false)
    expect(timeOffBlocksTime({ type: 'UNAVAILABLE', isAllDay: true, timeOff: true })).toBe(true)
    expect(timeOffBlocksTime({
      isAllDay: false,
      timeOff: true,
      windows: [w('UNAVAILABLE', '00:00', '12:00'), w('AVAILABLE', '12:00', '24:00')],
    })).toBe(true)
  })

  it('covers the invariant message', () => {
    expect(TIME_OFF_BLOCKS_ERROR).toBe('TIME OFF MUST BLOCK SOME OF THE DAY — UNTICK TIME OFF OR MARK TIME UNAVAILABLE')
  })

  it('flips a fully free draft to all-day UNAVAILABLE on the toggle edge', () => {
    expect(applyTimeOffToDraft({ isAllDay: true, type: 'AVAILABLE', windows: [], timeOff: true }))
      .toEqual({ isAllDay: true, type: 'UNAVAILABLE', windows: [], timeOff: true })
    expect(applyTimeOffToDraft({
      isAllDay: false,
      type: 'AVAILABLE',
      windows: [w('AVAILABLE', '00:00', '24:00')],
      timeOff: true,
    })).toEqual({ isAllDay: true, type: 'UNAVAILABLE', windows: [], timeOff: true })
  })

  it('leaves a partially blocked day and the untick alone', () => {
    const halfDay = {
      isAllDay: false,
      type: 'UNAVAILABLE' as const,
      windows: [w('UNAVAILABLE', '00:00', '12:00'), w('AVAILABLE', '12:00', '24:00')],
      timeOff: true,
    }
    expect(applyTimeOffToDraft(halfDay)).toEqual(halfDay)
    const unticked = { isAllDay: true, type: 'AVAILABLE' as const, windows: [], timeOff: false }
    expect(applyTimeOffToDraft(unticked)).toEqual(unticked)
  })

  it('flags an edit-request proposal that removes leave', () => {
    const current = { timeOff: true }
    expect(requestRemovesTimeOff(current, { isAllDay: true, type: 'AVAILABLE', windows: [] }, 'SET')).toBe(true)
    expect(requestRemovesTimeOff(current, { isAllDay: true, type: 'UNAVAILABLE', windows: [] }, 'SET')).toBe(false)
    expect(requestRemovesTimeOff(current, null, 'CLEAR')).toBe(true)
    expect(requestRemovesTimeOff({ timeOff: false }, null, 'CLEAR')).toBe(false)
    expect(requestRemovesTimeOff(null, null, 'CLEAR')).toBe(false)
  })

  it('never flags a DECLINED row — it is not live leave', () => {
    const declined = { timeOff: true, status: 'DECLINED' as const }
    expect(requestRemovesTimeOff(declined, { isAllDay: true, type: 'AVAILABLE', windows: [] }, 'SET')).toBe(false)
    expect(requestRemovesTimeOff(declined, null, 'CLEAR')).toBe(false)
    expect(requestRemovesTimeOff({ timeOff: true, status: 'APPROVED' }, { isAllDay: true, type: 'AVAILABLE', windows: [] }, 'SET')).toBe(true)
    expect(requestRemovesTimeOff({ timeOff: true, status: 'PENDING' }, null, 'CLEAR')).toBe(true)
  })
})

describe('entryWindows', () => {
  it('reads explicit windows', () => {
    expect(entryWindows({ isAllDay: false, windows: [w('AVAILABLE', '07:00', '15:00')] }))
      .toEqual([w('AVAILABLE', '07:00', '15:00')])
  })

  it('falls back to the legacy single window and treats PREFERRED as AVAILABLE', () => {
    expect(entryWindows({ type: 'PREFERRED', isAllDay: false, startTime: '17:00', endTime: '22:00' }))
      .toEqual([w('AVAILABLE', '17:00', '22:00')])
    expect(entryWindows({ type: 'UNAVAILABLE', isAllDay: false, startTime: '12:00', endTime: '14:00' }))
      .toEqual([w('UNAVAILABLE', '12:00', '14:00')])
  })

  it('snaps off-grid legacy minutes instead of dropping them', () => {
    expect(entryWindows({ type: 'UNAVAILABLE', isAllDay: false, startTime: '12:10', endTime: '13:50' }))
      .toEqual([w('UNAVAILABLE', '12:00', '14:00')])
  })

  it('an all-day entry has no windows', () => {
    expect(entryWindows({ isAllDay: true })).toEqual([])
  })
})

describe('snapWindow', () => {
  it('rounds start down and end up to the grid', () => {
    expect(snapWindow(w('AVAILABLE', '07:10', '15:05'))).toEqual(w('AVAILABLE', '07:00', '15:15'))
  })

  it('returns null for an empty window', () => {
    expect(snapWindow(w('AVAILABLE', '12:00', '12:00'))).toBeNull()
  })
})

describe('availabilityMeta / statusMeta', () => {
  it('colours unavailable red and available green', () => {
    expect(availabilityMeta('UNAVAILABLE', 'CASUAL').badge).toContain('danger')
    expect(availabilityMeta('AVAILABLE', 'CASUAL').badge).toContain('success')
  })

  it('flags a split day amber', () => {
    const meta = availabilityMeta('PARTIAL', 'CASUAL')
    expect(meta.label).toBe('SPLIT')
    expect(meta.badge).toContain('warning')
  })

  it('flags a casual default as an UNSET warning, but a FT default as fine', () => {
    const casual = availabilityMeta('DEFAULT', 'CASUAL')
    expect(casual.label).toBe('UNSET')
    expect(casual.badge).toContain('warning')

    const ft = availabilityMeta('DEFAULT', 'FULL_TIME')
    expect(ft.label).toBe('AVAILABLE')
    expect(ft.badge).not.toContain('warning')
  })

  it('labels the three approval statuses', () => {
    expect(statusMeta('PENDING').label).toBe('PENDING')
    expect(statusMeta('APPROVED').badge).toContain('success')
    expect(statusMeta('DECLINED').badge).toContain('danger')
  })
})

describe('needsApproval / initialStatus', () => {
  it('auto-approves pure available days', () => {
    expect(needsApproval({ type: 'AVAILABLE', isAllDay: true, windows: [], timeOff: false })).toBe(false)
    expect(initialStatus({ type: 'AVAILABLE', isAllDay: true, windows: [], timeOff: false })).toBe('APPROVED')
  })

  it('sends unavailability and time off to PENDING', () => {
    expect(initialStatus({ type: 'UNAVAILABLE', isAllDay: true, windows: [], timeOff: false })).toBe('PENDING')
    expect(initialStatus({ type: 'AVAILABLE', isAllDay: true, windows: [], timeOff: true })).toBe('PENDING')
    expect(initialStatus({
      type: 'AVAILABLE',
      isAllDay: false,
      windows: [w('AVAILABLE', '07:00', '15:00'), w('UNAVAILABLE', '15:00', '24:00')],
      timeOff: false,
    })).toBe('PENDING')
  })
})

describe('time helpers', () => {
  it('parses HH:mm (and 24:00) to minutes', () => {
    expect(minutesOfTime('00:00')).toBe(0)
    expect(minutesOfTime('09:30')).toBe(570)
    expect(minutesOfTime('23:59')).toBe(1439)
    expect(minutesOfTime('24:00')).toBe(1440)
  })

  it('formats minutes back to HH:mm', () => {
    expect(fromMinutes(0)).toBe('00:00')
    expect(fromMinutes(570)).toBe('09:30')
    expect(fromMinutes(1440)).toBe('24:00')
  })

  it('validates the legacy HH:mm shape unchanged', () => {
    expect(isValidAvailabilityTime('09:00')).toBe(true)
    expect(isValidAvailabilityTime('23:59')).toBe(true)
    expect(isValidAvailabilityTime('24:00')).toBe(false)
    expect(isValidAvailabilityTime('9:00')).toBe(false)
  })

  it('validates 15-minute starts and ends', () => {
    expect(isQuarterTime('09:15')).toBe(true)
    expect(isQuarterTime('09:10')).toBe(false)
    expect(isQuarterTime('24:00')).toBe(false)
    expect(isValidWindowEnd('24:00')).toBe(true)
    expect(isValidWindowEnd('09:15')).toBe(true)
    expect(isValidWindowEnd('09:10')).toBe(false)
  })

  it('builds the option grids', () => {
    const starts = quarterHourOptions()
    expect(starts[0]).toBe('00:00')
    expect(starts[starts.length - 1]).toBe('23:45')
    expect(starts).toHaveLength(96)
    const ends = quarterHourEndOptions()
    expect(ends[0]).toBe('00:15')
    expect(ends[ends.length - 1]).toBe('24:00')
  })

  it('detects overlaps', () => {
    expect(windowsOverlap(w('AVAILABLE', '09:00', '12:00'), w('UNAVAILABLE', '11:00', '13:00'))).toBe(true)
    expect(windowsOverlap(w('AVAILABLE', '09:00', '12:00'), w('UNAVAILABLE', '12:00', '13:00'))).toBe(false)
  })
})

describe('normaliseWindows', () => {
  it('drops invalid rows and sorts by start', () => {
    expect(normaliseWindows([
      { type: 'NOPE', startTime: '09:00', endTime: '10:00' },
      { type: 'AVAILABLE', startTime: '15:00', endTime: '17:00' },
      { type: 'UNAVAILABLE', startTime: '07:00', endTime: '09:00' },
      { type: 'AVAILABLE', startTime: '09:10', endTime: '10:00' },
      { type: 'AVAILABLE', startTime: '10:00', endTime: '09:00' },
    ])).toEqual([w('UNAVAILABLE', '07:00', '09:00'), w('AVAILABLE', '15:00', '17:00')])
  })

  it('merges adjacent same-type windows', () => {
    expect(normaliseWindows([w('AVAILABLE', '07:00', '12:00'), w('AVAILABLE', '12:00', '15:00')]))
      .toEqual([w('AVAILABLE', '07:00', '15:00')])
  })

  it('an overlap keeps the earlier start and clips the later window', () => {
    expect(normaliseWindows([w('UNAVAILABLE', '00:00', '08:00'), w('AVAILABLE', '07:00', '12:00')]))
      .toEqual([w('UNAVAILABLE', '00:00', '08:00'), w('AVAILABLE', '08:00', '12:00')])
  })

  it('handles empty and non-array input', () => {
    expect(normaliseWindows(null)).toEqual([])
    expect(normaliseWindows([])).toEqual([])
  })
})

describe('autoComplement', () => {
  it('fills the gaps around available windows with UNAVAILABLE', () => {
    expect(autoComplement([w('AVAILABLE', '07:00', '15:00')])).toEqual([
      w('UNAVAILABLE', '00:00', '07:00'),
      w('AVAILABLE', '07:00', '15:00'),
      w('UNAVAILABLE', '15:00', '24:00'),
    ])
  })

  it('fills gaps between several available windows', () => {
    expect(autoComplement([w('AVAILABLE', '07:00', '12:00'), w('AVAILABLE', '14:00', '22:00')])).toEqual([
      w('UNAVAILABLE', '00:00', '07:00'),
      w('AVAILABLE', '07:00', '12:00'),
      w('UNAVAILABLE', '12:00', '14:00'),
      w('AVAILABLE', '14:00', '22:00'),
      w('UNAVAILABLE', '22:00', '24:00'),
    ])
  })

  it('leaves unavailable-only days as partial block-outs', () => {
    expect(autoComplement([w('UNAVAILABLE', '12:00', '14:00')]))
      .toEqual([w('UNAVAILABLE', '12:00', '14:00')])
  })

  it('keeps an explicit unavailable hole inside an available day', () => {
    const windows = [w('UNAVAILABLE', '00:00', '07:00'), w('AVAILABLE', '07:00', '12:00'), w('UNAVAILABLE', '12:00', '14:00'), w('AVAILABLE', '14:00', '24:00')]
    expect(autoComplement(windows)).toEqual(windows)
  })
})

describe('addWindow / removeWindow', () => {
  it('adds a preset and complements the rest of the day', () => {
    expect(addWindow([], w('AVAILABLE', '07:00', '12:00'))).toEqual([
      w('UNAVAILABLE', '00:00', '07:00'),
      w('AVAILABLE', '07:00', '12:00'),
      w('UNAVAILABLE', '12:00', '24:00'),
    ])
  })

  it('the new window wins an overlap with an existing one', () => {
    expect(addWindow([w('UNAVAILABLE', '00:00', '08:00')], w('AVAILABLE', '07:00', '12:00'))).toEqual([
      w('UNAVAILABLE', '00:00', '07:00'),
      w('AVAILABLE', '07:00', '12:00'),
      w('UNAVAILABLE', '12:00', '24:00'),
    ])
  })

  it('removes a window and normalises the rest', () => {
    expect(removeWindow([
      w('UNAVAILABLE', '00:00', '07:00'),
      w('AVAILABLE', '07:00', '12:00'),
      w('UNAVAILABLE', '12:00', '24:00'),
    ], 2)).toEqual([
      w('UNAVAILABLE', '00:00', '07:00'),
      w('AVAILABLE', '07:00', '12:00'),
    ])
  })

  it('identifies a full partition', () => {
    expect(windowsArePartition([w('UNAVAILABLE', '12:00', '14:00')])).toBe(false)
    expect(windowsArePartition([w('AVAILABLE', '12:00', '14:00')])).toBe(true)
  })
})

describe('addWorkingWindow', () => {
  it('behaves like addWindow when the preferred window is not already covered', () => {
    expect(addWorkingWindow([])).toEqual(addWindow([], w('AVAILABLE', '09:00', '17:00')))
  })

  it('adds an editable row instead of no-oping on a full-day partition', () => {
    const partition = [
      w('UNAVAILABLE', '00:00', '09:00'),
      w('AVAILABLE', '09:00', '17:00'),
      w('UNAVAILABLE', '17:00', '24:00'),
    ]

    const next = addWorkingWindow(partition)

    expect(next).toHaveLength(4)
    expect(next.filter((x) => x.type === 'AVAILABLE')).toEqual([
      w('AVAILABLE', '09:00', '13:00'),
      w('AVAILABLE', '13:00', '17:00'),
    ])
    // Availability is unchanged — only the row count/editing shape is.
    expect(freeWindows({ isAllDay: false, windows: next })).toEqual([
      w('AVAILABLE', '09:00', '17:00'),
    ])
  })

  it('splits a fully available day so the button always does something', () => {
    const next = addWorkingWindow([w('AVAILABLE', '00:00', '24:00')])

    expect(next).toEqual([
      w('AVAILABLE', '00:00', '12:00'),
      w('AVAILABLE', '12:00', '24:00'),
    ])
  })

  it('never produces a zero-length split', () => {
    const tiny = w('AVAILABLE', '09:00', '09:15')
    const partition = [
      w('UNAVAILABLE', '00:00', '09:00'),
      tiny,
      w('UNAVAILABLE', '09:15', '24:00'),
    ]
    expect(addWorkingWindow(partition, tiny)).toEqual(partition)
  })

  it('adds a preset to an unavailable-only day normally', () => {
    expect(addWorkingWindow([w('UNAVAILABLE', '12:00', '14:00')])).toEqual([
      w('UNAVAILABLE', '00:00', '09:00'),
      w('AVAILABLE', '09:00', '17:00'),
      w('UNAVAILABLE', '17:00', '24:00'),
    ])
  })

  it('marks a same-type split as not normalised', () => {
    expect(windowsAreNormalised([
      w('AVAILABLE', '09:00', '13:00'),
      w('AVAILABLE', '13:00', '17:00'),
    ])).toBe(false)
    expect(windowsAreNormalised([
      w('UNAVAILABLE', '00:00', '09:00'),
      w('AVAILABLE', '09:00', '17:00'),
      w('UNAVAILABLE', '17:00', '24:00'),
    ])).toBe(true)
  })
})

describe('spliceWindow', () => {
  const partition = [
    w('UNAVAILABLE', '00:00', '09:00'),
    w('AVAILABLE', '09:00', '17:00'),
    w('UNAVAILABLE', '17:00', '24:00'),
  ]

  it('moves the AVAILABLE edge when a neighbouring boundary is pushed later', () => {
    // The reported bug: pushing the unavailable start to 18:00 must stretch the
    // available block to 18:00 — not leave 17:00–18:00 as a new little block.
    expect(spliceWindow(partition, 2, w('UNAVAILABLE', '18:00', '24:00'))).toEqual([
      w('UNAVAILABLE', '00:00', '09:00'),
      w('AVAILABLE', '09:00', '18:00'),
      w('UNAVAILABLE', '18:00', '24:00'),
    ])
  })

  it('pulls the previous edge along when a start is moved earlier', () => {
    expect(spliceWindow(partition, 1, w('AVAILABLE', '07:00', '17:00'))).toEqual([
      w('UNAVAILABLE', '00:00', '07:00'),
      w('AVAILABLE', '07:00', '17:00'),
      w('UNAVAILABLE', '17:00', '24:00'),
    ])
  })

  it('stretches the last block when the available end moves later', () => {
    const day = [
      w('UNAVAILABLE', '00:00', '09:00'),
      w('AVAILABLE', '09:00', '17:00'),
      w('UNAVAILABLE', '17:00', '20:00'),
      w('UNAVAILABLE', '20:00', '24:00'),
    ]
    expect(spliceWindow(day, 1, w('AVAILABLE', '09:00', '22:00'))).toEqual([
      w('UNAVAILABLE', '00:00', '09:00'),
      w('AVAILABLE', '09:00', '22:00'),
      w('UNAVAILABLE', '22:00', '24:00'),
    ])
  })

  it('fills the start of the day when the first edge moves later', () => {
    expect(spliceWindow(partition, 1, w('AVAILABLE', '10:00', '17:00'))).toEqual([
      w('UNAVAILABLE', '00:00', '10:00'),
      w('AVAILABLE', '10:00', '17:00'),
      w('UNAVAILABLE', '17:00', '24:00'),
    ])
  })

  it('ignores an invalid edit', () => {
    expect(spliceWindow(partition, 1, w('AVAILABLE', '17:00', '09:00'))).toEqual(partition)
  })
})

describe('describeWindows / formatWindow', () => {
  it('formats a single window', () => {
    expect(formatWindow(w('AVAILABLE', '07:00', '15:00'))).toBe('07:00–15:00')
  })

  it('summarises all-day and multi-window days', () => {
    expect(describeWindows([], true, 'AVAILABLE')).toBe('ALL DAY')
    expect(describeWindows([w('AVAILABLE', '07:00', '15:00')], false, 'AVAILABLE')).toBe('07:00–15:00')
    expect(describeWindows([w('AVAILABLE', '07:00', '12:00'), w('UNAVAILABLE', '12:00', '24:00')], false, 'UNAVAILABLE'))
      .toBe('07:00–12:00 +1')
  })
})

describe('conflictsWithShift', () => {
  it('an all-day unavailable blocks the whole day', () => {
    expect(conflictsWithShift(entry({ isAllDay: true, type: 'UNAVAILABLE' }), '09:00', '17:00')).toBe(true)
  })

  it('a windowed block conflicts only on overlap', () => {
    const block = entry({ isAllDay: false, windows: [w('UNAVAILABLE', '12:00', '15:00')] })
    expect(conflictsWithShift(block, '09:00', '13:00')).toBe(true)
    expect(conflictsWithShift(block, '08:00', '12:00')).toBe(false)
    expect(conflictsWithShift(block, '15:00', '20:00')).toBe(false)
  })

  it('available and declined entries never block a shift', () => {
    expect(conflictsWithShift(entry({ type: 'AVAILABLE', isAllDay: true }), '09:00', '17:00')).toBe(false)
    expect(conflictsWithShift(entry({ type: 'UNAVAILABLE', isAllDay: true, status: 'DECLINED' }), '09:00', '17:00')).toBe(false)
    expect(conflictsWithShift(undefined, '09:00', '17:00')).toBe(false)
  })

  it('legacy single-window entries still conflict', () => {
    const legacy = { type: 'UNAVAILABLE' as const, isAllDay: false, startTime: '12:00', endTime: '15:00' }
    expect(conflictsWithShift(legacy, '14:00', '18:00')).toBe(true)
  })
})

describe('date locks', () => {
  const today = '2026-10-01'

  it('flags past dates', () => {
    expect(isPastDate('2026-09-30', today)).toBe(true)
    expect(isPastDate('2026-10-01', today)).toBe(false)
  })

  it('blocks workers from past days whatever the lock', () => {
    expect(canWorkerEditDate('2026-09-30', 0, today)).toBe(false)
    expect(canWorkerEditDate('2026-10-01', 0, today)).toBe(true)
    expect(canWorkerEditDate('2026-10-05', 7, today)).toBe(false)
    expect(canWorkerEditDate('2026-10-08', 7, today)).toBe(true)
  })

  it('never locks when lockDays is 0 or unset', () => {
    expect(isDateLocked('2026-10-20', 0, today)).toBe(false)
    expect(isDateLocked('2026-10-20', -3, today)).toBe(false)
  })
})

describe('weekly series', () => {
  it('returns the start day when asked for a single occurrence', () => {
    expect(repeatWeekly('2026-10-06', 1)).toEqual(['2026-10-06'])
  })

  it('steps in 7-day jumps and crosses month boundaries', () => {
    expect(repeatWeekly('2026-10-27', 2)).toEqual(['2026-10-27', '2026-11-03'])
  })

  it('clamps a nonsense count to one', () => {
    expect(repeatWeekly('2026-10-06', 0)).toEqual(['2026-10-06'])
    expect(repeatWeekly('2026-10-06', -5)).toEqual(['2026-10-06'])
    expect(repeatWeekly('2026-10-06', 2.9)).toEqual(['2026-10-06', '2026-10-13'])
  })

  it('computes the series end date', () => {
    expect(seriesEndDateKey('2026-10-06', 2)).toBe('2026-10-13')
    expect(seriesEndDateKey('2026-10-06', 3)).toBe('2026-10-20')
  })

  it('counts weeks between two dates', () => {
    expect(weeksForSeries('2026-10-06', '2026-10-13')).toBe(2)
    expect(weeksForSeries('2026-10-06', '2026-10-20')).toBe(3)
    expect(weeksForSeries('2026-10-06', '2026-10-06')).toBe(1)
  })

  it('materialises a no-end repeat to the horizon', () => {
    expect(occurrencesForRepeat('2026-10-06', { noEnd: true })).toHaveLength(SERIES_HORIZON_WEEKS)
    expect(occurrencesForRepeat('2026-10-06', { weeks: 2 })).toEqual(['2026-10-06', '2026-10-13'])
  })

  it('describes the series end', () => {
    expect(describeSeriesEnd(null)).toBe('NO END DATE')
    expect(describeSeriesEnd('2026-10-22')).toBe('ENDS 22 OCT 2026')
  })

  it('summarises series dates', () => {
    expect(summariseSeries('s1', ['2026-10-20', '2026-10-06', '2026-10-13'])).toEqual({
      id: 's1',
      startDate: '2026-10-06',
      endDate: '2026-10-20',
      count: 3,
    })
  })
})

describe('venue presets', () => {
  it('returns the default BOTH quick-picks section for missing or corrupt input', () => {
    expect(resolveAvailabilityPresets(null)).toEqual(DEFAULT_AVAILABILITY_PRESET_SECTIONS)
    expect(resolveAvailabilityPresets([{ key: 'MORNING', startTime: 'nope', endTime: '12:00' }]))
      .toEqual(DEFAULT_AVAILABILITY_PRESET_SECTIONS)
    expect(resolveAvailabilityPresets({ sections: [] })).toEqual(DEFAULT_AVAILABILITY_PRESET_SECTIONS)
  })

  it('reads a legacy flat array as one BOTH section named QUICK PICKS', () => {
    const out = resolveAvailabilityPresets([
      { key: 'MORNING', startTime: '06:15', endTime: '11:45' },
      { key: 'EVENING', startTime: '18:00', endTime: '24:00' },
    ])

    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ id: 'quick-picks', name: 'QUICK PICKS', audience: 'BOTH', sortOrder: 0 })
    expect(out[0].presets).toEqual([
      { key: 'MORNING', label: 'MORNING', startTime: '06:15', endTime: '11:45' },
      { key: 'EVENING', label: 'EVENING', startTime: '18:00', endTime: '24:00' },
    ])
  })

  it('reads the old default array as the QUICK PICKS section', () => {
    const out = resolveAvailabilityPresets(DEFAULT_AVAILABILITY_PRESETS)
    expect(out).toHaveLength(1)
    expect(out[0].name).toBe('QUICK PICKS')
    expect(out[0].presets).toEqual(DEFAULT_AVAILABILITY_PRESETS)
  })

  it('normalises a sectioned config: order, audience, labels and invalid rows', () => {
    const out = resolveAvailabilityPresets({
      sections: [
        {
          id: 'standard',
          name: 'standard day',
          sortOrder: 1,
          audience: 'ADMIN',
          presets: [
            { key: 'early', label: 'early', startTime: '06:00', endTime: '10:00' },
            { key: 'bad', label: 'BAD', startTime: '10:00', endTime: '10:00' },
            { key: 'early', label: 'DUPLICATE', startTime: '11:00', endTime: '12:00' },
          ],
        },
        {
          id: 'evening',
          name: 'evening',
          sortOrder: 0,
          audience: 'WORKER',
          presets: [{ key: 'late', label: 'late', startTime: '18:00', endTime: '23:00' }],
        },
      ],
    })

    expect(out.map((s) => s.name)).toEqual(['EVENING', 'STANDARD DAY'])
    expect(out.map((s) => s.sortOrder)).toEqual([0, 1])
    expect(out[0]).toMatchObject({ id: 'evening', audience: 'WORKER' })
    expect(out[0].presets).toEqual([{ key: 'late', label: 'LATE', startTime: '18:00', endTime: '23:00' }])
    expect(out[1].audience).toBe('ADMIN')
    expect(out[1].presets).toEqual([{ key: 'early', label: 'EARLY', startTime: '06:00', endTime: '10:00' }])
  })

  it('falls back to BOTH, a generated id and a generated key when fields are missing', () => {
    const out = resolveAvailabilityPresets({
      sections: [{ presets: [{ label: 'early doors', startTime: '06:00', endTime: '09:00' }] }],
    })

    expect(out).toHaveLength(1)
    expect(out[0].audience).toBe('BOTH')
    expect(out[0].name).toBe('SECTION 1')
    expect(out[0].id).toBe('section-1')
    expect(out[0].presets[0]).toMatchObject({ label: 'EARLY DOORS', key: 'early-doors' })
  })

  it('dedupes colliding stored section ids without looping', () => {
    const preset = (key: string) => ({ key, startTime: '07:00', endTime: '08:00' })

    const pathological = resolveAvailabilityPresets({
      sections: [
        { id: 'x', name: 'A', sortOrder: 0, presets: [preset('a')] },
        { id: 'x-3', name: 'B', sortOrder: 1, presets: [preset('b')] },
        { id: 'x', name: 'C', sortOrder: 2, presets: [preset('c')] },
      ],
    })
    expect(pathological.map((s) => s.id)).toEqual(['x', 'x-3', 'x-2'])

    // Every generated candidate is already taken — the counter must keep going.
    const saturated = resolveAvailabilityPresets({
      sections: [
        { id: 'x', name: 'A', sortOrder: 0, presets: [preset('a')] },
        { id: 'x-2', name: 'B', sortOrder: 1, presets: [preset('b')] },
        { id: 'x-3', name: 'C', sortOrder: 2, presets: [preset('c')] },
        { id: 'x', name: 'D', sortOrder: 3, presets: [preset('d')] },
      ],
    })
    expect(saturated.map((s) => s.id)).toEqual(['x', 'x-2', 'x-3', 'x-4'])
  })

  it('filters sections by audience: workers see BOTH + WORKER, admins BOTH + ADMIN', () => {
    const raw = {
      sections: [
        { id: 'both', name: 'BOTH', audience: 'BOTH', presets: [{ key: 'a', startTime: '07:00', endTime: '08:00' }] },
        { id: 'admin', name: 'ADMIN', audience: 'ADMIN', presets: [{ key: 'b', startTime: '07:00', endTime: '08:00' }] },
        { id: 'worker', name: 'WORKER', audience: 'WORKER', presets: [{ key: 'c', startTime: '07:00', endTime: '08:00' }] },
      ],
    }

    expect(resolveAvailabilityPresets(raw, 'WORKER').map((s) => s.id)).toEqual(['both', 'worker'])
    expect(resolveAvailabilityPresets(raw, 'ADMIN').map((s) => s.id)).toEqual(['both', 'admin'])
    expect(resolveAvailabilityPresets(raw).map((s) => s.id)).toEqual(['both', 'admin', 'worker'])
  })

  it('drops empty groups for a day editor but keeps them for Settings', () => {
    const raw = {
      sections: [
        { id: 'empty', name: 'EMPTY', audience: 'BOTH', presets: [] },
        { id: 'full', name: 'FULL', audience: 'BOTH', presets: [{ key: 'a', startTime: '07:00', endTime: '08:00' }] },
      ],
    }

    expect(resolveAvailabilityPresets(raw, 'WORKER').map((s) => s.id)).toEqual(['full'])
    expect(resolveAvailabilityPresets(raw).map((s) => s.id)).toEqual(['empty', 'full'])
  })

  it('caps sections and the total number of presets', () => {
    const sections = Array.from({ length: 15 }, (_, i) => ({
      id: `s${i}`,
      name: `S${i}`,
      sortOrder: i,
      audience: 'BOTH',
      presets: [
        { key: `a${i}`, label: `A${i}`, startTime: '07:00', endTime: '08:00' },
        { key: `b${i}`, label: `B${i}`, startTime: '09:00', endTime: '10:00' },
      ],
    }))

    const out = resolveAvailabilityPresets({ sections })
    expect(out).toHaveLength(MAX_AVAILABILITY_PRESET_SECTIONS)
    expect(out.reduce((n, s) => n + s.presets.length, 0)).toBe(MAX_AVAILABILITY_PRESETS_TOTAL)
  })

  it('turns a preset into an available window', () => {
    expect(presetWindow({ key: 'MORNING', label: 'MORNING', startTime: '07:00', endTime: '12:00' }))
      .toEqual({ type: 'AVAILABLE', startTime: '07:00', endTime: '12:00' })
  })
})

describe('presetIsApplied', () => {
  const preset = (startTime: string, endTime: string) =>
    ({ key: 'p', label: 'P', startTime, endTime })

  it('is true only when the whole preset window is available', () => {
    const windows = [
      w('UNAVAILABLE', '00:00', '07:00'),
      w('AVAILABLE', '07:00', '17:00'),
      w('UNAVAILABLE', '17:00', '24:00'),
    ]
    expect(presetIsApplied(windows, preset('07:00', '12:00'))).toBe(true)
    expect(presetIsApplied(windows, preset('12:00', '17:00'))).toBe(true)
    expect(presetIsApplied(windows, preset('17:00', '23:00'))).toBe(false)
    expect(presetIsApplied(windows, preset('07:00', '18:00'))).toBe(false)
    expect(presetIsApplied(windows, preset('06:00', '08:00'))).toBe(false)
  })

  it('counts adjacent available windows as continuous coverage', () => {
    const windows = [w('AVAILABLE', '07:00', '12:00'), w('AVAILABLE', '12:00', '17:00')]
    expect(presetIsApplied(windows, preset('07:00', '17:00'))).toBe(true)
  })
})

describe('togglePresetWindow', () => {
  const preset = (startTime: string, endTime: string) =>
    ({ key: 'p', label: 'P', startTime, endTime })

  it('adds a preset with the auto-complement', () => {
    expect(togglePresetWindow([], preset('07:00', '12:00'))).toEqual([
      w('UNAVAILABLE', '00:00', '07:00'),
      w('AVAILABLE', '07:00', '12:00'),
      w('UNAVAILABLE', '12:00', '24:00'),
    ])
  })

  it('stacks MORNING → AFTERNOON → EVENING into one available window', () => {
    const morning = togglePresetWindow([], preset('07:00', '12:00'))
    const both = togglePresetWindow(morning, preset('12:00', '17:00'))
    const evening = togglePresetWindow(both, preset('17:00', '23:00'))

    expect(both).toEqual([
      w('UNAVAILABLE', '00:00', '07:00'),
      w('AVAILABLE', '07:00', '17:00'),
      w('UNAVAILABLE', '17:00', '24:00'),
    ])
    expect(evening).toEqual([
      w('UNAVAILABLE', '00:00', '07:00'),
      w('AVAILABLE', '07:00', '23:00'),
      w('UNAVAILABLE', '23:00', '24:00'),
    ])
  })

  it('toggles a fully applied preset off, keeping the rest of the stack', () => {
    const full = [
      w('UNAVAILABLE', '00:00', '07:00'),
      w('AVAILABLE', '07:00', '23:00'),
      w('UNAVAILABLE', '23:00', '24:00'),
    ]

    expect(togglePresetWindow(full, preset('12:00', '17:00'))).toEqual([
      w('UNAVAILABLE', '00:00', '07:00'),
      w('AVAILABLE', '07:00', '12:00'),
      w('UNAVAILABLE', '12:00', '17:00'),
      w('AVAILABLE', '17:00', '23:00'),
      w('UNAVAILABLE', '23:00', '24:00'),
    ])
  })

  it('toggling off the only available window blocks that interval', () => {
    const morning = togglePresetWindow([], preset('07:00', '12:00'))
    expect(togglePresetWindow(morning, preset('07:00', '12:00'))).toEqual([
      w('UNAVAILABLE', '00:00', '24:00'),
    ])
  })

  it('adds on a partial overlap, extending the available window', () => {
    const windows = [
      w('AVAILABLE', '07:00', '15:00'),
      w('UNAVAILABLE', '15:00', '24:00'),
    ]

    expect(togglePresetWindow(windows, preset('12:00', '17:00'))).toEqual([
      w('UNAVAILABLE', '00:00', '07:00'),
      w('AVAILABLE', '07:00', '17:00'),
      w('UNAVAILABLE', '17:00', '24:00'),
    ])
  })

  it('handles a full-day preset both ways', () => {
    const fullDay = togglePresetWindow([], preset('00:00', '24:00'))
    expect(fullDay).toEqual([w('AVAILABLE', '00:00', '24:00')])
    expect(togglePresetWindow(fullDay, preset('00:00', '24:00'))).toEqual([
      w('UNAVAILABLE', '00:00', '24:00'),
    ])
  })
})

describe('weekly request cut-off', () => {
  it('parses only a valid weekday + quarter-hour time', () => {
    expect(parseAvailabilityCutoff({ day: 4, time: '17:00' })).toEqual({ day: 4, time: '17:00' })
    expect(parseAvailabilityCutoff({ day: 0, time: '00:00' })).toEqual({ day: 0, time: '00:00' })
    expect(parseAvailabilityCutoff({ day: 7, time: '17:00' })).toBeNull()
    expect(parseAvailabilityCutoff({ day: -1, time: '17:00' })).toBeNull()
    expect(parseAvailabilityCutoff({ day: 2, time: '17:10' })).toBeNull()
    expect(parseAvailabilityCutoff({ day: 2, time: 'nope' })).toBeNull()
    expect(parseAvailabilityCutoff(null)).toBeNull()
    expect(parseAvailabilityCutoff('THURSDAY')).toBeNull()
  })

  it('deadline is the cut-off weekday in the week before', () => {
    const cutoff = { day: 4, time: '17:00' }
    expect(cutoffDeadlineKey('2026-10-19', cutoff)).toBe('2026-10-15')
    expect(cutoffDeadlineKey('2026-10-25', cutoff)).toBe('2026-10-15')
    expect(cutoffDeadlineKey('2026-10-26', cutoff)).toBe('2026-10-22')
  })

  it('a Sunday cut-off lands on the Sunday before the week', () => {
    expect(cutoffDeadlineKey('2026-10-19', { day: 0, time: '12:00' })).toBe('2026-10-18')
  })

  it('request mode starts at the deadline day + time', () => {
    const cutoff = { day: 4, time: '17:00' }
    expect(isPastCutoff('2026-10-19', cutoff, '2026-10-15', 16 * 60)).toBe(false)
    expect(isPastCutoff('2026-10-19', cutoff, '2026-10-15', 17 * 60)).toBe(true)
    expect(isPastCutoff('2026-10-19', cutoff, '2026-10-16', 0)).toBe(true)
    expect(isPastCutoff('2026-10-19', cutoff, '2026-10-14', 0)).toBe(false)
    expect(isPastCutoff('2026-10-26', cutoff, '2026-10-16', 0)).toBe(false)
  })

  it('describes the cut-off for settings and hints', () => {
    expect(describeAvailabilityCutoff({ day: 4, time: '17:00' })).toBe('THURSDAY 17:00')
    expect(AVAILABILITY_WEEKDAYS[0]).toBe('SUNDAY')
  })
})

describe('requestCutoffState', () => {
  const cutoff = { day: 4, time: '17:00' } // THURSDAY 17:00
  const target = '2026-10-19' // Monday of the upcoming roster week

  it('returns NONE without a cut-off or without dates', () => {
    expect(requestCutoffState([target], null, '2026-10-14', 0)).toBe('NONE')
    expect(requestCutoffState([], cutoff, '2026-10-14', 0)).toBe('NONE')
  })

  it('flags a week whose deadline has passed as PAST_CUTOFF', () => {
    expect(requestCutoffState([target], cutoff, '2026-10-16', 0)).toBe('PAST_CUTOFF')
    expect(requestCutoffState([target], cutoff, '2026-10-15', 18 * 60)).toBe('PAST_CUTOFF')
  })

  it('flags the upcoming roster week as NEXT_ROSTER_WEEK before its deadline', () => {
    expect(requestCutoffState([target], cutoff, '2026-10-14', 0)).toBe('NEXT_ROSTER_WEEK')
    expect(requestCutoffState([target], cutoff, '2026-10-15', 16 * 60)).toBe('NEXT_ROSTER_WEEK')
  })

  it('returns NONE for a week far beyond the current roster week', () => {
    expect(requestCutoffState(['2026-11-30'], cutoff, '2026-10-14', 0)).toBe('NONE')
  })
})

describe('clampAvailabilityScope', () => {
  it('keeps a requested scope the caller may use', () => {
    expect(clampAvailabilityScope('FROM', WORKER_EDIT_SCOPES)).toBe('FROM')
    expect(clampAvailabilityScope('THIS', WORKER_EDIT_SCOPES)).toBe('THIS')
  })

  it('clamps a disallowed or missing scope to THIS', () => {
    expect(clampAvailabilityScope('ALL', WORKER_EDIT_SCOPES)).toBe('THIS')
    expect(clampAvailabilityScope(null, WORKER_EDIT_SCOPES)).toBe('THIS')
  })

  it('allows every scope when no restriction is given', () => {
    expect(clampAvailabilityScope('ALL')).toBe('ALL')
    expect(clampAvailabilityScope('FROM')).toBe('FROM')
  })
})

describe('describeSkippedDates', () => {
  it('lists the exact dates day-first', () => {
    expect(describeSkippedDates(['2026-12-05', '2026-12-04'])).toBe('FRI 04-12-2026, SAT 05-12-2026')
  })

  it('dedupes and handles empty input', () => {
    expect(describeSkippedDates([])).toBe('')
    expect(describeSkippedDates(['2026-12-04', '2026-12-04'])).toBe('FRI 04-12-2026')
  })

  it('caps at five dates and appends the remaining count', () => {
    const dates = ['2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10']
    const text = describeSkippedDates(dates)
    expect(text).toContain('FRI 04-12-2026')
    expect(text).toContain('MON 07-12-2026')
    expect(text).not.toContain('WED 09-12-2026')
    expect(text.endsWith('+2 MORE')).toBe(true)
  })

  it('honours a custom cap', () => {
    expect(describeSkippedDates(['2026-12-04', '2026-12-05'], 1)).toBe('FRI 04-12-2026 +1 MORE')
  })
})
