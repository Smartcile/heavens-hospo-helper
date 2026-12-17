import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}))

import { PayrollClient } from '@/components/admin/PayrollClient'

const period = { id: 'pp1', startDate: '2026-08-03', endDate: '2026-08-09', status: 'OPEN', paidAt: null, entryCount: 1 }

const entry = {
  id: 'pe1',
  staffId: 's1',
  totalHours: 8,
  hourlyRate: 25,
  totalPay: 200,
  ordinaryHours: 8,
  overtimeHours: 0,
  publicHolidayHours: 0,
  grossPay: 200,
  holidayPay: 0,
  annualLeaveAccruedHours: 0.61,
  alternativeDaysOwed: 0,
  paye: 30,
  accLevy: 2.94,
  kiwiSaverEmployee: 6,
  kiwiSaverEmployer: 6,
  studentLoan: 0,
  netPay: 161.06,
  employerCost: 206,
  breakdown: null,
  staff: {
    firstName: 'LIAM',
    lastName: 'HEAVEN',
    employmentType: 'FULL_TIME',
    taxCode: 'M',
    kiwiSaverRate: 3,
    studentLoan: false,
    hourlyRate: 25,
    positions: [{ position: { id: 'p1', name: 'BARISTA', colour: '#60A5FA' } }],
  },
}

function mockFetch(routes: Record<string, unknown>) {
  return vi.spyOn(global, 'fetch').mockImplementation(async (url: unknown) => {
    const u = String(url)
    const hit = Object.entries(routes).find(([key]) => u.includes(key))
    return { ok: true, json: async () => (hit ? hit[1] : []) } as Response
  })
}

const settings = { minimumWage: 23.5, accRate: 1.47, payFrequency: 'WEEKLY', kiwiSaverEmployerRate: 3, studentLoanRate: 12, holidayPayPct: 8, defaultTaxCode: 'M', overtimeEnabled: false, overtimeHoursPerWeek: 40, overtimeRate: 1.5 }

