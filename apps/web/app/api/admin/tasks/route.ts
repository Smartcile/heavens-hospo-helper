import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { operationalStaffWhere } from '@/lib/staff-profile'
import { normaliseOutcomes } from '@/lib/task-outcomes'
import { parentLinkError, nextSubtaskOrder } from '@/lib/task-subtasks.server'
import { syncTaskLists } from '@/lib/task-lists.server'
import { sanitiseRichText } from '@/lib/rich-text'
import { linkedItemSelect, linkedItemError } from '@/lib/task-linked-item.server'
import { parseDueDate } from '@/lib/custom-tasks'
import { resolveScopedVenueId, resolveVenueScopeIds, venueIdFilter } from '@/lib/venue-scope'

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'execution.tasks.view')
  if (denied) return denied

  const { searchParams } = new URL(req.url)
  const scope = resolveVenueScopeIds(session, searchParams.get('venueId'))
  if ('error' in scope) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const allowedScopeVenueIds: string[] = []
  for (const scopeVenueId of scope.venueIds) {
    if (await staffHasPermission(session.user.id, scopeVenueId, 'execution.tasks.view')) {
      allowedScopeVenueIds.push(scopeVenueId)
    }
  }
  if (allowedScopeVenueIds.length === 0) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  scope.venueIds = allowedScopeVenueIds
  const venueId = venueIdFilter(scope.venueIds)
  const departmentId = searchParams.get('departmentId')

  // Resolve linked department IDs — when filtering by a department, also show
  // tasks from departments linked TO it.
  let departmentIds: string[] | undefined
  if (departmentId) {
    const links = await prisma.departmentLink.findMany({
      where: { fromDepartmentId: departmentId },
      select: { toDepartmentId: true },
    })
    departmentIds = [departmentId, ...links.map((l) => l.toDepartmentId)]
  }

  const where = {
    deletedAt: null,
    venueId,
    ...(departmentIds ? { departmentId: { in: departmentIds } } : {}),
  }

  const tasks = await prisma.task.findMany({
    where,
    include: {
      department: { select: { id: true, name: true, colour: true } },
      section: { select: { id: true, name: true } },
      sections: { select: { sectionId: true } },
      requiredTraining: { select: { moduleId: true, module: { select: { kind: true } } } },
      taskGuides: {
        select: { guideId: true, isRequiredForCompetency: true, guide: { select: { id: true, title: true } } },
      },
      trainingModules: { select: { kind: true } }, // modules whose how-to is this task
      parent: { select: { id: true, title: true, deletedAt: true } },
      subtasks: {
        where: { deletedAt: null },
        select: { id: true, title: true, isActive: true, subtaskOrder: true },
        orderBy: [{ subtaskOrder: 'asc' }, { title: 'asc' }],
      },
      linkedItem: { select: linkedItemSelect },
      progress: {
        select: {
          note: true,
          outcome: true,
          updatedAt: true,
          staff: { select: { firstName: true, lastName: true } },
        },
      },
      checklistLinks: { select: { checklistId: true } },
      _count: { select: { checklistLinks: true } },
    },
    orderBy: [{ departmentId: 'asc' }, { sortOrder: 'asc' }],
  })

  return NextResponse.json(
    tasks.map((t) => {
      const { parent, checklistLinks, ...rest } = t
      return {
        ...rest,
        sectionIds: t.sections.map((s) => s.sectionId),
        parentTitle: parent && !parent.deletedAt ? parent.title : null,
        checklistIds: (checklistLinks ?? []).map((l) => l.checklistId),
      }
    }),
  )
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'execution.tasks.create')
  if (denied) return denied

  const body = await req.json()
  const {
    title,
    description,
    venueId: rawVenueId,
    departmentId,
    sectionId,
    sectionIds,
    assignedToStaffId,
    completionType,
    scheduleType,
    scheduleDays,
    customCron,
    intervalMonths,
    monthlyOption,
    monthlyDay,
    requiredTrainingIds,
    competencyGuideIds,
    status,
    hsCategory,
    linkedItemId,
    readingUnit,
    readingMin,
    readingMax,
    criticalMin,
    criticalMax,
    allowedOutcomes,
    overrideOutcomes,
    requireOutcomeReason,
    parentTaskId,
    checklistIds,
    isOneOff,
    dueDate,
    rolloverEnabled,
    isThread,
  } = body

  if (!title?.trim() || !rawVenueId) {
    return NextResponse.json({ error: 'Title and venueId are required' }, { status: 400 })
  }
  const scopedVenue = resolveScopedVenueId(session, req, typeof rawVenueId === 'string' ? rawVenueId : null)
  if ('error' in scopedVenue) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scopedVenue.venueId, 'execution.tasks.create'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scopedVenue.venueId

  // Ad-hoc / one-off fields. `dueDate` is a date-only, venue-local calendar day.
  const due = parseDueDate(dueDate)
  if (!due.ok) {
    return NextResponse.json({ error: 'INVALID DUE DATE' }, { status: 400 })
  }

  const listIds: string[] = Array.isArray(checklistIds) ? [...new Set(checklistIds as string[])] : []
  if (listIds.length) {
    const count = await prisma.checklist.count({
      where: { id: { in: listIds }, venueId, deletedAt: null },
    })
    if (count !== listIds.length) {
      return NextResponse.json({ error: 'ONE OR MORE LISTS ARE NOT IN THIS VENUE' }, { status: 400 })
    }
  }
  if (assignedToStaffId) {
    const assignee = await prisma.staff.count({
      where: { id: assignedToStaffId, venueId, deletedAt: null, ...operationalStaffWhere() },
    })
    if (assignee !== 1) {
      return NextResponse.json({ error: 'ASSIGNEE IS NOT IN THIS VENUE' }, { status: 400 })
    }
  }
  const itemError = await linkedItemError(venueId, linkedItemId)
  if (itemError) return NextResponse.json({ error: itemError }, { status: 400 })

  // Max depth 1: the parent must exist, belong to this venue, and not already
  // be a subtask itself. The parent stays a normal completable task.
  const parentId: string | null = parentTaskId ? String(parentTaskId) : null
  const parentError = await parentLinkError({ parentTaskId: parentId, taskVenueId: venueId })
  if (parentError) return NextResponse.json({ error: parentError }, { status: 400 })
  const subtaskOrder = parentId ? await nextSubtaskOrder(parentId) : 0

  // A task can cover several sections; the first is the primary (drives the
  // department and the classic sectionId field), all are stored as TaskSection.
  const sectionSet: string[] = Array.isArray(sectionIds) && sectionIds.length
    ? [...new Set(sectionIds as string[])]
    : sectionId ? [sectionId] : []
  const primarySectionId = sectionSet[0] ?? null
  let finalDepartmentId: string | null = departmentId ?? null
  if (primarySectionId) {
    const section = await prisma.section.findFirst({ where: { id: primarySectionId, deletedAt: null }, select: { departmentId: true } })
    if (section) finalDepartmentId = section.departmentId
  }

  const maxSort = await prisma.task.findFirst({
    where: { venueId, departmentId: finalDepartmentId, deletedAt: null },
    orderBy: { sortOrder: 'desc' },
    select: { sortOrder: true },
  })

  const reqIds: string[] = Array.isArray(requiredTrainingIds) ? requiredTrainingIds : []

  const task = await prisma.task.create({
    data: {
      title: String(title).toUpperCase().trim(),
      description: description ? (sanitiseRichText(String(description)) || null) : null,
      venueId,
      departmentId: finalDepartmentId,
      sectionId: primarySectionId,
      sections: sectionSet.length ? { create: sectionSet.map((sectionId) => ({ sectionId })) } : undefined,
      assignedToStaffId: assignedToStaffId ?? null,
      completionType: completionType ?? 'TICK',
      scheduleType: scheduleType ?? 'DAILY',
      scheduleDays: scheduleDays ?? [],
      customCron: customCron ?? null,
      intervalMonths: Math.max(1, Number(intervalMonths) || 1),
      monthlyOption: scheduleType === 'MONTHLY' ? (monthlyOption ?? 'FIRST_DAY') : null,
      monthlyDay: scheduleType === 'MONTHLY' && monthlyOption === 'SPECIFIC_DAY' ? (Number(monthlyDay) || 1) : null,
      sortOrder: (maxSort?.sortOrder ?? -1) + 1,
      parentTaskId: parentId,
      subtaskOrder,
      isOneOff: !!isOneOff,
      dueDate: due.value,
      rolloverEnabled: !!rolloverEnabled,
      isThread: !!isThread,
      status: status ?? 'ACTIVE',
      hsCategory: hsCategory ?? null,
      linkedItemId: linkedItemId || null,
      readingUnit: readingUnit ?? null,
      readingMin: readingMin != null && Number.isFinite(readingMin) ? Number(readingMin) : null,
      readingMax: readingMax != null && Number.isFinite(readingMax) ? Number(readingMax) : null,
      criticalMin: criticalMin != null && Number.isFinite(criticalMin) ? Number(criticalMin) : null,
      criticalMax: criticalMax != null && Number.isFinite(criticalMax) ? Number(criticalMax) : null,
      allowedOutcomes: normaliseOutcomes(allowedOutcomes),
      overrideOutcomes: !!overrideOutcomes,
      requireOutcomeReason: !!requireOutcomeReason,
      requiredTraining: { create: reqIds.map((moduleId) => ({ moduleId })) },
      taskGuides: Array.isArray(competencyGuideIds) && competencyGuideIds.length
        ? { create: competencyGuideIds.map((guideId: string) => ({ guideId, isRequiredForCompetency: true })) }
        : undefined,
    },
  })

  if (reqIds.length > 0) {
    await prisma.trainingModule.updateMany({
      where: { id: { in: reqIds } },
      data: { linkedTaskId: task.id },
    })
  }

  if (listIds.length > 0) {
    const listError = await syncTaskLists({ taskId: task.id, venueId, checklistIds: listIds })
    if (listError) return NextResponse.json({ error: listError }, { status: 400 })
  }

  return NextResponse.json(task, { status: 201 })
}
