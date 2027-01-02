import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))

const { prisma, getWorkerSession, applicableChecklistsForStaff, workerTaskAccess } = vi.hoisted(() => ({
  prisma: {
    departmentLink: { findMany: vi.fn() },
    venue: { findUnique: vi.fn() },
    task: { findMany: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
    venueClosedDay: { findFirst: vi.fn() },
    taskProgress: { deleteMany: vi.fn() },
    taskCompletion: {
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      delete: vi.fn(),
      deleteMany: vi.fn(),
    },
  },
  getWorkerSession: vi.fn(),
  applicableChecklistsForStaff: vi.fn(),
  workerTaskAccess: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@/lib/utils', () => ({
  getTodayDate: () => new Date('2026-11-08T00:00:00.000Z'),
}))
vi.mock('@/lib/checklist-applicability.server', () => ({ applicableChecklistsForStaff }))
vi.mock('@/lib/worker-task-access.server', () => ({ workerTaskAccess }))

import { GET } from './route'

const req = () =>
  ({ nextUrl: new URL('http://localhost/api/worker/tasks') }) as never

const YESTERDAY = new Date('2026-11-07T00:00:00.000Z')
const TODAY = new Date('2026-11-08T00:00:00.000Z')

function floorTask(overrides: Record<string, unknown> = {}) {
  return {
    id: 't1',
    title: 'BACK WASH HEADS',
    description: null,
    completionType: 'TICK',
    departmentId: 'd1',
    sectionId: null,
    assignedToStaffId: null,
    scheduleType: 'WEEKLY',
    scheduleDays: [],
    customCron: null,
    intervalMonths: 1,
    monthlyOption: null,
    monthlyDay: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    isOneOff: false,
    dueDate: null,
    rolloverEnabled: false,
    rolledOverFrom: null,
    overrideOutcomes: false,
    allowedOutcomes: [],
    requireOutcomeReason: false,
    readingUnit: null,
    readingMin: null,
    readingMax: null,
    criticalMin: null,
    criticalMax: null,
    department: { id: 'd1', name: 'BAR', colour: '#ffffff' },
    section: null,
    linkedItem: null,
    taskCompletions: [],
    progress: null,
    taskGuides: [],
    trainingModules: [],
    parent: null,
    subtasks: [],
    ...overrides,
  }
}

function partial(progressDate: Date) {
  return {
    progressDate,
    note: 'half done',
    staff: { firstName: 'ANN', lastName: 'B' },
    createdAt: new Date('2026-11-07T10:00:00.000Z'),
  }
}

function multiDayChecklist(overrides: Record<string, unknown> = {}) {
  return {
    id: 'c1', name: 'SIDE WORK', appearFromTime: null, activatedOn: null,
    schedules: [], events: [], allowedOutcomes: [], requireOutcomeReason: false,
    multiDay: true, excludeFromProgress: false, allowPushToTomorrow: false, pushAlertAfter: 3,
    tasks: [{ taskId: 't1' }],
    ...overrides,
  }
}

function pushChecklist(overrides: Record<string, unknown> = {}) {
  return {
    ...multiDayChecklist(),
    multiDay: false,
    allowPushToTomorrow: true,
    ...overrides,
  }
}

const TOMORROW = new Date('2026-11-09T00:00:00.000Z')

beforeEach(() => {
  vi.clearAllMocks()
  getWorkerSession.mockResolvedValue({
    staffId: 's1', venueId: 'v1', departmentId: null, firstName: 'ANN',
  })
  workerTaskAccess.mockResolvedValue({ canAuthor: false })
  applicableChecklistsForStaff.mockResolvedValue({ checklists: [], departmentIds: null })
  prisma.venue.findUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
  prisma.venueClosedDay.findFirst.mockResolvedValue(null)
  prisma.departmentLink.findMany.mockResolvedValue([])
  prisma.staff.findMany.mockResolvedValue([])
  prisma.taskProgress.deleteMany.mockResolvedValue({ count: 1 })
  prisma.taskCompletion.findMany.mockResolvedValue([])
})

describe('GET /api/worker/tasks — day-aware partials', () => {
  // #94 — the reported bug: a PARTIAL left on a daily list yesterday must not
  // stay "in progress" today.
  it('drops and sweeps a stale today-only partial', async () => {
    prisma.task.findMany.mockResolvedValue([floorTask({ progress: partial(YESTERDAY) })])

    const res = await GET(req())
    const body = await res.json()

    expect(body.tasks).toHaveLength(0)
    expect(prisma.taskProgress.deleteMany).toHaveBeenCalledWith({
      where: { taskId: { in: ['t1'] } },
    })
  })

  it('keeps a stale partial live on a multi-day list and never sweeps it', async () => {
    prisma.task.findMany.mockResolvedValue([floorTask({ progress: partial(YESTERDAY) })])
    applicableChecklistsForStaff.mockResolvedValue({
      checklists: [multiDayChecklist()], departmentIds: null,
    })

    const res = await GET(req())
    const body = await res.json()

    expect(body.tasks).toHaveLength(1)
    expect(body.tasks[0].inProgress).not.toBeNull()
    expect(body.checklists[0].multiDay).toBe(true)
    expect(prisma.taskProgress.deleteMany).not.toHaveBeenCalled()
  })

  it('keeps a partial reported today on a normal list', async () => {
    prisma.task.findMany.mockResolvedValue([floorTask({ progress: partial(TODAY) })])

    const res = await GET(req())
    const body = await res.json()

    expect(body.tasks).toHaveLength(1)
    expect(body.tasks[0].inProgress).not.toBeNull()
    expect(body.tasks[0].inProgress.byName).toBe('ANN B')
    expect(prisma.taskProgress.deleteMany).not.toHaveBeenCalled()
  })

  // #146 Part A — a task completed today stays settled even after an edit
  // (schedule/list change) makes it no longer due.
  it("returns a no-longer-due task that has today's live completion", async () => {
    prisma.task.findMany.mockResolvedValue([
      floorTask({
        taskCompletions: [{
          id: 'tc1',
          outcome: 'DONE',
          note: null,
          photoUrl: null,
          completedAt: new Date('2026-11-08T09:00:00.000Z'),
          staff: { firstName: 'ANN', lastName: 'B' },
        }],
      }),
    ])

    const res = await GET(req())
    const body = await res.json()

    expect(body.tasks).toHaveLength(1)
    expect(body.tasks[0].isSettled).toBe(true)
    expect(body.tasks[0].isDone).toBe(true)
    expect(body.tasks[0].completedByName).toBe('ANN B')

    // The completion query only loads today's live rows.
    const args = prisma.task.findMany.mock.calls[0][0]
    expect(args.include.taskCompletions.where).toEqual({ scheduledDate: TODAY, deletedAt: null })
  })

  it('does not treat a soft-deleted completion as today\'s', async () => {
    // Prisma filters `deletedAt: null`, so a soft-deleted row is not returned.
    prisma.task.findMany.mockResolvedValue([floorTask({ taskCompletions: [] })])

    const res = await GET(req())
    const body = await res.json()

    expect(body.tasks).toHaveLength(0)
    const args = prisma.task.findMany.mock.calls[0][0]
    expect(args.include.taskCompletions.where.deletedAt).toBeNull()
  })

  it('never writes a TaskCompletion on the read path', async () => {
    prisma.task.findMany.mockResolvedValue([
      floorTask({
        taskCompletions: [{
          id: 'tc1',
          outcome: 'DONE',
          note: null,
          photoUrl: null,
          completedAt: new Date('2026-11-08T09:00:00.000Z'),
          staff: { firstName: 'ANN', lastName: 'B' },
        }],
      }),
    ])

    await GET(req())

    expect(prisma.taskCompletion.create).not.toHaveBeenCalled()
    expect(prisma.taskCompletion.update).not.toHaveBeenCalled()
    expect(prisma.taskCompletion.updateMany).not.toHaveBeenCalled()
    expect(prisma.taskCompletion.delete).not.toHaveBeenCalled()
    expect(prisma.taskCompletion.deleteMany).not.toHaveBeenCalled()
  })

  // #145 — assignment is visibility: a task assigned to the worker is returned
  // even when it belongs to another department.
  it('returns a cross-department task assigned to the worker and flags it custom', async () => {
    getWorkerSession.mockResolvedValue({
      staffId: 's1', venueId: 'v1', departmentId: 'd1', firstName: 'ANN',
    })
    prisma.task.findMany.mockResolvedValue([
      floorTask({
        id: 't9',
        title: 'RESEARCH HIGH CHAIRS',
        departmentId: 'other-dept',
        assignedToStaffId: 's1',
        scheduleType: 'DAILY',
      }),
    ])

    const res = await GET(req())
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.tasks).toHaveLength(1)
    expect(body.tasks[0].custom).toBe(true)

    const args = prisma.task.findMany.mock.calls[0][0]
    expect(args.where).toMatchObject({
      venueId: 'v1',
      isActive: true,
      status: 'ACTIVE',
      deletedAt: null,
    })
    expect(args.where.OR).toEqual([
      { departmentId: { in: ['d1'] } },
      { assignedToStaffId: 's1' },
    ])
  })

  it('never duplicates a checklist task into the custom bucket', async () => {
    getWorkerSession.mockResolvedValue({
      staffId: 's1', venueId: 'v1', departmentId: 'd1', firstName: 'ANN',
    })
    prisma.task.findMany.mockResolvedValue([
      floorTask({ id: 't1', isOneOff: true, assignedToStaffId: 's1', scheduleType: 'DAILY' }),
    ])
    applicableChecklistsForStaff.mockResolvedValue({
      checklists: [multiDayChecklist()], departmentIds: null,
    })

    const res = await GET(req())
    const body = await res.json()

    expect(body.tasks).toHaveLength(1)
    expect(body.tasks[0].custom).toBe(false)
  })

  // #143 — a FINISH TOMORROW push hides the task until its day.
  it('hides a task pushed to tomorrow and reports the deferred count', async () => {
    prisma.task.findMany.mockResolvedValue([
      floorTask({
        scheduleType: 'DAILY',
        progress: { ...partial(TODAY), pushedToDate: TOMORROW },
      }),
    ])

    const res = await GET(req())
    const body = await res.json()

    expect(body.tasks).toHaveLength(0)
    expect(body.deferredCount).toBe(1)
    expect(body.deferred).toEqual([
      { taskId: 't1', title: 'BACK WASH HEADS', pushedTo: '2026-11-09' },
    ])
    // A future push must never be swept as a stale partial.
    expect(prisma.taskProgress.deleteMany).not.toHaveBeenCalled()
  })

  it('returns the task on the day it was pushed to', async () => {
    prisma.task.findMany.mockResolvedValue([
      floorTask({
        scheduleType: 'DAILY',
        progress: { ...partial(YESTERDAY), pushedToDate: TODAY },
      }),
    ])

    const res = await GET(req())
    const body = await res.json()

    expect(body.tasks).toHaveLength(1)
    expect(body.deferredCount).toBe(0)
  })

  it('offers FINISH TOMORROW only when the open list allows it', async () => {
    prisma.task.findMany.mockResolvedValue([floorTask({ scheduleType: 'DAILY' })])
    applicableChecklistsForStaff.mockResolvedValue({
      checklists: [pushChecklist()], departmentIds: null,
    })

    const res = await GET(req())
    const body = await res.json()

    expect(body.tasks[0].canPushToTomorrow).toBe(true)
    expect(body.checklists[0].allowPushToTomorrow).toBe(true)
  })

  it('does not offer FINISH TOMORROW when the list disallows it', async () => {
    prisma.task.findMany.mockResolvedValue([floorTask({ scheduleType: 'DAILY' })])
    applicableChecklistsForStaff.mockResolvedValue({
      checklists: [pushChecklist({ allowPushToTomorrow: false })], departmentIds: null,
    })

    const res = await GET(req())
    const body = await res.json()

    expect(body.tasks[0].canPushToTomorrow).toBe(false)
  })

  // #126 — the payload carries the person-driven reason rule.
  it('reports a person-driven reason requirement as STAFF', async () => {
    prisma.task.findMany.mockResolvedValue([floorTask({ scheduleType: 'DAILY' })])
    applicableChecklistsForStaff.mockResolvedValue({
      checklists: [], departmentIds: null, staffReasonPolicy: 'REQUIRE',
    })

    const res = await GET(req())
    const body = await res.json()

    expect(body.tasks[0].requireOutcomeReason).toBe(true)
    expect(body.tasks[0].reasonSource).toBe('STAFF')
  })

  it('keeps the list as the reason source when the list already asks', async () => {
    prisma.task.findMany.mockResolvedValue([floorTask({ scheduleType: 'DAILY' })])
    applicableChecklistsForStaff.mockResolvedValue({
      checklists: [multiDayChecklist({ requireOutcomeReason: true })],
      departmentIds: null,
      staffReasonPolicy: 'INHERIT',
    })

    const res = await GET(req())
    const body = await res.json()

    expect(body.tasks[0].requireOutcomeReason).toBe(true)
    expect(body.tasks[0].reasonSource).toBe('LIST')
  })

  // #125 — the completion projection carries the bulk action stamp.
  it('projects the group action id on a settled completion', async () => {
    prisma.task.findMany.mockResolvedValue([
      floorTask({
        taskCompletions: [{
          id: 'tc1',
          outcome: 'NOT_REQUIRED',
          note: 'RAIN',
          photoUrl: null,
          completedAt: new Date('2026-11-08T09:00:00.000Z'),
          groupActionId: 'g1',
          staff: { firstName: 'ANN', lastName: 'B' },
        }],
      }),
    ])

    const res = await GET(req())
    const body = await res.json()

    expect(body.tasks[0].completion.groupActionId).toBe('g1')
    expect(body.tasks[0].outcome).toBe('NOT_REQUIRED')
  })
})

