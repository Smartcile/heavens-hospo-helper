import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { operationalStaffWhere } from '@/lib/staff-profile'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { getTodayDate } from '@/lib/utils'
import { formatDateKey } from '@/lib/scheduling'
import { isTaskExpectedOnDate } from '@/lib/closed-days'
import { closedDayForDate } from '@/lib/closed-days.server'
import { carryTaskToday, isProgressLive, isStaleProgress, isPushedToFuture, progressDayKey } from '@/lib/task-progress'
import { isActivatedOn, isChecklistOpen, describeNextOpen, weekdayOf, summariseCalendarEvent } from '@/lib/checklist-activation'
import { resolveOutcomePolicyForChecklists, normaliseOutcomes, type OutcomePolicyChecklist } from '@/lib/task-outcomes'
import { isPushAllowed, openPushList, type PushListLike } from '@/lib/task-push'
import { applicableChecklistsForStaff } from '@/lib/checklist-applicability.server'
import { workerTaskAccess } from '@/lib/worker-task-access.server'
import { resolveCompetencyGuideIds } from '@/lib/task-guides'
import { validateWorkerTaskRefs } from '@/lib/worker-task-refs.server'
import { syncTaskLists } from '@/lib/task-lists.server'
import { parentLinkError, nextSubtaskOrder } from '@/lib/task-subtasks.server'
import { sanitiseRichText } from '@/lib/rich-text'
import { linkedItemSelect, linkedItemError } from '@/lib/task-linked-item.server'
import { isCustomTask } from '@/lib/custom-tasks'

