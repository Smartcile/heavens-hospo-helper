import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { getTodayDate, clamp } from '@/lib/utils'
import { computeMissedTasks } from '@/lib/missed-tasks'
import { loadClosedDateKeysForVenues } from '@/lib/closed-days.server'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { getAccessibleVenueIds, isVenueLocked } from '@/lib/venue-scope'

// Missed tasks: for each active task and each day in the window (yesterday back
// N days, in the task's venue timezone), if the task was due that day but has no
// completion for that date, it counts as missed. Today is excluded — the day
// isn't over yet. The computation itself lives in `lib/missed-tasks.ts`
// (Phase 0 of #269) so meeting metrics agree with this list.
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'execution.tasks.view')
  if (denied) return denied

  const { searchParams } = new URL(req.url)
  const days = clamp(Number(searchParams.get('days') ?? 7), 1, 30)
  const accessibleVenueIds = getAccessibleVenueIds(session)
  const permittedVenueIds: string[] = []
  for (const venueId of accessibleVenueIds) {
    if (await staffHasPermission(session.user.id, venueId, 'execution.tasks.view')) {
      permittedVenueIds.push(venueId)
    }
  }
  if (permittedVenueIds.length === 0) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const taskWhere = {
    deletedAt: null,
    isActive: true,
    ...(isVenueLocked(session)
      ? { venueId: session.user.venueId }
      : {
          venueId: { in: permittedVenueIds },
          venue: { NOT: { isDemo: true, isActive: false } },
        }),
  }

  const tasks = await prisma.task.findMany({
    where: taskWhere,
    include: {
      department: { select: { name: true, colour: true } },
      venue: { select: { name: true, timezone: true } },
    },
  })

  if (tasks.length === 0) {
    return NextResponse.json({ days, totalMissed: 0, items: [] })
  }

  // "Today" per venue (its local calendar day).
  const venueToday = new Map<string, Date>()
  for (const t of tasks) {
    if (!venueToday.has(t.venueId)) venueToday.set(t.venueId, getTodayDate(t.venue.timezone))
  }

  // Earliest date we might inspect, for the completions query lower bound.
  const earliest = new Date(Math.min(...[...venueToday.values()].map((d) => d.getTime())))
  earliest.setUTCDate(earliest.getUTCDate() - (days + 1))
  const latestToday = new Date(Math.max(...[...venueToday.values()].map((d) => d.getTime())))
  const closedDateKeysByVenue = await loadClosedDateKeysForVenues(
    [...venueToday.keys()],
    earliest,
    latestToday,
    'tasks',
  )

  const completions = await prisma.taskCompletion.findMany({
    where: {
      taskId: { in: tasks.map((t) => t.id) },
      scheduledDate: { gte: earliest },
      deletedAt: null,
    },
    select: { taskId: true, scheduledDate: true, outcome: true },
  })
  // #143 — a FINISH TOMORROW push is a deliberate deferral, never a miss.
  const pushes = await prisma.taskPush.findMany({
    where: {
      taskId: { in: tasks.map((t) => t.id) },
      fromDate: { gte: earliest },
      deletedAt: null,
    },
    select: { taskId: true, fromDate: true },
  })

  const result = computeMissedTasks({
    tasks: tasks.map((t) => ({
      ...t,
      departmentName: t.department?.name ?? null,
      departmentColour: t.department?.colour ?? null,
      venueName: t.venue.name,
    })),
    completions,
    pushes,
    days,
    todayByVenue: venueToday,
    closedDateKeysByVenue,
  })

  return NextResponse.json({
    days,
    totalMissed: result.totalMissed,
    items: result.items.slice(0, 100).map((item) => ({
      taskId: item.taskId,
      taskTitle: item.taskTitle,
      departmentName: item.departmentName,
      departmentColour: item.departmentColour,
      venueName: item.venueName,
      date: item.date.toISOString(),
    })),
  })
}