describe('PayrollClient', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('renders heading, tabs and period list', async () => {
    mockFetch({
      '/api/admin/payroll/periods?venueId=': [period],
      '/api/admin/payroll/settings': settings,
      '/api/admin/public-holidays': [],
      '/api/admin/payroll/alt-days': [],
      '/api/admin/positions': [],
    })

    render(<PayrollClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(await screen.findByText('PAYROLL')).toBeDefined()
    expect(screen.getByText('PERIODS')).toBeDefined()
    expect(screen.getByText('PUBLIC HOLIDAYS')).toBeDefined()
    expect(screen.getByText('ALT DAYS')).toBeDefined()
    expect(screen.getByText('SETTINGS')).toBeDefined()
    // Venue switching lives in the sidebar switcher — no in-page venue select.
    expect(screen.queryByText('Venue')).toBeNull()
    await waitFor(() => {
      expect(screen.getByText(/2026-08-03 → 2026-08-09/)).toBeDefined()
      expect(screen.getByText('CLOSE PERIOD')).toBeDefined()
    })
  })

  it('shows an empty state when there are no periods', async () => {
    mockFetch({
      '/api/admin/payroll/periods?venueId=': [],
      '/api/admin/payroll/settings': settings,
      '/api/admin/public-holidays': [],
      '/api/admin/payroll/alt-days': [],
      '/api/admin/positions': [],
    })

    render(<PayrollClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await waitFor(() => {
      expect(screen.getByText(/NO PAY PERIODS YET/)).toBeDefined()
    })
  })

  it('renders the settings tab with wage and ACC fields', async () => {
    mockFetch({
      '/api/admin/payroll/periods?venueId=': [],
      '/api/admin/payroll/settings': settings,
      '/api/admin/public-holidays': [],
      '/api/admin/payroll/alt-days': [],
      '/api/admin/positions': [],
    })

    render(<PayrollClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    const settingsTab = await screen.findByText('SETTINGS')
    settingsTab.click()
    await waitFor(() => {
      expect(screen.getByText('Minimum Wage ($/hr)')).toBeDefined()
      expect(screen.getByText('ACC Earner Levy (%)')).toBeDefined()
      expect(screen.getByText('Casual Holiday Pay (%)')).toBeDefined()
    })
  })

  it('groups the expanded period entries under position headers', async () => {
    mockFetch({
      '/api/admin/payroll/periods?venueId=': [period],
      '/api/admin/payroll/periods/pp1': { period, entries: [entry] },
      '/api/admin/payroll/settings': settings,
      '/api/admin/public-holidays': [],
      '/api/admin/payroll/alt-days': [],
      '/api/admin/positions': [{ id: 'p1', name: 'BARISTA', colour: '#60A5FA' }],
    })

    render(<PayrollClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    fireEvent.click(await screen.findByText('ENTRIES'))
    expect(await screen.findByText(/LIAM HEAVEN/)).toBeDefined()
    expect(screen.getByText('BARISTA')).toBeDefined()
    expect(screen.getByText('GROUP')).toBeDefined()
  })

  it('shows PAY HIDDEN for a hidden person while the server period totals stay real (#453)', async () => {
    const hidden = {
      ...entry,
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
      payHidden: true,
      staff: { ...entry.staff, hourlyRate: null },
    }
    mockFetch({
      '/api/admin/payroll/periods?venueId=': [period],
      '/api/admin/payroll/periods/pp1': {
        period,
        entries: [hidden],
        totals: { gross: 200, paye: 30, kiwi: 6, net: 161.06, cost: 206, hours: 8 },
      },
      '/api/admin/payroll/settings': settings,
      '/api/admin/public-holidays': [],
      '/api/admin/payroll/alt-days': [],
      '/api/admin/positions': [{ id: 'p1', name: 'BARISTA', colour: '#60A5FA' }],
    })

    render(<PayrollClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    fireEvent.click(await screen.findByText('ENTRIES'))
    expect(await screen.findByText('PAY HIDDEN')).toBeDefined()
    // Individual amounts are dashed; the footer totals use the server values.
    expect(screen.getAllByText('—').length).toBeGreaterThan(0)
    expect(screen.getByText('$200.00')).toBeDefined()
    expect(screen.getByText('$161.06')).toBeDefined()

    fireEvent.click(screen.getByText('PAYSLIP'))
    expect(await screen.findByText(/PAY HIDDEN — INDIVIDUAL AMOUNTS AND PAYSLIP LINES ARE NOT SHOWN/)).toBeDefined()
  })

  it('shows the paid/unpaid break split on the payslip', async () => {
    const withSplit = {
      ...entry,
      breakdown: [
        {
          dateKey: '2026-08-10',
          clockIn: '2026-08-10T09:00:00Z',
          clockOut: '2026-08-10T17:00:00Z',
          hours: 7.5,
          breaksMinutes: 40,
          paidBreakMinutes: 10,
          unpaidBreakMinutes: 30,
          type: 'ORDINARY',
        },
      ],
    }
    mockFetch({
      '/api/admin/payroll/periods?venueId=': [period],
      '/api/admin/payroll/periods/pp1': { period, entries: [withSplit] },
      '/api/admin/payroll/settings': settings,
      '/api/admin/public-holidays': [],
      '/api/admin/payroll/alt-days': [],
      '/api/admin/positions': [{ id: 'p1', name: 'BARISTA', colour: '#60A5FA' }],
    })

    render(<PayrollClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    fireEvent.click(await screen.findByText('ENTRIES'))
    fireEvent.click(await screen.findByText('PAYSLIP'))

    expect(await screen.findByText('PAID BREAKS')).toBeDefined()
    expect(screen.getByText('UNPAID BREAKS')).toBeDefined()
    expect(screen.getByText('0.17H')).toBeDefined() // 10m paid rest
    expect(screen.getByText('0.50H')).toBeDefined() // 30m unpaid meal
    expect(screen.getByText(/BRK 10M PAID \/ 30M UNPAID/)).toBeDefined()
  })

  it('falls back to the legacy BRK label when the split is absent', async () => {
    const legacy = {
      ...entry,
      breakdown: [
        {
          dateKey: '2026-08-10',
          clockIn: '2026-08-10T09:00:00Z',
          clockOut: '2026-08-10T17:00:00Z',
          hours: 7.5,
          breaksMinutes: 30,
          type: 'ORDINARY',
        },
      ],
    }
    mockFetch({
      '/api/admin/payroll/periods?venueId=': [period],
      '/api/admin/payroll/periods/pp1': { period, entries: [legacy] },
      '/api/admin/payroll/settings': settings,
      '/api/admin/public-holidays': [],
      '/api/admin/payroll/alt-days': [],
      '/api/admin/positions': [{ id: 'p1', name: 'BARISTA', colour: '#60A5FA' }],
    })

    render(<PayrollClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    fireEvent.click(await screen.findByText('ENTRIES'))
    fireEvent.click(await screen.findByText('PAYSLIP'))

    expect(await screen.findByText(/30M BRK/)).toBeDefined()
    expect(screen.getByText('PAID BREAKS')).toBeDefined()
    // No split in a legacy breakdown → dashes, not a misleading "0.00H".
    expect(screen.queryByText('0.00H')).toBeNull()
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(2)
  })
})
