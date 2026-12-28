import { describe, it, expect, vi, beforeEach } from 'vitest'

const { db } = vi.hoisted(() => ({
  db: {
    managerMeeting: { findFirst: vi.fn() },
    meetingAction: {
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    staff: { findUnique: vi.fn(), findFirst: vi.fn() },
    task: { aggregate: vi.fn(), create: vi.fn() },
    $transaction: vi.fn(),
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma: db }))

import {
  createMeetingAction,
  updateMeetingAction,
  deleteMeetingAction,
  makeTaskFromMeetingAction,
} from '@/lib/meeting-actions.server'

function actionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'action-1',
    meetingId: 'meeting-1',
    venueId: 'venue-1',
    text: 'ORDER GLASSES',
    ownerStaffId: null,
    ownerName: null,
    dueDate: new Date('2026-12-15T00:00:00Z'),
    status: 'OPEN',
    completedAt: null,
    taskId: null,
    createdAt: new Date('2026-12-09T00:00:00Z'),
    ...overrides,
  }
}

const MEETING = {
  id: 'meeting-1',
  venueId: 'venue-1',
  title: 'WEEKLY MANAGERS',
  startsAt: new Date('2026-12-09T09:00:00Z'),
  deletedAt: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  db.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn(db))
  db.managerMeeting.findFirst.mockResolvedValue(MEETING)
  db.meetingAction.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
    actionRow(data),
  )
  db.meetingAction.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
    actionRow(data),
  )
  db.staff.findFirst.mockResolvedValue({
    firstName: 'BOH',
    lastName: 'MANAGER',
    departmentId: 'dept-1',
  })
  db.task.aggregate.mockResolvedValue({ _max: { sortOrder: 4 } })
  db.task.create.mockResolvedValue({ id: 'task-1' })
  db.meetingAction.updateMany.mockResolvedValue({ count: 1 })
})

describe('createMeetingAction', () => {
  it('creates an action with an owner snapshot', async () => {
    const result = await createMeetingAction('meeting-1', {
      text: ' order glasses ',
      ownerStaffId: 'manager',
      dueDate: '2026-12-15',
    })
    expect(result.ok).toBe(true)
    const data = db.meetingAction.create.mock.calls[0][0].data
    expect(data.venueId).toBe('venue-1')
    expect(data.text).toBe('order glasses')
    expect(data.ownerName).toBe('BOH MANAGER')
    expect(data.dueDate?.toISOString()).toBe('2026-12-15T00:00:00.000Z')
  })

  it('404s a missing meeting and 422s a bad payload or owner', async () => {
    db.managerMeeting.findFirst.mockResolvedValue(null)
    expect(await createMeetingAction('none', { text: 'A' })).toMatchObject({ ok: false, status: 404 })

    db.managerMeeting.findFirst.mockResolvedValue(MEETING)
    expect(await createMeetingAction('meeting-1', { text: '' })).toMatchObject({ ok: false, status: 422 })

    db.staff.findFirst.mockResolvedValue(null)
    expect(
      await createMeetingAction('meeting-1', { text: 'A', ownerStaffId: 'ghost' }),
    ).toMatchObject({ ok: false, status: 422 })
  })
})

describe('updateMeetingAction', () => {
  it('stamps DONE and clears it on reopen', async () => {
    db.meetingAction.findFirst.mockResolvedValue(actionRow())
    await updateMeetingAction('action-1', { text: 'ORDER GLASSES', status: 'DONE' })
    const done = db.meetingAction.update.mock.calls[0][0].data
    expect(done.status).toBe('DONE')
    expect(done.completedAt).toBeInstanceOf(Date)

    db.meetingAction.findFirst.mockResolvedValue(actionRow({ status: 'DONE', completedAt: new Date() }))
    await updateMeetingAction('action-1', { text: 'ORDER GLASSES', status: 'OPEN' })
    const reopened = db.meetingAction.update.mock.calls[1][0].data
    expect(reopened.status).toBe('OPEN')
    expect(reopened.completedAt).toBeNull()
  })

  it('keeps a departed owner and their name when the owner is unchanged', async () => {
    db.meetingAction.findFirst.mockResolvedValue(
      actionRow({ ownerStaffId: 'gone', ownerName: 'FORMER MANAGER' }),
    )
    db.staff.findFirst.mockResolvedValue(null)
    const result = await updateMeetingAction('action-1', {
      text: 'ORDER GLASSES',
      ownerStaffId: 'gone',
      status: 'DONE',
    })
    expect(result.ok).toBe(true)
    // No revalidation for an unchanged owner.
    expect(db.staff.findFirst).not.toHaveBeenCalled()
    const data = db.meetingAction.update.mock.calls[0][0].data
    expect(data.ownerStaffId).toBe('gone')
    expect(data.ownerName).toBe('FORMER MANAGER')
    expect(data.status).toBe('DONE')
  })

  it('validates a CHANGED owner', async () => {
    db.meetingAction.findFirst.mockResolvedValue(
      actionRow({ ownerStaffId: 'gone', ownerName: 'FORMER MANAGER' }),
    )
    db.staff.findFirst.mockResolvedValue(null)
    const result = await updateMeetingAction('action-1', {
      text: 'ORDER GLASSES',
      ownerStaffId: 'someone-else',
      status: 'OPEN',
    })
    expect(result).toMatchObject({ ok: false, status: 422 })
    expect(db.meetingAction.update).not.toHaveBeenCalled()
  })

  it('404s a missing action', async () => {
    db.meetingAction.findFirst.mockResolvedValue(null)
    expect(await updateMeetingAction('none', { text: 'A' })).toMatchObject({ ok: false, status: 404 })
  })
})

