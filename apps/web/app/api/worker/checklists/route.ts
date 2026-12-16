import { NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { normaliseOutcomes } from '@/lib/task-outcomes'
import { normalisePushAlertAfter } from '@/lib/task-push'
import { workerTaskAccess } from '@/lib/worker-task-access.server'
import { validateWorkerTaskRefs } from '@/lib/worker-task-refs.server'
import { cleanNoticeAudiences } from '@/lib/notice-audience'
import { parseTaskGroups } from '@/lib/task-groups'
import { getTodayDate } from '@/lib/utils'
import {
  isActivatedOn,
  isChecklistOpen,
  describeNextOpen,
  weekdayOf,
  summariseCalendarEvent,
  validateSchedules,
} from '@/lib/checklist-activation'
import {
  parseEventIds,
  syncChecklistEvents,
  validateChecklistEventIds,
} from '@/lib/checklist-events.server'

export async function GET() {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.tasks.author')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const access = await workerTaskAccess(session)
  if (!access.canAuthor) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const [checklists, venue] = await Promise.all([
    prisma.checklist.findMany({
      where: { venueId: session.venueId, deletedAt: null },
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
          include: { task: { select: { id: true, title: true, isActive: true, version: true } } },
          orderBy: { sortOrder: 'asc' },
        },
      },
      orderBy: { name: 'asc' },
    }),
    prisma.venue.findUnique({ where: { id: session.venueId }, select: { timezone: true } }),
  ])

  // The editor must compare against the venue-local day, not the phone's UTC
  // day. The server supplies the verdict so the client never re-derives it.
  const today = getTodayDate(venue?.timezone)
  const nowHHmm = new Intl.DateTimeFormat('en-GB', {
    timeZone: venue?.timezone ?? 'Pacific/Auckland',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date())
  const dayOfWeek = weekdayOf(today)

  const result = checklists.map((c) => {
    const events = c.events.map((e) => e.calendarEvent)
    const openNow = isChecklistOpen(c.appearFromTime, c.activatedOn, today, nowHHmm, c.schedules, dayOfWeek, events)
    return {
      id: c.id,
      name: c.name,
      description: c.description,
      venueId: c.venueId,
      departmentId: c.departmentId,
      sectionId: c.sectionId,
      appearFromTime: c.appearFromTime,
      activatedOn: c.activatedOn,
      activatedToday: isActivatedOn(c.activatedOn, today),
      schedules: c.schedules,
      events: events.map(summariseCalendarEvent),
      openNow,
      opensNext: openNow
        ? null
        : describeNextOpen({ schedules: c.schedules, appearFromTime: c.appearFromTime, events, day: today, nowHHmm, dayOfWeek }),
      allowedOutcomes: c.allowedOutcomes,
      requireOutcomeReason: c.requireOutcomeReason,
      multiDay: c.multiDay,
      excludeFromProgress: c.excludeFromProgress,
      allowPushToTomorrow: c.allowPushToTomorrow,
      pushAlertAfter: c.pushAlertAfter,
      department: c.department,
      section: c.section,
      audiences: c.audiences,
      tasks: c.tasks.map((ct) => ({
        id: ct.task.id,
        title: ct.task.title,
        isActive: ct.task.isActive,
        version: ct.task.version,
        groupLabel: ct.groupLabel,
      })),
    }
  })

  return NextResponse.json(result)
}

export async function POST(req: Request) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.tasks.author')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const access = await workerTaskAccess(session)
  if (!access.canCreateList) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const body = await req.json()
  const { name, description, departmentId, sectionId, appearFromTime, taskIds, taskGroups, allowedOutcomes, requireOutcomeReason, multiDay, schedules, eventIds, audiences, excludeFromProgress, allowPushToTomorrow, pushAlertAfter } = body

  if (!name?.trim()) return NextResponse.json({ error: 'NAME IS REQUIRED' }, { status: 400 })
  if (!taskIds?.length) return NextResponse.json({ error: 'ADD AT LEAST ONE TASK' }, { status: 400 })

  const cleanAud = cleanNoticeAudiences(audiences)
  const scheduleCheck = validateSchedules(schedules)
  if (!scheduleCheck.ok) return NextResponse.json({ error: scheduleCheck.error }, { status: 400 })

  const parsedEvents = parseEventIds(eventIds)
  if (!parsedEvents.ok) return NextResponse.json({ error: parsedEvents.error }, { status: 400 })
  const eventError = await validateChecklistEventIds(session.venueId, parsedEvents.ids)
  if (eventError) return NextResponse.json({ error: eventError }, { status: 400 })

  const refError = await validateWorkerTaskRefs({
    venueId: session.venueId,
    departmentId,
    sectionId,
  })
  if (refError) return NextResponse.json({ error: refError }, { status: 400 })

  const groups = parseTaskGroups(taskGroups)
  const ids: string[] = [...new Set<string>(Array.isArray(taskIds) ? taskIds : [])]
  if (ids.length !== taskIds.length) {
    return NextResponse.json({ error: 'DUPLICATE TASKS IN THIS LIST' }, { status: 400 })
  }
  const venueTaskCount = await prisma.task.count({
    where: { id: { in: ids }, venueId: session.venueId, deletedAt: null },
  })
  if (venueTaskCount !== ids.length) {
    return NextResponse.json({ error: 'ONE OR MORE TASKS ARE NOT IN THIS VENUE' }, { status: 400 })
  }

  const checklist = await prisma.checklist.create({
    data: {
      name: name.toUpperCase().trim(),
      description: description?.trim() || null,
      venueId: session.venueId,
      departmentId: departmentId || null,
      sectionId: sectionId || null,
      appearFromTime: appearFromTime || null,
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
