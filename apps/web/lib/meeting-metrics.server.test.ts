import { describe, it, expect, vi, beforeEach } from 'vitest'

const { db, rosterReader, trainingReader, salesReader } = vi.hoisted(() => ({
  db: {
    venue: { findUnique: vi.fn() },
    staff: { findUnique: vi.fn(), count: vi.fn() },
    budgetDay: { findMany: vi.fn() },
    wooOrder: { aggregate: vi.fn() },
    booking: { aggregate: vi.fn() },
    task: { findMany: vi.fn() },
    taskCompletion: { findMany: vi.fn() },
    taskPush: { findMany: vi.fn() },
    venueClosedDay: { findMany: vi.fn() },
  },
  rosterReader: vi.fn(),
  trainingReader: vi.fn(),
  salesReader: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma: db }))
vi.mock('@/lib/roster-metrics.server', () => ({ loadRosterWeekMetrics: rosterReader }))
vi.mock('@/lib/training-status.server', () => ({ trainingStatusForVenue: trainingReader }))
vi.mock('@/lib/swiftpos-sales.server', () => ({ runSwiftPosSalesReport: salesReader }))

import {
  captureMeetingMetrics,
  captureTasksGroup,
  defaultMeetingMetricsPeriod,
  DEFAULT_SWIFTPOS_TIMEOUT_MS,
} from '@/lib/meeting-metrics.server'
import type { MeetingMetricGroup } from '@/lib/meeting-metrics'

const FROM = new Date('2026-12-02T00:00:00.000Z')
const TO = new Date('2026-12-08T00:00:00.000Z')
const NOW = new Date('2026-12-09T01:00:00.000Z')

function ids(groups: MeetingMetricGroup[]): string[] {
  return groups.map((g) => g.key)
}

function grader(keys: string[]) {
  return (key: string) => keys.includes(key)
}

const ALL_PERMISSIONS = [
  'team.roster.view',
  'performance.budget.view',
  'ops.inventory.view',
  'orders.orders.view',
  'bookings.bookings.view',
  'execution.tasks.view',
  'training.playbook.view',
]

beforeEach(() => {
  vi.clearAllMocks()
  db.venue.findUnique.mockResolvedValue({ timezone: 'UTC', swiftPosBaseUrl: 'http://pos.local' })
  db.staff.count.mockResolvedValue(8)
  rosterReader.mockResolvedValue({
    shifts: [{ staffId: 'a' }, { staffId: 'b' }, { staffId: 'a' }],
    summary: { totalPaidHours: 47.25, totalCost: 900.5, staffingRatio: 12.5, budgetedSales: 7200 },
    budgetedSalesByDate: {},
  })
  db.budgetDay.findMany.mockResolvedValue([
    { allocations: [{ amount: 100, category: { name: 'REVENUE' } }, { amount: 999, category: { name: 'BEV' } }] },
    { allocations: [{ amount: 50, category: { name: 'revenue' } }] },
  ])
  salesReader.mockResolvedValue({
    ok: true,
    combined: {
      sales: [
        { inventoryCode: 'A', label: 'A', qty: 2, gross: 100, net: 86.96 },
        { inventoryCode: 'B', label: 'B', qty: 3, gross: 150, net: 130.43 },
      ],
      groups: [{ ok: true, error: null, truncated: false }],
      calls: 1,
      partial: false,
      truncated: false,
      complete: true,
    },
    results: [],
    durationMs: 5,
    venue: { id: 'venue-1' },
  })
  db.wooOrder.aggregate.mockResolvedValue({ _count: { _all: 4 }, _sum: { totalAmount: 250.5 } })
  db.booking.aggregate.mockResolvedValue({ _count: { _all: 3 }, _sum: { partySize: 12 } })
  db.task.findMany.mockResolvedValue([])
  db.taskCompletion.findMany.mockResolvedValue([])
  db.taskPush.findMany.mockResolvedValue([])
  db.venueClosedDay.findMany.mockResolvedValue([])
  trainingReader.mockResolvedValue({
    summary: { green: 5, yellow: 2, red: 1 },
    staff: [
      { level: 'GREEN' },
      { level: 'GREEN' },
      { level: 'YELLOW' },
      { level: 'RED' },
    ],
  })
})

