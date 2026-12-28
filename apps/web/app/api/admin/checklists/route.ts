import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { cleanNoticeAudiences } from '@/lib/notice-audience'
import { normaliseOutcomes } from '@/lib/task-outcomes'
import { parseTaskGroups } from '@/lib/task-groups'
import { normalisePushAlertAfter } from '@/lib/task-push'
import { summariseCalendarEvent, validateSchedules } from '@/lib/checklist-activation'
import {
  parseEventIds,
  syncChecklistEvents,
  validateChecklistEventIds,
} from '@/lib/checklist-events.server'
import { requireScopedVenueId, resolveVenueScopeIds, venueIdFilter } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'

// A checklist is an ordered set of references to LIVE tasks. Reads return the
// current task data, so edits to a task show up here automatically.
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

  const where = {
    deletedAt: null,
    venueId: venueIdFilter(scope.venueIds),
  }

  const checklists = await prisma.checklist.findMany({
    where,
    include: {
      department: { select: { id: true, name: true } },
      section: { select: { id: true, name: true } },
      audiences: { select: { kind: true, targetId: true } },
      schedules: {
        where: { deletedAt: null },
        select: { dayOfWeek: true, fromTime: true, toTime: true },
        orderBy: [{ dayOfWeek: 'asc' }, { fromTime: 'asc' }],
      },
      events: {
        where: { deletedAt: null },
        select: {
          calendarEvent: {
            select: {
              id: true, venueId: true, title: true, startsAt: true, endsAt: true, allDay: true,
              deletedAt: true,
            },
          },
        },
        orderBy: { calendarEvent: { startsAt: 'asc' } },
      },
      tasks: {
        orderBy: { sortOrder: 'asc' },
        include: {
          task: {
            select: {
              id: true, title: true, completionType: true, scheduleType: true,
              isActive: true, version: true, deletedAt: true,
              department: { select: { name: true } },
              section: { select: { name: true } },
              sections: { select: { sectionId: true } },
            },
          },
        },
      },
    },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
  })

  return NextResponse.json(
    checklists.map((c) => ({
      id: c.id,
      name: c.name,
      description: c.description,
      venueId: c.venueId,
      departmentId: c.departmentId,
      sectionId: c.sectionId,
      appearFromTime: c.appearFromTime,
      activatedOn: c.activatedOn,
      allowedOutcomes: c.allowedOutcomes,
      requireOutcomeReason: c.requireOutcomeReason,
      multiDay: c.multiDay,
      excludeFromProgress: c.excludeFromProgress,
      allowPushToTomorrow: c.allowPushToTomorrow,
      pushAlertAfter: c.pushAlertAfter,
      department: c.department,
      section: c.section,
      audiences: c.audiences,
      schedules: c.schedules,
      events: c.events.map((e) => summariseCalendarEvent(e.calendarEvent)),
      tasks: c.tasks
        .filter((ct) => ct.task && !ct.task.deletedAt)
        .map((ct) => ({
          id: ct.task.id,
          title: ct.task.title,
          completionType: ct.task.completionType,
          scheduleType: ct.task.scheduleType,
          isActive: ct.task.isActive,
          version: ct.task.version,
          departmentName: ct.task.department?.name ?? null,
          sectionName: ct.task.section?.name ?? null,
          sectionCount: ct.task.sections.length,
          groupLabel: ct.groupLabel,
        })),
    }))
  )
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'execution.tasks.edit')
  if (denied) return denied

  const body = await req.json()
  const { name, description, departmentId, sectionId, appearFromTime, taskIds, taskGroups, audiences, allowedOutcomes, requireOutcomeReason, multiDay, schedules, eventIds, excludeFromProgress, allowPushToTomorrow, pushAlertAfter } = body
  const scopedVenue = requireScopedVenueId(session, req, typeof body.venueId === 'string' ? body.venueId : null)
  if ('error' in scopedVenue) return venueScopeErrorResponse(scopedVenue.error)
  if (!(await staffHasPermission(session.user.id, scopedVenue.venueId, 'execution.tasks.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scopedVenue.venueId
  const cleanAud = cleanNoticeAudiences(audiences)
  const scheduleCheck = validateSchedules(schedules)
  if (!scheduleCheck.ok) {
    return NextResponse.json({ error: scheduleCheck.error }, { status: 400 })
  }

  if (!name?.trim() || !venueId) {
    return NextResponse.json({ error: 'Name and venue are required' }, { status: 400 })
  }

  const parsedEvents = parseEventIds(eventIds)
  if (!parsedEvents.ok) return NextResponse.json({ error: parsedEvents.error }, { status: 400 })
  const eventError = await validateChecklistEventIds(venueId, parsedEvents.ids)
  if (eventError) return NextResponse.json({ error: eventError }, { status: 400 })

  const ids: string[] = Array.isArray(taskIds) ? taskIds : []
  const groups = parseTaskGroups(taskGroups)
  const checklist = await prisma.checklist.create({
    data: {
      name: String(name).toUpperCase().trim(),
      description: description?.trim() || null,
      venueId,
      departmentId: departmentId || null,
      sectionId: sectionId || null,
      appearFromTime: appearFromTime?.trim() || null,
      allowedOutcomes: normaliseOutcomes(allowedOutcomes),
      requireOutcomeReason: !!requireOutcomeReason,
      multiDay: !!multiDay,
      excludeFromProgress: !!excludeFromProgress,
      allowPushToTomorrow: !!allowPushToTomorrow,
      pushAlertAfter: normalisePushAlertAfter(pushAlertAfter),
      audiences: cleanAud.length ? { create: cleanAud } : undefined,
      schedules: scheduleCheck.schedules.length ? { create: scheduleCheck.schedules } : undefined,
      tasks: {
        create: ids.map((taskId, i) => ({
          taskId,
          sortOrder: i,
          groupLabel: groups[taskId] ?? null,
        })),
      },
    },
  })

  if (parsedEvents.ids.length > 0) {
    await syncChecklistEvents(checklist.id, parsedEvents.ids)
  }

  return NextResponse.json(checklist, { status: 201 })
}
