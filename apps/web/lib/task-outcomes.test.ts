import { describe, it, expect } from 'vitest'
import {
  TASK_OUTCOMES,
  STAFF_REASON_POLICIES,
  normaliseOutcomes,
  resolveOutcomePolicy,
  resolveOutcomePolicyForChecklists,
  isTerminalOutcome,
  isDoneOutcome,
  isTaskOutcome,
  isStaffReasonPolicy,
  outcomeValidationError,
} from '@/lib/task-outcomes'

describe('task-outcomes', () => {
  it('recognises only the known outcomes', () => {
    expect(isTaskOutcome('DONE')).toBe(true)
    expect(isTaskOutcome('PARTIAL')).toBe(true)
    expect(isTaskOutcome('BOGUS')).toBe(false)
    expect(isTaskOutcome(null)).toBe(false)
  })

  it('always includes DONE and de-duplicates in display order', () => {
    expect(normaliseOutcomes(null)).toEqual([...TASK_OUTCOMES])
    expect(normaliseOutcomes(['NOT_REQUIRED', 'NOT_REQUIRED'])).toEqual(['DONE', 'NOT_REQUIRED'])
    expect(normaliseOutcomes([])).toEqual(['DONE'])
  })

  it('falls back to all outcomes when a task has no override and no list', () => {
    const policy = resolveOutcomePolicy({})
    expect(policy.allowed).toEqual([...TASK_OUTCOMES])
    expect(policy.requireReason).toBe(false)
    expect(policy.source).toBe('DEFAULT')
  })

  it('uses the list defaults when the task does not override', () => {
    const policy = resolveOutcomePolicy(
      { overrideOutcomes: false },
      { allowedOutcomes: ['PARTIAL', 'DID_NOT_COMPLETE'], requireOutcomeReason: true },
    )
    expect(policy.allowed).toEqual(['DONE', 'PARTIAL', 'DID_NOT_COMPLETE'])
    expect(policy.requireReason).toBe(true)
    expect(policy.source).toBe('LIST')
  })

  it('treats an unconfigured (empty) checklist as all outcomes', () => {
    const policy = resolveOutcomePolicy(
      { overrideOutcomes: false },
      { allowedOutcomes: [], requireOutcomeReason: false },
    )
    expect(policy.allowed).toEqual([...TASK_OUTCOMES])
  })

  it('lets a task override the list', () => {
    const policy = resolveOutcomePolicy(
      { overrideOutcomes: true, allowedOutcomes: ['NOT_REQUIRED'], requireOutcomeReason: false },
      { allowedOutcomes: ['PARTIAL'], requireOutcomeReason: true },
    )
    expect(policy.allowed).toEqual(['DONE', 'NOT_REQUIRED'])
    expect(policy.requireReason).toBe(false)
    expect(policy.source).toBe('TASK')
  })

  it('can express only DONE via a task override with an empty list', () => {
    const policy = resolveOutcomePolicy({ overrideOutcomes: true, allowedOutcomes: [] })
    expect(policy.allowed).toEqual(['DONE'])
  })

  it('treats PARTIAL as non-terminal and only DONE as complete', () => {
    expect(isTerminalOutcome('DONE')).toBe(true)
    expect(isTerminalOutcome('NOT_REQUIRED')).toBe(true)
    expect(isTerminalOutcome('DID_NOT_COMPLETE')).toBe(true)
    expect(isTerminalOutcome('PARTIAL')).toBe(false)
    expect(isDoneOutcome('DONE')).toBe(true)
    expect(isDoneOutcome('NOT_REQUIRED')).toBe(false)
    expect(isDoneOutcome(null)).toBe(false)
  })

  it('picks the first open checklist for the policy', () => {
    const today = new Date('2026-10-22T00:00:00.000Z')
    const task = { overrideOutcomes: false }
    const checklists = [
      { name: 'CLOSE', appearFromTime: '22:00', allowedOutcomes: ['NOT_REQUIRED' as const], requireOutcomeReason: false },
      { name: 'OPEN', appearFromTime: '08:00', allowedOutcomes: ['PARTIAL' as const], requireOutcomeReason: true },
    ]
    const policy = resolveOutcomePolicyForChecklists(task, checklists, { today, nowHHmm: '09:00' })
    expect(policy.source).toBe('LIST')
    expect(policy.allowed).toEqual(['DONE', 'PARTIAL'])
    expect(policy.requireReason).toBe(true)
  })

  it('ignores a closed list when none are open yet', () => {
    const today = new Date('2026-10-22T00:00:00.000Z') // Thursday
    const checklists = [
      { name: 'LATE', appearFromTime: '22:00', allowedOutcomes: ['DID_NOT_COMPLETE' as const] },
      { name: 'EARLY', appearFromTime: '08:00', allowedOutcomes: ['NOT_REQUIRED' as const] },
    ]
    const policy = resolveOutcomePolicyForChecklists({ overrideOutcomes: false }, checklists, { today, nowHHmm: '06:00' })
    // A list the worker cannot see yet must not leak its outcome policy.
    expect(policy.source).toBe('DEFAULT')
    expect(policy.allowed).toEqual([...TASK_OUTCOMES])
  })

  it('ignores a list that is closed by its custom schedule', () => {
    const today = new Date('2026-10-22T00:00:00.000Z') // Thursday
    const checklists = [{
      name: 'SUNDAY ONLY',
      schedules: [{ dayOfWeek: 0, fromTime: '08:00', toTime: null }],
      allowedOutcomes: ['PARTIAL' as const],
      requireOutcomeReason: true,
    }]
    const policy = resolveOutcomePolicyForChecklists({ overrideOutcomes: false }, checklists, { today, nowHHmm: '09:00' })
    expect(policy.source).toBe('DEFAULT')
  })

  it('uses an open list that matches the venue day', () => {
    const today = new Date('2026-10-22T00:00:00.000Z') // Thursday
    const checklists = [{
      name: 'THURSDAY OPENING',
      schedules: [{ dayOfWeek: 4, fromTime: '08:00', toTime: '10:00' }],
      allowedOutcomes: ['PARTIAL' as const],
      requireOutcomeReason: true,
    }]
    const policy = resolveOutcomePolicyForChecklists({ overrideOutcomes: false }, checklists, { today, nowHHmm: '09:00' })
    expect(policy.source).toBe('LIST')
    expect(policy.allowed).toEqual(['DONE', 'PARTIAL'])
    expect(policy.requireReason).toBe(true)
  })

  it('uses an event-opened list only while the event is active', () => {
    const today = new Date('2026-10-22T00:00:00.000Z') // Thursday
    const events = [{
      startsAt: new Date('2026-10-22T18:00:00.000Z'),
      endsAt: new Date('2026-10-22T20:00:00.000Z'),
      allDay: false,
    }]
    const checklists = [{
      name: 'DINNER',
      events,
      allowedOutcomes: ['PARTIAL' as const],
      requireOutcomeReason: true,
    }]
    const during = resolveOutcomePolicyForChecklists({ overrideOutcomes: false }, checklists, { today, nowHHmm: '19:00' })
    expect(during.source).toBe('LIST')
    expect(during.allowed).toEqual(['DONE', 'PARTIAL'])
    const before = resolveOutcomePolicyForChecklists({ overrideOutcomes: false }, checklists, { today, nowHHmm: '17:00' })
    expect(before.source).toBe('DEFAULT')
  })

  it('lets a task override win over every checklist', () => {
    const today = new Date('2026-10-22T00:00:00.000Z')
    const policy = resolveOutcomePolicyForChecklists(
      { overrideOutcomes: true, allowedOutcomes: [] },
      [{ name: 'LIST', appearFromTime: null, allowedOutcomes: ['PARTIAL'] }],
      { today, nowHHmm: '09:00' },
    )
    expect(policy.source).toBe('TASK')
    expect(policy.allowed).toEqual(['DONE'])
  })

  it('validates the outcome against the policy', () => {
    expect(outcomeValidationError({ outcome: 'DONE', allowed: ['DONE'], requireReason: false })).toBeNull()
    expect(outcomeValidationError({ outcome: 'PARTIAL', allowed: ['DONE'], requireReason: false })).toContain('NOT AVAILABLE')
    expect(outcomeValidationError({ outcome: 'DID_NOT_COMPLETE', allowed: ['DONE', 'DID_NOT_COMPLETE'], requireReason: true, note: '  ' })).toBe('A REASON IS REQUIRED')
    expect(outcomeValidationError({ outcome: 'DID_NOT_COMPLETE', allowed: ['DONE', 'DID_NOT_COMPLETE'], requireReason: true, note: 'NO STOCK' })).toBeNull()
    expect(outcomeValidationError({ outcome: 'WRONG', allowed: ['DONE'], requireReason: false })).toBe('INVALID OUTCOME')
  })

  // #126 — per-person reason rules.
  it('recognises only the known staff reason policies', () => {
    expect(isStaffReasonPolicy('INHERIT')).toBe(true)
    expect(isStaffReasonPolicy('REQUIRE')).toBe(true)
    expect(isStaffReasonPolicy('WAIVE')).toBe(true)
    expect(isStaffReasonPolicy('ALWAYS')).toBe(false)
    expect(isStaffReasonPolicy(null)).toBe(false)
    expect(STAFF_REASON_POLICIES).toEqual(['INHERIT', 'REQUIRE', 'WAIVE'])
  })

  it('leaves the policy untouched for INHERIT and an absent staff rule', () => {
    const task = { overrideOutcomes: false }
    const list = { requireOutcomeReason: false }
    for (const staffPolicy of [undefined, null, 'INHERIT' as const]) {
      const policy = resolveOutcomePolicy(task, list, staffPolicy)
      expect(policy.requireReason).toBe(false)
      expect(policy.source).toBe('LIST')
      expect(policy.reasonSource).toBe('LIST')
    }
  })

  it('makes a reason mandatory when the person requires one', () => {
    const noList = resolveOutcomePolicy({ overrideOutcomes: false }, null, 'REQUIRE')
    expect(noList.requireReason).toBe(true)
    expect(noList.reasonSource).toBe('STAFF')

    const quietList = resolveOutcomePolicy(
      { overrideOutcomes: false },
      { requireOutcomeReason: false },
      'REQUIRE',
    )
    expect(quietList.requireReason).toBe(true)
    expect(quietList.reasonSource).toBe('STAFF')
  })

  it('keeps the list/task as the visible reason when it already asks', () => {
    const fromList = resolveOutcomePolicy(
      { overrideOutcomes: false },
      { requireOutcomeReason: true },
      'REQUIRE',
    )
    expect(fromList.requireReason).toBe(true)
    expect(fromList.reasonSource).toBe('LIST')

    const fromTask = resolveOutcomePolicy(
      { overrideOutcomes: true, requireOutcomeReason: true },
      null,
      'REQUIRE',
    )
    expect(fromTask.reasonSource).toBe('TASK')
  })

  it('waives a list requirement for the person', () => {
    const policy = resolveOutcomePolicy(
      { overrideOutcomes: false },
      { requireOutcomeReason: true },
      'WAIVE',
    )
    expect(policy.requireReason).toBe(false)
  })

  it('never waives an explicit task-level requirement', () => {
    const policy = resolveOutcomePolicy(
      { overrideOutcomes: true, requireOutcomeReason: true },
      { requireOutcomeReason: true },
      'WAIVE',
    )
    expect(policy.requireReason).toBe(true)
    expect(policy.source).toBe('TASK')
    expect(policy.reasonSource).toBe('TASK')
  })

  it('passes the staff rule through the checklist resolver', () => {
    const today = new Date('2026-10-22T00:00:00.000Z')
    const checklists = [{ name: 'OPEN', appearFromTime: null, requireOutcomeReason: true }]
    const policy = resolveOutcomePolicyForChecklists(
      { overrideOutcomes: false },
      checklists,
      { today, nowHHmm: '09:00', staffPolicy: 'WAIVE' },
    )
    expect(policy.source).toBe('LIST')
    expect(policy.requireReason).toBe(false)
  })

  it('applies the staff rule to a task override too, except the task carve-out', () => {
    const today = new Date('2026-10-22T00:00:00.000Z')
    const ctx = { today, nowHHmm: '09:00' as const }

    const forced = resolveOutcomePolicyForChecklists(
      { overrideOutcomes: true, allowedOutcomes: ['PARTIAL'], requireOutcomeReason: false },
      [],
      { ...ctx, staffPolicy: 'REQUIRE' },
    )
    expect(forced.requireReason).toBe(true)
    expect(forced.reasonSource).toBe('STAFF')

    const carved = resolveOutcomePolicyForChecklists(
      { overrideOutcomes: true, allowedOutcomes: ['PARTIAL'], requireOutcomeReason: true },
      [],
      { ...ctx, staffPolicy: 'WAIVE' },
    )
    expect(carved.requireReason).toBe(true)
  })
})
