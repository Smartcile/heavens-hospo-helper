import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getServerSession, guardAccess, prismaMocks, canViewHiddenPay } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canViewHiddenPay: vi.fn(),
  prismaMocks: {
    payPeriod: { findUnique: vi.fn() },
    payrollEntry: { findMany: vi.fn() },
  },
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/pay-visibility.server', () => ({ canViewHiddenPay }))
vi.mock('@hospo-ops/db', () => ({ prisma: prismaMocks }))

import { GET } from './route'

const getReq = (url: string) => ({ url, nextUrl: new URL(url) } as unknown as NextRequest)
const params = { id: 'pp1' }

const period = {
  id: 'pp1',
  venueId: 'v1',
  startDate: new Date('2026-08-03T00:00:00Z'),
  endDate: new Date('2026-08-09T00:00:00Z'),
  deletedAt: null,
}

const baseEntry = {
  totalHours: 7.5,
  hourlyRate: 25,
  totalPay: 187.5,
  ordinaryHours: 7.5,
  overtimeHours: 0,
  publicHolidayHours: 0,
  grossPay: 187.5,
  holidayPay: 0,
  paye: 19.69,
  accLevy: 2.76,
  kiwiSaverEmployee: 5.63,
  kiwiSaverEmployer: 5.63,
  studentLoan: 0,
  netPay: 159.42,
  employerCost: 193.13,
  alternativeDaysOwed: 0,
  staff: { firstName: 'LIAM', lastName: 'HEAVEN', employmentType: 'FULL_TIME' },
}

const splitEntry = {
  ...baseEntry,
  breakdown: [
    { dateKey: '2026-08-10', hours: 7.5, breaksMinutes: 40, paidBreakMinutes: 10, unpaidBreakMinutes: 30, type: 'ORDINARY' },
    { dateKey: '2026-08-11', hours: 7.5, breaksMinutes: 20, paidBreakMinutes: 5, unpaidBreakMinutes: 15, type: 'ORDINARY' },
  ],
}

const legacyEntry = {
  ...baseEntry,
  breakdown: [
    { dateKey: '2026-08-10', hours: 7.5, breaksMinutes: 30, type: 'ORDINARY' },
  ],
}

function csvLines(text: string) {
  return text.trim().split('\n')
}

describe('GET /api/admin/payroll/periods/[id]/export?format=csv', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } })
    guardAccess.mockResolvedValue(null)
    canViewHiddenPay.mockResolvedValue(false)
    prismaMocks.payPeriod.findUnique.mockResolvedValue(period)
    prismaMocks.payrollEntry.findMany.mockResolvedValue([splitEntry])
  })

  it('keeps the original columns in place and appends the break split', async () => {
    const res = await GET(getReq('http://localhost/api/admin/payroll/periods/pp1/export?format=csv'), { params })
    expect(res.status).toBe(200)
    const header = csvLines(await res.text())[0]
    expect(header).toBe(
      'Name,Employment Type,Ordinary Hours,Overtime Hours,Public Holiday Hours,Total Hours,Rate,Gross Pay,Holiday Pay,PAYE,ACC,KiwiSaver Employee,KiwiSaver Employer,Student Loan,Net Pay,Employer Cost,Alt Days Owed,Paid Break Hours,Unpaid Break Hours'
    )
  })

  it('sums the paid and unpaid break hours from the breakdown', async () => {
    const res = await GET(getReq('http://localhost/api/admin/payroll/periods/pp1/export?format=csv'), { params })
    const [, row] = csvLines(await res.text())
    const cells = row.split(',')
    // 10 + 5 paid minutes → 0.25h; 30 + 15 unpaid minutes → 0.75h.
    expect(cells.slice(-2)).toEqual(['0.25', '0.75'])
    // Existing columns keep their positions.
    expect(cells.slice(0, 6)).toEqual(['"LIAM HEAVEN"', 'FULL_TIME', '7.50', '0.00', '0.00', '7.50'])
  })

  it('reports zero break hours for a legacy breakdown without the split', async () => {
    prismaMocks.payrollEntry.findMany.mockResolvedValue([legacyEntry])
    const res = await GET(getReq('http://localhost/api/admin/payroll/periods/pp1/export?format=csv'), { params })
    const [, row] = csvLines(await res.text())
    expect(row.split(',').slice(-2)).toEqual(['0.00', '0.00'])
  })

  it('404s when the period is missing', async () => {
    prismaMocks.payPeriod.findUnique.mockResolvedValue(null)
    const res = await GET(getReq('http://localhost/api/admin/payroll/periods/pp1/export?format=csv'), { params })
    expect(res.status).toBe(404)
  })

  it('refuses a manager exporting another venue period (#326)', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })
    prismaMocks.payPeriod.findUnique.mockResolvedValue({ ...period, venueId: 'v2' })
    const res = await GET(getReq('http://localhost/api/admin/payroll/periods/pp1/export?format=csv'), { params })
    expect(res.status).toBe(403)
    expect(prismaMocks.payrollEntry.findMany).not.toHaveBeenCalled()
  })

  it('lets an admin export an accessible venue period', async () => {
    prismaMocks.payPeriod.findUnique.mockResolvedValue({ ...period, venueId: 'v2' })
    const res = await GET(getReq('http://localhost/api/admin/payroll/periods/pp1/export?format=csv'), { params })
    expect(res.status).toBe(200)
  })
})