export async function GET(req: NextRequest) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.tasks.view')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const access = await workerTaskAccess(session)

  // Resolve linked department IDs — staff see tasks from their home department
  // AND any departments linked to it.
  let linkedDepartmentIds: string[] = []
  if (session.departmentId) {
    const links = await prisma.departmentLink.findMany({
      where: { fromDepartmentId: session.departmentId },
      select: { toDepartmentId: true },
    })
    linkedDepartmentIds = links.map((l) => l.toDepartmentId)
  }
  const departmentIds = session.departmentId
    ? [session.departmentId, ...linkedDepartmentIds]
    : null

  // Authoring data for EDIT MODE (tasks + their Guide links). Whole venue, not
  // just the worker's department, so any venue task can be added to a list —
  // the same scope the admin Tasks page uses. Read-only until a grant passes.
  if (req.nextUrl.searchParams.get('edit') === '1') {
    if (!access.canAuthor) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    const tasks = await prisma.task.findMany({
      where: { venueId: session.venueId, deletedAt: null },
      include: {
        department: { select: { id: true, name: true } },
        section: { select: { id: true, name: true } },
        linkedItem: { select: linkedItemSelect },
        requiredTraining: { select: { moduleId: true, module: { select: { kind: true } } } },
        taskGuides: {
          select: {
            guideId: true,
            isRequiredForCompetency: true,
            guide: { select: { id: true, title: true } },
          },
        },
        parent: { select: { id: true, title: true, deletedAt: true } },
        subtasks: {
          where: { deletedAt: null },
          select: { id: true, title: true, isActive: true, subtaskOrder: true },
          orderBy: [{ subtaskOrder: 'asc' }, { title: 'asc' }],
        },
        checklistLinks: { select: { checklistId: true } },
      },
      orderBy: [{ departmentId: 'asc' }, { sortOrder: 'asc' }],
    })
    return NextResponse.json(
      tasks.map((t) => {
        const { parent, checklistLinks, ...rest } = t
        return {
          ...rest,
          parentTitle: parent && !parent.deletedAt ? parent.title : null,
          checklistIds: (checklistLinks ?? []).map((l) => l.checklistId),
        }
      }),
    )
  }

  // "Today" is the venue's local calendar day, so daily tasks reset at the
  // venue's local midnight rather than UTC midnight.
  const venue = await prisma.venue.findUnique({
    where: { id: session.venueId },
    select: { timezone: true },
  })
  const today = getTodayDate(venue?.timezone)
  // A task-closed venue day: due tasks are not expected today; completions and
  // live in-progress rows still show below.
  const closedDay = await closedDayForDate(session.venueId, today, 'tasks')
  const closedTaskKeys = closedDay ? new Set([closedDay.date]) : undefined
  const nowHHmm = new Intl.DateTimeFormat('en-GB', {
    timeZone: venue?.timezone ?? 'Pacific/Auckland',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date())

  // Show the WHOLE department's lists for the day — everyone on the floor sees
  // every list; completion is shared (global per task+date), so no double-ups.
  // Plus any task assigned to this person, even from another department:
  // assignment is visibility, not a privacy boundary.
  // DRAFT/ARCHIVED tasks never reach the floor.
  const where = {
    venueId: session.venueId,
    isActive: true,
    status: 'ACTIVE' as const,
    deletedAt: null,
    ...(departmentIds
      ? {
          OR: [
            { departmentId: { in: departmentIds } },
            { assignedToStaffId: session.staffId },
          ],
        }
      : {}),
  }

  const tasks = await prisma.task.findMany({
    where,
    include: {
      department: { select: { id: true, name: true, colour: true } },
      section: { select: { id: true, name: true } },
      linkedItem: { select: linkedItemSelect },
      taskCompletions: {
        where: { scheduledDate: today, deletedAt: null },
        include: { staff: { select: { firstName: true, lastName: true } } },
        orderBy: { completedAt: 'desc' },
        take: 1,
      },
      progress: {
        include: { staff: { select: { firstName: true, lastName: true } } },
      },
      taskGuides: {
        include: {
          guide: { select: { id: true, title: true } },
        },
        take: 1,
      },
      trainingModules: {
        where: { isActive: true, deletedAt: null },
        select: { id: true, title: true },
        take: 1,
      },
      parent: { select: { id: true, title: true, deletedAt: true } },
      subtasks: {
        where: { deletedAt: null },
        select: {
          id: true,
          title: true,
          isActive: true,
          subtaskOrder: true,
          taskCompletions: {
            where: { scheduledDate: today, deletedAt: null },
            select: { outcome: true },
            orderBy: { completedAt: 'desc' },
            take: 1,
          },
          progress: { select: { id: true, progressDate: true } },
        },
        orderBy: [{ subtaskOrder: 'asc' }, { title: 'asc' }],
      },
    },
    orderBy: [{ departmentId: 'asc' }, { sortOrder: 'asc' }],
  })

  // Checklists ("lists") for this floor — they gate visibility by appear-from
  // time and stay until everything's settled. Audience/department rules live in
  // `applicableChecklistsForStaff` so the completion endpoint agrees.
  const { checklists, staffReasonPolicy } = await applicableChecklistsForStaff({
    staffId: session.staffId,
    venueId: session.venueId,
    departmentId: session.departmentId,
    linkedDepartmentIds,
  })
  const checklistResult = checklists.map((c) => {
    const openNow = isChecklistOpen(
      c.appearFromTime, c.activatedOn, today, nowHHmm, c.schedules, weekdayOf(today), c.events,
    )
    return {
      id: c.id,
      name: c.name,
      appearFromTime: c.appearFromTime,
      schedules: c.schedules,
      events: c.events.map(summariseCalendarEvent),
      // Force-opened by an admin for today's venue-local day.
      activatedToday: isActivatedOn(c.activatedOn, today),
      // Server verdict — the phone never re-derives a custom day from its clock.
      openNow,
      opensNext: openNow
        ? null
        : describeNextOpen({
            schedules: c.schedules,
            appearFromTime: c.appearFromTime,
            events: c.events,
            day: today,
            nowHHmm,
            dayOfWeek: weekdayOf(today),
          }),
      // SIDE WORK / MULTI-DAY — partials stay in progress across days.
      multiDay: c.multiDay,
      // #143 — role-aware day progress + FINISH TOMORROW.
      excludeFromProgress: c.excludeFromProgress,
      allowPushToTomorrow: c.allowPushToTomorrow,
      pushAlertAfter: c.pushAlertAfter,
      taskIds: c.tasks.map((ct) => ct.taskId),
      // Checklist-scoped group labels, keyed by task id. A group can be settled
      // as NOT_REQUIRED in bulk from the worker list.
      taskGroups: Object.fromEntries(c.tasks.map((ct) => [ct.taskId, ct.groupLabel])),
    }
  })

  // Any task in a multi-day (side work) list keeps its PARTIAL live across days.
  const multiDayTaskIds = new Set<string>()
  for (const c of checklists) {
    if (!c.multiDay) continue
    for (const ct of c.tasks) multiDayTaskIds.add(ct.taskId)
  }
  const todayKey = formatDateKey(today)

  // Task ids that live in any applicable checklist — a list task stays in its
  // list and is never duplicated into the CUSTOM TASKS bucket.
  const checklistTaskIds = new Set<string>()
  for (const c of checklists) {
    for (const ct of c.tasks) checklistTaskIds.add(ct.taskId)
  }

  // Keep a task that is due today, carries a live PARTIAL, or is already
  // completed today. Yesterday's partial on a today-only list no longer carries
  // (the day-aware rule in task-progress), and a live completion keeps the task
  // settled even after an edit makes it no longer due. The completion query is
  // already scoped to the venue-local day + `deletedAt: null`. A FINISH TOMORROW
  // push hides the task until its day (#143).
  const todayTasks = tasks.filter((t) =>
    carryTaskToday({
      isDueToday: isTaskExpectedOnDate(t, today, closedTaskKeys),
      progress: t.progress,
      todayKey,
      multiDay: multiDayTaskIds.has(t.id),
      completedToday: t.taskCompletions.length > 0,
    }),
  )
  // Work deliberately deferred to a later day — shown as a count and an UNDO
  // strip, never as a task on today's list.
  const deferred = tasks
    .filter((t) => isPushedToFuture(t.progress?.pushedToDate, todayKey) && t.taskCompletions.length === 0)
    .map((t) => ({
      taskId: t.id,
      title: t.title,
      pushedTo: progressDayKey(t.progress?.pushedToDate) ?? '',
    }))
  const deferredCount = deferred.length

  // Best-effort reset of this floor's stale today-only partials. Only runs when
  // a loaded row is actually stale, and `isStaleProgress` never flags a
  // multi-day row or a push that has not reached its day yet. One bounded write
  // in the GET keeps the floor and the follow-up engine in agreement.
  const staleProgressTaskIds = tasks
    .filter((t) =>
      t.progress &&
      isStaleProgress(t.progress.progressDate, todayKey, {
        multiDay: multiDayTaskIds.has(t.id),
        pushedToDate: t.progress.pushedToDate,
      }),
    )
    .map((t) => t.id)
  if (staleProgressTaskIds.length > 0) {
    try {
      await prisma.taskProgress.deleteMany({ where: { taskId: { in: staleProgressTaskIds } } })
    } catch { /* never block the list */ }
  }

  // ── Rollover handling ──
  // A rolled-over one-off completed on its dueDate should not reappear today.
  const rolledTasks = todayTasks.filter((t) => t.isOneOff && t.rolloverEnabled && t.dueDate)
  if (rolledTasks.length > 0) {
    const rolledCompletions = await prisma.taskCompletion.findMany({
      where: {
        taskId: { in: rolledTasks.map((t) => t.id) },
        scheduledDate: { in: [...new Set(rolledTasks.map((t) => new Date(t.dueDate!)))] },
        deletedAt: null,
      },
      select: { taskId: true, id: true, note: true, photoUrl: true, completedAt: true, outcome: true, staff: { select: { firstName: true, lastName: true } } },
      orderBy: { completedAt: 'desc' },
    })
    const completedMap = new Map(rolledCompletions.map((c) => [c.taskId, c]))
    // Attach the completion from the due date to the task so the UI marks it done
    for (const t of rolledTasks) {
      const c = completedMap.get(t.id)
      if (c && !t.taskCompletions.some((tc) => tc.id === c.id)) {
        ;(t as any).taskCompletions = [c]
      }
    }
  }

  // Resolve names for any personally-assigned tasks (shown as a tag, still shared).
  const assigneeIds = [...new Set(todayTasks.map((t) => t.assignedToStaffId).filter(Boolean))] as string[]
  const assignees = assigneeIds.length
    ? await prisma.staff.findMany({ where: { id: { in: assigneeIds } }, select: { id: true, firstName: true, lastName: true } })
    : []
  const assigneeName = new Map(assignees.map((s) => [s.id, `${s.firstName} ${s.lastName}`]))

  // The policy hierarchy is checklist → task override. Build the per-task list
  // once; the pure resolver picks the first open list, matching how the client
  // groups tasks under a list.
  const policyListsByTask = new Map<string, OutcomePolicyChecklist[]>()
  for (const c of checklists) {
    const policyList: OutcomePolicyChecklist = {
      name: c.name,
      appearFromTime: c.appearFromTime,
      activatedOn: c.activatedOn,
      schedules: c.schedules,
      events: c.events,
      allowedOutcomes: c.allowedOutcomes,
      requireOutcomeReason: c.requireOutcomeReason,
    }
    for (const ct of c.tasks) {
      const arr = policyListsByTask.get(ct.taskId) ?? []
      arr.push(policyList)
      policyListsByTask.set(ct.taskId, arr)
    }
  }

  // FINISH TOMORROW availability follows the same first-open-list rule, so the
  // button the worker sees is the list the push endpoint will accept.
  const pushListsByTask = new Map<string, PushListLike[]>()
  for (const c of checklists) {
    const pushList: PushListLike = {
      name: c.name,
      appearFromTime: c.appearFromTime,
      activatedOn: c.activatedOn,
      schedules: c.schedules,
      events: c.events,
      allowPushToTomorrow: c.allowPushToTomorrow,
      pushAlertAfter: c.pushAlertAfter,
    }
    for (const ct of c.tasks) {
      const arr = pushListsByTask.get(ct.taskId) ?? []
      arr.push(pushList)
      pushListsByTask.set(ct.taskId, arr)
    }
  }

  const result = todayTasks.map((t) => {
    const c = t.taskCompletions[0]
    const policy = resolveOutcomePolicyForChecklists(
      {
        overrideOutcomes: t.overrideOutcomes,
        allowedOutcomes: t.allowedOutcomes,
        requireOutcomeReason: t.requireOutcomeReason,
      },
      policyListsByTask.get(t.id) ?? [],
      { today, nowHHmm, staffPolicy: staffReasonPolicy },
    )
    const canPushToTomorrow =
      !c && isPushAllowed(openPushList(pushListsByTask.get(t.id) ?? [], { today, nowHHmm }))
    return {
      id: t.id,
      title: t.title,
      description: t.description,
      completionType: t.completionType,
      departmentName: t.department?.name ?? null,
      sectionName: t.section?.name ?? null,
      assignedToStaffId: t.assignedToStaffId,
      assigneeName: t.assignedToStaffId ? assigneeName.get(t.assignedToStaffId) ?? null : null,
      guide: (t.taskGuides?.[0]?.guide) ?? (t.trainingModules[0] ?? null),
      isCompleted: !!c,
      isDone: c?.outcome === 'DONE',
      isSettled: !!c,
      canUndo: !!c,
      outcome: c?.outcome ?? null,
      allowedOutcomes: policy.allowed,
      requireOutcomeReason: policy.requireReason,
      // Why the note is required (STAFF = the person's own manager-set rule).
      reasonSource: policy.reasonSource,
      // #143 — FINISH TOMORROW is offered only when the open list enables it.
      canPushToTomorrow,
      inProgress:
        t.progress &&
        isProgressLive(t.progress.progressDate, todayKey, { multiDay: multiDayTaskIds.has(t.id) })
          ? {
              note: t.progress.note,
              byName: `${t.progress.staff.firstName} ${t.progress.staff.lastName}`,
              since: t.progress.createdAt.toISOString(),
            }
          : null,
      completedByName: c ? `${c.staff.firstName} ${c.staff.lastName}` : null,
      completion: c
        ? {
            id: c.id,
            note: c.note,
            photoUrl: c.photoUrl,
            completedAt: c.completedAt,
            outcome: c.outcome,
            // Set when a bulk group action wrote this row; REOPEN GROUP selects it.
            groupActionId: c.groupActionId,
          }
        : null,
      isOneOff: t.isOneOff,
      dueDate: t.dueDate,
      rolloverEnabled: t.rolloverEnabled,
      rolledOverFrom: t.rolledOverFrom,
      // #145 Wave B — thread state for the worker task modal.
      isThread: t.isThread,
      threadClosedAt: t.threadClosedAt,
      threadClosedById: t.threadClosedById,
      // #145 — belongs in the combined CUSTOM TASKS bucket (one-off or assigned
      // to me, and not already in a checklist).
      custom: isCustomTask(t, { staffId: session.staffId, checklistTaskIds }),
      // Reading-task fields for the worker capture modal
      readingUnit: t.readingUnit,
      readingMin: t.readingMin,
      readingMax: t.readingMax,
      criticalMin: t.criticalMin,
      criticalMax: t.criticalMax,
      linkedItem: t.linkedItem
        ? {
            id: t.linkedItem.id,
            name: t.linkedItem.name,
            unit: t.linkedItem.unit,
            storageNotes: t.linkedItem.storageNotes,
            deletedAt: t.linkedItem.deletedAt,
            storageLocations: t.linkedItem.storageLocations,
          }
        : null,
      linkedItemName: t.linkedItem?.name ?? null,
      // Linked subtasks — grouping/labelling in the worker list.
      parentTaskId: t.parentTaskId,
      parentTitle: t.parent && !t.parent.deletedAt ? t.parent.title : null,
      subtaskOrder: t.subtaskOrder,
      subtasks: t.subtasks.map((s) => ({
        id: s.id,
        title: s.title,
        isActive: s.isActive,
        subtaskOrder: s.subtaskOrder,
        isCompleted: s.taskCompletions.length > 0,
        isDone: s.taskCompletions[0]?.outcome === 'DONE',
        inProgress:
          !!s.progress &&
          isProgressLive(s.progress.progressDate, todayKey, { multiDay: multiDayTaskIds.has(t.id) }),
      })),
    }
  })

  return NextResponse.json({
    tasks: result,
    checklists: checklistResult,
    deferredCount,
    deferred,
    firstName: session.firstName,
    staffId: session.staffId,
    access,
    closedDay,
  })
}

