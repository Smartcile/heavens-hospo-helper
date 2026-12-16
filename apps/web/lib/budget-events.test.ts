import { describe, it, expect } from 'vitest'
import {
  summariseBudgetEvents,
  describeBudgetEventCounts,
  type BudgetEventLike,
} from '@/lib/budget-events'
import type { RosterAreaLike } from '@/lib/event-roster'

const AREAS: RosterAreaLike[] = [
  { id: 'a1', name: 'BAR', colour: '#60A5FA', floorPlanSlug: null },
  { id: 'a2', name: 'RESTAURANT', colour: '#FACC15', floorPlanSlug: null },
  { id: 'a3', name: 'TERRACE', colour: '#4ADE80', floorPlanSlug: 'terrace-plan' },
]

function event(overrides: Partial<BudgetEventLike> = {}): BudgetEventLike {
  return {
    id: 'e1',
    title: 'PRIVATE FUNCTION',
    areaId: null,
    location: null,
    floorPlanSlug: null,
    startsAt: new Date(Date.UTC(2026, 11, 5, 18, 0)),
    endsAt: new Date(Date.UTC(2026, 11, 5, 23, 0)),
    allDay: false,
    pax: 40,
    ...overrides,
  }
}

const START = '2026-12-01'
const END = '2026-12-31'

describe('summariseBudgetEvents', () => {
  it('resolves the area by explicit areaId and keeps times + pax', () => {
    const summary = summariseBudgetEvents([event({ areaId: 'a1' })], AREAS, START, END)
    const day = summary.byDay['2026-12-05']
    expect(day.total).toBe(1)
    expect(day.byArea).toEqual([{ areaId: 'a1', areaName: 'BAR', colour: '#60A5FA', count: 1 }])
    expect(day.events[0]).toMatchObject({
      areaId: 'a1', areaName: 'BAR', allDay: false, startTime: '18:00', endTime: '23:00', pax: 40,
    })
  })

  it('falls back to the LOCATION name and then the floor-plan slug', () => {
    const byName = summariseBudgetEvents([event({ location: 'restaurant' })], AREAS, START, END)
    expect(byName.byDay['2026-12-05'].events[0].areaName).toBe('RESTAURANT')

    const byPlan = summariseBudgetEvents([event({ floorPlanSlug: 'terrace-plan' })], AREAS, START, END)
    expect(byPlan.byDay['2026-12-05'].events[0].areaName).toBe('TERRACE')
  })

  it('buckets an unresolvable area as OTHER instead of dropping the event', () => {
    const summary = summariseBudgetEvents([event({ location: 'NOWHERE' })], AREAS, START, END)
    const day = summary.byDay['2026-12-05']
    expect(day.total).toBe(1)
    expect(day.events[0].areaId).toBeNull()
    expect(day.byArea[0]).toMatchObject({ areaId: null, areaName: 'OTHER', count: 1 })
    expect(summary.total).toBe(1)
    expect(summary.monthByArea[0]).toMatchObject({ areaId: null, areaName: 'OTHER' })
  })

  it('treats an all-day DTEND as exclusive', () => {
    const allDay = event({
      areaId: 'a1',
      title: 'CLOSED',
      allDay: true,
      startsAt: new Date(Date.UTC(2026, 11, 24)),
      endsAt: new Date(Date.UTC(2026, 11, 25)),
    })
    const summary = summariseBudgetEvents([allDay], AREAS, START, END)
    expect(Object.keys(summary.byDay)).toEqual(['2026-12-24'])
    expect(summary.byDay['2026-12-24'].events[0].startTime).toBe('ALL DAY')
    expect(summary.byDay['2026-12-24'].events[0].endTime).toBeNull()
  })

  it('clips a multi-day event to the month and counts it once per day', () => {
    const multi = event({
      areaId: 'a2',
      startsAt: new Date(Date.UTC(2026, 11, 30, 9, 0)),
      endsAt: new Date(Date.UTC(2027, 0, 2, 17, 0)),
    })
    const summary = summariseBudgetEvents([multi], AREAS, START, END)
    expect(Object.keys(summary.byDay).sort()).toEqual(['2026-12-30', '2026-12-31'])
    expect(summary.total).toBe(2)
    expect(summary.monthByArea).toEqual([
      { areaId: 'a2', areaName: 'RESTAURANT', colour: '#FACC15', count: 2 },
    ])
  })

  it('groups several events into per-area counts and sorts by count', () => {
    const summary = summariseBudgetEvents(
      [
        event({ id: 'e1', areaId: 'a1' }),
        event({ id: 'e2', areaId: 'a1' }),
        event({ id: 'e3', areaId: 'a2', startsAt: new Date(Date.UTC(2026, 11, 5, 12, 0)), endsAt: null }),
      ],
      AREAS,
      START,
      END,
    )
    const day = summary.byDay['2026-12-05']
    expect(day.total).toBe(3)
    expect(day.byArea).toEqual([
      { areaId: 'a1', areaName: 'BAR', colour: '#60A5FA', count: 2 },
      { areaId: 'a2', areaName: 'RESTAURANT', colour: '#FACC15', count: 1 },
    ])
    expect(describeBudgetEventCounts(day.byArea)).toBe('2× BAR · 1× RESTAURANT')
  })

  it('handles an empty month', () => {
    const summary = summariseBudgetEvents([], AREAS, START, END)
    expect(summary).toEqual({ total: 0, monthByArea: [], byDay: {} })
  })
})
