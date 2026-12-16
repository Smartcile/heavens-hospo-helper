// Meeting action CRUD and MAKE TASK (#269 Phase 2). Prisma only.
//
// An action is independent of the task it spawns: editing the action never
// rewrites the task, and a soft-deleted task can be re-created without
// resurrecting the old one.

import { prisma } from '@hospo-ops/db'
import {
  buildMeetingActionFields,
  buildMeetingTaskFields,
  meetingActionTaskReadiness,
  type MeetingActionFields,
} from '@/lib/meeting-actions'

export type MeetingActionResult<T> =
  | { ok: true; value: T }
  | { ok: false; status: number; error: string }

export interface MeetingActionRow {
  id: string
  meetingId: string
  venueId: string
  text: string
  ownerStaffId: string | null
  ownerName: string | null
  dueDate: Date | null
  status: 'OPEN' | 'DONE'
  completedAt: Date | null
  taskId: string | null
  createdAt: Date
}

function trim(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function shapeAction(row: {
  id: string
  meetingId: string
  venueId: string
  text: string
  ownerStaffId: string | null
  ownerName: string | null
  dueDate: Date | null
  status: string
  completedAt: Date | null
  taskId: string | null
  createdAt: Date
}): MeetingActionRow {
  return {
    id: row.id,
    meetingId: row.meetingId,
    venueId: row.venueId,
    text: row.text,
    ownerStaffId: row.ownerStaffId,
    ownerName: row.ownerName,
    dueDate: row.dueDate,
    status: row.status === 'DONE' ? 'DONE' : 'OPEN',
    completedAt: row.completedAt,
    taskId: row.taskId,
    createdAt: row.createdAt,
  }
}

async function ownerSnapshot(
  venueId: string,
  ownerStaffId: string | null,
): Promise<{ ok: true; name: string | null; departmentId: string | null } | { ok: false; error: string }> {
  if (!ownerStaffId) return { ok: true, name: null, departmentId: null }
  const staff = await prisma.staff.findFirst({
    where: { id: ownerStaffId, venueId, deletedAt: null, isActive: true },
    select: { firstName: true, lastName: true, departmentId: true },
  })
  if (!staff) return { ok: false, error: 'THE OWNER IS NOT ACTIVE STAFF AT THIS VENUE' }
  return {
    ok: true,
    name: `${staff.firstName} ${staff.lastName}`.trim().toUpperCase(),
    departmentId: staff.departmentId,
  }
}

export async function createMeetingAction(
  meetingId: string,
  input: Record<string, unknown>,
): Promise<MeetingActionResult<MeetingActionRow>> {
  const meeting = await prisma.managerMeeting.findFirst({
    where: { id: meetingId, deletedAt: null },
    select: { id: true, venueId: true },
  })
  if (!meeting) return { ok: false, status: 404, error: 'MEETING NOT FOUND' }

  const fields = buildMeetingActionFields(input)
  if (!fields.ok) return { ok: false, status: 422, error: fields.error }

  const owner = await ownerSnapshot(meeting.venueId, fields.value.ownerStaffId)
  if (!owner.ok) return { ok: false, status: 422, error: owner.error }

  const created = await prisma.meetingAction.create({
    data: {
      meetingId: meeting.id,
      venueId: meeting.venueId,
      text: fields.value.text,
      ownerStaffId: fields.value.ownerStaffId,
      ownerName: owner.name,
      dueDate: fields.value.dueDate,
    },
  })
  return { ok: true, value: shapeAction(created) }
}

export async function updateMeetingAction(
  actionId: string,
  input: Record<string, unknown>,
): Promise<MeetingActionResult<MeetingActionRow>> {
  const action = await prisma.meetingAction.findFirst({
    where: { id: actionId, deletedAt: null },
    select: {
      id: true,
      venueId: true,
      status: true,
      completedAt: true,
      ownerStaffId: true,
      ownerName: true,
    },
  })
  if (!action) return { ok: false, status: 404, error: 'ACTION NOT FOUND' }

  const fieldsResult = buildMeetingActionFields(input)
  if (!fieldsResult.ok) return { ok: false, status: 422, error: fieldsResult.error }
  const fields: MeetingActionFields = fieldsResult.value

  // An unchanged owner is not revalidated: a person who has since left must
  // not stop the meeting closing its DONE / note for that action. Only a
  // CHANGED owner must be active at the venue.
  const ownerUnchanged = fields.ownerStaffId === action.ownerStaffId
  const owner = ownerUnchanged
    ? { ok: true as const, name: action.ownerName, departmentId: null }
    : await ownerSnapshot(action.venueId, fields.ownerStaffId)
  if (!owner.ok) return { ok: false, status: 422, error: owner.error }

  const statusRaw = trim(input.status).toUpperCase()
  const status = statusRaw === 'DONE' ? 'DONE' : statusRaw === 'OPEN' ? 'OPEN' : (action.status as 'OPEN' | 'DONE')
  const completedAt =
    status === 'DONE' ? (action.completedAt ?? new Date()) : null

  const updated = await prisma.meetingAction.update({
    where: { id: action.id },
    data: {
      text: fields.text,
      ownerStaffId: fields.ownerStaffId,
      ownerName: owner.name,
      dueDate: fields.dueDate,
      status,
      completedAt,
    },
  })
  return { ok: true, value: shapeAction(updated) }
}

/** The owning venue of a live action, for route venue checks. */
export async function meetingActionVenueId(actionId: string): Promise<string | null> {
  const action = await prisma.meetingAction.findFirst({
    where: { id: actionId, deletedAt: null },
    select: { venueId: true },
  })
  return action?.venueId ?? null
}

export async function deleteMeetingAction(actionId: string): Promise<boolean> {
  const action = await prisma.meetingAction.findFirst({
    where: { id: actionId, deletedAt: null },
    select: { id: true },
  })
  if (!action) return false
  await prisma.meetingAction.update({
    where: { id: action.id },
    data: { deletedAt: new Date() },
  })
  return true
}

export interface ActionTaskResult {
  taskId: string
}

/**
 * Turn an action into a one-off task. Guards: the action exists, has a due date,
 * is not already linked to a live task, and its owner is still active. The Task
 * is created and the link stamped conditionally in one transaction — a second
 * click is a 409, and a soft-deleted task can be re-created.
 */
export async function makeTaskFromMeetingAction(
  actionId: string,
): Promise<MeetingActionResult<ActionTaskResult>> {
  const action = await prisma.meetingAction.findFirst({
    where: { id: actionId, deletedAt: null },
    include: {
      meeting: { select: { id: true, title: true, startsAt: true, venueId: true, deletedAt: true } },
      task: { select: { id: true, deletedAt: true } },
    },
  })
  if (!action || action.meeting.deletedAt) {
    return { ok: false, status: 404, error: 'ACTION NOT FOUND' }
  }

  const readiness = meetingActionTaskReadiness({
    dueDate: action.dueDate,
    taskId: action.task && !action.task.deletedAt ? action.task.id : null,
  })
  if (!readiness.ok) return { ok: false, status: readiness.error === 'TASK ALREADY LINKED' ? 409 : 422, error: readiness.error }
  if (!action.dueDate) return { ok: false, status: 422, error: 'SET A DUE DATE ON THE ACTION BEFORE MAKING A TASK' }

  const owner = await ownerSnapshot(action.venueId, action.ownerStaffId)
  if (!owner.ok) return { ok: false, status: 422, error: owner.error }

  const max = await prisma.task.aggregate({
    where: { venueId: action.venueId, deletedAt: null },
    _max: { sortOrder: true },
  })

  const replaceableTaskId = action.task && action.task.deletedAt ? action.task.id : null
  const fields = buildMeetingTaskFields(
    {
      id: action.id,
      text: action.text,
      ownerStaffId: action.ownerStaffId,
      dueDate: action.dueDate,
    },
    {
      venueId: action.venueId,
      meetingTitle: action.meeting.title,
      meetingStartsAt: action.meeting.startsAt,
      ownerDepartmentId: owner.departmentId,
      sortOrder: (max._max.sortOrder ?? -1) + 1,
    },
  )

  try {
    const taskId = await prisma.$transaction(async (tx) => {
      const task = await tx.task.create({
        data: fields as Parameters<typeof tx.task.create>[0]['data'],
        select: { id: true },
      })
      const linked = await tx.meetingAction.updateMany({
        where: {
          id: action.id,
          ...(replaceableTaskId ? { taskId: replaceableTaskId } : { taskId: null }),
        },
        data: { taskId: task.id },
      })
      if (linked.count !== 1) throw new Error('TASK_ALREADY_LINKED')
      return task.id
    })
    return { ok: true, value: { taskId } }
  } catch (e) {
    if ((e as Error).message === 'TASK_ALREADY_LINKED') {
      return { ok: false, status: 409, error: 'TASK ALREADY LINKED' }
    }
    console.error('meeting action task create failed', e)
    return { ok: false, status: 500, error: 'COULD NOT CREATE THE TASK' }
  }
}
