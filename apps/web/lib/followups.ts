// Trigger engine (Phase D). Turns gaps into manager follow-ups:
//   • UNTRAINED — a task completed by someone who lacks its required guide
//   • MISSED    — an assigned task that was due but not completed (also
//                 auto-assigns the required guide to the person)
// Idempotent: FollowUp has @@unique([venueId, staffId, kind, taskId, dueDate]).
//
// Competency is read from TaskGuide.isRequiredForCompetency + GuideCompletion.
// This previously read the legacy TaskRequiredTraining/TrainingCompletion pair,
// which meant a competency set in the Playbook raised no follow-up at all.

import { prisma } from '@hospo-ops/db'
import { operationalStaffWhere } from '@/lib/staff-profile'
import { getTodayDate } from '@/lib/utils'
import { formatDateKey } from '@/lib/scheduling'
import { isProgressLive } from '@/lib/task-progress'
import { isTaskExpectedOnDate } from '@/lib/closed-days'
import { loadClosedDateKeys } from '@/lib/closed-days.server'

const MISSED_WINDOW_DAYS = 7

/**
 * Called right after a task completion is saved. If the task declares a required
 * competency guide the staff member doesn't hold, raise an UNTRAINED follow-up.
 * Best-effort — callers should not let this block the completion.
 */
export async function checkUntrainedOnCompletion(opts: {
  taskId: string
  staffId: string
  venueId: string
  date: Date
}): Promise<void> {
  const required = await prisma.taskGuide.findMany({
    where: {
      taskId: opts.taskId,
      isRequiredForCompetency: true,
      guide: { deletedAt: null },
    },
    include: { guide: { select: { id: true, title: true } } },
  })
  if (required.length === 0) return

  const guideIds = required.map((r) => r.guideId)
  const held = await prisma.guideCompletion.findMany({
    where: { staffId: opts.staffId, guideId: { in: guideIds } },
    select: { guideId: true },
  })
  const heldSet = new Set(held.map((h) => h.guideId))
  const missing = required.filter((r) => !heldSet.has(r.guideId))
  if (missing.length === 0) return

  const task = await prisma.task.findUnique({ where: { id: opts.taskId }, select: { title: true } })
  const detail = `Completed "${task?.title ?? 'task'}" without: ${missing.map((m) => m.guide.title).join(', ')}`

  await prisma.followUp.upsert({
    where: {
      venueId_staffId_kind_taskId_dueDate: {
        venueId: opts.venueId,
        staffId: opts.staffId,
        kind: 'UNTRAINED',
        taskId: opts.taskId,
        dueDate: opts.date,
      },
    },
    create: {
      venueId: opts.venueId,
      staffId: opts.staffId,
      taskId: opts.taskId,
      guideId: missing[0].guideId,
      kind: 'UNTRAINED',
      detail,
      dueDate: opts.date,
    },
    update: { detail, guideId: missing[0].guideId },
  })
}

/**
 * Scan an assigned task's recent due dates; for each miss, raise a MISSED
 * follow-up and auto-assign the required guide to the responsible person.
 * Idempotent — safe to run on every Follow-ups page load.
 */
