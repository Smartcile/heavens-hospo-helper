// Budget calendar overlay — pure, Prisma-free. Turns the venue's CalendarEvent
// rows into per-day and per-month event counts grouped by room (Area), reusing
// the event-roster resolution rules (explicit areaId → LOCATION name → floor
// plan) so the budget grid agrees with the roster's event chips.

import {
  eventsByDay,
  formatEventTime,
  type RosterAreaLike,
  type RosterEventLike,
} from '@/lib/event-roster'

export const OTHER_AREA_ID = null
export const OTHER_AREA_NAME = 'OTHER'

export interface BudgetEventLike extends RosterEventLike {
  pax: number | null
}

export interface BudgetEventAreaCount {
  areaId: string | null
  areaName: string
  colour: string | null
  count: number
}

export interface BudgetEventDetail {
  id: string
  title: string
  areaId: string | null
  areaName: string
  colour: string | null
  allDay: boolean
  startTime: string
  endTime: string | null
  pax: number | null
}

export interface BudgetEventDay {
  total: number
  byArea: BudgetEventAreaCount[]
  events: BudgetEventDetail[]
}

export interface BudgetEventsSummary {
  /** Event-days in the month (a 3-day event counts 3 times, like the chips). */
  total: number
  monthByArea: BudgetEventAreaCount[]
  byDay: Record<string, BudgetEventDay>
}

function hhmm(date: Date): string {
  const h = String(date.getUTCHours()).padStart(2, '0')
  const m = String(date.getUTCMinutes()).padStart(2, '0')
  return `${h}:${m}`
}

function areaCounts(details: Array<Pick<BudgetEventDetail, 'areaId' | 'areaName' | 'colour'>>): BudgetEventAreaCount[] {
  const map = new Map<string, BudgetEventAreaCount>()
  for (const detail of details) {
    const key = detail.areaId ?? '__other__'
    const existing = map.get(key)
    if (existing) existing.count += 1
    else map.set(key, { areaId: detail.areaId, areaName: detail.areaName, colour: detail.colour, count: 1 })
  }
  return [...map.values()].sort((a, b) => b.count - a.count || a.areaName.localeCompare(b.areaName))
}

/**
 * Summarise events for one budget month.
 *
 * - `byDay` is keyed by `YYYY-MM-DD` and only contains days with events.
 * - Month area totals count **event-days**, matching the per-day chips (a
 *   3-day event counts once per day it occupies in the month).
 * - An event whose area cannot be resolved falls into the `OTHER` bucket rather
 *   than being dropped.
 * - All-day DTEND is exclusive and is pulled back a day by `eventDayKeysInRange`.
 */
export function summariseBudgetEvents(
  events: BudgetEventLike[],
  areas: RosterAreaLike[],
  startKey: string,
  endKey: string,
): BudgetEventsSummary {
  const cells = eventsByDay(events, areas, startKey, endKey)
  const byDay: Record<string, BudgetEventDay> = {}
  const monthDetails: BudgetEventDetail[] = []

  for (const [dayKey, entries] of Object.entries(cells)) {
    const details: BudgetEventDetail[] = entries.map(({ event, area }) => ({
      id: event.id,
      title: event.title,
      areaId: area?.id ?? OTHER_AREA_ID,
      areaName: area?.name ?? OTHER_AREA_NAME,
      colour: area?.colour ?? null,
      allDay: event.allDay,
      startTime: formatEventTime(event),
      endTime: !event.allDay && event.endsAt ? hhmm(event.endsAt) : null,
      pax: event.pax,
    }))
    monthDetails.push(...details)
    byDay[dayKey] = {
      total: details.length,
      byArea: areaCounts(details),
      events: details,
    }
  }

  return {
    total: monthDetails.length,
    monthByArea: areaCounts(monthDetails),
    byDay,
  }
}

/** "2× BAR · 1× RESTAURANT" — the compact chip label for a day. */
export function describeBudgetEventCounts(counts: BudgetEventAreaCount[]): string {
  return counts.map((c) => `${c.count}× ${c.areaName}`).join(' · ')
}
