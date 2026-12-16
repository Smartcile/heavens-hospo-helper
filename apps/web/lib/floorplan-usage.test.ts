import { describe, it, expect } from 'vitest'
import {
  describeFloorPlanBlocker,
  sortFloorPlanBlockers,
  summariseFloorPlanBlockers,
  FLOORPLAN_BLOCKER_HREF,
  FLOORPLAN_BLOCKER_ORDER,
  FLOORPLAN_IN_USE_ERROR,
  type FloorPlanBlocker,
} from './floorplan-usage'

describe('floorplan-usage', () => {
  it('describes singular and plural blockers in plain English', () => {
    expect(describeFloorPlanBlocker('ROOM', 1)).toBe('Used by a room')
    expect(describeFloorPlanBlocker('ROOM', 3)).toBe('Used by 3 rooms')
    expect(describeFloorPlanBlocker('CALENDAR_FEED', 1)).toBe('Linked to a room calendar')
    expect(describeFloorPlanBlocker('CALENDAR_FEED', 2)).toBe('Linked to 2 room calendars')
    expect(describeFloorPlanBlocker('SAVED_LAYOUT', 1)).toBe('Has a saved layout')
    expect(describeFloorPlanBlocker('SAVED_LAYOUT', 2)).toBe('Has 2 saved layouts')
    expect(describeFloorPlanBlocker('EVENT', 1)).toBe('Used by an event')
    expect(describeFloorPlanBlocker('EVENT', 3)).toBe('Used by 3 events')
    expect(describeFloorPlanBlocker('SERVICE', 1)).toBe('Seating plan for a service')
    expect(describeFloorPlanBlocker('SERVICE', 2)).toBe('Seating plan for 2 services')
    expect(describeFloorPlanBlocker('BOOKING', 1)).toBe('Used by a booking')
    expect(describeFloorPlanBlocker('BOOKING', 6)).toBe('Used by 6 bookings')
    expect(describeFloorPlanBlocker('EVENT_TEMPLATE', 1)).toBe('Default layout on an event template')
    expect(describeFloorPlanBlocker('EVENT_TEMPLATE', 2)).toBe('Default layout on 2 event templates')
    expect(describeFloorPlanBlocker('CALENDAR_EVENT', 1)).toBe('Linked from a calendar event')
    expect(describeFloorPlanBlocker('CALENDAR_EVENT', 12)).toBe('Linked from 12 calendar events')
  })

  it('floors a negative count at zero', () => {
    expect(describeFloorPlanBlocker('EVENT', -4)).toBe('Used by 0 events')
  })

  it('exposes a stable error code and the verified hub URL for every kind', () => {
    expect(FLOORPLAN_IN_USE_ERROR).toBe('IN USE')
    expect(FLOORPLAN_BLOCKER_HREF.ROOM).toBe('/admin/settings?tab=rooms')
    expect(FLOORPLAN_BLOCKER_HREF.CALENDAR_FEED).toBe('/admin/settings?tab=rooms')
    expect(FLOORPLAN_BLOCKER_HREF.SAVED_LAYOUT).toBe('/admin/events?tab=rooms&sub=table-plans')
    expect(FLOORPLAN_BLOCKER_HREF.EVENT).toBe('/admin/events?tab=events')
    expect(FLOORPLAN_BLOCKER_HREF.SERVICE).toBe('/admin/ops?tab=menu&sub=services')
    expect(FLOORPLAN_BLOCKER_HREF.BOOKING).toBe('/admin/ops?tab=bookings')
    expect(FLOORPLAN_BLOCKER_HREF.EVENT_TEMPLATE).toBe('/admin/events?tab=templates')
    expect(FLOORPLAN_BLOCKER_HREF.CALENDAR_EVENT).toBe('/admin/calendar')
    // Every kind has both a description and a management page.
    for (const kind of FLOORPLAN_BLOCKER_ORDER) {
      expect(FLOORPLAN_BLOCKER_HREF[kind]).toMatch(/^\/admin\//)
      expect(describeFloorPlanBlocker(kind, 2)).not.toBe('Still in use')
    }
  })

  it('sorts blockers into the fixed human order', () => {
    const blockers: FloorPlanBlocker[] = [
      { kind: 'CALENDAR_EVENT', count: 1, label: 'Linked from a calendar event', href: '#' },
      { kind: 'ROOM', count: 1, label: 'Used by a room', href: '#' },
      { kind: 'EVENT', count: 2, label: 'Used by 2 events', href: '#' },
      { kind: 'SAVED_LAYOUT', count: 1, label: 'Has a saved layout', href: '#' },
    ]
    expect(sortFloorPlanBlockers(blockers).map((b) => b.kind)).toEqual([
      'ROOM',
      'SAVED_LAYOUT',
      'EVENT',
      'CALENDAR_EVENT',
    ])
  })

  it('does not mutate the input when sorting', () => {
    const blockers: FloorPlanBlocker[] = [
      { kind: 'EVENT', count: 1, label: 'Used by an event', href: '#' },
      { kind: 'ROOM', count: 1, label: 'Used by a room', href: '#' },
    ]
    sortFloorPlanBlockers(blockers)
    expect(blockers.map((b) => b.kind)).toEqual(['EVENT', 'ROOM'])
  })

  it('summarises the total number of links for a plan or a layout', () => {
    expect(summariseFloorPlanBlockers([], 'plan')).toBe('')
    expect(summariseFloorPlanBlockers([], 'layout')).toBe('')
    const blockers: FloorPlanBlocker[] = [
      { kind: 'EVENT', count: 2, label: 'Used by 2 events', href: '#' },
      { kind: 'ROOM', count: 1, label: 'Used by a room', href: '#' },
    ]
    expect(summariseFloorPlanBlockers(blockers, 'plan')).toBe(
      'This floor plan is still in use (3 links). Remove it from the places below, or cancel.',
    )
    expect(summariseFloorPlanBlockers(blockers, 'layout')).toBe(
      'This layout is still in use (3 links). Remove it from the places below, or cancel.',
    )
  })

  it('uses the singular link word for one reference', () => {
    const blockers: FloorPlanBlocker[] = [
      { kind: 'ROOM', count: 1, label: 'Used by a room', href: '#' },
    ]
    expect(summariseFloorPlanBlockers(blockers, 'plan')).toContain('(1 link)')
  })
})