describe('deleteMeetingAction', () => {
  it('soft-deletes an action and leaves the task alone', async () => {
    db.meetingAction.findFirst.mockResolvedValue({ id: 'action-1' })
    expect(await deleteMeetingAction('action-1')).toBe(true)
    expect(db.meetingAction.update.mock.calls[0][0].data.deletedAt).toBeInstanceOf(Date)
    expect(db.task.create).not.toHaveBeenCalled()
  })

  it('returns false for a missing action', async () => {
    db.meetingAction.findFirst.mockResolvedValue(null)
    expect(await deleteMeetingAction('none')).toBe(false)
  })
})

describe('makeTaskFromMeetingAction', () => {
  it('creates the exact one-off task and stamps the link conditionally', async () => {
    db.meetingAction.findFirst.mockResolvedValue({
      ...actionRow(),
      ownerStaffId: 'manager',
      ownerName: 'BOH MANAGER',
      task: null,
      meeting: MEETING,
    })
    const result = await makeTaskFromMeetingAction('action-1')
    expect(result).toEqual({ ok: true, value: { taskId: 'task-1' } })

    const data = db.task.create.mock.calls[0][0].data
    expect(data.title).toBe('ORDER GLASSES')
    expect(data.description).toBe('<p>FROM MEETING: WEEKLY MANAGERS (09-12-2026)</p>')
    expect(data.venueId).toBe('venue-1')
    expect(data.departmentId).toBe('dept-1')
    expect(data.assignedToStaffId).toBe('manager')
    expect(data.isOneOff).toBe(true)
    expect(data.dueDate).toEqual(new Date('2026-12-15T00:00:00Z'))
    expect(data.rolloverEnabled).toBe(false)
    expect(data.scheduleType).toBe('DAILY')
    expect(data.completionType).toBe('TICK_NOTE')
    expect(data.sortOrder).toBe(5)

    expect(db.meetingAction.updateMany).toHaveBeenCalledWith({
      where: { id: 'action-1', taskId: null },
      data: { taskId: 'task-1' },
    })
  })

  it('409s a second click without creating an orphan task', async () => {
    db.meetingAction.findFirst.mockResolvedValue({
      ...actionRow(),
      task: { id: 'task-live', deletedAt: null },
      meeting: MEETING,
    })
    const result = await makeTaskFromMeetingAction('action-1')
    expect(result).toMatchObject({ ok: false, status: 409 })
    expect(db.task.create).not.toHaveBeenCalled()
  })

  it('409s when the conditional stamp loses the race', async () => {
    db.meetingAction.findFirst.mockResolvedValue({
      ...actionRow(),
      task: null,
      meeting: MEETING,
    })
    db.meetingAction.updateMany.mockResolvedValue({ count: 0 })
    const result = await makeTaskFromMeetingAction('action-1')
    expect(result).toMatchObject({ ok: false, status: 409 })
  })

  it('422s without a due date and when the owner is no longer active', async () => {
    db.meetingAction.findFirst.mockResolvedValue({
      ...actionRow({ dueDate: null }),
      task: null,
      meeting: MEETING,
    })
    expect(await makeTaskFromMeetingAction('action-1')).toMatchObject({ ok: false, status: 422 })
    expect(db.task.create).not.toHaveBeenCalled()

    db.meetingAction.findFirst.mockResolvedValue({
      ...actionRow({ ownerStaffId: 'ghost' }),
      task: null,
      meeting: MEETING,
    })
    db.staff.findFirst.mockResolvedValue(null)
    expect(await makeTaskFromMeetingAction('action-1')).toMatchObject({ ok: false, status: 422 })
  })

  it('re-creates a task after the linked one was soft-deleted', async () => {
    db.meetingAction.findFirst.mockResolvedValue({
      ...actionRow({ taskId: 'old-task' }),
      task: { id: 'old-task', title: 'OLD', deletedAt: new Date('2026-12-08T00:00:00Z') },
      meeting: MEETING,
    })
    const result = await makeTaskFromMeetingAction('action-1')
    expect(result.ok).toBe(true)
    expect(db.meetingAction.updateMany).toHaveBeenCalledWith({
      where: { id: 'action-1', taskId: 'old-task' },
      data: { taskId: 'task-1' },
    })
  })
})
