// Meeting action items — the pure brain (#269 Phase 2).
//
// An action is a to-do from a meeting: text, an optional owner (with an
// `ownerName` snapshot so minutes survive a purged person), an optional due
// date and OPEN/DONE. MAKE TASK turns one into a real one-off Task; these
// helpers own the validation, the overdue rule, the sort and the exact Task
// field mapping so the route cannot drift.

import { formatDateDMY } from '@/lib/date-nav'
import { formatDateKey } from '@/lib/scheduling'

export type MeetingActionStatusValue = 'OPEN' | 'DONE'
export const MAX_MEETING_ACTION_TEXT = 500

export interface MeetingActionLike {
  id: string
  meetingId: string
  venueId?: string
  text: string
  ownerStaffId: string | null
  ownerName: string | null
  dueDate: Date | string | null
  status: MeetingActionStatusValue
  completedAt?: Date | string | null
  taskId?: string | null
  createdAt: Date | string
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

export function trimActionText(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : ''
}

/** A real calendar date — Date.parse rolls 31 Feb into March, so round-trip it. */
export function isValidDueDate(raw: string): boolean {
  const match = DATE_RE.exec(raw)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  )
}

export interface MeetingActionFields {
  text: string
  ownerStaffId: string | null
  dueDate: Date | null
}

export interface MeetingActionInput {
  text?: unknown
  ownerStaffId?: unknown
  dueDate?: unknown
}

export type MeetingActionFieldsResult =
  | { ok: true; value: MeetingActionFields }
  | { ok: false; error: string }

/**
 * Validate an action create/update payload. An empty owner or due date is
 * meaningful (unassigned / no deadline), so only a present-but-invalid value is
 * rejected.
 */
export function buildMeetingActionFields(input: MeetingActionInput): MeetingActionFieldsResult {
  const text = trimActionText(input.text)
  if (!text) return { ok: false, error: 'THE ACTION TEXT IS REQUIRED' }
  if (text.length > MAX_MEETING_ACTION_TEXT) {
    return { ok: false, error: `KEEP THE ACTION UNDER ${MAX_MEETING_ACTION_TEXT} CHARACTERS` }
  }

  const ownerRaw = typeof input.ownerStaffId === 'string' ? input.ownerStaffId.trim() : ''
  const dueRaw = typeof input.dueDate === 'string' ? input.dueDate.trim() : ''
  if (dueRaw && !isValidDueDate(dueRaw)) return { ok: false, error: 'THE DUE DATE IS INVALID' }

  return {
    ok: true,
    value: {
      text,
      ownerStaffId: ownerRaw || null,
      dueDate: dueRaw ? new Date(`${dueRaw}T00:00:00Z`) : null,
    },
  }
}

/** The stored due date as a `YYYY-MM-DD` key, or null. */
export function actionDueDateKey(dueDate: Date | string | null | undefined): string | null {
  if (!dueDate) return null
  if (typeof dueDate === 'string') {
    const key = dueDate.trim().slice(0, 10)
    return DATE_RE.test(key) ? key : null
  }
  return formatDateKey(dueDate)
}

/** An OPEN action past its due date. A DONE action is never overdue. */
export function isMeetingActionOverdue(
  action: Pick<MeetingActionLike, 'status' | 'dueDate'>,
  todayKey: string,
): boolean {
  if (action.status !== 'OPEN') return false
  const due = actionDueDateKey(action.dueDate)
  return !!due && due < todayKey
}

/**
 * OPEN first (overdue → due soon → no due date), then DONE (most recently
 * completed last). Pure and stable so the editor list never jumps on refresh.
 */
export function sortMeetingActions<T extends MeetingActionLike>(
  actions: readonly T[],
  todayKey?: string,
): T[] {
  const today = todayKey ?? formatDateKey(new Date())
  return [...actions].sort((a, b) => {
    if (a.status !== b.status) return a.status === 'OPEN' ? -1 : 1
    if (a.status === 'OPEN') {
      const aOver = isMeetingActionOverdue(a, today)
      const bOver = isMeetingActionOverdue(b, today)
      if (aOver !== bOver) return aOver ? -1 : 1
      const aDue = actionDueDateKey(a.dueDate) ?? '9999-99-99'
      const bDue = actionDueDateKey(b.dueDate) ?? '9999-99-99'
      if (aDue !== bDue) return aDue < bDue ? -1 : 1
      return String(a.createdAt).localeCompare(String(b.createdAt))
    }
    return String(b.completedAt ?? b.createdAt).localeCompare(String(a.completedAt ?? a.createdAt))
  })
}

/** MAKE TASK needs a due date — a one-off with none is due every day. */
export type ActionTaskReadiness = { ok: true } | { ok: false; error: string }

export function meetingActionTaskReadiness(
  action: Pick<MeetingActionLike, 'dueDate' | 'taskId'>,
): ActionTaskReadiness {
  if (action.taskId) return { ok: false, error: 'TASK ALREADY LINKED' }
  if (!action.dueDate) {
    return { ok: false, error: 'SET A DUE DATE ON THE ACTION BEFORE MAKING A TASK' }
  }
  return { ok: true }
}

/** The task title: the action text, ALL CAPS (the task-title convention). */
export function meetingTaskTitle(actionText: string): string {
  return actionText.trim().toUpperCase()
}

/** The task description, so the task says where it came from. */
export function meetingTaskDescription(meetingTitle: string, meetingStartsAt: Date | string): string {
  const key = typeof meetingStartsAt === 'string'
    ? meetingStartsAt.slice(0, 10)
    : formatDateKey(meetingStartsAt)
  return `<p>FROM MEETING: ${meetingTitle.trim().toUpperCase()} (${formatDateDMY(key)})</p>`
}

export interface MeetingTaskSource {
  id: string
  text: string
  ownerStaffId: string | null
  dueDate: Date
}

export interface MeetingTaskContext {
  venueId: string
  meetingTitle: string
  meetingStartsAt: Date | string
  ownerDepartmentId: string | null
  sortOrder: number
}

/**
 * The exact Task create payload for MAKE TASK. A one-off task is due on its
 * `dueDate`; `scheduleType: 'DAILY'` is inert but required by the model.
 */
export function buildMeetingTaskFields(
  action: MeetingTaskSource,
  context: MeetingTaskContext,
): Record<string, unknown> {
  return {
    title: meetingTaskTitle(action.text),
    description: meetingTaskDescription(context.meetingTitle, context.meetingStartsAt),
    venueId: context.venueId,
    departmentId: context.ownerDepartmentId,
    assignedToStaffId: action.ownerStaffId,
    isOneOff: true,
    dueDate: action.dueDate,
    rolloverEnabled: false,
    scheduleType: 'DAILY',
    scheduleDays: [],
    completionType: 'TICK_NOTE',
    isActive: true,
    status: 'ACTIVE',
    sortOrder: context.sortOrder,
  }
}

export function describeActionDue(dueDate: Date | string | null | undefined): string {
  const key = actionDueDateKey(dueDate)
  return key ? `DUE ${formatDateDMY(key)}` : 'NO DUE DATE'
}
