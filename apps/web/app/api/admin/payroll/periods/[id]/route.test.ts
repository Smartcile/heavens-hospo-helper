import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, generatePayPeriod, canViewHiddenPay } = vi.hoisted(() => ({
  prisma: {
    payPeriod: { findUnique: vi.fn(), update: vi.fn() },
    payrollEntry: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  generatePayPeriod: vi.fn(),
  canViewHiddenPay: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/pay-visibility.server', () => ({ canViewHiddenPay }))
vi.mock('@/lib/payroll', () => ({ generatePayPeriod }))

import { GET, PUT, POST } from './route'

const params = { params: { id: 'pp1' } }
const req = () => new NextRequest('http://localhost/api/admin/payroll/periods/pp1')

const MANAGER = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } }
const ADMIN = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }

const period = {
  id: 'pp1',
  venueId: 'v1',
  status: 'CLOSED',
  deletedAt: null,
  startDate: new Date('2026-12-14T00:00:00Z'),
  endDate: new Date('2026-12-20T00:00:00Z'),
  alternativeDays: [],
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  prisma.payPeriod.findUnique.mockResolvedValue(period)
  prisma.payPeriod.update.mockResolvedValue({ ...period, paidAt: new Date() })
  prisma.payrollEntry.findMany.mockResolvedValue([])
  generatePayPeriod.mockResolvedValue(3)
  canViewHiddenPay.mockResolvedValue(false)
})

describe('GET /api/admin/payroll/periods/[id]', () => {
  it('refuses a manager reading another venue period (#326)', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.payPeriod.findUnique.mockResolvedValue({ ...period, venueId: 'v2' })
    const res = await GET(req(), params)
    expect(res.status).toBe(403)
    expect(prisma.payrollEntry.findMany).not.toHaveBeenCalled()
  })

  it('lets an admin read an accessible venue period', async () => {
    prisma.payPeriod.findUnique.mockResolvedValue({ ...period, venueId: 'v2' })
    const res = await GET(req(), params)
    expect(res.status).toBe(200)
  })

  const entries = [
    {
      id: 'pe1',
      staffId: 's1',
      totalHours: 8,
      ordinaryHours: 8,
      overtimeHours: 0,
      publicHolidayHours: 0,
      alternativeDaysOwed: 0,
      hourlyRate: 30,
      totalPay: 240,
      grossPay: 240,
      holidayPay: 0,
      paye: 40,
      accLevy: 3.53,
      kiwiSaverEmployee: 7.2,
      kiwiSaverEmployer: 7.2,
      studentLoan: 0,
      netPay: 189.27,
      employerCost: 247.2,
      breakdown: [{ dateKey: '2026-12-14', hours: 8, type: 'ORDINARY', rate: 30 }],
      staff: {
        firstName: 'JANE',
        lastName: 'DOE',
        employmentType: 'FULL_TIME',
        taxCode: 'M',
        kiwiSaverRate: 3,
        studentLoan: false,
        hourlyRate: 30,
        payHidden: true,
        positions: [],
      },
    },
    {
      id: 'pe2',
      staffId: 's2',
      totalHours: 10,
      ordinaryHours: 10,
      overtimeHours: 0,
      publicHolidayHours: 0,
      alternativeDaysOwed: 0,
      hourlyRate: 25,
      totalPay: 250,
      grossPay: 250,
      holidayPay: 0,
      paye: 35,
      accLevy: 3.67,
      kiwiSaverEmployee: 7.5,
      kiwiSaverEmployer: 7.5,
      studentLoan: 0,
      netPay: 203.83,
      employerCost: 257.5,
      breakdown: null,
      staff: {
        firstName: 'BOB',
        lastName: 'SMITH',
        employmentType: 'FULL_TIME',
        taxCode: 'M',
        kiwiSaverRate: 3,
        studentLoan: false,
        hourlyRate: 25,
        payHidden: false,
        positions: [],
      },
    },
  ]

  it('strips a hidden person\'s payroll amounts and payslip while period totals stay real', async () => {
    canViewHiddenPay.mockResolvedValue(false)
    prisma.payrollEntry.findMany.mockResolvedValue(entries)
    const res = await GET(req(), params)
    const body = await res.json()
    expect(res.status).toBe(200)
    const hidden = body.entries.find((e: { id: string }) => e.id === 'pe1')
    expect(hidden).toMatchObject({
      totalHours: 8,
      hourlyRate: null,
      totalPay: null,
      grossPay: null,
      holidayPay: null,
      paye: null,
      netPay: null,
      employerCost: null,
      breakdown: null,
      payHidden: true,
    })
    expect(hidden.staff.hourlyRate).toBeNull()
    // Period totals include the hidden person's real amounts.
    expect(body.totals).toEqual({
      gross: 490,
      paye: 75,
      kiwi: 14.7,
      net: 393.1,
      cost: 504.7,
      hours: 18,
    })
  })

  it('returns hidden payroll amounts to an authorised viewer', async () => {
    canViewHiddenPay.mockResolvedValue(true)
    prisma.payrollEntry.findMany.mockResolvedValue(entries)
    const res = await GET(req(), params)
    const body = await res.json()
    const hidden = body.entries.find((e: { id: string }) => e.id === 'pe1')
    expect(hidden.hourlyRate).toBe(30)
    expect(hidden.totalPay).toBe(240)
    expect(hidden.payHidden).toBeUndefined()
    expect(hidden.breakdown).toHaveLength(1)
  })
})

describe('PUT /api/admin/payroll/periods/[id]', () => {
  it('refuses a manager closing another venue period', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.payPeriod.findUnique.mockResolvedValue({ ...period, venueId: 'v2' })
    const res = await PUT(req(), params)
    expect(res.status).toBe(403)
    expect(generatePayPeriod).not.toHaveBeenCalled()
  })

  it('closes a period at the manager active venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await PUT(req(), params)
    expect(res.status).toBe(200)
    expect(generatePayPeriod).toHaveBeenCalledWith('pp1', 'v1', expect.any(Date), expect.any(Date), 'm1')
  })
})

describe('POST /api/admin/payroll/periods/[id]', () => {
  it('refuses a manager marking another venue period paid', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.payPeriod.findUnique.mockResolvedValue({ ...period, venueId: 'v2' })
    const res = await POST(req(), params)
    expect(res.status).toBe(403)
    expect(prisma.payPeriod.update).not.toHaveBeenCalled()
  })

  it('marks a closed period at the manager active venue paid', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await POST(req(), params)
    expect(res.status).toBe(200)
    expect(prisma.payPeriod.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'pp1' } }),
    )
  })
})
