// Which checklists apply to a staff member. This is the single place the
// department / linked-department / section / position audience rules live, so
// the worker task list and the completion endpoint cannot drift apart (a task
// must not offer an outcome in the UI that the server then rejects).

import { prisma } from '@hospo-ops/db'
import { checklistApplicabilityWhere } from '@/lib/checklist-applicability'
import type { StaffReasonPolicy, TaskOutcome } from '@/lib/task-outcomes'
import type { ChecklistEventWindow, ChecklistScheduleWindow } from '@/lib/checklist-activation'

export interface ApplicableChecklistEvent extends ChecklistEventWindow {
  id: string
  venueId: string
  title: string
  startsAt: Date
  endsAt: Date | null
  allDay: boolean
}

export interface ApplicableChecklist {
  id: string
  name: string
  appearFromTime: string | null
  activatedOn: Date | null
  schedules: ChecklistScheduleWindow[]
  events: ApplicableChecklistEvent[]
  allowedOutcomes: TaskOutcome[]
  requireOutcomeReason: boolean
  /** SIDE WORK / MULTI-DAY — partials stay live until a terminal outcome. */
  multiDay: boolean
  /** List department — used as the push Notice department when the task has none. */
  departmentId: string | null
  /** #143 — keep this list out of the day progress bar. */
  excludeFromProgress: boolean
  /** #143 — FINISH TOMORROW offered for tasks in this list. */
  allowPushToTomorrow: boolean
  /** #143 — consecutive pushes before a pinned manager Notice. */
  pushAlertAfter: number
  tasks: { taskId: string; groupLabel: string | null }[]
}

export async function applicableChecklistsForStaff(opts: {
  staffId: string
  venueId: string
  departmentId: string | null
  /** Pass when the caller already resolved linked departments (worker task GET). */
  linkedDepartmentIds?: string[]
  /** Only lists containing this task (completion endpoint). */
  taskId?: string
}): Promise<{
  checklists: ApplicableChecklist[]
  departmentIds: string[] | null
  /** The person's non-DONE reason rule, from the staff row this query already loads. */
  staffReasonPolicy: StaffReasonPolicy
}> {
  let linkedDepartmentIds = opts.linkedDepartmentIds
  if (linkedDepartmentIds === undefined) {
    linkedDepartmentIds = opts.departmentId
      ? (
          await prisma.departmentLink.findMany({
            where: { fromDepartmentId: opts.departmentId },
            select: { toDepartmentId: true },
          })
        ).map((l) => l.toDepartmentId)
      : []
  }

  const departmentIds = opts.departmentId
    ? [opts.departmentId, ...linkedDepartmentIds]
    : null

  const staffCtx = await prisma.staff.findUnique({
    where: { id: opts.staffId },
    select: {
      // Read the reason rule here rather than in a second query: every policy
      // consumer already calls this helper, so they all get one value.
      outcomeReasonPolicy: true,
      sections: { select: { sectionId: true } },
      positions: { select: { positionId: true } },
    },
  })
  const sectionIds = (staffCtx?.sections ?? []).map((s) => s.sectionId)
  const positionIds = (staffCtx?.positions ?? []).map((p) => p.positionId)

  const checklists = await prisma.checklist.findMany({
    where: checklistApplicabilityWhere(opts.venueId, {
      departmentIds,
      sectionIds,
      positionIds,
      taskId: opts.taskId,
    }),
    select: {
      id: true,
      name: true,
      appearFromTime: true,
      activatedOn: true,
      schedules: {
        where: { deletedAt: null },
        select: { dayOfWeek: true, fromTime: true, toTime: true },
        orderBy: [{ dayOfWeek: 'asc' }, { fromTime: 'asc' }],
      },
      events: {
        // Include links to soft-deleted events: the pure rule treats them as
        // closed, and keeping the row stops a deleted-only list from falling
        // back to "no gate = always open".
        where: { deletedAt: null },
        select: {
          calendarEvent: {
            select: {
              id: true,
              venueId: true,
              title: true,
              startsAt: true,
              endsAt: true,
              allDay: true,
              deletedAt: true,
            },
          },
        },
        orderBy: { calendarEvent: { startsAt: 'asc' } },
      },
      allowedOutcomes: true,
      requireOutcomeReason: true,
      multiDay: true,
      departmentId: true,
      excludeFromProgress: true,
      allowPushToTomorrow: true,
      pushAlertAfter: true,
      tasks: { select: { taskId: true, groupLabel: true }, orderBy: { sortOrder: 'asc' } },
    },
    orderBy: [{ appearFromTime: 'asc' }, { name: 'asc' }],
  })

  return {
    checklists: checklists.map((c) => ({
      ...c,
      events: c.events.map((e) => e.calendarEvent),
    })),
    departmentIds,
    staffReasonPolicy: staffCtx?.outcomeReasonPolicy ?? 'INHERIT',
  }
}
