import { describe, expect, it } from 'vitest'
import { computeMissedTasks, type MissedTaskRow } from '@/lib/missed-tasks'

const TODAY = new Date('2026-11-10T00:00:00.000Z')

function task(overrides: Partial<MissedTaskRow> = {}): MissedTaskRow {
  return {
    id: 't1',
    title: 'CLEAN KITCHEN',
    venueId: 'v1',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    scheduleType: 'DAILY',
    scheduleDays: [],
    customCron: null,
    intervalMonths: 1,
    monthlyOption: null,
    monthlyDay: null,
    isOneOff: false,
    dueDate: null,
    rolloverEnabled: false,
    departmentName: 'BAR',
    departmentColour: '#fff',
    venueName: 'DEMO',
    ...overrides,
  }
}

function compute(overrides: {
  tasks?: MissedTaskRow[]
  completions?: { taskId: string; scheduledDate: Date; outcome: string | null }[]
  pushes?: { taskId: string; fromDate: Date }[]
  days?: number
  closedDateKeysByVenue?: Map<string, Set<string>>
} = {}) {
  return computeMissedTasks({
    tasks: overrides.tasks ?? [task()],
    completions: overrides.completions ?? [],
    pushes: overrides.pushes ?? [],
    days: overrides.days ?? 2,
    todayByVenue: new Map([['v1', TODAY]]),
    closedDateKeysByVenue: overrides.closedDateKeysByVenue,
  })
}

describe('computeMissedTasks', () => {
  it('reports every due day when nothing was done', () => {
    const result = compute()
    expect(result.totalMissed).toBe(2)
    expect(result.items.map((i) => i.date.toISOString().slice(0, 10)).sort()).toEqual([
      '2026-11-08',
      '2026-11-09',
    ])
  })

  it('treats DONE and NOT_REQUIRED as handled', () => {
    const result = compute({
      completions: [
        { taskId: 't1', scheduledDate: new Date('2026-11-09T00:00:00Z'), outcome: 'DONE' },
        { taskId: 't1', scheduledDate: new Date('2026-11-08T00:00:00Z'), outcome: 'NOT_REQUIRED' },
      ],
    })
    expect(result.totalMissed).toBe(0)
  })

  it('does not treat DID_NOT_COMPLETE as handled', () => {
    const result = compute({
      completions: [
        { taskId: 't1', scheduledDate: new Date('2026-11-09T00:00:00Z'), outcome: 'DID_NOT_COMPLETE' },
      ],
    })
    expect(result.totalMissed).toBe(2)
  })

  it('excludes a day deliberately pushed to tomorrow', () => {
    const result = compute({
      pushes: [{ taskId: 't1', fromDate: new Date('2026-11-09T00:00:00Z') }],
    })
    expect(result.totalMissed).toBe(1)
    expect(result.items[0].date.toISOString().slice(0, 10)).toBe('2026-11-08')
  })

  it('never flags a day before the task existed', () => {
    const result = compute({ tasks: [task({ createdAt: new Date('2026-11-09T00:00:00Z') })] })
    expect(result.totalMissed).toBe(1)
    expect(result.items[0].date.toISOString().slice(0, 10)).toBe('2026-11-09')
  })

  it('only inspects days the schedule says were due', () => {
    const result = compute({ tasks: [task({ scheduleType: 'WEEKLY', scheduleDays: [1] })] })
    // 2026-11-09 is a Monday; 2026-11-08 is a Sunday.
    expect(result.items.map((i) => i.date.toISOString().slice(0, 10))).toEqual(['2026-11-09'])
  })

  it('skips task-closed venue days without touching other venues', () => {
    const result = compute({
      closedDateKeysByVenue: new Map([['v1', new Set(['2026-11-09'])]]),
    })
    expect(result.totalMissed).toBe(1)
    expect(result.items.map((i) => i.date.toISOString().slice(0, 10))).toEqual(['2026-11-08'])

    // Another venue's closure never hides v1's miss.
    const otherVenue = compute({
      closedDateKeysByVenue: new Map([['v2', new Set(['2026-11-09'])]]),
    })
    expect(otherVenue.totalMissed).toBe(2)
  })
})