export async function POST(req: NextRequest) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.tasks.author')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const access = await workerTaskAccess(session)
  if (!access.canCreateTask) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const body = await req.json()
  const {
    title, description, departmentId, sectionId, completionType,
    scheduleType, scheduleDays, customCron, intervalMonths,
    monthlyOption, monthlyDay, requiredTrainingIds, competencyGuideIds,
    allowedOutcomes, overrideOutcomes, requireOutcomeReason,
    checklistIds, assignedToStaffId, linkedItemId,
    isThread,
  } = body

  if (!title?.trim()) return NextResponse.json({ error: 'TITLE IS REQUIRED' }, { status: 400 })
  if (scheduleType === 'WEEKLY' && (!scheduleDays || scheduleDays.length === 0))
    return NextResponse.json({ error: 'SELECT AT LEAST ONE DAY FOR WEEKLY SCHEDULE' }, { status: 400 })
  if (scheduleType === 'CUSTOM' && !customCron?.trim())
    return NextResponse.json({ error: 'CRON EXPRESSION IS REQUIRED FOR CUSTOM SCHEDULE' }, { status: 400 })

  // Max depth 1 — the parent must belong to the worker's venue and be top-level.
  const parentId: string | null = body.parentTaskId ? String(body.parentTaskId) : null
  const parentError = await parentLinkError({ parentTaskId: parentId, taskVenueId: session.venueId })
  if (parentError) return NextResponse.json({ error: parentError }, { status: 400 })
  const subtaskOrder = parentId ? await nextSubtaskOrder(parentId) : 0

  // `requiredTrainingIds` is the legacy name the old worker form posted — but
  // it always carried GUIDE ids (the picker loaded from `/api/worker/guides`).
  // Treat it as an alias so old clients write the same TaskGuide rows as admin
  // instead of the long-dead TaskRequiredTraining/TrainingModule pair.
  const guideIds = resolveCompetencyGuideIds({ competencyGuideIds, requiredTrainingIds }) ?? []

  // Granted STAFF can now write tasks, so every ref must belong to their venue
  // before it is used (a cross-venue section would otherwise infer its own
  // department and write the task outside the worker's venue).
  const refError = await validateWorkerTaskRefs({
    venueId: session.venueId,
    departmentId,
    sectionId,
    guideIds,
  })
  if (refError) return NextResponse.json({ error: refError }, { status: 400 })

  const listIds: string[] = Array.isArray(checklistIds) ? [...new Set(checklistIds as string[])] : []
  if (listIds.length) {
    const count = await prisma.checklist.count({
      where: { id: { in: listIds }, venueId: session.venueId, deletedAt: null },
    })
    if (count !== listIds.length) {
      return NextResponse.json({ error: 'ONE OR MORE LISTS ARE NOT IN THIS VENUE' }, { status: 400 })
    }
  }
  if (assignedToStaffId) {
    const assignee = await prisma.staff.count({
      where: { id: assignedToStaffId, venueId: session.venueId, deletedAt: null, ...operationalStaffWhere() },
    })
    if (assignee !== 1) {
      return NextResponse.json({ error: 'ASSIGNEE IS NOT IN THIS VENUE' }, { status: 400 })
    }
  }
  const itemError = await linkedItemError(session.venueId, linkedItemId)
  if (itemError) return NextResponse.json({ error: itemError }, { status: 400 })

  let resolvedDeptId = departmentId || null
  const resolvedSectionId = sectionId || null
  if (sectionId && !departmentId) {
    const s = await prisma.section.findUnique({ where: { id: sectionId }, select: { departmentId: true } })
    if (s) resolvedDeptId = s.departmentId
  }

  const maxSort = await prisma.task.findFirst({
    where: { venueId: session.venueId, departmentId: resolvedDeptId, deletedAt: null },
    orderBy: { sortOrder: 'desc' },
    select: { sortOrder: true },
  })

  const task = await prisma.task.create({
    data: {
      title: title.toUpperCase().trim(),
      description: description ? (sanitiseRichText(String(description)) || null) : null,
      venueId: session.venueId,
      departmentId: resolvedDeptId,
      sectionId: resolvedSectionId,
      linkedItemId: linkedItemId || null,
      completionType: completionType || 'TICK',
      scheduleType: scheduleType || 'DAILY',
      scheduleDays: scheduleType === 'DAILY' ? [] : scheduleDays || [],
      customCron: scheduleType === 'CUSTOM' ? customCron : null,
      intervalMonths: Math.max(1, intervalMonths || 1),
      monthlyOption: scheduleType === 'MONTHLY' ? (monthlyOption || 'FIRST_DAY') : null,
      monthlyDay: scheduleType === 'MONTHLY' && monthlyOption === 'SPECIFIC_DAY' ? (monthlyDay || 1) : null,
      sortOrder: (maxSort?.sortOrder ?? -1) + 1,
      parentTaskId: parentId,
      subtaskOrder,
      assignedToStaffId: assignedToStaffId || null,
      isThread: !!isThread,
      allowedOutcomes: normaliseOutcomes(allowedOutcomes),
      overrideOutcomes: !!overrideOutcomes,
      requireOutcomeReason: !!requireOutcomeReason,
      // Same competency junction the admin form writes.
      taskGuides: guideIds.length
        ? {
            create: guideIds.map((guideId) => ({
              guideId,
              isRequiredForCompetency: true,
            })),
          }
        : undefined,
    },
  })

  if (listIds.length > 0) {
    const listError = await syncTaskLists({ taskId: task.id, venueId: session.venueId, checklistIds: listIds })
    if (listError) return NextResponse.json({ error: listError }, { status: 400 })
  }

  return NextResponse.json(task, { status: 201 })
}