describe('GET /api/admin/payroll/periods/[id]/export — hidden pay (#453)', () => {
  const hiddenEntry = {
    ...baseEntry,
    hourlyRate: 30,
    totalPay: 240,
    grossPay: 240,
    netPay: 200,
    employerCost: 247.2,
    staff: { firstName: 'JANE', lastName: 'DOE', employmentType: 'FULL_TIME', payHidden: true },
  }
  const visibleEntry = {
    ...baseEntry,
    hourlyRate: 25,
    totalPay: 187.5,
    grossPay: 187.5,
    staff: { firstName: 'LIAM', lastName: 'HEAVEN', employmentType: 'FULL_TIME', payHidden: false },
  }

  beforeEach(() => {
    vi.clearAllMocks()
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] } })
    guardAccess.mockResolvedValue(null)
    canViewHiddenPay.mockResolvedValue(false)
    prismaMocks.payPeriod.findUnique.mockResolvedValue(period)
    prismaMocks.payrollEntry.findMany.mockResolvedValue([hiddenEntry, visibleEntry])
  })

  it('blanks a hidden person\'s rate and amounts in the CSV but keeps their hours', async () => {
    const res = await GET(getReq('http://localhost/api/admin/payroll/periods/pp1/export?format=csv'), { params })
    expect(res.status).toBe(200)
    const lines = csvLines(await res.text())
    const hiddenCols = lines.find((line) => line.includes('JANE DOE'))!.split(',')
    expect(hiddenCols[5]).toBe('7.50') // Total Hours
    expect(hiddenCols[6]).toBe('') // Rate
    expect(hiddenCols[7]).toBe('') // Gross Pay
    expect(hiddenCols[14]).toBe('') // Net Pay
    expect(hiddenCols[15]).toBe('') // Employer Cost

    const visibleCols = lines.find((line) => line.includes('LIAM HEAVEN'))!.split(',')
    expect(visibleCols[6]).toBe('25.00')
    expect(visibleCols[7]).toBe('187.50')
  })

  it('hides the hidden person\'s rate and total in the HTML report while the grand total stays real', async () => {
    const res = await GET(getReq('http://localhost/api/admin/payroll/periods/pp1/export?format=html'), { params })
    expect(res.status).toBe(200)
    const html = await res.text()
    const janeRow = html.slice(html.indexOf('JANE DOE') - 20, html.indexOf('LIAM HEAVEN') - 20)
    expect(janeRow).not.toContain('$30.00')
    expect(janeRow).not.toContain('$240.00')
    expect(janeRow).toContain('—')
    // Grand total includes both people's real pay ($240 + $187.50).
    expect(html).toContain('$427.50')
  })

  it('shows the hidden person\'s amounts to a hidden-pay viewer', async () => {
    canViewHiddenPay.mockResolvedValue(true)
    const res = await GET(getReq('http://localhost/api/admin/payroll/periods/pp1/export?format=html'), { params })
    const html = await res.text()
    expect(html).toContain('$30.00')
    expect(html).toContain('$240.00')
    expect(html).toContain('$427.50')
  })
})