describe('GET /api/worker/tasks — venue closed day (#706)', () => {
  function closedRow() {
    return {
      id: 'c1',
      venueId: 'v1',
      date: TODAY,
      label: 'STOCKTAKE',
      affectsTasks: true,
      affectsCalendar: true,
      affectsRoster: true,
      affectsBudget: true,
    }
  }

  it('exposes closedDay and hides due-only tasks while keeping completed ones', async () => {
    prisma.venueClosedDay.findFirst.mockResolvedValue(closedRow())
    prisma.task.findMany.mockResolvedValue([
      floorTask({ id: 'due-only', scheduleType: 'DAILY' }),
      floorTask({
        id: 'done',
        scheduleType: 'DAILY',
        taskCompletions: [{
          id: 'tc1',
          outcome: 'DONE',
          note: null,
          photoUrl: null,
          completedAt: new Date('2026-11-08T09:00:00.000Z'),
          staff: { firstName: 'ANN', lastName: 'B' },
        }],
      }),
    ])

    const res = await GET(req())
    const body = await res.json()

    expect(body.closedDay).toEqual({
      id: 'c1',
      venueId: 'v1',
      date: '2026-11-08',
      label: 'STOCKTAKE',
      areas: { tasks: true, calendar: true, roster: true, budget: true },
    })
    expect(body.tasks.map((t: { id: string }) => t.id)).toEqual(['done'])
    expect(body.tasks[0].isCompleted).toBe(true)
    expect(prisma.venueClosedDay.findFirst.mock.calls[0][0].where).toMatchObject({
      venueId: 'v1',
      affectsTasks: true,
    })
  })

  it('leaves normal open days unchanged with closedDay null', async () => {
    prisma.task.findMany.mockResolvedValue([floorTask({ taskCompletions: [{
      id: 'tc1',
      outcome: 'DONE',
      note: null,
      photoUrl: null,
      completedAt: new Date('2026-11-08T09:00:00.000Z'),
      staff: { firstName: 'ANN', lastName: 'B' },
    }] })])
    const res = await GET(req())
    const body = await res.json()
    expect(body.closedDay).toBeNull()
    expect(body.tasks).toHaveLength(1)
  })
})
