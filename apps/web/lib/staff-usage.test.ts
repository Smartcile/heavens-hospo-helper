import { describe, it, expect } from 'vitest'
import {
  describeStaffBlocker,
  sortStaffBlockers,
  summariseStaffBlockers,
  STAFF_BLOCKER_HREF,
  STAFF_BLOCKER_ORDER,
  STAFF_IN_USE_ERROR,
  type StaffBlocker,
} from './staff-usage'

describe('staff-usage', () => {
  it('describes singular and plural blockers in plain English', () => {
    expect(describeStaffBlocker('ACCESS', 1)).toBe('Has 1 access record')
    expect(describeStaffBlocker('ACCESS', 3)).toBe('Has 3 access records')
    expect(describeStaffBlocker('SHIFTS', 2)).toBe('Has 2 shift records')
    expect(describeStaffBlocker('CLOCKS', 1)).toBe('Has 1 clock session')
    expect(describeStaffBlocker('CLOCKS', 2)).toBe('Has 2 clock sessions')
    expect(describeStaffBlocker('REVIEWS', 1)).toBe('Has 1 section-work review')
    expect(describeStaffBlocker('REVIEWS', 2)).toBe('Has 2 section-work reviews')
    expect(describeStaffBlocker('TIPS', 1)).toBe('Has 1 tip share')
    expect(describeStaffBlocker('TIPS', 4)).toBe('Has 4 tip shares')
    expect(describeStaffBlocker('CALLS', 1)).toBe('Has 1 staff call record')
    expect(describeStaffBlocker('CALLS', 3)).toBe('Has 3 staff call records')
  })

  it('exposes a stable error code and a management page for every kind', () => {
    expect(STAFF_IN_USE_ERROR).toBe('IN USE')
    expect(STAFF_BLOCKER_HREF.SHIFTS).toBe('/admin/team?tab=roster')
    expect(STAFF_BLOCKER_HREF.CLOCKS).toBe('/admin/team?tab=clocks')
    expect(STAFF_BLOCKER_HREF.LICENCES).toBe('/admin/team?tab=licences')
    expect(STAFF_BLOCKER_HREF.STOCKTAKE).toBe('/admin/ops?tab=inventory&sub=stocktake')
    expect(STAFF_BLOCKER_HREF.CALLS).toBe('/admin/team?tab=staff')
    for (const kind of STAFF_BLOCKER_ORDER) {
      expect(STAFF_BLOCKER_HREF[kind]).toMatch(/^\/admin\//)
    }
  })

  it('sorts blockers into the fixed human order', () => {
    const blockers: StaffBlocker[] = [
      { kind: 'TIPS', count: 1, label: 'Has 1 tip share', href: '#' },
      { kind: 'ACCESS', count: 1, label: 'Has 1 access record', href: '#' },
      { kind: 'SHIFTS', count: 2, label: 'Has 2 shift records', href: '#' },
    ]
    expect(sortStaffBlockers(blockers).map((b) => b.kind)).toEqual(['ACCESS', 'SHIFTS', 'TIPS'])
  })

  it('summarises the total number of records', () => {
    expect(summariseStaffBlockers([])).toBe('')
    const blockers: StaffBlocker[] = [
      { kind: 'SHIFTS', count: 2, label: 'Has 2 shift records', href: '#' },
      { kind: 'TIPS', count: 1, label: 'Has 1 tip share', href: '#' },
    ]
    expect(summariseStaffBlockers(blockers)).toBe(
      'This staff member still has history (3 records). Their history must be kept, so permanent delete is blocked.',
    )
  })
})