describe('captureMeetingMetrics', () => {
  it('captures all seven groups when the caller has every grant', async () => {
    const snapshot = await captureMeetingMetrics({
      venueId: 'venue-1',
      from: FROM,
      to: TO,
      can: grader(ALL_PERMISSIONS),
      now: NOW,
    })
    expect(snapshot.capturedAt).toBe(NOW.toISOString())
    expect(snapshot.period).toEqual({ from: '2026-12-02', to: '2026-12-08' })
    expect(ids(snapshot.groups)).toEqual([
      'ROSTER',
      'BUDGET',
      'SWIFTPOS',
      'LOCAL_ORDERS',
      'BOOKINGS',
      'TASKS',
      'TRAINING',
    ])
    expect(snapshot.groups.every((g) => g.status === 'OK')).toBe(true)
    expect(db.staff.count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ venueId: 'venue-1', workProfile: 'OPERATIONAL' }),
      }),
    )

    const byKey = new Map(snapshot.groups.map((g) => [g.key, g]))
    expect(byKey.get('ROSTER')?.values.map((v) => v.value)).toEqual([47.25, 900.5, 12.5, 2, 8])
    expect(byKey.get('BUDGET')?.values.map((v) => v.value)).toEqual([150, 2])
    expect(byKey.get('SWIFTPOS')?.values.map((v) => v.value)).toEqual([217.39, 250, 5, 2])
    expect(byKey.get('SWIFTPOS')?.complete).toBe(true)
    expect(byKey.get('LOCAL_ORDERS')?.values.map((v) => v.value)).toEqual([4, 250.5])
    expect(byKey.get('BOOKINGS')?.values.map((v) => v.value)).toEqual([3, 12])
    expect(byKey.get('TRAINING')?.values.map((v) => v.value)).toEqual([5, 2, 1, 2])
  })

  it('writes SKIPPED placeholders and never calls a reader the caller cannot access', async () => {
    const snapshot = await captureMeetingMetrics({
      venueId: 'venue-1',
      from: FROM,
      to: TO,
      can: grader(['team.roster.view', 'training.playbook.view']),
      now: NOW,
    })
    const byKey = new Map<string, MeetingMetricGroup>(snapshot.groups.map((g) => [g.key, g]))
    expect(byKey.get('ROSTER')?.status).toBe('OK')
    expect(byKey.get('TRAINING')?.status).toBe('OK')
    for (const key of ['BUDGET', 'SWIFTPOS', 'LOCAL_ORDERS', 'BOOKINGS', 'TASKS']) {
      expect(byKey.get(key)?.status).toBe('SKIPPED')
      expect(byKey.get(key)?.values).toEqual([])
    }
    expect(salesReader).not.toHaveBeenCalled()
    expect(db.wooOrder.aggregate).not.toHaveBeenCalled()
    expect(db.booking.aggregate).not.toHaveBeenCalled()
    expect(db.budgetDay.findMany).not.toHaveBeenCalled()
    expect(db.task.findMany).not.toHaveBeenCalled()
  })

  it('stores SwiftPOS as UNAVAILABLE with a reason when the venue is not connected', async () => {
    db.venue.findUnique.mockResolvedValue({ timezone: 'UTC', swiftPosBaseUrl: null })
    const snapshot = await captureMeetingMetrics({
      venueId: 'venue-1',
      from: FROM,
      to: TO,
      can: grader(['ops.inventory.view']),
      now: NOW,
    })
    const swift = snapshot.groups.find((g) => g.key === 'SWIFTPOS')!
    expect(swift.status).toBe('UNAVAILABLE')
    expect(swift.note).toBe('SWIFTPOS NOT CONNECTED')
    expect(swift.values).toEqual([])
  })

  it('keeps a partial SwiftPOS report OK but flags it as incomplete', async () => {
    salesReader.mockResolvedValue({
      ok: true,
      combined: {
        sales: [{ inventoryCode: 'A', label: 'A', qty: 1, gross: 10, net: 8.7 }],
        groups: [],
        calls: 2,
        partial: true,
        truncated: false,
        complete: false,
      },
      results: [],
      durationMs: 5,
      venue: { id: 'venue-1' },
    })
    const snapshot = await captureMeetingMetrics({
      venueId: 'venue-1',
      from: FROM,
      to: TO,
      can: grader(['ops.inventory.view']),
      now: NOW,
    })
    const swift = snapshot.groups.find((g) => g.key === 'SWIFTPOS')!
    expect(swift.status).toBe('OK')
    expect(swift.complete).toBe(false)
    expect(swift.note).toContain('PARTIAL')
  })

  it('stores a failed SwiftPOS call as UNAVAILABLE, not zero', async () => {
    salesReader.mockResolvedValue({
      ok: false,
      status: 502,
      body: { error: 'COULD NOT REACH SWIFTDOSNET' },
    })
    const snapshot = await captureMeetingMetrics({
      venueId: 'venue-1',
      from: FROM,
      to: TO,
      can: grader(['ops.inventory.view']),
      now: NOW,
    })
    const swift = snapshot.groups.find((g) => g.key === 'SWIFTPOS')!
    expect(swift.status).toBe('UNAVAILABLE')
    expect(swift.note).toContain('COULD NOT REACH SWIFTDOSNET')
  })

  it('never blocks the save when one reader throws', async () => {
    rosterReader.mockRejectedValue(new Error('DB BLEW UP'))
    const snapshot = await captureMeetingMetrics({
      venueId: 'venue-1',
      from: FROM,
      to: TO,
      can: grader(ALL_PERMISSIONS),
      now: NOW,
    })
    const roster = snapshot.groups.find((g) => g.key === 'ROSTER')!
    expect(roster.status).toBe('UNAVAILABLE')
    expect(roster.note).toBe('DB BLEW UP')
    expect(snapshot.groups.find((g) => g.key === 'BUDGET')?.status).toBe('OK')
  })

  it('bounds a hanging SwiftPOS read and reports DID NOT ANSWER', async () => {
    vi.useFakeTimers()
    try {
      salesReader.mockImplementation(() => new Promise(() => {}))
      const pending = captureMeetingMetrics({
        venueId: 'venue-1',
        from: FROM,
        to: TO,
        can: grader(['ops.inventory.view']),
        swiftPosTimeoutMs: 1000,
        now: NOW,
      })
      await vi.advanceTimersByTimeAsync(1000)
      const snapshot = await pending
      const swift = snapshot.groups.find((g) => g.key === 'SWIFTPOS')!
      expect(swift.status).toBe('UNAVAILABLE')
      expect(swift.note).toBe('SWIFTDOSNET DID NOT ANSWER WITHIN 1S')
      expect(swift.values).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('marks a training lookup that returns nothing as unavailable', async () => {
    trainingReader.mockResolvedValue(null)
    const snapshot = await captureMeetingMetrics({
      venueId: 'venue-1',
      from: FROM,
      to: TO,
      can: grader(['training.playbook.view']),
      now: NOW,
    })
    const training = snapshot.groups.find((g) => g.key === 'TRAINING')!
    expect(training.status).toBe('UNAVAILABLE')
  })
})

describe('captureTasksGroup', () => {
  it('computes DONE / MISSED / NOT_REQUIRED and DONE ÷ (DONE + MISSED)', async () => {
    db.task.findMany.mockResolvedValue([
      {
        id: 't1',
        title: 'DAILY JOB',
        venueId: 'venue-1',
        createdAt: new Date('2026-11-01T00:00:00Z'),
        scheduleType: 'DAILY',
        scheduleDays: [],
        customCron: null,
        intervalMonths: 1,
        monthlyOption: null,
        monthlyDay: null,
        isOneOff: false,
        dueDate: null,
        rolloverEnabled: false,
      },
    ])
    db.taskCompletion.findMany.mockResolvedValue([
      { taskId: 't1', scheduledDate: new Date('2026-12-05T00:00:00Z'), outcome: 'DONE' },
      { taskId: 't1', scheduledDate: new Date('2026-12-06T00:00:00Z'), outcome: 'NOT_REQUIRED' },
    ])
    const group = await captureTasksGroup('venue-1', FROM, TO, NOW.toISOString(), 'UTC', NOW)
    const values = new Map(group.values.map((v) => [v.key, v.value]))
    // 2–8 Dec: 5 and 6 settle; 2, 3, 4, 7, 8 missed; today (9th) is never counted.
    expect(values.get('done')).toBe(1)
    expect(values.get('notRequired')).toBe(1)
    expect(values.get('missed')).toBe(5)
    expect(values.get('completionPercent')).toBeCloseTo(16.67, 2)
  })

  it('excludes a task-closed day from the TASKS missed metric (#706)', async () => {
    db.task.findMany.mockResolvedValue([
      {
        id: 't1',
        title: 'DAILY JOB',
        venueId: 'venue-1',
        createdAt: new Date('2026-11-01T00:00:00Z'),
        scheduleType: 'DAILY',
        scheduleDays: [],
        customCron: null,
        intervalMonths: 1,
        monthlyOption: null,
        monthlyDay: null,
        isOneOff: false,
        dueDate: null,
        rolloverEnabled: false,
      },
    ])
    db.taskCompletion.findMany.mockResolvedValue([
      { taskId: 't1', scheduledDate: new Date('2026-12-05T00:00:00Z'), outcome: 'DONE' },
      { taskId: 't1', scheduledDate: new Date('2026-12-06T00:00:00Z'), outcome: 'NOT_REQUIRED' },
    ])
    db.venueClosedDay.findMany.mockResolvedValue([
      { date: new Date('2026-12-03T00:00:00Z') },
      { date: new Date('2026-12-04T00:00:00Z') },
    ])
    const group = await captureTasksGroup('venue-1', FROM, TO, NOW.toISOString(), 'UTC', NOW)
    const values = new Map(group.values.map((v) => [v.key, v.value]))
    // 3 and 4 Dec are closed; 2, 7, 8 missed → 3 missed.
    expect(values.get('missed')).toBe(3)
    expect(values.get('done')).toBe(1)
    expect(values.get('completionPercent')).toBe(25)
  })
})

describe('defaultMeetingMetricsPeriod', () => {
  it('is the seven days ending the meeting date', () => {
    const period = defaultMeetingMetricsPeriod(new Date('2026-12-09T09:00:00Z'))
    expect(period.to.toISOString().slice(0, 10)).toBe('2026-12-09')
    expect(period.from.toISOString().slice(0, 10)).toBe('2026-12-03')
  })

  it('defaults the SwiftPOS timeout to ten seconds', () => {
    expect(DEFAULT_SWIFTPOS_TIMEOUT_MS).toBe(10_000)
  })
})
