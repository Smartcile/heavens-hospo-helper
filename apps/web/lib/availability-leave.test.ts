import { describe, expect, it } from 'vitest'
import {
  LEAVE_NOTE_MAX_LENGTH,
  filterLeaveRows,
  isLeaveToProcess,
  leaveContentChanged,
  leaveProcessedCommentBody,
  leaveProcessingState,
  normaliseLeaveNote,
  summariseLeaveProcessing,
} from '@/lib/availability-leave'

const approved = (over: Record<string, unknown> = {}) => ({
  timeOff: true,
  status: 'APPROVED',
  leaveProcessedAt: null as string | null,
  ...over,
})

const comparable = (over: Record<string, unknown> = {}) => ({
  isAllDay: true,
  type: 'UNAVAILABLE' as const,
  startTime: null,
  endTime: null,
  windows: [],
  timeOff: true,
  ...over,
})

describe('leaveProcessingState', () => {
  it('reads an approved time-off day without a marker as TO PROCESS', () => {
    expect(leaveProcessingState(approved())).toBe('TO_PROCESS')
    expect(isLeaveToProcess(approved())).toBe(true)
  })

  it('reads a stamped approved time-off day as PROCESSED', () => {
    expect(leaveProcessingState(approved({ leaveProcessedAt: '2026-11-20T01:00:00.000Z' }))).toBe('PROCESSED')
    expect(isLeaveToProcess(approved({ leaveProcessedAt: '2026-11-20T01:00:00.000Z' }))).toBe(false)
  })

  it('is NOT APPLICABLE for a pending/declined declaration or a non-time-off day', () => {
    expect(leaveProcessingState(approved({ status: 'PENDING' }))).toBe('NOT_APPLICABLE')
    expect(leaveProcessingState(approved({ status: 'DECLINED' }))).toBe('NOT_APPLICABLE')
    expect(leaveProcessingState(approved({ timeOff: false }))).toBe('NOT_APPLICABLE')
    expect(leaveProcessingState(null)).toBe('NOT_APPLICABLE')
    expect(leaveProcessingState(undefined)).toBe('NOT_APPLICABLE')
  })
})

describe('filterLeaveRows', () => {
  const rows = [
    { staffId: 'st1', date: '2026-10-01', ...approved() },
    { staffId: 'st1', date: '2026-10-08', ...approved({ leaveProcessedAt: '2026-10-09T00:00:00.000Z' }) },
    { staffId: 'st2', date: '2026-10-15', ...approved() },
    { staffId: 'st2', date: '2026-10-22', ...approved({ status: 'PENDING' }) },
  ]

  it('defaults to the TO PROCESS worklist', () => {
    expect(filterLeaveRows(rows).map((r) => `${r.staffId}:${r.date}`))
      .toEqual(['st1:2026-10-01', 'st2:2026-10-15'])
  })

  it('narrows by processed state, person and inclusive window', () => {
    expect(filterLeaveRows(rows, { processed: 'PROCESSED' }).map((r) => r.date)).toEqual(['2026-10-08'])
    expect(filterLeaveRows(rows, { processed: 'ALL' })).toHaveLength(3)
    expect(filterLeaveRows(rows, { staffId: 'st2', processed: 'ALL' })).toHaveLength(1)
    expect(filterLeaveRows(rows, { processed: 'ALL', from: '2026-10-08', to: '2026-10-15' }).map((r) => r.date))
      .toEqual(['2026-10-08', '2026-10-15'])
  })

  it('never lists a day that is not approved time off', () => {
    expect(filterLeaveRows(rows, { processed: 'ALL' }).some((r) => r.date === '2026-10-22')).toBe(false)
  })
})

describe('summariseLeaveProcessing', () => {
  it('counts each side and ignores rows that are not approved leave', () => {
    expect(summariseLeaveProcessing([
      approved(),
      approved(),
      approved({ leaveProcessedAt: '2026-11-20T01:00:00.000Z' }),
      approved({ status: 'PENDING' }),
    ])).toEqual({ total: 3, toProcess: 2, processed: 1 })
  })
})

describe('leaveContentChanged', () => {
  it('keeps the marker on an identical write', () => {
    expect(leaveContentChanged(comparable(), comparable())).toBe(false)
    // The notes field is not part of the comparison.
    expect(leaveContentChanged({ ...comparable(), status: 'APPROVED' }, comparable())).toBe(false)
  })

  it('clears the marker when the windows or the time-off flag change', () => {
    expect(leaveContentChanged(comparable({ isAllDay: false, windows: [
      { type: 'UNAVAILABLE', startTime: '00:00', endTime: '12:00' },
      { type: 'AVAILABLE', startTime: '12:00', endTime: '24:00' },
    ] }), comparable())).toBe(true)
    expect(leaveContentChanged(comparable({ timeOff: false }), comparable({ timeOff: false }))).toBe(false)
    expect(leaveContentChanged(comparable({ timeOff: false }), comparable())).toBe(true)
  })

  it('counts a new, soft-deleted or DECLINED current row as changed', () => {
    expect(leaveContentChanged(null, comparable())).toBe(true)
    expect(leaveContentChanged(undefined, comparable())).toBe(true)
    expect(leaveContentChanged({ ...comparable(), status: 'DECLINED' }, comparable())).toBe(true)
    expect(leaveContentChanged({ ...comparable(), deletedAt: new Date('2026-11-01T00:00:00Z') }, comparable())).toBe(true)
  })
})

describe('normaliseLeaveNote', () => {
  it('trims, caps and blanks an empty note', () => {
    expect(normaliseLeaveNote('  PAID IN PAY RUN 44  ')).toBe('PAID IN PAY RUN 44')
    expect(normaliseLeaveNote('   ')).toBeNull()
    expect(normaliseLeaveNote(null)).toBeNull()
    expect(normaliseLeaveNote(42)).toBeNull()
    expect(normaliseLeaveNote('X'.repeat(LEAVE_NOTE_MAX_LENGTH + 50))).toHaveLength(LEAVE_NOTE_MAX_LENGTH)
  })
})

describe('leaveProcessedCommentBody', () => {
  it('names the action and appends the note when one is given', () => {
    expect(leaveProcessedCommentBody('PROCESS')).toContain('PROCESSED')
    expect(leaveProcessedCommentBody('PROCESS', ' PAY RUN 44 ')).toMatch(/PAY RUN 44$/)
    expect(leaveProcessedCommentBody('UNDO')).toContain('NOT PROCESSED')
    expect(leaveProcessedCommentBody('PROCESS', '   ')).toBe(leaveProcessedCommentBody('PROCESS'))
  })

  it('keeps the whole audit body within the comment cap', () => {
    const long = 'X'.repeat(LEAVE_NOTE_MAX_LENGTH + 100)
    const process = leaveProcessedCommentBody('PROCESS', long)
    const undo = leaveProcessedCommentBody('UNDO', long)
    expect(process.length).toBe(LEAVE_NOTE_MAX_LENGTH)
    expect(undo.length).toBe(LEAVE_NOTE_MAX_LENGTH)
    expect(process.endsWith('X')).toBe(true)
  })
})
