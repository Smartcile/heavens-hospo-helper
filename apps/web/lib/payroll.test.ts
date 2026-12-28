import { describe, it, expect, vi, beforeEach } from 'vitest'
import { calculateStaffHours, generatePayPeriod } from '@/lib/payroll'

const { prismaMocks } = vi.hoisted(() => ({
  prismaMocks: {
    timeClock: { findMany: vi.fn() },
    payrollEntry: { deleteMany: vi.fn(), create: vi.fn() },
    payPeriod: { update: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
    payrollSettings: { findUnique: vi.fn() },
    publicHoliday: { findMany: vi.fn() },
    alternativeDay: { deleteMany: vi.fn(), create: vi.fn() },
    venue: { findMany: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({
  prisma: {
    ...prismaMocks,
    $transaction: async (fn: (tx: Record<string, unknown>) => Promise<void>) => {
      await fn({ ...prismaMocks })
    },
  },
}))

import { prisma } from '@hospo-ops/db'

const mockTimeClock = prisma.timeClock.findMany as unknown as ReturnType<typeof vi.fn>
const mockStaff = prisma.staff.findMany as unknown as ReturnType<typeof vi.fn>
const mockSettings = prisma.payrollSettings.findUnique as unknown as ReturnType<typeof vi.fn>
const mockHolidays = prisma.publicHoliday.findMany as unknown as ReturnType<typeof vi.fn>

const baseClockIn = new Date('2026-07-01T09:00:00Z')
const baseClockOut = new Date('2026-07-01T17:00:00Z') // 8 hours

describe('calculateStaffHours', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('calculates hours from completed sessions', async () => {
    mockTimeClock.mockResolvedValueOnce([
      { id: '1', clockIn: baseClockIn, clockOut: baseClockOut },
      { id: '2', clockIn: new Date('2026-07-02T09:00:00Z'), clockOut: new Date('2026-07-02T16:00:00Z') }, // 7 hours
    ])

    const result = await calculateStaffHours('s1', 'v1', new Date('2026-07-01'), new Date('2026-07-05'))
    expect(result.totalHours).toBe(15)
    expect(result.sessions).toHaveLength(2)
  })

  it('excludes still-active sessions', async () => {
    mockTimeClock.mockResolvedValueOnce([
      { id: '1', clockIn: baseClockIn, clockOut: baseClockOut },
    ])

    const result = await calculateStaffHours('s1', 'v1', new Date('2026-07-01'), new Date('2026-07-05'))
    expect(result.totalHours).toBe(8)
  })

  it('returns zero for no sessions', async () => {
    mockTimeClock.mockResolvedValueOnce([])
    const result = await calculateStaffHours('s1', 'v1', new Date('2026-07-01'), new Date('2026-07-05'))
    expect(result.totalHours).toBe(0)
    expect(result.totalMinutes).toBe(0)
  })
})

describe('generatePayPeriod', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(prisma.venue.findMany as unknown as ReturnType<typeof vi.fn>).mockResolvedValue([])
  })

  it('closes the period from APPROVED sessions with the full NZ breakdown', async () => {
    mockSettings.mockResolvedValueOnce(null) // venue defaults
    mockHolidays.mockResolvedValueOnce([])
    mockTimeClock.mockResolvedValueOnce([
      { staffId: 's1', clockIn: baseClockIn, clockOut: baseClockOut, breaksMinutes: 0 },
      { staffId: 's2', clockIn: baseClockIn, clockOut: baseClockOut, breaksMinutes: 30 },
    ])
    mockStaff.mockResolvedValueOnce([
      { id: 's1', hourlyRate: 25, employmentType: 'FULL_TIME', taxCode: 'M', kiwiSaverRate: 3, studentLoan: false, positions: [] },
      { id: 's2', hourlyRate: 23.5, employmentType: 'CASUAL', taxCode: 'M', kiwiSaverRate: null, studentLoan: false, positions: [] },
    ])

    const count = await generatePayPeriod('pp1', 'v1', new Date('2026-07-01'), new Date('2026-07-05'))

    expect(count).toBe(2)
    expect(prisma.payrollEntry.deleteMany).toHaveBeenCalledWith({ where: { payPeriodId: 'pp1' } })
    expect(prisma.alternativeDay.deleteMany).toHaveBeenCalledWith({ where: { payPeriodId: 'pp1' } })
    expect(prisma.payPeriod.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'CLOSED' }) })
    )
  })

  it('creates alternative days for public holidays worked', async () => {
    mockSettings.mockResolvedValueOnce(null)
    mockHolidays.mockResolvedValueOnce([{ date: new Date('2026-07-03T00:00:00Z'), venueId: null }])
    mockTimeClock.mockResolvedValueOnce([
      { staffId: 's1', clockIn: new Date('2026-07-03T09:00:00Z'), clockOut: new Date('2026-07-03T17:00:00Z'), breaksMinutes: 0 },
    ])
    mockStaff.mockResolvedValueOnce([
      { id: 's1', hourlyRate: 25, employmentType: 'FULL_TIME', taxCode: 'M', kiwiSaverRate: null, studentLoan: false, positions: [] },
    ])

    await generatePayPeriod('pp1', 'v1', new Date('2026-07-01'), new Date('2026-07-05'))

    const createCalls = (prisma.alternativeDay.create as unknown as ReturnType<typeof vi.fn>).mock.calls
    expect(createCalls).toHaveLength(1)
    expect(createCalls[0][0].data).toMatchObject({ staffId: 's1', payPeriodId: 'pp1' })
  })

  it('still pays a switched ADMIN_ONLY person whose sessions were worked, including on a re-close (#421)', async () => {
    mockSettings.mockResolvedValue(null)
    mockHolidays.mockResolvedValue([])
    mockTimeClock.mockResolvedValue([
      { staffId: 'switched', clockIn: baseClockIn, clockOut: baseClockOut, breaksMinutes: 0 },
    ])
    // Emulate the query filter: if payroll filtered staff by workProfile, the
    // switched person would vanish from the pay run.
    mockStaff.mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
      const rows = [
        {
          id: 'switched', workProfile: 'ADMIN_ONLY', hourlyRate: 25, employmentType: 'FULL_TIME',
          taxCode: 'M', kiwiSaverRate: null, studentLoan: false, positions: [],
        },
      ]
      return rows.filter((s) => !where.workProfile || s.workProfile === where.workProfile)
    })

    const first = await generatePayPeriod('pp1', 'v1', new Date('2026-07-01'), new Date('2026-07-05'))
    expect(first).toBe(1)
    const createMock = prisma.payrollEntry.create as unknown as ReturnType<typeof vi.fn>
    expect(createMock).toHaveBeenCalledTimes(1)
    expect(createMock.mock.calls[0][0].data).toMatchObject({ staffId: 'switched' })
    expect(createMock.mock.calls[0][0].data.totalHours).toBeGreaterThan(0)

    // Re-closing replaces entries: the delete must be followed by a recreate.
    createMock.mockClear()
    const second = await generatePayPeriod('pp1', 'v1', new Date('2026-07-01'), new Date('2026-07-05'))
    expect(second).toBe(1)
    expect(prisma.payrollEntry.deleteMany).toHaveBeenCalledTimes(2)
    expect(createMock).toHaveBeenCalledTimes(1)
    expect(createMock.mock.calls[0][0].data).toMatchObject({ staffId: 'switched' })
  })

  it('includes shared operational staff (home venue elsewhere) in the receiving venue pay run (#483)', async () => {
    const mockVenueFindMany = prisma.venue.findMany as unknown as ReturnType<typeof vi.fn>
    mockSettings.mockResolvedValueOnce(null)
    mockHolidays.mockResolvedValueOnce([])
    mockTimeClock.mockResolvedValueOnce([
      {
        staffId: 'shared',
        clockIn: baseClockIn,
        clockOut: baseClockOut,
        breaksMinutes: 0,
        positionId: 'p-recv',
      },
    ])
    // Home venue shares STAFF so the StaffVenue link to this venue is live.
    mockVenueFindMany.mockResolvedValueOnce([
      {
        id: 'home',
        isActive: true,
        deletedAt: null,
        sharingEnabled: true,
        sharingScopes: { staff: true },
      },
    ])
    mockStaff.mockResolvedValueOnce([
      {
        id: 'shared',
        hourlyRate: 20,
        employmentType: 'FULL_TIME',
        taxCode: 'M',
        kiwiSaverRate: null,
        studentLoan: false,
        positions: [{ positionId: 'p-recv', hourlyRate: null, position: { hourlyRate: 31, venueId: 'v1' } }],
      },
    ])

    const count = await generatePayPeriod('pp1', 'v1', new Date('2026-07-01'), new Date('2026-07-05'))

    expect(count).toBe(1)
    const staffWhere = mockStaff.mock.calls[0][0].where
    expect(staffWhere.deletedAt).toBeNull()
    expect(JSON.stringify(staffWhere)).toContain('staffVenues')
    expect(JSON.stringify(staffWhere)).toContain('home')
    const createCall = (prisma.payrollEntry.create as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]
    expect(createCall.data).toMatchObject({ staffId: 'shared', hourlyRate: 31 })
    expect(createCall.data.grossPay).toBeCloseTo(8 * 31, 2)
  })

  it('pays a session at its role rate', async () => {
    mockSettings.mockResolvedValueOnce(null)
    mockHolidays.mockResolvedValueOnce([])
    mockTimeClock.mockResolvedValueOnce([
      { staffId: 's1', clockIn: baseClockIn, clockOut: baseClockOut, breaksMinutes: 0, positionId: 'p1' },
    ])
    mockStaff.mockResolvedValueOnce([
      {
        id: 's1', hourlyRate: 25, employmentType: 'FULL_TIME', taxCode: 'M', kiwiSaverRate: null, studentLoan: false,
        positions: [{ positionId: 'p1', hourlyRate: null, position: { hourlyRate: 32 } }],
      },
    ])

    await generatePayPeriod('pp1', 'v1', new Date('2026-07-01'), new Date('2026-07-05'))

    const createCall = (prisma.payrollEntry.create as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]
    expect(createCall.data.hourlyRate).toBe(32)
    expect(createCall.data.grossPay).toBeCloseTo(8 * 32, 2)
  })
})