export async function generateVenueFollowUps(venueId: string): Promise<number> {
  const venue = await prisma.venue.findFirst({
    where: { id: venueId, deletedAt: null },
    select: { id: true, timezone: true },
  })
  if (!venue) return 0

  const today = getTodayDate(venue.timezone)
  // Window of past days (exclude today — it isn't over yet).
  const dates: Date[] = []
  for (let i = 1; i <= MISSED_WINDOW_DAYS; i++) {
    dates.push(new Date(today.getTime() - i * 86400000))
  }

  // Assigned, active tasks that declare required training.
  const tasks = await prisma.task.findMany({
    where: {
      venueId,
      deletedAt: null,
      isActive: true,
      assignedToStaffId: { not: null },
      taskGuides: { some: { isRequiredForCompetency: true, guide: { deletedAt: null } } },
    },
    select: {
      id: true,
      title: true,
      assignedToStaffId: true,
      scheduleType: true,
      scheduleDays: true,
      customCron: true,
      intervalMonths: true,
      monthlyOption: true,
      monthlyDay: true,
      createdAt: true,
      taskGuides: {
        where: { isRequiredForCompetency: true, guide: { deletedAt: null } },
        select: { guideId: true },
      },
    },
  })
  if (tasks.length === 0) return 0

  // #421: a task retained against a person switched to ADMIN_ONLY must not
  // raise MISSED follow-ups or auto-assign guides.
  const assignedIds = [...new Set(tasks.map((t) => t.assignedToStaffId).filter((id): id is string => !!id))]
  const operationalAssignees = await prisma.staff.findMany({
    where: { id: { in: assignedIds }, ...operationalStaffWhere() },
    select: { id: true },
  })
  const operationalIds = new Set(operationalAssignees.map((s) => s.id))
  const eligibleTasks = tasks.filter((t) => !!t.assignedToStaffId && operationalIds.has(t.assignedToStaffId))
  if (eligibleTasks.length === 0) return 0

  const taskIds = eligibleTasks.map((t) => t.id)
  const closedTaskKeys = await loadClosedDateKeys(
    venueId,
    new Date(today.getTime() - MISSED_WINDOW_DAYS * 86400000),
    today,
    'tasks',
  )
  const [completions, inProgress, multiDayLinks, pushes] = await Promise.all([
    prisma.taskCompletion.findMany({
      where: {
        taskId: { in: taskIds },
        scheduledDate: { in: dates },
        deletedAt: null,
        // DONE is completed; NOT_REQUIRED is deliberately handled. DID_NOT_COMPLETE
        // stays a candidate for a MISSED follow-up.
        outcome: { in: ['DONE', 'NOT_REQUIRED'] },
      },
      select: { taskId: true, staffId: true, scheduledDate: true },
    }),
    prisma.taskProgress.findMany({
      where: { taskId: { in: taskIds } },
      select: { taskId: true, progressDate: true },
    }),
    prisma.checklistTask.findMany({
      where: {
        taskId: { in: taskIds },
        checklist: { multiDay: true, isActive: true, deletedAt: null },
      },
      select: { taskId: true },
    }),
    // #143 — a FINISH TOMORROW push defers the day; it is not a miss.
    prisma.taskPush.findMany({
      where: { taskId: { in: taskIds }, fromDate: { in: dates }, deletedAt: null },
      select: { taskId: true, fromDate: true },
    }),
  ])
  const done = new Set(completions.map((c) => `${c.taskId}|${c.staffId}|${formatDateKey(c.scheduledDate)}`))
  const pushed = new Set(pushes.map((p) => `${p.taskId}|${formatDateKey(p.fromDate)}`))
  // A partial that is still live on a given day means the floor is still working
  // on it, so that day is not missed. Multi-day (side work) partials never go
  // stale; a today-only partial only covers the day it was reported.
  const progressByTask = new Map(inProgress.map((p) => [p.taskId, p.progressDate]))
  const multiDayTaskIds = new Set(multiDayLinks.map((l) => l.taskId))

  let created = 0
  for (const task of eligibleTasks) {
    const staffId = task.assignedToStaffId!
    const createdDay = formatDateKey(task.createdAt)
    const multiDay = multiDayTaskIds.has(task.id)
    for (const date of dates) {
      const key = formatDateKey(date)
      if (key < createdDay) continue // don't flag dates before the task existed
      if (!isTaskExpectedOnDate(task, date, closedTaskKeys)) continue
      if (done.has(`${task.id}|${staffId}|${key}`)) continue
      // Deliberately pushed to tomorrow → not missed.
      if (pushed.has(`${task.id}|${key}`)) continue
      // Still in progress on this day → not missed.
      if (isProgressLive(progressByTask.get(task.id), key, { multiDay })) continue

      // Auto-assign the required guide (idempotent on @@unique guideId+staffId).
      // `deletedAt: null` un-does a previous unassign rather than leaving the
      // row soft-deleted and the assignment silently inert.
      for (const r of task.taskGuides) {
        await prisma.guideAssignment.upsert({
          where: { guideId_staffId: { guideId: r.guideId, staffId } },
          create: { guideId: r.guideId, staffId, reason: 'FOLLOW-UP: MISSED TASK' },
          update: { deletedAt: null },
        })
      }

      const fu = await prisma.followUp.upsert({
        where: {
          venueId_staffId_kind_taskId_dueDate: {
            venueId, staffId, kind: 'MISSED', taskId: task.id, dueDate: date,
          },
        },
        create: {
          venueId,
          staffId,
          taskId: task.id,
          guideId: task.taskGuides[0]?.guideId ?? null,
          kind: 'MISSED',
          detail: `Missed "${task.title}" on ${key} — guide assigned`,
          dueDate: date,
        },
        update: {},
      })
      if (fu.createdAt.getTime() === fu.updatedAt.getTime()) created++
    }
  }
  return created
}
