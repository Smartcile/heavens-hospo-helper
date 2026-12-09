import { describe, it, expect } from 'vitest'
import {
  MAX_MEETING_ACTION_TEXT,
  buildMeetingActionFields,
  actionDueDateKey,
  isMeetingActionOverdue,
  sortMeetingActions,
  meetingActionTaskReadiness,
  meetingTaskTitle,
  meetingTaskDescription,
  buildMeetingTaskFields,
  describeActionDue,
  type MeetingActionLike,
} from '@/lib/meeting-actions'

function action(overrides: Partial<MeetingActionLike> = {}): MeetingActionLike {
  return {
    id: 'a1',
    meetingId: 'm1',
    text: 'ORDER NEW GLASSES',
    ownerStaffId: null,
    ownerName: null,
    dueDate: null,
    status: 'OPEN',
    createdAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('buildMeetingActionFields', () => {
  it('requires text', () => {
    expect(buildMeetingActionFields({ text: '   ' }).ok).toBe(false)
    expect(buildMeetingActionFields({}).ok).toBe(false)
  })

  it('caps the text length', () => {
    const result = buildMeetingActionFields({ text: 'X'.repeat(MAX_MEETING_ACTION_TEXT + 1) })
    expect(result.ok).toBe(false)
  })

  it('accepts an empty owner and due date as meaningful values', () => {
    const result = buildMeetingActionFields({ text: ' ORDER GLASSES ', ownerStaffId: '', dueDate: '' })
    expect(result).toEqual({
      ok: true,
      value: { text: 'ORDER GLASSES', ownerStaffId: null, dueDate: null },
    })
  })

  it('rejects an invalid due date and parses a valid one', () => {
    expect(buildMeetingActionFields({ text: 'A', dueDate: '2026-02-31' }).ok).toBe(false)
    const result = buildMeetingActionFields({ text: 'A', ownerStaffId: 's1', dueDate: '2026-12-15' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.ownerStaffId).toBe('s1')
    expect(result.value.dueDate?.toISOString()).toBe('2026-12-15T00:00:00.000Z')
  })
})

describe('overdue and sort', () => {
  it('normalises due date keys', () => {
    expect(actionDueDateKey(new Date('2026-12-15T00:00:00Z'))).toBe('2026-12-15')
    expect(actionDueDateKey('2026-12-15')).toBe('2026-12-15')
    expect(actionDueDateKey(null)).toBeNull()
  })

  it('marks only an OPEN action past its due date overdue', () => {
    expect(isMeetingActionOverdue(action({ dueDate: '2026-12-08' }), '2026-12-09')).toBe(true)
    expect(isMeetingActionOverdue(action({ dueDate: '2026-12-09' }), '2026-12-09')).toBe(false)
    expect(isMeetingActionOverdue(action({ dueDate: '2026-12-08', status: 'DONE' }), '2026-12-09')).toBe(false)
    expect(isMeetingActionOverdue(action(), '2026-12-09')).toBe(false)
  })

  it('sorts overdue OPEN first, then due soon, then no date, then DONE', () => {
    const sorted = sortMeetingActions(
      [
        action({ id: 'done', status: 'DONE', completedAt: '2026-12-09T00:00:00Z' }),
        action({ id: 'nodate' }),
        action({ id: 'soon', dueDate: '2026-12-12' }),
        action({ id: 'overdue', dueDate: '2026-12-01' }),
      ],
      '2026-12-09',
    )
    expect(sorted.map((a) => a.id)).toEqual(['overdue', 'soon', 'nodate', 'done'])
  })
})

describe('MAKE TASK', () => {
  it('requires a due date and no existing task link', () => {
    expect(meetingActionTaskReadiness({ dueDate: null, taskId: null }).ok).toBe(false)
    expect(meetingActionTaskReadiness({ dueDate: '2026-12-15', taskId: null }).ok).toBe(true)
    const linked = meetingActionTaskReadiness({ dueDate: '2026-12-15', taskId: 'task-1' })
    expect(linked).toEqual({ ok: false, error: 'TASK ALREADY LINKED' })
  })

  it('builds the exact task fields from the plan', () => {
    const fields = buildMeetingTaskFields(
      {
        id: 'a1',
        text: ' order new glasses ',
        ownerStaffId: 'staff-1',
        dueDate: new Date('2026-12-15T00:00:00Z'),
      },
      {
        venueId: 'venue-1',
        meetingTitle: 'WEEKLY MANAGERS',
        meetingStartsAt: '2026-12-09T09:00:00.000Z',
        ownerDepartmentId: 'dept-1',
        sortOrder: 42,
      },
    )
    expect(fields).toEqual({
      title: 'ORDER NEW GLASSES',
      description: '<p>FROM MEETING: WEEKLY MANAGERS (09-12-2026)</p>',
      venueId: 'venue-1',
      departmentId: 'dept-1',
      assignedToStaffId: 'staff-1',
      isOneOff: true,
      dueDate: new Date('2026-12-15T00:00:00Z'),
      rolloverEnabled: false,
      scheduleType: 'DAILY',
      scheduleDays: [],
      completionType: 'TICK_NOTE',
      isActive: true,
      status: 'ACTIVE',
      sortOrder: 42,
    })
  })

  it('formats titles, descriptions and due labels', () => {
    expect(meetingTaskTitle(' fix fridge ')).toBe('FIX FRIDGE')
    expect(meetingTaskDescription('weekly managers', new Date('2026-12-09T00:00:00Z'))).toBe(
      '<p>FROM MEETING: WEEKLY MANAGERS (09-12-2026)</p>',
    )
    expect(describeActionDue('2026-12-15')).toBe('DUE 15-12-2026')
    expect(describeActionDue(null)).toBe('NO DUE DATE')
  })
})
