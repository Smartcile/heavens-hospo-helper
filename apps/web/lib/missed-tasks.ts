// Missed-task computation, extracted from `/api/admin/overdue` (Phase 0 of
// #269) so the dashboard and meeting metrics cannot disagree about what counts
// as missed. Pure and Prisma-free.
//
// Rules (unchanged from the route):
//  - inspect the N days BEFORE today, per venue timezone
//  - a task must have been due that day (isTaskExpectedOnDate — task-closed
//    venue days are skipped)
//  - a DONE or NOT_REQUIRED completion settles the day
//  - a FINISH TOMORROW push is a deliberate deferral, never a miss
//  - a task is never flagged before its own creation date

import { formatDateKey, type SchedulableTask } from '@/lib/scheduling'
import { isTaskExpectedOnDate } from '@/lib/closed-days'

export interface MissedTaskRow extends SchedulableTask {
  id: string
  title: string
  venueId: string
  createdAt: Date | string
  departmentName?: string | null
  departmentColour?: string | null
  venueName?: string
}

export interface MissedTaskCompletion {
  taskId: string
  scheduledDate: Date | string
  outcome: string | null
}

export interface MissedTaskPush {
  taskId: string
  fromDate: Date | string
}

export interface MissedTaskHit {
  taskId: string
  taskTitle: string
  venueId: string
  departmentName: string | null
  departmentColour: string | null
  venueName: string
  date: Date
}

export interface MissedTaskResult {
  totalMissed: number
  items: MissedTaskHit[]
}

export function computeMissedTasks(input: {
  tasks: readonly MissedTaskRow[]
  completions: readonly MissedTaskCompletion[]
  pushes: readonly MissedTaskPush[]
  days: number
  /** Venue-local "today" per venue id (UTC-anchored). */
  todayByVenue: ReadonlyMap<string, Date>
  /** Per-venue task-closed date keys (YYYY-MM-DD) to skip. */
  closedDateKeysByVenue?: ReadonlyMap<string, ReadonlySet<string>>
}): MissedTaskResult {
  const { tasks, completions, pushes, days, todayByVenue, closedDateKeysByVenue } = input

  const pushedSet = new Set(pushes.map((p) => `${p.taskId}|${formatDateKey(new Date(p.fromDate))}`))
  const doneSet = new Set(
    completions
      .filter((c) => c.outcome === 'DONE' || c.outcome === 'NOT_REQUIRED')
      .map((c) => `${c.taskId}|${formatDateKey(new Date(c.scheduledDate))}`),
  )

  const items: MissedTaskHit[] = []
  for (const t of tasks) {
    const today = todayByVenue.get(t.venueId)
    if (!today) continue
    const createdKey = formatDateKey(new Date(t.createdAt))

    for (let i = 1; i <= days; i++) {
      const d = new Date(today)
      d.setUTCDate(d.getUTCDate() - i)
      const key = formatDateKey(d)

      if (key < createdKey) continue
      if (!isTaskExpectedOnDate(t, d, closedDateKeysByVenue?.get(t.venueId))) continue
      if (doneSet.has(`${t.id}|${key}`)) continue
      if (pushedSet.has(`${t.id}|${key}`)) continue

      items.push({
        taskId: t.id,
        taskTitle: t.title,
        venueId: t.venueId,
        departmentName: t.departmentName ?? null,
        departmentColour: t.departmentColour ?? null,
        venueName: t.venueName ?? '',
        date: d,
      })
    }
  }

  items.sort((a, b) => (a.date < b.date ? 1 : -1))
  return { totalMissed: items.length, items }
}
