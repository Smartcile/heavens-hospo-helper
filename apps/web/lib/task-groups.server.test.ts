import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  prisma,
  applicableChecklistsForStaff,
  resolveOutcomePolicyForChecklists,
} = vi.hoisted(() => ({
  prisma: {
    venue: { findUnique: vi.fn() },
    venueClosedDay: { findFirst: vi.fn() },
    task: { findMany: vi.fn() },
    taskCompletion: { findMany: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
    taskProgress: { deleteMany: vi.fn() },
    $transaction: vi.fn(),
  },
  applicableChecklistsForStaff: vi.fn(),
  resolveOutcomePolicyForChecklists: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/checklist-applicability.server', () => ({ applicableChecklistsForStaff }))
vi.mock('@/lib/task-outcomes', () => ({ resolveOutcomePolicyForChecklists }))

import { bulkNotRequiredGroup, reopenNotRequiredGroup } from '@/lib/task-groups.server'

const TODAY = new Date('2026-11-10T00:00:00.000Z')
const todayDow = TODAY.getUTCDay()

function checklist(overrides: Record<string, unknown> = {}) {
  return {
    id: 'c1',
    name: 'FLOOR OPEN',
    appearFromTime: null,
    activatedOn: null,
    schedules: [],
    events: [],
    allowedOutcomes: ['DONE', 'NOT_REQUIRED'],
    requireOutcomeReason: false,
    multiDay: false,
    tasks: [
      { taskId: 't1', groupLabel: 'OUTSIDE' },
      { taskId: 't2', groupLabel: 'OUTSIDE' },
      { taskId: 't3', groupLabel: 'OUTSIDE' },
      { taskId: 'settled', groupLabel: 'OUTSIDE' },
      { taskId: 'off', groupLabel: 'OUTSIDE' },
      { taskId: 'pushed', groupLabel: 'OUTSIDE' },
      { taskId: 'inside', groupLabel: null },
    ],
    ...overrides,
  }
}

function task(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    scheduleType: 'DAILY',
    scheduleDays: [],
    customCron: null,
    intervalMonths: 1,
    monthlyOption: null,
    monthlyDay: null,
    createdAt: TODAY,
    isOneOff: false,
    dueDate: null,
    rolloverEnabled: false,
    allowedOutcomes: [],
    overrideOutcomes: false,
    requireOutcomeReason: false,
    progress: null,
    ...overrides,
  }
}

const baseInput = {
  staffId: 'st1',
  venueId: 'v1',
  departmentId: 'd1',
  checklistId: 'c1',
  groupLabel: 'outside',
  note: null,
}

describe('bulkNotRequiredGroup', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-10T09:00:00.000Z'))
    prisma.venue.findUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
    prisma.venueClosedDay.findFirst.mockResolvedValue(null)
    applicableChecklistsForStaff.mockResolvedValue({
      checklists: [checklist()],
      departmentIds: ['d1'],
      staffReasonPolicy: 'INHERIT',
    })
    prisma.task.findMany.mockResolvedValue([task('t1'), task('t2'), task('settled'), task('off', {
      scheduleType: 'WEEKLY',
      scheduleDays: [],
    })])
    prisma.taskCompletion.findMany.mockResolvedValue([{ taskId: 'settled' }])
    resolveOutcomePolicyForChecklists.mockImplementation((t: { id: string }) => ({
      allowed: t.id === 't2' ? ['DONE'] : ['DONE', 'NOT_REQUIRED'],
      requireReason: t.id === 't3',
      source: 'LIST',
    }))
    prisma.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
      fn({
        taskCompletion: { create: vi.fn(async () => ({ id: 'c' })) },
        taskProgress: { deleteMany: vi.fn(async () => ({ count: 0 })) },
      }),
    )
  })

  it('settles eligible group tasks and reports skipped ones', async () => {
    const result = await bulkNotRequiredGroup(baseInput)

    expect(result).toMatchObject({
      ok: true,
      completed: ['t1'],
      skipped: [
        { taskId: 't2', reason: 'NOT REQUIRED NOT AVAILABLE' },
        { taskId: 'settled', reason: 'ALREADY SETTLED' },
        { taskId: 'off', reason: 'NOT DUE TODAY' },
      ],
      requiresNote: false,
    })
    if (!result.ok) throw new Error('expected ok')
    expect(result.groupActionId).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('skips a task pushed to tomorrow instead of settling it (#143)', async () => {
    prisma.task.findMany.mockResolvedValue([
      task('pushed', {
        progress: {
          progressDate: TODAY,
          pushedToDate: new Date('2026-11-11T00:00:00.000Z'),
        },
      }),
    ])
    const created: string[] = []
    prisma.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
      fn({
        taskCompletion: {
          create: async (arg: { data: { taskId: string } }) => {
            created.push(arg.data.taskId)
            return { id: 'c' }
          },
        },
        taskProgress: { deleteMany: async () => ({ count: 0 }) },
      }),
    )

    const result = await bulkNotRequiredGroup(baseInput)

    if (!result.ok) throw new Error('expected ok')
    expect(result.completed).toEqual([])
    expect(result.skipped).toEqual([{ taskId: 'pushed', reason: 'NOT DUE TODAY' }])
    expect(result.groupActionId).toBeNull()
    expect(created).toEqual([])
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('settles every eligible task with one NOT_REQUIRED completion each', async () => {    prisma.task.findMany.mockResolvedValue([task('t1'), task('t2'), task('t3'), task('settled'), task('off', {
      scheduleType: 'WEEKLY',
      scheduleDays: [],
    })])
    resolveOutcomePolicyForChecklists.mockImplementation((t: { id: string }) => ({
      allowed: t.id === 't2' ? ['DONE'] : ['DONE', 'NOT_REQUIRED'],
      requireReason: false,
      source: 'LIST',
    }))
    const created: { taskId: string; outcome: string; note: string | null; staffId: string }[] = []
    prisma.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
      fn({
        taskCompletion: {
          create: async (arg: { data: (typeof created)[number] }) => {
            created.push(arg.data)
            return { id: 'c' }
          },
        },
        taskProgress: { deleteMany: async () => ({ count: 0 }) },
      }),
    )

    const result = await bulkNotRequiredGroup({ ...baseInput, note: ' RAIN ' })

    expect(result).toMatchObject({ ok: true, completed: ['t1', 't3'] })
    expect(created.map((c) => c.taskId)).toEqual(['t1', 't3'])
    expect(created.every((c) => c.outcome === 'NOT_REQUIRED' && c.note === 'RAIN' && c.staffId === 'st1')).toBe(true)
  })

  it('stamps one shared group id on every row the action writes (#125)', async () => {
    prisma.task.findMany.mockResolvedValue([task('t1'), task('t2'), task('t3')])
    resolveOutcomePolicyForChecklists.mockReturnValue({
      allowed: ['DONE', 'NOT_REQUIRED'],
      requireReason: false,
      source: 'LIST',
      reasonSource: 'LIST',
    })
    const created: { taskId: string; groupActionId?: string }[] = []
    prisma.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
      fn({
        taskCompletion: {
          create: async (arg: { data: { taskId: string; groupActionId?: string } }) => {
            created.push(arg.data)
            return { id: 'c' }
          },
        },
        taskProgress: { deleteMany: async () => ({ count: 0 }) },
      }),
    )

    const result = await bulkNotRequiredGroup(baseInput)

    if (!result.ok) throw new Error('expected ok')
    expect(created).toHaveLength(3)
    expect(new Set(created.map((c) => c.groupActionId)).size).toBe(1)
    expect(created[0].groupActionId).toBe(result.groupActionId)
  })

  it('passes the person rule into the outcome resolver', async () => {
    applicableChecklistsForStaff.mockResolvedValue({
      checklists: [checklist()],
      departmentIds: ['d1'],
      staffReasonPolicy: 'WAIVE',
    })
    prisma.task.findMany.mockResolvedValue([task('t1')])

    await bulkNotRequiredGroup(baseInput)

    const ctx = resolveOutcomePolicyForChecklists.mock.calls[0][2]
    expect(ctx.staffPolicy).toBe('WAIVE')
  })

  it('blocks a no-note group when the person rule requires a reason', async () => {
    applicableChecklistsForStaff.mockResolvedValue({
      checklists: [checklist()],
      departmentIds: ['d1'],
      staffReasonPolicy: 'REQUIRE',
    })
    resolveOutcomePolicyForChecklists.mockReturnValue({
      allowed: ['DONE', 'NOT_REQUIRED'],
      requireReason: true,
      source: 'LIST',
      reasonSource: 'STAFF',
    })

    const result = await bulkNotRequiredGroup(baseInput)

    expect(result).toMatchObject({ ok: false, status: 422, error: 'A REASON IS REQUIRED' })
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('refuses the whole action when an eligible task requires a reason', async () => {
    resolveOutcomePolicyForChecklists.mockReturnValue({
      allowed: ['DONE', 'NOT_REQUIRED'],
      requireReason: true,
    })

    const result = await bulkNotRequiredGroup(baseInput)

    expect(result).toMatchObject({ ok: false, status: 422, error: 'A REASON IS REQUIRED' })
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('rejects task ids outside the group', async () => {
    const result = await bulkNotRequiredGroup({ ...baseInput, taskIds: ['inside'] })

    expect(result).toEqual({ ok: false, status: 400, error: 'ONE OR MORE TASKS ARE NOT IN THIS GROUP' })
  })

  it('404s when the label is not on this list', async () => {
    const result = await bulkNotRequiredGroup({ ...baseInput, groupLabel: 'PATIO' })

    expect(result).toMatchObject({ ok: false, status: 404 })
  })

  it('404s when the list is not applicable to this worker', async () => {
    applicableChecklistsForStaff.mockResolvedValue({ checklists: [], departmentIds: null })

    const result = await bulkNotRequiredGroup(baseInput)

    expect(result).toMatchObject({ ok: false, status: 404 })
  })

  it('409s when the list is closed today', async () => {
    applicableChecklistsForStaff.mockResolvedValue({
      checklists: [checklist({
        schedules: [{ dayOfWeek: (todayDow + 1) % 7, fromTime: '00:00', toTime: null }],
      })],
      departmentIds: ['d1'],
    })

    const result = await bulkNotRequiredGroup(baseInput)

    expect(result).toMatchObject({ ok: false, status: 409 })
  })

  it('skips every task on a task-closed venue day (#706)', async () => {
    prisma.venueClosedDay.findFirst.mockResolvedValue({
      id: 'c1',
      venueId: 'v1',
      date: TODAY,
      label: 'STOCKTAKE',
      affectsTasks: true,
      affectsCalendar: true,
      affectsRoster: true,
      affectsBudget: true,
    })

    const result = await bulkNotRequiredGroup(baseInput)

    expect(result).toMatchObject({ ok: true, completed: [], groupActionId: null })
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })
})

describe('reopenNotRequiredGroup (#125)', () => {
  const reopenInput = {
    staffId: 'st1',
    venueId: 'v1',
    departmentId: 'd1',
    checklistId: 'c1',
    groupLabel: 'outside',
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-10T09:00:00.000Z'))
    prisma.venue.findUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
    prisma.venueClosedDay.findFirst.mockResolvedValue(null)
    applicableChecklistsForStaff.mockResolvedValue({
      checklists: [checklist()],
      departmentIds: ['d1'],
      staffReasonPolicy: 'INHERIT',
    })
    prisma.taskCompletion.findMany.mockResolvedValue([])
    prisma.taskCompletion.updateMany.mockResolvedValue({ count: 0 })
  })

  it('soft-deletes only the rows the bulk action stamped and reports the rest untouched', async () => {
    prisma.taskCompletion.findMany.mockResolvedValue([
      { id: 'c1', taskId: 't1', outcome: 'NOT_REQUIRED', groupActionId: 'g1' },
      { id: 'c2', taskId: 't2', outcome: 'DONE', groupActionId: null },
      { id: 'c3', taskId: 't3', outcome: 'NOT_REQUIRED', groupActionId: null },
    ])
    prisma.taskCompletion.updateMany.mockResolvedValue({ count: 1 })

    const result = await reopenNotRequiredGroup(reopenInput)

    expect(result).toEqual({ ok: true, reopened: 1, untouched: ['t2', 't3'] })
    expect(prisma.taskCompletion.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['c1'] }, deletedAt: null },
      data: { deletedAt: expect.any(Date), undoneById: 'st1', undoneAt: expect.any(Date) },
    })
    // The retracted row keeps its reason; nothing rewrites it.
    const update = prisma.taskCompletion.updateMany.mock.calls[0][0]
    expect(update.data.note).toBeUndefined()
    // A reopened task simply returns as pending — no progress is restored.
    expect(prisma.taskProgress.deleteMany).not.toHaveBeenCalled()
  })

  it('only looks at today\'s live completions the floor can still see', async () => {
    await reopenNotRequiredGroup(reopenInput)

    const args = prisma.taskCompletion.findMany.mock.calls[0][0]
    expect(args.where.deletedAt).toBeNull()
    expect(args.where.scheduledDate).toBeInstanceOf(Date)
    expect(args.where.taskId.in).toEqual(['t1', 't2', 't3', 'settled', 'off', 'pushed'])
    // Same live-task floor filter the bulk write applies.
    expect(args.where.task).toEqual({
      venueId: 'v1',
      deletedAt: null,
      isActive: true,
      status: 'ACTIVE',
    })
  })

  it('never retracts a stamped row left behind by a dead task', async () => {
    // The query's task filter means the row below never reaches the planner;
    // only the live task's stamped row can be retracted.
    prisma.taskCompletion.findMany.mockResolvedValue([
      { id: 'c1', taskId: 't1', outcome: 'NOT_REQUIRED', groupActionId: 'g1' },
    ])
    prisma.taskCompletion.updateMany.mockResolvedValue({ count: 1 })

    const result = await reopenNotRequiredGroup(reopenInput)

    expect(result).toEqual({ ok: true, reopened: 1, untouched: [] })
    expect(prisma.taskCompletion.updateMany.mock.calls[0][0].where.id.in).toEqual(['c1'])
  })

  it('uses the actual write count so a race cannot over-report', async () => {
    prisma.taskCompletion.findMany.mockResolvedValue([
      { id: 'c1', taskId: 't1', outcome: 'NOT_REQUIRED', groupActionId: 'g1' },
      { id: 'c4', taskId: 't4', outcome: 'NOT_REQUIRED', groupActionId: 'g1' },
    ])
    // Another request retracted one of them first.
    prisma.taskCompletion.updateMany.mockResolvedValue({ count: 1 })

    const result = await reopenNotRequiredGroup(reopenInput)

    expect(result).toEqual({ ok: true, reopened: 1, untouched: [] })
  })

  it('is idempotent — a second reopen finds nothing left', async () => {
    prisma.taskCompletion.findMany.mockResolvedValueOnce([
      { id: 'c1', taskId: 't1', outcome: 'NOT_REQUIRED', groupActionId: 'g1' },
    ])
    prisma.taskCompletion.updateMany.mockResolvedValueOnce({ count: 1 })
    await reopenNotRequiredGroup(reopenInput)
    prisma.taskCompletion.findMany.mockResolvedValueOnce([])
    const second = await reopenNotRequiredGroup(reopenInput)

    expect(second).toEqual({ ok: true, reopened: 0, untouched: [] })
    expect(prisma.taskCompletion.updateMany).toHaveBeenCalledTimes(1)
  })

  it('works on a time-closed list — undo must outlive the open window', async () => {
    applicableChecklistsForStaff.mockResolvedValue({
      checklists: [checklist({
        schedules: [{ dayOfWeek: (todayDow + 1) % 7, fromTime: '00:00', toTime: null }],
      })],
      departmentIds: ['d1'],
      staffReasonPolicy: 'INHERIT',
    })

    const result = await reopenNotRequiredGroup(reopenInput)

    expect(result).toEqual({ ok: true, reopened: 0, untouched: [] })
  })

  it('404s when the label is not on this list', async () => {
    const result = await reopenNotRequiredGroup({ ...reopenInput, groupLabel: 'PATIO' })
    expect(result).toMatchObject({ ok: false, status: 404 })
  })

  it('404s when the list is not applicable to this worker', async () => {
    applicableChecklistsForStaff.mockResolvedValue({ checklists: [], departmentIds: null })
    const result = await reopenNotRequiredGroup(reopenInput)
    expect(result).toMatchObject({ ok: false, status: 404 })
  })

  it('400s without a group label', async () => {
    const result = await reopenNotRequiredGroup({ ...reopenInput, groupLabel: '  ' })
    expect(result).toMatchObject({ ok: false, status: 400 })
  })
})
