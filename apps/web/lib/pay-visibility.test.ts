import { describe, it, expect } from 'vitest'
import {
  HIDDEN_PAY_PERMISSION_KEY,
  isPayHiddenFromViewer,
  isPayVisibleToViewer,
  stripPayrollEntryPay,
  stripRosterStaffPayFields,
  stripStaffPayFields,
} from './pay-visibility'

describe('pay visibility rules', () => {
  it('uses the dedicated team.payroll.viewhidden key', () => {
    expect(HIDDEN_PAY_PERMISSION_KEY).toBe('team.payroll.viewhidden')
  })

  it('hides only a payHidden person from a viewer without hidden-pay access', () => {
    expect(isPayHiddenFromViewer(true, false)).toBe(true)
    expect(isPayHiddenFromViewer(true, true)).toBe(false)
    expect(isPayHiddenFromViewer(false, false)).toBe(false)
    expect(isPayHiddenFromViewer(false, true)).toBe(false)
    expect(isPayHiddenFromViewer(null, false)).toBe(false)
    expect(isPayHiddenFromViewer(undefined, false)).toBe(false)
  })

  it('treats pay as visible unless it is hidden from this viewer', () => {
    expect(isPayVisibleToViewer(true, false)).toBe(false)
    expect(isPayVisibleToViewer(true, true)).toBe(true)
    expect(isPayVisibleToViewer(false, false)).toBe(true)
  })
})

describe('stripStaffPayFields', () => {
  const row = {
    id: 's1',
    hourlyRate: 30,
    positions: [
      { positionId: 'p1', hourlyRate: 28, position: { id: 'p1', name: 'BARISTA', hourlyRate: 25 } },
    ],
  }

  it('nulls the base rate and per-position overrides when hidden', () => {
    expect(stripStaffPayFields(row, true)).toEqual({
      id: 's1',
      hourlyRate: null,
      positions: [
        { positionId: 'p1', hourlyRate: null, position: { id: 'p1', name: 'BARISTA', hourlyRate: 25 } },
      ],
    })
  })

  it('leaves the row untouched when pay is visible', () => {
    expect(stripStaffPayFields(row, false)).toBe(row)
  })

  it('handles a row without positions', () => {
    expect(stripStaffPayFields({ id: 's2', hourlyRate: 22 }, true)).toEqual({
      id: 's2',
      hourlyRate: null,
    })
  })
})

describe('stripRosterStaffPayFields', () => {
  const row = {
    id: 's1',
    hourlyRate: 30,
    payVisible: false,
    positions: [{ id: 'p1', name: 'BARISTA', colour: '#fff', rate: 28 }],
  }

  it('nulls the roster base rate and resolved role rates', () => {
    expect(stripRosterStaffPayFields(row, true)).toEqual({
      id: 's1',
      hourlyRate: null,
      payVisible: false,
      positions: [{ id: 'p1', name: 'BARISTA', colour: '#fff', rate: null }],
    })
  })

  it('leaves a visible row untouched', () => {
    expect(stripRosterStaffPayFields(row, false)).toBe(row)
  })
})

describe('stripPayrollEntryPay', () => {
  const entry = {
    id: 'pe1',
    totalHours: 8,
    ordinaryHours: 8,
    alternativeDaysOwed: 1,
    hourlyRate: 30,
    totalPay: 240,
    grossPay: 240,
    holidayPay: 19.2,
    paye: 40,
    accLevy: 3.53,
    kiwiSaverEmployee: 7.2,
    kiwiSaverEmployer: 7.2,
    studentLoan: 0,
    netPay: 189.07,
    employerCost: 247.2,
    breakdown: [{ dateKey: '2026-12-14', hours: 8, type: 'ORDINARY', rate: 30 }],
    staff: { firstName: 'JANE', lastName: 'DOE', hourlyRate: 30 },
  }

  it('hides all individual amounts, rate and payslip lines while keeping hours', () => {
    const out = stripPayrollEntryPay(entry, true)
    expect(out).toMatchObject({
      id: 'pe1',
      totalHours: 8,
      ordinaryHours: 8,
      alternativeDaysOwed: 1,
      payHidden: true,
      hourlyRate: null,
      totalPay: null,
      grossPay: null,
      holidayPay: null,
      paye: null,
      accLevy: null,
      kiwiSaverEmployee: null,
      kiwiSaverEmployer: null,
      studentLoan: null,
      netPay: null,
      employerCost: null,
      breakdown: null,
      staff: { firstName: 'JANE', lastName: 'DOE', hourlyRate: null },
    })
  })

  it('leaves a visible entry untouched', () => {
    expect(stripPayrollEntryPay(entry, false)).toBe(entry)
  })
})
