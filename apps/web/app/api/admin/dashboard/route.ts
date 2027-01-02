import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { getTodayDate, completionPercent } from '@/lib/utils'
import { formatDateKey } from '@/lib/scheduling'
import { isTaskExpectedOnDate, type ClosedDayRecord } from '@/lib/closed-days'
import { loadVenueClosedDaysForVenues } from '@/lib/closed-days.server'
import type { DashboardStats } from '@hospo-ops/types'
import { getAccessibleVenueIds } from '@/lib/venue-scope'

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const accessibleVenueIds = getAccessibleVenueIds(session)
  const venueWhere = {
    deletedAt: null,
    isActive: true,
    id: { in: accessibleVenueIds },
  }

  const venues = await prisma.venue.findMany({
    where: venueWhere,
    include: {
      departments: {
        where: { deletedAt: null, isActive: true },
        include: {
          tasks: { where: { deletedAt: null, isActive: true } },
        },
      },
    },
  })

  // Each venue's "today" is its own local calendar day.
  const venueToday = new Map<string, Date>()
  for (const venue of venues) {
    venueToday.set(venue.id, getTodayDate(venue.timezone))
  }

  // Fetch completions for the distinct "today" dates across venues in one query.
  const allTaskIds = venues.flatMap((v) => v.departments.flatMap((d) => d.tasks.map((t) => t.id)))
  const distinctDates = Array.from(
    new Map([...venueToday.values()].map((d) => [d.getTime(), d])).values()
  )

  // Live closures for each venue's "today" — a multi-venue map, never one
  // venue's closure applied to another.
  const todayTimes = distinctDates.map((d) => d.getTime())
  const closuresByVenue: Map<string, ClosedDayRecord[]> = venues.length > 0
    ? await loadVenueClosedDaysForVenues(
        venues.map((v) => v.id),
        new Date(Math.min(...todayTimes)),
        new Date(Math.max(...todayTimes)),
      )
    : new Map()

  const completions =
    allTaskIds.length > 0
      ? await prisma.taskCompletion.findMany({
          where: { taskId: { in: allTaskIds }, scheduledDate: { in: distinctDates }, deletedAt: null },
          select: { taskId: true, scheduledDate: true, outcome: true },
        })
      : []
  const doneSet = new Set(
    completions
      .filter((c) => c.outcome === 'DONE')
      .map((c) => `${c.taskId}|${formatDateKey(c.scheduledDate)}`),
  )

  let totalTasksToday = 0
  let completedTasksToday = 0

  const venueStats = venues.map((venue) => {
    const today = venueToday.get(venue.id)!
    const todayKey = formatDateKey(today)
    const closedDay = (closuresByVenue.get(venue.id) ?? []).find((c) => c.date === todayKey) ?? null
    const closedTaskKeys = closedDay?.areas.tasks ? new Set([todayKey]) : undefined
    let vTotal = 0
    let vCompleted = 0

    const departmentStats = venue.departments.map((dept) => {
      const todayTasks = dept.tasks.filter((t) => isTaskExpectedOnDate(t, today, closedTaskKeys))
      const dCompleted = todayTasks.filter((t) => doneSet.has(`${t.id}|${todayKey}`)).length
      vTotal += todayTasks.length
      vCompleted += dCompleted

      return {
        departmentId: dept.id,
        departmentName: dept.name,
        colour: dept.colour,
        totalTasks: todayTasks.length,
        completedTasks: dCompleted,
        completionPercent: completionPercent(dCompleted, todayTasks.length),
      }
    })

    totalTasksToday += vTotal
    completedTasksToday += vCompleted

    return {
      venueId: venue.id,
      venueName: venue.name,
      totalTasks: vTotal,
      completedTasks: vCompleted,
      completionPercent: completionPercent(vCompleted, vTotal),
      closedDay,
      closedToday: closedDay !== null,
      departmentStats,
    }
  })

  const recentCompletions = await prisma.taskCompletion.findMany({
    where: {
      deletedAt: null,
      task: {
        venueId: { in: accessibleVenueIds },
      },
    },
    include: {
      task: {
        include: {
          department: { select: { name: true } },
        },
      },
      staff: { select: { firstName: true, lastName: true } },
    },
    orderBy: { completedAt: 'desc' },
    take: 20,
  })

  // Par level alerts
  const itemsWithPar = await prisma.inventoryItem.findMany({
    where: {
      venueId: { in: accessibleVenueIds },
      deletedAt: null,
      defaultParLevel: { gt: 0 },
    },
    include: {
      category: { select: { name: true } },
      elements: {
        where: { element: { deletedAt: null } },
        select: { quantity: true },
      },
    },
  })
  const parAlerts = itemsWithPar
    .map((item) => {
      const currentQty = item.elements.reduce((sum, e) => sum + e.quantity, 0)
      return currentQty < item.defaultParLevel
        ? { itemName: item.name, categoryName: item.category.name, currentQty, parLevel: item.defaultParLevel }
        : null
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)

  const stats: DashboardStats = {
    totalTasksToday,
    completedTasksToday,
    completionPercent: completionPercent(completedTasksToday, totalTasksToday),
    overdueCount: totalTasksToday - completedTasksToday,
    venueStats,
    recentActivity: recentCompletions.map((c) => ({
      id: c.id,
      staffName: `${c.staff.firstName} ${c.staff.lastName}`,
      taskTitle: c.task.title,
      departmentName: c.task.department?.name ?? null,
      completedAt: c.completedAt,
      outcome: c.outcome,
    })),
    parAlerts,
  }

  return NextResponse.json(stats)
}
